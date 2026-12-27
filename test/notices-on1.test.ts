/**
 * Card ON1 (24 December 2026, contract multi-node §11.6e, docs/third-machine.md fault 8): a notice to the owner's phone that quiet hours held back, or whose send failed, is owed by the
 * machine that met the wall; a machine that takes the identity over owes it too, and only one of them sends it. Two machines with their own stores and holds over one fake hold store;
 * the notifier of each is a list (nothing is sent anywhere).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { setGoogleSearchProfile, loadEngines } from "../src/engines/index.ts";
import { decodeHold, HOLD_MS } from "../src/holds/document.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import type { Notification } from "../src/notify/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
pino({ level: "silent" });
const BASE = new Date(2026, 11, 24, 15, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const MIN = 60_000;
const WALL = "https://www.google.com/sorry/index";
const IDENTITIES = ["gsearch", "anon"];

function makeNode(name: string, fs: FakeFirestore, peers: string[]) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.defaults.google_search_profile = "gsearch";
  doc.holds = { enabled: true, identities: IDENTITIES, peers };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  const line = { error: null as Error | null };
  registry.setNotifier({
    name: "ntfy",
    async send(n) {
      if (line.error) throw line.error;
      sent.push(n);
    },
  });
  const state = new RegistryHoldState({ registry, busy: () => false });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => IDENTITIES,
    prefer: () => ({}),
    peers: () => peers,
    ready: () => true,
    record: () => undefined,
    log: () => undefined,
  });
  registry.setHolds(holds);
  const wall = async (profile: string, url: string, kind: "captcha" | "login" = "captcha") => {
    const { id } = registry.raiseChallenge({ profile, kind, url, reason: "a check", during: "session" });
    await flush();
    return id;
  };
  const events = (type: string) => registry.store.queryEvents({ type, limit: 100 });
  return { name, registry, holds, state, store: registry.store, sent, line, wall, events, flushNotices: () => registry.flushDeferredNotifications(Date.now()) };
}
type Node = ReturnType<typeof makeNode>;

let fs: FakeFirestore;
beforeAll(() => setGoogleSearchProfile("gsearch"));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.useRealTimers();
  setGoogleSearchProfile("gsearch");
});

const both = () => ({ mini: makeNode("mini", fs, ["linuxbox"]), linuxbox: makeNode("linuxbox", fs, ["mini"]) });
const quietOn = (n: Node, minutes = 60) => n.store.setQuietUntil(new Date(BASE + minutes * MIN).toISOString(), new Date(BASE));
const docOf = (identity: string) => decodeHold(fs.docs.get(`users/owner/bridge/v1/holds/${identity}`)!.data as never)!;
const rows = (n: Node, identity = "gsearch") => n.store.openChallenges(identity);
const owing = (n: Node) => n.store.deferredNotifications().map((r) => r.challenge_id);

/** The mini holds both identities and meets a wall on gsearch in quiet hours; it writes its document. */
async function miniMeetsInQuiet() {
  const { mini, linuxbox } = both();
  quietOn(mini);
  await mini.holds.tick();
  const id = await mini.wall("gsearch", `${WALL}?continue=x`);
  at(1000);
  await mini.holds.tick();
  expect(owing(mini)).toEqual([id]);
  expect(mini.sent).toEqual([]);
  return { mini, linuxbox, id };
}
/** The mini is off from here; linuxbox reads its document, and after the hold has run out takes the identities over. */
async function linuxboxTakesOver(linuxbox: Node, from = 1000) {
  let t = from + READ_EVERY_MS + 2000;
  at(t);
  await linuxbox.holds.tick();
  t = from + HOLD_MS + 20_000;
  at(t);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  return t;
}

