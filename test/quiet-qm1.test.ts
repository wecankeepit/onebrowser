/**
 * Card QM1 (contract multi-node §14.9): quiet counts on every node. Three daemons' registries with stores of their own, one map of heartbeats between them,
 * one clock; each node's clock can be off, its line down, or the node asleep. Made-up walls; nothing is sent.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import type { Notification } from "../src/notify/index.ts";
import { newerPress, pressNow, pressOf, quietField, QuietPeers, QUIET_LOOK_MS, type QuietPress } from "../src/quiet/shared.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import pino from "pino";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-26T15:00:00Z");
const iso = (at: number) => new Date(at).toISOString();
const NAMES = ["linuxbox", "macbook", "mini"];

let beats: Map<string, Record<string, unknown>>;
let nodes: Node[];
interface Node {
  name: string;
  registry: Registry;
  store: Store;
  quiet: QuietPeers;
  sent: Notification[];
  /** Milliseconds this node's clock is ahead. */
  off: number;
  /** No line: its beats and reads fail; `hangs`: they never answer. */
  line: "up" | "down" | "hangs";
  old: boolean;
  reads: number;
  beat: () => void;
  events: (type: string) => string[];
}

function node(name: string, options: { path?: string; old?: boolean } = {}): Node {
  const doc = baseConfig() as any;
  doc.node = name;
  const store = new Store(options.path ?? ":memory:");
  const registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(T0 - HOUR), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  registry.setNotifier({ name: "ntfy", async send(n) { sent.push(n); } });
  const self: Node = {
    name, registry, store, sent, off: 0, line: "up", old: options.old ?? false, reads: 0,
    beat: () => {
      if (self.line !== "up") return;
      beats.set(name, { lastSeen: iso(Date.now() + self.off), ...(self.old ? {} : quietField(store.quietPress(), name)) });
    },
    events: (type) => store.queryEvents({ type, limit: 100 }).map((e) => e.msg),
    quiet: null as never,
  };
  self.quiet = new QuietPeers({
    peers: () => NAMES.filter((other) => other !== name && nodes.some((n) => n.name === other)),
    heartbeat: async (peer) => {
      self.reads += 1;
      if (self.line === "hangs") return new Promise(() => undefined);
      if (self.line === "down") throw new Error("fetch failed");
      return beats.get(peer) ?? null;
    },
    known: () => store.quietPress(),
    take: (press) => registry.takeQuiet(press),
    beat: () => self.beat(),
    record: (event) => registry.record(event),
    now: () => Date.now() + self.off,
  });
  if (!self.old) registry.quietPeers = self.quiet;
  nodes.push(self);
  return self;
}
/** Time passes: every node beats each 30 s and looks each 20 s, unless it sleeps. */
let gone = 0;
async function pass(ms: number, asleep: Node[] = []) {
  for (let left = ms; left > 0; left -= 5_000) {
    await vi.advanceTimersByTimeAsync(5_000);
    gone += 5_000;
    for (const n of nodes) {
      if (asleep.includes(n)) continue;
      if (gone % 30_000 === 0) n.beat();
      if (!n.old && gone % QUIET_LOOK_MS === 0) await n.quiet.look();
    }
  }
}
const wall = async (n: Node, site = "one") => {
  const { id } = n.registry.raiseChallenge({ profile: "anon", kind: "captcha", url: `https://www.${site}.example/verify`, reason: "a check", during: "session" });
  await vi.advanceTimersByTimeAsync(10);
  return id;
};
const trip = async (n: Node) => {
  for (const site of ["a", "b", "c", "d"]) n.registry.recordInterstitial({ profile: "anon", kind: "rate_limit", url: `https://www.${site}.example/`, reason: "429", during: "session" });
  await vi.advanceTimersByTimeAsync(10);
};

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  beats = new Map();
  nodes = [];
  gone = 0;
});
afterEach(() => vi.useRealTimers());

