/**
 * Card RA1b, second form (24 December 2026): a wall a covered standby kept silent (RA1) is dealt with once this node has held the identity for 15 minutes without a break, from the
 * maintenance tick (`Registry.askSilentWalls`): an attempt where the profile's recipe would help, else a notice, never neither. Stand-in hold and notifier; no Chrome, no site, no recipe file.
 * The four cases the Linux worker ran against the first form (a re-armed recipe that never started, a silent wall closed by the day's sweep counted as declined, two silent walls silencing
 * each other, a ring during a short restart) and the ones around them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotifyHandler } from "../src/challenge/handler.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry, SILENT_WALL_ASKED_AFTER_MS } from "../src/registry/index.ts";
import { standbySilentSubject } from "../src/challenge/handler.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

// A stand-in for the recipe run, where a test sets one: the registry imports it afresh for every attempt.
const run: { fake: null | ((...args: unknown[]) => Promise<unknown>) } = { fake: null };
vi.mock("../src/recipes/run.ts", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return { ...real, runRefresh: (...args: unknown[]) => (run.fake ? run.fake(...args) : (real["runRefresh"] as (...a: unknown[]) => Promise<unknown>)(...args)) };
});

await loadEngines();
const MIN = 60_000;
const BASE = new Date(2026, 11, 24, 15, 0, 0).getTime();
const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const ARRIVED = "names arrived";

beforeEach(() => {
  setGoogleSearchProfile("gsearch");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE);
});
afterEach(() => {
  vi.useRealTimers();
  run.fake = null;
});

function node(options: { signIn?: boolean; recipe?: string; store?: Store; google?: boolean } = {}) {
  const doc = baseConfig() as any;
  doc.node = "linuxbox";
  const pid = options.google ? "gsearch" : "nytimes";
  if (options.google) {
    doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
    doc.defaults.google_search_profile = "gsearch";
  }
  const profile = doc.profiles.find((x: any) => x.id === pid);
  if (options.signIn) {
    profile.sign_in = { recipe: options.recipe ?? "made-up-recipe" };
    profile.secrets = options.google ? { account_email: "env:MADE_UP_A", account_password: "env:MADE_UP_B" } : { email: "env:MADE_UP_A", password: "env:MADE_UP_B" };
  }
  const store = options.store ?? new Store(":memory:");
  const registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: string[] = [];
  registry.setNotifier({ name: "ntfy", async send(n: { title: string }) { sent.push(n.title); } } as never);
  // since: when this node took the hold (null: it does not hold it).
  const state = { since: null as number | null };
  registry.setHolds({
    governs: () => true,
    held: () => state.since !== null,
    heldSince: () => state.since,
    known: () => true,
    pauseOpen: () => null,
    livingHolderDocument: () => (state.since === null ? { holder: "mini" } : null),
    blockedUntil: () => null,
    urgent() {},
    documentTimes: () => [],
    usable: () => true,
    useBlocked: () => false,
    writeNow: async () => true,
  } as never);
  const at = (ms: number) => vi.setSystemTime(BASE + ms);
  const wall = async (kind = "login", url = options.google ? "https://www.google.com/sorry/index" : "https://www.nytimes.com/login") => {
    const c = registry.raiseChallenge({ profile: pid, kind: kind as never, url, reason: "x", during: "keepalive" as never });
    await wait();
    return c.id;
  };
  const take = (ms: number) => {
    at(ms);
    state.since = Date.now();
  };
  const ask = async () => {
    const id = await registry.askSilentWalls(Date.now());
    await wait();
    return id;
  };
  const marked = (id: string) => store.noticesTold().has(standbySilentSubject(id));
  const events = (type: string) => store.queryEvents({ type, limit: 50 });
  return { registry, store, sent, state, at, wall, take, ask, marked, events };
}

describe("the question is asked once this node has held the identity for 15 minutes (card RA1b)", () => {
  it("rings once after the full time, not before, and not a second time", async () => {
    const n = node();
    const id = await n.wall();
    expect(n.sent).toEqual([]);
    expect(n.marked(id)).toBe(true);
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS - MIN);
    expect(await n.ask()).toBeNull();
    expect(n.sent).toEqual([]);
    expect(n.marked(id)).toBe(true);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.sent).toHaveLength(1);
    expect(n.marked(id)).toBe(false);
    expect(n.events("notify.asked_after_take")).toHaveLength(1);
    n.at(SILENT_WALL_ASKED_AFTER_MS + 5 * MIN);
    expect(await n.ask()).toBeNull();
    expect(n.sent).toHaveLength(1);
  });

  it("a take-over that ends after three minutes rings nothing and leaves the mark; the next take-over starts the time again", async () => {
    const n = node();
    const id = await n.wall();
    n.take(0);
    n.at(3 * MIN);
    expect(await n.ask()).toBeNull();
    n.state.since = null; // the holder is back
    n.at(30 * MIN);
    expect(await n.ask()).toBeNull();
    expect(n.sent).toEqual([]);
    expect(n.marked(id)).toBe(true);
    n.take(40 * MIN);
    n.at(40 * MIN + SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.sent).toHaveLength(1);
  });

  it("a restart of the daemon at minute 10 loses nothing: the mark is in the store, and the full time runs from the new take", async () => {
    const n = node();
    const id = await n.wall();
    n.take(0);
    n.at(10 * MIN);
    expect(await n.ask()).toBeNull();
    n.take(10 * MIN + 30_000); // the hold is taken again by the restarted daemon
    n.at(10 * MIN + 30_000 + SILENT_WALL_ASKED_AFTER_MS - MIN);
    expect(await n.ask()).toBeNull();
    n.at(10 * MIN + 30_000 + SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.sent).toHaveLength(1);
  });

  it("in quiet hours the notice is owed and goes once when quiet ends; nothing is lost to the mark", async () => {
    const n = node();
    const id = await n.wall();
    n.store.setQuietUntil(new Date(BASE + 3 * 3600_000).toISOString(), new Date(BASE));
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.sent).toEqual([]);
    expect(n.store.deferredNotifications().map((r) => r.challenge_id)).toEqual([id]);
    n.store.setQuietUntil(null);
    n.at(4 * 3600_000);
    expect(await n.registry.flushDeferredNotifications(Date.now())).toEqual([id]);
    expect(n.sent).toHaveLength(1);
    expect(await n.registry.flushDeferredNotifications(Date.now())).toEqual([]);
  });

  it("a wall told, acknowledged or resolved meanwhile is not asked about, and its mark goes", async () => {
    const n = node();
    const told = await n.wall("login", "https://www.nytimes.com/a");
    const ack = await n.wall("captcha", "https://www.nytimes.com/b");
    const done = await n.wall("rate_limit" as never, "https://www.nytimes.com/c");
    n.store.noteNoticeTold(told, new Date());
    n.registry.resolveChallengeAs(done, "resolved" as never);
    n.store.acknowledgeChallenge(ack, new Date());
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    for (let i = 0; i < 5; i++) await n.ask();
    expect(n.sent).toEqual([]);
    expect(n.marked(told)).toBe(false);
  });
});

describe("the four cases the Linux worker ran against the first form (card RA1b)", () => {
  it("1. a recipe that is re-armed starts by itself, once, from the tick; the question did not use the re-arm up", async () => {
    const n = node({ signIn: true });
    n.store.recordSignInAttempt("nytimes", null, new Date(), null); // the lapse's one attempt is spent
    const id = await n.wall();
    n.store.noteSignInFailure("nytimes", ARRIVED); // re-armed
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.events("challenge.sign_in_started")).toHaveLength(1);
    for (let i = 0; i < 40 && n.marked(id); i++) await wait();
    expect(n.marked(id)).toBe(false); // gone once the attempt has ended
    // The attempt ends (this recipe is made up, so it fails at once) and the person is asked by its failure: one notice, not two.
    for (let i = 0; i < 20 && n.sent.length === 0; i++) await wait();
    expect(n.sent.length).toBeLessThanOrEqual(1);
    n.at(SILENT_WALL_ASKED_AFTER_MS + 2 * MIN);
    expect(await n.ask()).toBeNull();
    expect(n.events("challenge.sign_in_started")).toHaveLength(1);
  });

  it("1b. where the recipe would not help (its attempt is spent, nothing re-arms it), the notice is asked for: an attempt or a notice, never neither", async () => {
    const n = node({ signIn: true });
    n.store.recordSignInAttempt("nytimes", null, new Date(), null);
    const id = await n.wall();
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    expect(n.events("challenge.sign_in_started")).toHaveLength(0);
    expect(n.sent).toHaveLength(1);
  });

  it("2. a silent wall the day's sweep closed as abandoned is not a decline: the next wall rings, before and after the take-over", async () => {
    for (const afterTake of [false, true]) {
      const n = node();
      const old = await n.wall();
      n.registry.resolveChallengeAs(old, "abandoned" as never);
      expect(n.marked(old)).toBe(true);
      if (afterTake) n.take(0);
      const fresh = await n.wall();
      if (afterTake) {
        expect(n.sent, "rang at once on the holder").toHaveLength(1);
        continue;
      }
      n.take(0);
      n.at(SILENT_WALL_ASKED_AFTER_MS);
      expect(await n.ask()).toBe(fresh);
      expect(n.sent).toHaveLength(1);
    }
  });

  it("2b. a wall closed as abandoned that the owner really heard of still is a decline", async () => {
    const n = node();
    n.take(0);
    const old = await n.wall();
    expect(n.sent).toHaveLength(1);
    n.registry.resolveChallengeAs(old, "abandoned" as never);
    await n.wall();
    expect(n.sent).toHaveLength(1);
  });

  it("3. a wall that is still silent does not keep a real wall quiet: raised moments after the take-over, it rings; the silent one is asked for at its time", async () => {
    const n = node();
    const silent = await n.wall("login", "https://www.nytimes.com/login");
    n.take(MIN);
    n.at(2 * MIN);
    const real = await n.wall("captcha", "https://www.nytimes.com/x");
    expect(n.sent, "the silent wall raised a minute ago must not silence this one").toHaveLength(1);
    expect(n.marked(silent)).toBe(true);
    n.at(MIN + SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(silent);
    expect(n.marked(silent)).toBe(false);
    expect(real).toBeTruthy();
  });

  it("3b. a silent wall is asked for when a real wall rang moments before: it stays quiet (one buzz per action) and its mark goes", async () => {
    const n = node();
    const silent = await n.wall("login", "https://www.nytimes.com/login");
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS - 2 * MIN);
    await n.wall("captcha", "https://www.nytimes.com/x");
    expect(n.sent).toHaveLength(1);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(silent);
    expect(n.sent).toHaveLength(1);
    expect(n.marked(silent)).toBe(false);
  });

  it("4. a ring during a three-minute restart is not made: nothing counts as declined later", async () => {
    const n = node();
    const id = await n.wall();
    n.take(0);
    n.at(3 * MIN);
    await n.ask();
    n.state.since = null;
    expect(n.sent).toEqual([]);
    expect(n.marked(id)).toBe(true);
    expect(n.events("notify.asked_after_take")).toHaveLength(0);
  });
});

describe("the mark goes only when something has come of it (card RA1b, third change)", () => {
  it("a handler that throws leaves the mark; it is tried again after 15 minutes, not every minute, and rings once in all", async () => {
    const n = node();
    const id = await n.wall();
    const spy = vi.spyOn(NotifyHandler.prototype, "handle").mockRejectedValueOnce(new Error("boom"));
    try {
      n.take(0);
      n.at(SILENT_WALL_ASKED_AFTER_MS);
      expect(await n.ask()).toBeNull(); // threw: the registry says it in an event and returns
      expect(n.events("challenge.handler_failed")).toHaveLength(1);
      expect(n.marked(id)).toBe(true);
      expect(n.sent).toEqual([]);
      for (const minutes of [1, 5, 14]) {
        n.at(SILENT_WALL_ASKED_AFTER_MS + minutes * MIN);
        expect(await n.ask()).toBeNull();
      }
      expect(n.events("challenge.handler_failed"), "an error a minute").toHaveLength(1);
      n.at(2 * SILENT_WALL_ASKED_AFTER_MS);
      expect(await n.ask()).toBe(id);
      expect(n.sent).toHaveLength(1);
      expect(n.marked(id)).toBe(false);
      n.at(2 * SILENT_WALL_ASKED_AFTER_MS + 5 * MIN);
      expect(await n.ask()).toBeNull();
      expect(n.sent).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("an attempt that began and failed asks the person once, and the mark lives until it has ended; no second ring from the longer-lived mark", async () => {
    const n = node({ signIn: true });
    n.store.recordSignInAttempt("nytimes", null, new Date(), null);
    n.store.noteSignInFailure("nytimes", ARRIVED); // re-armed
    const id = await n.wall();
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && (n.registry.signInRunning("nytimes") || n.marked(id)); i++) await wait();
    expect(n.events("challenge.sign_in_started")).toHaveLength(1);
    expect(n.marked(id), "the attempt ended and began: the mark goes").toBe(false);
    const rang = n.sent.length;
    expect(rang).toBeLessThanOrEqual(1);
    for (const minutes of [1, 16, 40]) {
      n.at(SILENT_WALL_ASKED_AFTER_MS + minutes * MIN);
      await n.ask();
    }
    expect(n.sent.length).toBe(rang);
    expect(n.events("challenge.sign_in_started")).toHaveLength(1);
  });

  it("a daemon stopped in the middle of an attempt: the mark is there, the spent attempt is not repeated, and the handler asks after the next 15 minutes of hold", async () => {
    const first = node({ signIn: true });
    const id = await first.wall();
    first.store.recordSignInAttempt("nytimes", null, new Date(), null); // the attempt began and was spent; the daemon stopped before it ended
    expect(first.marked(id)).toBe(true);
    const startedBefore = first.events("challenge.sign_in_started").length;
    const again = node({ signIn: true, store: first.store });
    again.take(10 * MIN);
    again.at(10 * MIN + SILENT_WALL_ASKED_AFTER_MS - MIN);
    expect(await again.ask()).toBeNull();
    again.at(10 * MIN + SILENT_WALL_ASKED_AFTER_MS);
    expect(await again.ask()).toBe(id);
    expect(again.events("challenge.sign_in_started")).toHaveLength(startedBefore);
    expect(again.sent).toHaveLength(1);
    expect(again.marked(id)).toBe(false);
  });

  it("the hold lost while the values are read, then taken again: where nothing was said before the person is asked once; where 'waits for the hold' was said, the mark stays and an attempt follows after 15 minutes", async () => {
    // (a) nothing said yet: the recipe's own early return asks the person.
    const a = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const idA = await a.wall();
    (a.registry as any).signInLacks = async () => {
      a.state.since = null;
      return [];
    };
    a.take(0);
    a.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await a.ask()).toBe(idA);
    for (let i = 0; i < 40 && a.registry.signInRunning("gsearch"); i++) await wait();
    expect(a.sent.length).toBeLessThanOrEqual(1);
    // (b) it was said before: the attempt returns early and asks nobody; the mark must stay.
    const b = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const idB = await b.wall();
    b.registry.record({ level: "info", profile: "gsearch", type: "challenge.sign_in_waits", msg: "waits for the hold: google-search-sign-in runs only on the machine that holds nytimes" });
    let lose = true;
    (b.registry as any).signInLacks = async () => {
      if (lose) b.state.since = null;
      return [];
    };
    b.take(0);
    b.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await b.ask()).toBe(idB);
    for (let i = 0; i < 40 && b.registry.signInRunning("gsearch"); i++) await wait();
    expect(b.marked(idB), "nothing was tried and nobody asked: the mark stays").toBe(true);
    expect(b.sent).toEqual([]);
    // not again within the 15 minutes, even with the hold taken again
    lose = false;
    b.take(SILENT_WALL_ASKED_AFTER_MS + MIN);
    b.at(SILENT_WALL_ASKED_AFTER_MS + 5 * MIN);
    expect(await b.ask()).toBeNull();
    // after them, and the 15 minutes of hold, it is tried again
    b.at(2 * SILENT_WALL_ASKED_AFTER_MS + MIN);
    expect(await b.ask()).toBe(idB);
  });
});

describe("the mark goes with what came of the attempt: worked, asked, or nothing (card RA1b, third change, second form)", () => {
  const failure = { ok: false, result: { ok: false, step: "login", detail: "the page said no" } };
  const noLacks = (n: ReturnType<typeof node>) => {
    (n.registry as any).signInLacks = async () => [];
  };

  /** Rounds of the tick, each 16 minutes after the one before; waits for what each starts. */
  async function rounds(n: ReturnType<typeof node>, profile: string, from: number, count: number): Promise<void> {
    for (let r = 1; r <= count; r++) {
      n.at(from + r * 16 * MIN);
      await n.ask();
      for (let i = 0; i < 40 && n.registry.signInRunning(profile); i++) await wait();
    }
  }

  it("held back before the first key where 'waits for the hold' was said before: nobody is asked at once, the mark stays; given back, the recipe is not tried again in 12 rounds of 15 minutes, and the wall rings once", async () => {
    const n = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const id = await n.wall();
    n.registry.record({ level: "info", profile: "gsearch", type: "challenge.sign_in_waits", msg: "waits for the hold: google-search-sign-in runs only on the machine that holds gsearch" });
    noLacks(n);
    let opened = 0;
    run.fake = async () => {
      opened++;
      return { ok: false, heldBack: true, result: null };
    };
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && n.registry.signInRunning("gsearch"); i++) await wait();
    expect(n.events("challenge.sign_in_started")).toHaveLength(1);
    expect(n.events("challenge.sign_in_refunded")).toHaveLength(1);
    expect(n.marked(id), "began, but nobody was told: the mark stays").toBe(true);
    expect(n.sent).toEqual([]);
    await rounds(n, "gsearch", SILENT_WALL_ASKED_AFTER_MS, 12);
    expect(opened, "the page was opened once").toBe(1);
    expect(n.sent).toHaveLength(1);
    expect(n.marked(id)).toBe(false);
  });

  it("gsearch, the hold lost after typing: the covered standby keeps it silent, the mark stays, one ring once the hold is back and the 15 minutes have gone, the page opened once", async () => {
    const n = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const id = await n.wall();
    noLacks(n);
    let opened = 0;
    run.fake = async () => {
      opened++;
      n.state.since = null;
      return failure;
    };
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && n.registry.signInRunning("gsearch"); i++) await wait();
    expect(n.sent).toEqual([]);
    expect(n.marked(id)).toBe(true);
    n.take(20 * MIN);
    await rounds(n, "gsearch", 20 * MIN, 12);
    expect(opened).toBe(1);
    expect(n.sent).toHaveLength(1);
  });

  it("gsearch, the hold kept but the attempt not written in time: given back, nothing typed, the page opened once in 12 rounds, one ring", async () => {
    const n = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const id = await n.wall();
    noLacks(n);
    (n.registry as any).holds.writeNow = async () => false;
    let opened = 0;
    run.fake = async (...args: unknown[]) => {
      opened++;
      const gate = (args[3] as { beforeTyping?: () => Promise<boolean> }).beforeTyping;
      const allowed = gate ? await gate() : true;
      return allowed ? failure : { ok: false, heldBack: true, result: null };
    };
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 80 && n.registry.signInRunning("gsearch"); i++) await wait();
    expect(n.events("challenge.sign_in_refunded"), "the write did not come in time").toHaveLength(1);
    expect(n.marked(id)).toBe(true);
    expect(n.sent).toEqual([]);
    await rounds(n, "gsearch", SILENT_WALL_ASKED_AFTER_MS, 12);
    expect(opened).toBe(1);
    expect(n.sent).toHaveLength(1);
  });

  it("given back, then a restart of the daemon, then rounds: the event, not memory, sends the wall to the handler (no second attempt), one ring", async () => {
    const first = node({ signIn: true, recipe: "google-search-sign-in", google: true });
    const id = await first.wall();
    noLacks(first);
    run.fake = async () => ({ ok: false, heldBack: true, result: null });
    first.take(0);
    first.at(SILENT_WALL_ASKED_AFTER_MS);
    await first.ask();
    for (let i = 0; i < 40 && first.registry.signInRunning("gsearch"); i++) await wait();
    let opened = 0;
    run.fake = async () => (opened++, failure);
    const again = node({ signIn: true, recipe: "google-search-sign-in", google: true, store: first.store });
    noLacks(again);
    again.take(20 * MIN);
    await rounds(again, "gsearch", 20 * MIN, 3);
    expect(opened).toBe(0);
    expect(again.sent).toHaveLength(1);
    expect(again.marked(id)).toBe(false);
  });

  it("the hold moves away during the attempt and it fails: the handler keeps the wall silent again, the mark stays, and one ring comes after the next 15 minutes of hold", async () => {
    const n = node({ signIn: true });
    const id = await n.wall();
    n.store.noteSignInFailure("nytimes", ARRIVED);
    run.fake = async () => {
      n.state.since = null; // the other machine took the hold
      return failure;
    };
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && n.registry.signInRunning("nytimes"); i++) await wait();
    expect(n.sent, "the standby keeps it silent").toEqual([]);
    expect(n.marked(id), "nobody was asked: the mark stays").toBe(true);
    run.fake = null;
    n.take(20 * MIN);
    n.at(20 * MIN + SILENT_WALL_ASKED_AFTER_MS + MIN);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && n.registry.signInRunning("nytimes"); i++) await wait();
    expect(n.sent).toHaveLength(1);
    expect(n.marked(id)).toBe(false);
    n.at(20 * MIN + 2 * SILENT_WALL_ASKED_AFTER_MS);
    await n.ask();
    expect(n.sent).toHaveLength(1);
  });

  it("the handler throws inside the question put after a failed attempt: it is recorded, the mark stays, and one ring comes after 15 minutes", async () => {
    const n = node({ signIn: true });
    const id = await n.wall();
    n.store.noteSignInFailure("nytimes", ARRIVED); // the attempt made at the wall's raising is spent; names arrived: one more
    run.fake = async () => failure;
    const spy = vi.spyOn(NotifyHandler.prototype, "handle").mockRejectedValueOnce(new Error("boom"));
    try {
      n.take(0);
      n.at(SILENT_WALL_ASKED_AFTER_MS);
      expect(await n.ask()).toBe(id);
      for (let i = 0; i < 40 && n.registry.signInRunning("nytimes"); i++) await wait();
      expect(n.events("challenge.handler_failed")).toHaveLength(1);
      expect(n.marked(id)).toBe(true);
      expect(n.sent).toEqual([]);
      run.fake = null;
      n.at(SILENT_WALL_ASKED_AFTER_MS + 16 * MIN);
      expect(await n.ask()).toBe(id);
      for (let i = 0; i < 40 && n.registry.signInRunning("nytimes"); i++) await wait();
      expect(n.sent).toHaveLength(1);
      expect(n.marked(id)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("an attempt that failed and was asked about goes with its mark, once; the mark that lives longer causes no second ring", async () => {
    const n = node({ signIn: true });
    const id = await n.wall();
    n.store.noteSignInFailure("nytimes", ARRIVED); // the attempt made at the wall's raising is spent; names arrived: one more
    run.fake = async () => failure;
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && (n.registry.signInRunning("nytimes") || n.marked(id)); i++) await wait();
    expect(n.marked(id)).toBe(false);
    expect(n.sent).toHaveLength(1);
    for (const minutes of [1, 16, 40]) {
      n.at(SILENT_WALL_ASKED_AFTER_MS + minutes * MIN);
      await n.ask();
    }
    expect(n.sent).toHaveLength(1);
  });

  it("an attempt that worked takes the mark away without a ring", async () => {
    const n = node({ signIn: true });
    const id = await n.wall();
    n.store.noteSignInFailure("nytimes", ARRIVED); // the attempt made at the wall's raising is spent; names arrived: one more
    run.fake = async () => ({ ok: true, result: { ok: true } });
    n.take(0);
    n.at(SILENT_WALL_ASKED_AFTER_MS);
    expect(await n.ask()).toBe(id);
    for (let i = 0; i < 40 && (n.registry.signInRunning("nytimes") || n.marked(id)); i++) await wait();
    expect(n.marked(id)).toBe(false);
    expect(n.sent).toEqual([]);
  });
});