describe("the document says what is owed and what was told", () => {
  it("a wall whose notice is held back is written with owedSince; one whose notice went at once, with neither", async () => {
    const { mini, id } = await miniMeetsInQuiet();
    const pause = Object.values(docOf("gsearch").pauses)[0]!;
    expect(pause).toMatchObject({ metOn: "mini", owedSince: BASE, detectedAt: Date.parse(rows(mini)[0]!.detected_at) });
    expect(pause.toldAt).toBeUndefined();
    expect(id).toBe(rows(mini)[0]!.id);
    const plain = both().mini;
    await plain.holds.tick();
    await plain.wall("gsearch", `${WALL}?continue=y`);
    at(2000);
    await plain.holds.tick();
    expect(plain.sent).toHaveLength(1);
    const clean = Object.values(docOf("gsearch").pauses).at(-1)!;
    expect(clean.owedSince).toBeUndefined();
    expect(clean.toldAt).toBeUndefined();
  });

  it("a build that does not know the fields reads the pause as before; times that are no times are passed over", () => {
    const old = decodeHold({ holder: "mini", holdUntil: new Date(BASE + 100_000).toISOString(), pauses: { "domain:google.com": { until: null, reason: "x", ladderStep: 0, kind: "captcha", metOn: "mini", detectedAt: 5 } }, breaker: { trippedAt: null, interstitials: [] } } as never)!;
    expect(old.pauses["domain:google.com"]).not.toHaveProperty("owedSince");
    const odd = decodeHold({ holder: "mini", holdUntil: new Date(BASE + 100_000).toISOString(), pauses: { "domain:google.com": { until: null, reason: "x", ladderStep: 0, owedSince: "not a time", toldAt: [] } }, breaker: { trippedAt: null, interstitials: [], owedSince: 7, toldAt: "x" } } as never)!;
    expect(odd.pauses["domain:google.com"]).not.toHaveProperty("owedSince");
    expect(odd.pauses["domain:google.com"]).not.toHaveProperty("toldAt");
    expect(odd.breaker).toMatchObject({ owedSince: 7 });
    expect(odd.breaker).not.toHaveProperty("toldAt");
  });
});

describe("the mini meets a wall in quiet hours and goes off", () => {
  it("linuxbox takes the identity over, quiet ends: exactly one notice; the mini comes back: no second one", async () => {
    const { mini, linuxbox, id } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    // The copy came with the notice that is owed, and with the time it was first owed.
    expect(rows(linuxbox)).toMatchObject([{ copied_from: "mini" }]);
    expect(linuxbox.store.deferredNotifications()).toMatchObject([{ deferred_at: new Date(BASE).toISOString(), unsent: false }]);
    expect(linuxbox.events("notify.owed_taken")).toHaveLength(1);
    t += MIN;
    at(t);
    expect(await linuxbox.flushNotices()).toEqual([rows(linuxbox)[0]!.id]);
    expect(linuxbox.sent).toHaveLength(1);
    expect(linuxbox.sent[0]!.url).toContain(rows(linuxbox)[0]!.id);
    expect(linuxbox.store.deferredNotifications()).toEqual([]);
    // It said so in the document at once.
    expect(Object.values(docOf("gsearch").pauses)[0]).toMatchObject({ metOn: "mini", toldAt: BASE + t });
    expect(Object.values(docOf("gsearch").pauses)[0]!.owedSince).toBeUndefined();
    // The mini comes back after quiet is over: it reads the document and owes nothing; nothing goes from it.
    mini.store.setQuietUntil(null);
    t += 2 * MIN;
    at(t);
    await mini.holds.tick();
    expect(owing(mini)).toEqual([]);
    expect(mini.events("notify.told_elsewhere")).toHaveLength(1);
    expect(await mini.flushNotices()).toEqual([]);
    expect(mini.sent).toEqual([]);
    expect(rows(mini).map((r) => r.id)).toEqual([id]);
    // And not at later flushes of either.
    t += 3 * HOLD_MS;
    at(t);
    expect([await mini.flushNotices(), await linuxbox.flushNotices()]).toEqual([[], []]);
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([0, 1]);
  });

  it("the wall was cleared meanwhile (the owner's look on linuxbox): none from either", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    linuxbox.registry.resolveChallengeAs(rows(linuxbox)[0]!.id, "human", undefined, { record: "look" });
    t += MIN;
    at(t);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(linuxbox.sent).toEqual([]);
    expect(owing(linuxbox)).toEqual([]);
    // The mini reads the record of the clearing (and the document's owed time is gone), closes its own row, and owes nothing.
    mini.store.setQuietUntil(null);
    for (let i = 0; i < 3; i++) {
      t += READ_EVERY_MS + 1000;
      at(t);
      await linuxbox.holds.tick();
      await mini.holds.tick();
    }
    t += 10 * MIN;
    at(t);
    expect(await mini.flushNotices()).toEqual([]);
    expect(mini.sent).toEqual([]);
    expect(rows(mini)).toEqual([]);
  });

  it("the wall was acknowledged on linuxbox meanwhile: none", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    linuxbox.store.acknowledgeChallenge(rows(linuxbox)[0]!.id);
    t += MIN;
    at(t);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(linuxbox.sent).toEqual([]);
    void mini;
  });
});