describe("the press", () => {
  const press = (asked: number, by: string, minutes = 60): QuietPress => ({ until: iso(asked + minutes * MIN), askedAt: iso(asked), by });

  it("the newest wins, not the longest; at the same moment the node later in the alphabet", () => {
    expect(newerPress(press(T0 + 1, "mini", 15), press(T0, "mini", 600))).toBe(true);
    expect(newerPress(press(T0, "mini", 600), press(T0 + 1, "mini", 15))).toBe(false);
    expect(newerPress(press(T0, "mini"), press(T0, "linuxbox"))).toBe(true);
    expect(newerPress(press(T0, "linuxbox"), press(T0, "mini"))).toBe(false);
    expect(newerPress(press(T0, "mini"), press(T0, "mini"))).toBe(false);
  });

  it("a press here beats the newest known even when that clock was ahead, and an end is an end at once", () => {
    const known = press(T0 + 4 * MIN, "mini");
    const end = pressNow(known, null, T0, "linuxbox");
    expect(newerPress(end, known)).toBe(true);
    expect(end.until).toBe(end.askedAt);
    const one = pressNow(known, 1, T0, "linuxbox");
    expect(Date.parse(one.until) - Date.parse(one.askedAt)).toBe(MIN);
    // Though the end lies four minutes ahead by the clock here, it isn't quiet.
    const store = new Store(":memory:");
    store.setQuietUntil(end.until, new Date(end.askedAt), end.by);
    expect(store.quietUntil()).toBeNull();
    expect(store.quietPress()).toEqual(end);
  });

  it("takes nothing that isn't a press: no name, no time, an end before its beginning, more than twelve hours", () => {
    expect(pressOf(undefined, T0)).toBeNull();
    expect(pressOf({ ...press(T0, "mini"), by: "The Mini!" }, T0)).toBeNull();
    expect(pressOf({ ...press(T0, "mini"), until: "soon" }, T0)).toBeNull();
    expect(pressOf(press(T0, "mini", -1), T0)).toBeNull();
    expect(pressOf(press(T0, "mini", 721), T0)).toBeNull();
    expect(pressOf(press(T0, "mini", 720), T0)).toEqual(press(T0, "mini", 720));
    expect(pressOf(press(T0 + 5 * MIN + 1, "mini"), T0)).toMatchObject({ ahead: 5 * MIN + 1 });
    expect(quietField(null, "mini")).toEqual({});
    expect(quietField({ ...press(T0, "mini"), by: null }, "linuxbox")).toMatchObject({ quiet: { by: "linuxbox" } });
  });
});