const ANON_WALL = "https://www.verify.example/check";

/** Time `t`: each node that is awake looks at its hold (a holder renews it, a standby reads the document), in the order given. */
async function awake(t: number, ...nodes: Node[]) {
  at(t);
  for (const n of nodes) await n.holds.tick();
}

/** The mini hands its holds over to linuxbox by its own release; both are awake and read each other's document. Returns the clock. */
async function handOver(mini: Node, linuxbox: Node, from = 1000) {
  let t = from + 500;
  at(t);
  await (mini.holds as any).release("gsearch", "test", 0, true);
  await (mini.holds as any).release("anon", "test", 0, true);
  t += 40_000;
  at(t);
  await linuxbox.holds.tick();
  t += HOLD_MS;
  at(t);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  t += READ_EVERY_MS + 1000;
  at(t);
  await mini.holds.tick();
  return t;
}

describe("both machines awake", () => {
  it("the hold moves while quiet is on; quiet ends on both: the holder sends, the other leaves it, and one notice is all there is", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await handOver(mini, linuxbox);
    expect(owing(mini)).toHaveLength(1);
    expect(owing(linuxbox)).toHaveLength(1);
    // Quiet ends on both together; the mini asks first.
    mini.store.setQuietUntil(null);
    t += 10 * MIN;
    for (let i = 1; i <= 5; i++) await awake(t + i * 100_000, linuxbox, mini);
    t += 506_000;
    at(t);
    expect(await mini.flushNotices()).toEqual([]);
    expect(owing(mini)).toHaveLength(1);
    expect(await linuxbox.flushNotices()).toHaveLength(1);
    expect(await mini.flushNotices()).toEqual([]);
    // The mini's read of the document says it was sent.
    t += READ_EVERY_MS + 1000;
    at(t);
    await mini.holds.tick();
    expect(owing(mini)).toEqual([]);
    expect(await mini.flushNotices()).toEqual([]);
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([0, 1]);
  });

  it("the holder is the one that sends even where the other machine met the wall and quiet ended there first", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await handOver(mini, linuxbox);
    mini.store.setQuietUntil(null);
    t += 10 * MIN;
    for (let i = 1; i <= 5; i++) await awake(t + i * 100_000, linuxbox, mini);
    t += 506_000;
    at(t);
    for (let i = 0; i < 3; i++) await mini.flushNotices();
    expect(mini.sent).toEqual([]);
  });
});

describe("a wall a machine without the hold met itself", () => {
  it("its own `login` wall, held back by quiet, is not in the holder's document: the standby reports it", async () => {
    const { mini, linuxbox } = both();
    await mini.holds.tick();
    quietOn(linuxbox);
    at(1000);
    // This machine has not read the holder's document yet, so it is not a covered standby (card RA1: a standby that has read a living holder's document, with the holder's session good, stays
    // silent and owes nothing): the wall is its own to tell, and it is owed through quiet.
    expect(linuxbox.holds.held("gsearch")).toBe(false);
    const id = await linuxbox.wall("gsearch", "https://accounts.google.com/signin", "login");
    expect(owing(linuxbox)).toEqual([id]);
    await linuxbox.holds.tick();
    at(2000);
    await mini.holds.tick();
    expect(Object.keys(docOf("gsearch").pauses)).toEqual([]);
    linuxbox.store.setQuietUntil(null);
    at(10 * MIN);
    expect(await linuxbox.flushNotices()).toEqual([id]);
    expect([linuxbox.sent.length, mini.sent.length]).toEqual([1, 0]);
  });

  it("an older build holds: its document names the wall with neither field, so the machine that met it sends, as before this card", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    const detectedAt = Date.parse(rows(mini)[0]!.detected_at);
    const path = "users/owner/bridge/v1/holds/gsearch";
    const was = fs.docs.get(path)!;
    // The hold moved to a build that does not know the fields: its document lists the wall and nothing of what is owed.
    fs.docs.set(path, {
      ...was,
      data: { holder: "linuxbox", holdUntil: new Date(BASE + 20 * MIN).toISOString(), updatedAt: new Date(BASE + 2000).toISOString(), counts: {}, breaker: { trippedAt: null, interstitials: [] }, pauses: { "domain:google.com": { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt, metOn: "mini" } } },
    } as never);
    mini.store.setQuietUntil(null);
    await awake(HOLD_MS + 20_000, mini, mini);
    expect(mini.holds.held("gsearch")).toBe(false);
    expect(mini.holds.livingHolderDocument("gsearch")?.holder).toBe("linuxbox");
    at(HOLD_MS + 60_000);
    expect(await mini.flushNotices()).toHaveLength(1);
    expect(mini.sent).toHaveLength(1);
    void linuxbox;
  });

  it("the holder's document names the wall with owedSince only: the machine that met it leaves the notice, however often it looks; with toldAt: it owes nothing more", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    const detectedAt = Date.parse(rows(mini)[0]!.detected_at);
    const path = "users/owner/bridge/v1/holds/gsearch";
    const was = fs.docs.get(path)!;
    const pause = { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt, metOn: "mini" };
    const put = (extra: Record<string, unknown>) =>
      fs.docs.set(path, { ...was, data: { holder: "linuxbox", holdUntil: new Date(BASE + 20 * MIN).toISOString(), updatedAt: new Date(BASE + 2000).toISOString(), counts: {}, breaker: { trippedAt: null, interstitials: [] }, pauses: { "domain:google.com": { ...pause, ...extra } } } } as never);
    mini.store.setQuietUntil(null);
    put({ owedSince: BASE });
    await awake(HOLD_MS + 20_000, mini, mini);
    for (let i = 1; i <= 3; i++) {
      at(HOLD_MS + 30_000 + i * 5_000);
      expect(await mini.flushNotices()).toEqual([]);
    }
    expect(owing(mini)).toHaveLength(1);
    put({ toldAt: BASE + 11 * MIN });
    await awake(HOLD_MS + 60_000, mini);
    expect(owing(mini)).toEqual([]);
    expect(await mini.flushNotices()).toEqual([]);
    expect(mini.sent).toEqual([]);
    void linuxbox;
  });
});