describe("a press on one node", () => {
  it("counts on every node within 75 s, and so does its end; each says where it was pressed", async () => {
    const [mini, linuxbox, macbook] = [node("mini"), node("linuxbox"), node("macbook")];
    await pass(2 * MIN);
    const until = mini.registry.setQuiet(60)!;
    expect(mini.registry.status()).toMatchObject({ quiet_until: until, quiet_by: null, quiet_elsewhere: [{ node: "linuxbox", state: "unknown" }, { node: "macbook", state: "unknown" }] });
    await pass(75_000);
    for (const other of [linuxbox, macbook]) {
      expect(other.registry.status()).toMatchObject({ quiet_until: until, quiet_by: "mini" });
      expect(other.events("quiet.started")).toEqual([`quiet until ${until}, pressed on mini`]);
    }
    await pass(MIN);
    expect(mini.registry.status().quiet_elsewhere).toEqual([]);
    linuxbox.registry.setQuiet(null);
    await pass(75_000);
    expect(nodes.map((n) => n.registry.quietUntil)).toEqual([null, null, null]);
    expect(mini.events("quiet.ended")).toEqual(["quiet ended, pressed on linuxbox"]);
    expect(macbook.events("quiet.ended")).toEqual(["quiet ended, pressed on linuxbox"]);
    // Nothing more is said of it.
    await pass(10 * MIN);
    expect(mini.events("quiet.started")).toHaveLength(1);
    expect(macbook.events("quiet.started")).toHaveLength(1);
  });

  it("the shorter one pressed later wins everywhere", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    mini.registry.setQuiet(600);
    await pass(75_000);
    const until = linuxbox.registry.setQuiet(15)!;
    await pass(75_000);
    expect(mini.registry.quietUntil).toBe(until);
    expect(mini.registry.status().quiet_by).toBe("linuxbox");
  });

  it("gets through a third node when the one it was made on is off by then", async () => {
    const [mini, linuxbox, macbook] = [node("mini"), node("linuxbox"), node("macbook")];
    macbook.line = "down";
    const until = mini.registry.setQuiet(120)!;
    await pass(75_000);
    beats.delete("mini");
    nodes.splice(nodes.indexOf(mini), 1);
    macbook.line = "up";
    await pass(75_000);
    expect([linuxbox.registry.quietUntil, macbook.registry.quietUntil]).toEqual([until, until]);
    expect(macbook.registry.status().quiet_by).toBe("mini");
  });

  it("made without a line counts there at once, and elsewhere when its heartbeat gets through, if it still runs", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    await pass(MIN);
    linuxbox.line = "down";
    const until = linuxbox.registry.setQuiet(30)!;
    expect(linuxbox.registry.quietUntil).toBe(until);
    await pass(5 * MIN);
    expect(mini.registry.quietUntil).toBeNull();
    linuxbox.line = "up";
    await pass(2 * MIN);
    expect(mini.registry.quietUntil).toBe(until);
  });

  it("a node that hasn't shown the press is read at every look, and one that has only when its reading is due", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox", { old: true })];
    await pass(MIN);
    mini.registry.setQuiet(60);
    let before = mini.reads;
    await pass(2 * QUIET_LOOK_MS);
    expect(mini.reads - before).toBe(2);
    linuxbox.old = false;
    linuxbox.store.setQuietUntil(mini.store.quietPress()!.until, new Date(mini.store.quietPress()!.askedAt), "mini");
    await pass(MIN);
    expect(mini.registry.status().quiet_elsewhere).toEqual([]);
    before = mini.reads;
    await pass(6 * QUIET_LOOK_MS);
    expect(mini.reads - before).toBe(2);
  });

  it("an older build neither says nor hears it; the others show that it doesn't know", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox", { old: true })];
    mini.registry.setQuiet(60);
    await pass(3 * MIN);
    expect(linuxbox.registry.quietUntil).toBeNull();
    expect(mini.registry.status().quiet_elsewhere).toEqual([{ node: "linuxbox", state: "unknown" }]);
    await pass(5 * MIN, [linuxbox]);
    expect(mini.registry.status().quiet_elsewhere).toEqual([{ node: "linuxbox", state: "silent" }]);
  });
});

describe("a node that was away", () => {
  it("back after hours sees that quiet was ended, though it had an older press that still ran", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    mini.registry.setQuiet(600);
    await pass(75_000);
    await pass(HOUR, [linuxbox]);
    mini.registry.setQuiet(null);
    await pass(2 * HOUR, [linuxbox]);
    expect(linuxbox.registry.quietUntil).not.toBeNull();
    await linuxbox.registry.quietAfterAway();
    expect(linuxbox.registry.quietUntil).toBeNull();
    // And its own older press can't start quiet on the mini again.
    await pass(5 * MIN);
    expect(mini.registry.quietUntil).toBeNull();
  });

  it("says nothing of a quiet that began and was over while it was away", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    mini.registry.setQuiet(15);
    await pass(30 * MIN, [linuxbox]);
    await linuxbox.registry.quietAfterAway();
    expect(linuxbox.store.quietPress()).toEqual(mini.store.quietPress());
    expect([...linuxbox.events("quiet.started"), ...linuxbox.events("quiet.ended")]).toEqual([]);
  });

  it("keeps the press over a restart, and an end too", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ob-qm1-")), "store.sqlite");
    const before = node("mini", { path });
    before.registry.setQuiet(60);
    before.registry.setQuiet(null);
    const press = before.store.quietPress();
    before.store.close();
    expect(node("mini", { path }).store.quietPress()).toEqual(press);
    expect(press!.until).toBe(press!.askedAt);
  });

  it("reads the others before its first visit that is due: it waits, where its own store knew of no quiet", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    await pass(MIN);
    await pass(HOUR, [linuxbox]);
    const until = mini.registry.setQuiet(60)!;
    linuxbox.store.setKeepalive({ profile: "nytimes", mode: "interval", last_at: null, last_result: null, next_at: iso(Date.now() - 1000), expires_at: null });
    const logger = pino({ level: "silent" });
    expect(await new KeepaliveScheduler({ registry: linuxbox.registry, logger }).tick()).toEqual([]);
    expect(linuxbox.store.keepalive("nytimes").next_at).toBe(until);
    expect(linuxbox.events("keepalive.deferred")).toHaveLength(1);
  });

  it("waits 15 s at most for that reading", async () => {
    const [, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.line = "hangs";
    let done = false;
    void linuxbox.registry.quietAfterAway().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(14_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
  });
});