describe("who may send", () => {
  it("a machine that took the wall as a copy and then lost the hold leaves the notice to the new holder", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    expect(owing(linuxbox)).toHaveLength(1);
    // linuxbox gives the hold back; the mini takes it (the wall is still open, quiet is still on).
    await (linuxbox.holds as any).release("gsearch", "test", 0, true);
    t += 40_000;
    await awake(t, mini);
    t += HOLD_MS;
    await awake(t, mini);
    expect(mini.holds.held("gsearch")).toBe(true);
    mini.store.setQuietUntil(null);
    linuxbox.store.setQuietUntil(null);
    t += 10 * MIN;
    await awake(t, mini);
    await awake(t + 6000, mini);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(linuxbox.sent).toEqual([]);
    expect(await mini.flushNotices()).toHaveLength(1);
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([1, 0]);
  });

  it("a document that names another node as the one that met the wall is not about this node's own wall: it sends", async () => {
    const { mini } = await miniMeetsInQuiet();
    const detectedAt = Date.parse(rows(mini)[0]!.detected_at);
    const path = "users/owner/bridge/v1/holds/gsearch";
    const was = fs.docs.get(path)!;
    fs.docs.set(path, {
      ...was,
      data: { holder: "linuxbox", holdUntil: new Date(BASE + 20 * MIN).toISOString(), updatedAt: new Date(BASE + 2000).toISOString(), counts: {}, breaker: { trippedAt: null, interstitials: [] }, pauses: { "domain:google.com": { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt, metOn: "macbook", owedSince: BASE } } },
    } as never);
    mini.store.setQuietUntil(null);
    await awake(HOLD_MS + 20_000, mini, mini);
    expect(mini.holds.livingHolderDocument("gsearch")?.holder).toBe("linuxbox");
    at(HOLD_MS + 60_000);
    expect(await mini.flushNotices()).toHaveLength(1);
  });

  it("a `login` wall is never closed by the holder's word about a wall of the same site: it is each machine's own", async () => {
    const { mini, linuxbox } = both();
    quietOn(linuxbox);
    at(1000);
    const login = await linuxbox.wall("gsearch", "https://accounts.google.com/signin", "login");
    expect(owing(linuxbox)).toEqual([login]);
    const detectedAt = Date.parse(rows(linuxbox)[0]!.detected_at);
    const pause = { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: "https://accounts.google.com/x", detectedAt, metOn: "linuxbox", toldAt: BASE + 500 };
    linuxbox.state.reconcile("gsearch", { holder: "mini", holdUntil: BASE + 100_000, updatedAt: BASE + 2000, counts: {}, pauses: { "domain:google.com": pause }, breaker: { trippedAt: null, interstitials: [] } } as never);
    expect(owing(linuxbox)).toEqual([login]);
    void mini;
  });
});

describe("several walls behind one notice", () => {
  it("held back, then a hand-over: one notice from the holder stands for both, and none from the mini after", async () => {
    const { mini, linuxbox } = both();
    quietOn(mini);
    await mini.holds.tick();
    await mini.wall("gsearch", `${WALL}?continue=x`);
    await mini.wall("anon", ANON_WALL);
    at(1000);
    await mini.holds.tick();
    expect(owing(mini)).toHaveLength(2);
    let t = await handOver(mini, linuxbox);
    expect(owing(linuxbox)).toHaveLength(2);
    mini.store.setQuietUntil(null);
    t += 10 * MIN;
    await awake(t, linuxbox);
    at(t + 6000);
    expect(await linuxbox.flushNotices()).toHaveLength(1);
    expect(linuxbox.sent).toHaveLength(1);
    expect(owing(linuxbox)).toEqual([]);
    for (const identity of IDENTITIES) expect(Object.values(docOf(identity).pauses)[0]).toMatchObject({ toldAt: BASE + t + 6000 });
    t += READ_EVERY_MS + 1000;
    at(t);
    await mini.holds.tick();
    expect(owing(mini)).toEqual([]);
    expect(await mini.flushNotices()).toEqual([]);
    expect(mini.sent).toEqual([]);
  });

  it("the mini sends it (quiet ended there), the document says toldAt for each, and the hand-over after that brings none", async () => {
    const { mini, linuxbox } = both();
    quietOn(mini);
    await mini.holds.tick();
    await mini.wall("gsearch", `${WALL}?continue=x`);
    await mini.wall("anon", ANON_WALL);
    at(1000);
    await mini.holds.tick();
    mini.store.setQuietUntil(null);
    await awake(10 * MIN, mini);
    at(10 * MIN + 6000);
    expect(await mini.flushNotices()).toHaveLength(1);
    expect(mini.sent).toHaveLength(1);
    for (const identity of IDENTITIES) expect(Object.values(docOf(identity).pauses)[0]).toMatchObject({ toldAt: BASE + 10 * MIN + 6000 });
    // A hand-over: linuxbox takes both identities with their walls told.
    at(10 * MIN + 500);
    await (mini.holds as any).release("gsearch", "test", 0, true);
    await (mini.holds as any).release("anon", "test", 0, true);
    at(11 * MIN);
    await linuxbox.holds.tick();
    at(11 * MIN + HOLD_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("anon")).toBe(true);
    expect(rows(linuxbox)).toHaveLength(1);
    expect(rows(linuxbox, "anon")).toHaveLength(1);
    expect(owing(linuxbox)).toEqual([]);
    at(30 * MIN);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(linuxbox.sent).toEqual([]);
    // What it writes on keeps the time told.
    expect(Object.values(docOf("gsearch").pauses)[0]).toMatchObject({ metOn: "mini", toldAt: BASE + 10 * MIN + 6000 });
  });
});

describe("a notice whose send failed", () => {
  it("is owed by the next holder too (the time it first failed), and sent from there once", async () => {
    const { mini, linuxbox } = both();
    await mini.holds.tick();
    mini.line.error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const id = await mini.wall("gsearch", `${WALL}?continue=x`);
    expect(mini.store.deferredNotifications()).toMatchObject([{ challenge_id: id, unsent: true }]);
    // The next renewal of the hold writes what is owed now.
    await awake(45_000, mini);
    expect(Object.values(docOf("gsearch").pauses)[0]).toMatchObject({ owedSince: BASE });
    const t = await linuxboxTakesOver(linuxbox, 45_000);
    await awake(t + 3 * MIN - 6000, linuxbox);
    at(t + 3 * MIN);
    expect(await linuxbox.flushNotices()).toHaveLength(1);
    expect(linuxbox.sent).toHaveLength(1);
    expect(Object.values(docOf("gsearch").pauses)[0]).toMatchObject({ toldAt: BASE + t + 3 * MIN });
  });

  it("a send of the taker that fails stays owed there, as LC2 has it, and the document still says owed", async () => {
    const { linuxbox } = await miniMeetsInQuiet();
    const t = await linuxboxTakesOver(linuxbox);
    linuxbox.line.error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    at(t + MIN);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(owing(linuxbox)).toHaveLength(1);
    expect(linuxbox.sent).toEqual([]);
    expect(linuxbox.store.noticesTold().size).toBe(0);
    linuxbox.line.error = null;
    await awake(t + 4 * MIN, linuxbox);
    at(t + 5 * MIN);
    expect(await linuxbox.flushNotices()).toHaveLength(1);
    expect(linuxbox.sent).toHaveLength(1);
  });
});

describe("what is not believed", () => {
  it("an owed time or a told time from the future is no notice: a copy is taken in with nothing owed", async () => {
    const { linuxbox } = both();
    at(1000);
    const pause = { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: BASE - 1000, metOn: "mini" };
    linuxbox.state.mergeStandby("gsearch", {}, { "domain:google.com": { ...pause, owedSince: BASE + 3 * 3_600_000 } } as never, BASE + 1000, "mini");
    expect(rows(linuxbox)).toHaveLength(1);
    expect(owing(linuxbox)).toEqual([]);
  });

  it("a wall that is no one's notice (neither field) is a copy with no row; one taken in with toldAt keeps the time to write on", () => {
    const { linuxbox } = both();
    at(1000);
    const pause = { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: BASE - 1000, metOn: "mini" };
    linuxbox.state.mergeStandby("gsearch", {}, { "domain:google.com": pause } as never, BASE + 1000, "mini");
    expect(owing(linuxbox)).toEqual([]);
    const other = both().linuxbox;
    other.state.mergeStandby("gsearch", {}, { "domain:google.com": { ...pause, toldAt: BASE + 500 } } as never, BASE + 1000, "mini");
    expect(owing(other)).toEqual([]);
    expect(Object.values(other.state.snapshot("gsearch", BASE + 2000).pauses)[0]).toMatchObject({ toldAt: BASE + 500 });
  });
});