describe("a clock that is off", () => {
  it("more than five minutes ahead: not taken, said once, and taken when it is no longer ahead", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.off = 10 * MIN;
    linuxbox.quiet.look();
    linuxbox.store.setQuietUntil(iso(Date.now() + 70 * MIN), new Date(Date.now() + 10 * MIN), "linuxbox");
    linuxbox.beat();
    await pass(3 * MIN);
    expect(mini.registry.quietUntil).toBeNull();
    expect(mini.events("quiet.clock_off")).toHaveLength(1);
    expect(mini.events("quiet.clock_off")[0]).toContain("pressed on linuxbox");
    await pass(4 * MIN);
    expect(mini.registry.quietUntil).not.toBeNull();
    expect(mini.events("quiet.clock_off")).toHaveLength(1);
  });

  it("four minutes ahead: taken, and the owner's end on the other node still ends it at once, everywhere", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.store.setQuietUntil(iso(Date.now() + 64 * MIN), new Date(Date.now() + 4 * MIN), "linuxbox");
    linuxbox.beat();
    await mini.quiet.look();
    expect(mini.registry.quietUntil).not.toBeNull();
    mini.registry.setQuiet(null);
    expect(mini.registry.quietUntil).toBeNull();
    await linuxbox.quiet.look();
    expect(linuxbox.registry.quietUntil).toBeNull();
  });
});

describe("before the phone rings", () => {
  it("a press made on another node seconds ago is heard, where the last reading is over a minute old", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    await pass(MIN);
    await pass(70_000, [linuxbox]);
    mini.registry.setQuiet(60);
    const id = await wall(linuxbox);
    expect(linuxbox.sent).toEqual([]);
    expect(linuxbox.store.deferredNotifications()).toMatchObject([{ challenge_id: id, unsent: false }]);
    // Its end: the one notice owed goes, from the node that met it.
    mini.registry.setQuiet(null);
    await pass(75_000);
    expect(await linuxbox.registry.flushDeferredNotifications()).toEqual([id]);
    expect(linuxbox.sent).toHaveLength(1);
    expect(mini.sent).toEqual([]);
  });

  it("nothing is read where the last reading is fresh", async () => {
    const [, linuxbox] = [node("mini"), node("linuxbox")];
    await pass(MIN);
    const before = linuxbox.reads;
    await wall(linuxbox);
    expect(linuxbox.reads).toBe(before);
    expect(linuxbox.sent).toHaveLength(1);
  });

  it("rings when the others can't be asked: after 5 s at most", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.line = "hangs";
    mini.registry.setQuiet(60);
    await wall(linuxbox);
    expect(linuxbox.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(linuxbox.sent).toHaveLength(1);
  });

  it("two walls met while the others are asked still ring once", async () => {
    const [, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.line = "hangs";
    const first = wall(linuxbox, "one");
    const second = wall(linuxbox, "two");
    await vi.advanceTimersByTimeAsync(6_000);
    await Promise.all([first, second]);
    expect(linuxbox.sent).toHaveLength(1);
  });

  it("the notices put off wait for the reading too", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    linuxbox.registry.setQuiet(15);
    await wall(linuxbox);
    await pass(16 * MIN, [linuxbox]);
    mini.registry.setQuiet(60);
    expect(await linuxbox.registry.flushDeferredNotifications()).toEqual([]);
    expect(linuxbox.sent).toEqual([]);
    expect(linuxbox.store.deferredNotifications()).toHaveLength(1);
  });

  it("the day's notice of what stopped working asks as well", async () => {
    const [mini, linuxbox] = [node("mini"), node("linuxbox")];
    mini.registry.setQuiet(60);
    expect(linuxbox.registry.quietUntil).toBeNull();
    expect(await linuxbox.registry.quietBeforeNotice()).toBe(true);
  });
});