const beatOf = (n: Node, t: number, strip: string[] = []) => {
  const fields = n.holds.heartbeatFields() as { standbyPauses: Record<string, Record<string, Record<string, unknown>>> };
  for (const pauses of Object.values(fields.standbyPauses)) for (const pause of Object.values(pauses)) for (const key of strip) delete pause[key];
  fs.setHeartbeat("owner", n.name, { lastSeen: new Date(BASE + t).toISOString(), ...fields });
};

describe("the copy is there before the notice is owed (§11.6e, the addition)", () => {
  it("a standby meets a wall, its heartbeat brings the holder the copy while the send is still tried; the send fails, owedSince appears, the mini goes off: the holder tells him once, and reading it ten times over brings one row and one event", async () => {
    const { mini, linuxbox } = both();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    // The mini has not read the holder's document when it meets the wall (card RA1: a covered standby would stay silent and owe nothing); its heartbeat below is written by the test.
    at(1000);
    mini.line.error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const id = await mini.wall("gsearch", `${WALL}?continue=x`);
    expect(mini.store.deferredNotifications()).toMatchObject([{ challenge_id: id, unsent: true }]);
    // The heartbeat of that moment lists the wall with nothing owed yet: the holder takes in the copy.
    let t = 45_000;
    at(t);
    beatOf(mini, t, ["owedSince", "toldAt"]);
    await linuxbox.holds.tick();
    expect(rows(linuxbox)).toMatchObject([{ copied_from: "mini" }]);
    expect(owing(linuxbox)).toEqual([]);
    // The next heartbeat says the notice is owed: taken in though the copy is there.
    for (let i = 0; i < 10; i++) {
      t += 45_000;
      at(t);
      beatOf(mini, t);
      await linuxbox.holds.tick();
    }
    expect(owing(linuxbox)).toHaveLength(1);
    expect(linuxbox.events("notify.owed_taken")).toHaveLength(1);
    expect(linuxbox.store.deferredNotifications()[0]!.deferred_at).toBe(new Date(BASE + 1000).toISOString());
    // The mini is off; the holder sends it, once.
    t += 10 * MIN;
    await awake(t, linuxbox);
    at(t + 6000);
    expect(await linuxbox.flushNotices()).toHaveLength(1);
    expect([linuxbox.sent.length, mini.sent.length]).toEqual([1, 0]);
  });

  it("never for another wall on the same site: a copy of one wall does not take the notice of another", async () => {
    const { mini, linuxbox } = both();
    await linuxbox.holds.tick();
    await awake(1000, mini);
    mini.line.error = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    await mini.wall("gsearch", `${WALL}?continue=x`);
    let t = 45_000;
    at(t);
    beatOf(mini, t, ["owedSince", "toldAt"]);
    await linuxbox.holds.tick();
    expect(rows(linuxbox)).toHaveLength(1);
    // The same site meets a wall again later on the mini, another moment: its notice is its own.
    const copy = rows(linuxbox)[0]!;
    const fields = mini.holds.heartbeatFields() as { standbyPauses: Record<string, Record<string, any>> };
    const pause = Object.values(fields.standbyPauses["gsearch"]!)[0]!;
    t += 45_000;
    at(t);
    fs.setHeartbeat("owner", "mini", { lastSeen: new Date(BASE + t).toISOString(), standbyPauses: { gsearch: { "domain:google.com": { ...pause, detectedAt: pause.detectedAt + 5000, owedSince: BASE + 100 } } } });
    await linuxbox.holds.tick();
    expect(owing(linuxbox)).toEqual([]);
    expect(rows(linuxbox).map((r) => r.id)).toContain(copy.id);
  });
});

describe("the machine's own wall on the site is never another's", () => {
  it("a pause that names the mini, the same moment, does not give the holder's own wall the mini's notice", async () => {
    const { mini, linuxbox } = both();
    await linuxbox.holds.tick();
    await awake(1000, mini);
    await linuxbox.wall("gsearch", `${WALL}?continue=own`);
    const own = rows(linuxbox)[0]!;
    expect(own.copied_from ?? null).toBeNull();
    const pause = { until: null, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: Date.parse(own.detected_at), metOn: "mini", owedSince: BASE + 500 };
    at(45_000);
    linuxbox.state.mergeStandby("gsearch", {}, { "domain:google.com": pause } as never, BASE + 45_000, "mini");
    expect(owing(linuxbox)).toEqual([]);
  });
});

describe("a wall the owner has acknowledged counts as told, on whichever machine", () => {
  it("met on the mini in quiet hours, linuxbox holds, acknowledged on the mini: no notice from either", async () => {
    const { mini, linuxbox, id } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    expect(owing(linuxbox)).toHaveLength(1);
    // The mini is back as a standby, and the owner acknowledges the wall there.
    mini.store.acknowledgeChallenge(id, new Date(BASE + t));
    mini.store.setQuietUntil(null);
    linuxbox.store.setQuietUntil(null);
    await awake(t + 100, mini);
    t += 45_000;
    at(t);
    beatOf(mini, t);
    await linuxbox.holds.tick();
    expect(owing(linuxbox)).toEqual([]);
    t += 10 * MIN;
    await awake(t, linuxbox);
    at(t + 6000);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect(await mini.flushNotices()).toEqual([]);
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([0, 0]);
  });

  it("met on the mini, acknowledged on the holder: no notice from either", async () => {
    const { mini, linuxbox } = await miniMeetsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    linuxbox.store.acknowledgeChallenge(rows(linuxbox)[0]!.id, new Date(BASE + t));
    // The holder's document says so, with toldAt, whatever was owed.
    await awake(t + 45_000, linuxbox);
    expect(Object.values(docOf("gsearch").pauses)[0]).toMatchObject({ toldAt: BASE + t });
    expect(Object.values(docOf("gsearch").pauses)[0]!.owedSince).toBeUndefined();
    mini.store.setQuietUntil(null);
    t += 10 * MIN;
    await awake(t, mini, mini);
    at(t + 6000);
    expect(await mini.flushNotices()).toEqual([]);
    expect(await linuxbox.flushNotices()).toEqual([]);
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([0, 0]);
  });
});

describe("the documents after a send are written all at once", () => {
  it("ten profiles, a write that takes its full time: the pass ends after about one write's time", async () => {
    const doc = baseConfig() as any;
    doc.node = "mini";
    for (let i = 0; i < 10; i++) doc.profiles.push({ id: `p${i}`, class: "subs", cdp_port: 7720 + i, domains: [`p${i}.example`] });
    doc.holds = { enabled: true, identities: ["anon"], peers: ["linuxbox"] };
    const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const sent: Notification[] = [];
    registry.setNotifier({ name: "ntfy", async send(n) { sent.push(n); } });
    let live = 0;
    let most = 0;
    const calls: string[] = [];
    registry.setHolds({
      governs: () => true,
      held: () => true,
      decided: () => true,
      livingHolderDocument: () => null,
      urgent: () => undefined,
      writeNow: async (profile: string) => {
        calls.push(profile);
        live++;
        most = Math.max(most, live);
        await new Promise((resolve) => setTimeout(resolve, 150));
        live--;
        return true;
      },
    } as never);
    registry.store.setQuietUntil(new Date(BASE + 60 * MIN).toISOString(), new Date(BASE));
    for (let i = 0; i < 10; i++) {
      registry.raiseChallenge({ profile: `p${i}`, kind: "captcha", url: `https://www.p${i}.example/verify`, reason: "a check", during: "session" });
      await flush();
    }
    expect(registry.store.deferredNotifications()).toHaveLength(10);
    registry.store.setQuietUntil(null);
    at(10 * MIN);
    const started = Date.now();
    const realStart = performance.now();
    expect(await registry.flushDeferredNotifications(Date.now())).toHaveLength(1);
    void started;
    expect(performance.now() - realStart).toBeLessThan(600);
    expect(most).toBe(10);
    expect(new Set(calls).size).toBe(10);
    expect(sent).toHaveLength(1);
  });
});