describe("\"is resting\" is put off like the others", () => {
  it("goes when quiet ends, if the profile still rests, with the minutes that are left", async () => {
    const mini = node("mini");
    mini.registry.setQuiet(15);
    await trip(mini);
    expect(mini.registry.breaker("anon").status().state).toBe("open");
    expect(mini.sent).toEqual([]);
    expect(await mini.registry.flushDeferredNotifications()).toEqual([]);
    await vi.advanceTimersByTimeAsync(16 * MIN);
    const left = Math.ceil((Date.parse(mini.registry.breaker("anon").status().until!) - Date.now()) / MIN);
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toMatchObject([{ title: "onebrowser: anon is resting" }]);
    expect(mini.sent[0]!.body).toContain(`Not asking again for ${left} minutes.`);
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toHaveLength(1);
  });

  it("is dropped when the rest is over by then", async () => {
    const mini = node("mini");
    mini.registry.setQuiet(15);
    await trip(mini);
    mini.registry.closeBreaker("anon");
    await vi.advanceTimersByTimeAsync(16 * MIN);
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toEqual([]);
    expect(mini.store.quietResting()).toEqual([]);
  });

  it("a wall's notice of the same quiet stands for it: one buzz", async () => {
    const mini = node("mini");
    mini.registry.setQuiet(15);
    const id = await wall(mini);
    await trip(mini);
    await vi.advanceTimersByTimeAsync(16 * MIN);
    expect(await mini.registry.flushDeferredNotifications()).toEqual([id]);
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toHaveLength(1);
    expect(mini.store.quietResting()).toEqual([]);
  });

  it("where the wall's notice couldn't be sent it waits for that one, and isn't tried by itself", async () => {
    const mini = node("mini");
    let tried = 0;
    mini.registry.setNotifier({ name: "ntfy", async send() { tried += 1; throw new Error("no line"); } });
    mini.registry.setQuiet(15);
    await wall(mini);
    await trip(mini);
    await vi.advanceTimersByTimeAsync(16 * MIN);
    await mini.registry.flushDeferredNotifications();
    // Asked again before the wall's notice is due once more: neither goes.
    await mini.registry.flushDeferredNotifications();
    expect(tried).toBe(1);
    expect(mini.store.quietResting()).toMatchObject([{ profile: "anon", tries: 0 }]);
  });

  it("a send that fails is tried again, spaced as the walls' are", async () => {
    const mini = node("mini");
    let fails = true;
    mini.registry.setNotifier({ name: "ntfy", async send(n) { if (fails) throw new Error("no line"); mini.sent.push(n); } });
    mini.registry.setQuiet(1);
    await trip(mini);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await mini.registry.flushDeferredNotifications();
    expect(mini.store.quietResting()).toMatchObject([{ profile: "anon", tries: 1 }]);
    fails = false;
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await mini.registry.flushDeferredNotifications();
    expect(mini.sent).toHaveLength(1);
  });

  it("outside quiet it goes at once, as before", async () => {
    const mini = node("mini");
    await trip(mini);
    expect(mini.sent.filter((n) => n.title.includes("resting"))).toHaveLength(1);
  });
});
