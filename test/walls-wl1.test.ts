/**
 * Card WL1 (23 December 2026, CP2 finding 2): what a node does with walls across an absence. (a) A peer that is not beating is not read for its pauses.
 * (b) A node closes its own old wall only on a recorded clearing by the node that held it meanwhile. (c) The same for a seat's hold. Reusing AW1's harness.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { setGoogleSearchProfile, loadEngines } from "../src/engines/index.ts";
import { CLOCK_MARGIN_MS, HOLD_MS } from "../src/holds/document.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { newChallengeFrom } from "../src/holds/walls.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
pino({ level: "silent" });
const BASE = new Date(2026, 11, 23, 15, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const beat = (fs: FakeFirestore, node: string, ms: number, extra: Record<string, unknown> = {}) =>
  fs.setHeartbeat("owner", node, { lastSeen: new Date(BASE + ms).toISOString(), standbyPauses: {}, ...extra });
const WALL = "https://www.google.com/sorry/index";

function makeNode(name: string, fs: FakeFirestore, nodes: string[] = ["mini", "linuxbox"]) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.defaults.google_search_profile = "gsearch";
  const peers = nodes.filter((n) => n !== name);
  doc.holds = { enabled: true, identities: ["gsearch"], peers };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry, busy: () => false });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => ["gsearch"],
    prefer: () => ({}),
    peers: () => peers,
    ready: () => true,
    record: () => undefined,
    log: () => undefined,
  });
  registry.setHolds(holds);
  return { name, registry, holds, state, store: registry.store };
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

/** The mini meets a check, linuxbox takes the hold and has it as a copy (card R1's takeover); returns both nodes with the mini now a standby. */
async function copied(): Promise<{ mini: Node; linuxbox: Node; id: string }> {
  const mini = makeNode("mini", fs);
  const linuxbox = makeNode("linuxbox", fs);
  await mini.holds.tick();
  mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
  await flush();
  at(1000);
  await mini.holds.tick();
  at(READ_EVERY_MS + 2000);
  await linuxbox.holds.tick();
  at(HOLD_MS + 20_000);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  const [row] = linuxbox.store.openChallenges("gsearch");
  expect(row).toMatchObject({ kind: "captcha", copied_from: "mini" });
  return { mini, linuxbox, id: row!.id };
}

/** Linuxbox renews (its next renewal reads the peers' heartbeats), `ms` after BASE. */
async function renew(node: Node, ms: number) {
  at(ms);
  await node.holds.tick();
}


describe("(a) a dead peer's last heartbeat", () => {
  it("is not read for its pauses: a wall closed here does not come back from it at the next renewals", async () => {
    const { mini, linuxbox, id } = await copied();
    // The mini beat once more with the wall listed (as a standby), then went off; linuxbox renews every 30 s while that heartbeat is still fresh.
    const beaten = HOLD_MS + 30_000;
    beat(fs, "mini", beaten, mini.holds.heartbeatFields());
    expect(Object.keys((mini.holds.heartbeatFields() as any).standbyPauses["gsearch"])).toEqual(["domain:google.com"]);
    for (let t = beaten; t <= beaten + 150_000; t += 30_000) await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolved_at).toBeNull();
    // Now it is stale. The owner clears linuxbox's copy by the owner's look; the renewals that follow do not take the wall in again.
    linuxbox.registry.resolveChallengeAs(id, "human");
    expect(linuxbox.store.openChallenges("gsearch")).toEqual([]);
    for (let t = beaten + 180_000; t <= beaten + 10 * 60_000; t += 30_000) await renew(linuxbox, t);
    expect(linuxbox.store.openChallenges("gsearch")).toEqual([]);
  });

  it("is read while it is fresh, as before: the same wall comes back from a mini that still lists it", async () => {
    const { mini, linuxbox, id } = await copied();
    linuxbox.registry.resolveChallengeAs(id, "human");
    const t = HOLD_MS + 70_000;
    beat(fs, "mini", t, mini.holds.heartbeatFields());
    await renew(linuxbox, t);
    expect(linuxbox.store.openChallenges("gsearch")).toHaveLength(1);
  });
});

const DAY = 24 * 3_600_000;
type Rec = { metOn: string; wall: string; detectedAt: number; at: number; how: "probe" | "look"; by: string };
const docOf = (holder: string, cleared: Rec[] | undefined, pauses: Record<string, unknown> = {}, updatedAt = BASE + 30_000) =>
  ({ holder, holdUntil: BASE + 100_000, updatedAt, counts: {}, ...(cleared ? { cleared } : {}), pauses, breaker: { trippedAt: null, interstitials: [] } }) as never;

describe("(b) a node's own old wall, after the other node held the identity", () => {
  /** The mini met a check at BASE; the document is read 30 s later. */
  async function own() {
    const mini = makeNode("mini", fs);
    const row = mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
    await flush();
    const id = mini.store.openChallenges("gsearch")[0]!.id;
    return { mini, id, detected: Date.parse(mini.store.challenge(id)!.detected_at), row };
  }
  const rec = (detected: number, over: Partial<Rec> = {}): Rec => ({ metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 20_000, how: "look", by: "linuxbox", ...over });

  it("closes on a record that names that very wall, later than its failure; the reason says who, when and how", async () => {
    const { mini, id, detected } = await own();
    at(30_000);
    mini.state.reconcile("gsearch", docOf("linuxbox", [rec(detected)]));
    const row = mini.store.challenge(id)!;
    expect(row.resolution).toBe("auto");
    expect(mini.store.recentEvents(20).map((e) => e.msg).join("\n")).toMatch(/cleared on linuxbox at 2026-12-23T\S+ by the owner's look: its hold document records it/);
  });

  it("stays open, as today, when the document has no record: its not listing the wall closes nothing", async () => {
    const { mini, id } = await own();
    at(30_000);
    mini.state.reconcile("gsearch", docOf("linuxbox", undefined, {}));
    mini.state.reconcile("gsearch", docOf("linuxbox", [], {}));
    expect(mini.store.challenge(id)!.resolved_at).toBeNull();
  });

  it("stays when the record does not name that wall: another time, another key, another origin node, a look before the failure, or its own word", async () => {
    const { mini, id, detected } = await own();
    at(30_000);
    for (const bad of [
      rec(detected + 1), // a wall of another time
      rec(detected, { wall: "domain:example.com" }),
      rec(detected, { metOn: "other" }),
      rec(detected, { at: detected }), // not later than the failure
      rec(detected, { at: detected - 1_000 }),
      rec(detected, { by: "mini" }), // this node's own record is not another node's word
    ]) {
      mini.state.reconcile("gsearch", docOf("linuxbox", [bad]));
      expect(mini.store.challenge(id)!.resolved_at).toBeNull();
    }
  });

  it("stays when the wall was met again here after the record (a probe of its own that met it is a later failure)", async () => {
    const { mini, id, detected } = await own();
    mini.store.noteWallProbe(id, 1, new Date(detected + 25_000));
    at(30_000);
    mini.state.reconcile("gsearch", docOf("linuxbox", [rec(detected)])); // at = detected + 20 s, before the probe
    expect(mini.store.challenge(id)!.resolved_at).toBeNull();
    mini.state.reconcile("gsearch", docOf("linuxbox", [rec(detected, { at: detected + 26_000 })]));
    expect(mini.store.challenge(id)!.resolution).toBe("auto");
  });

  it("never closes a `login` wall, and never a row that is itself a copy", async () => {
    const mini = makeNode("mini", fs);
    const login = newChallengeFrom("gsearch", { until: null, reason: "x", ladderStep: 0, kind: "login", origin: WALL, detectedAt: BASE }, ["captcha", "login"] as never);
    mini.store.insertChallenge(login);
    const copy = newChallengeFrom("gsearch", { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: "https://www.google.com/other", detectedAt: BASE + 1 }, ["captcha", "login"] as never, "other");
    mini.store.insertChallenge(copy);
    at(30_000);
    mini.state.reconcile("gsearch", docOf("linuxbox", [rec(BASE), rec(BASE + 1, { metOn: "other", how: "probe" })]));
    expect(mini.store.challenge(login.id)!.resolved_at).toBeNull();
    expect(mini.store.challenge(copy.id)!.resolved_at).toBeNull();
  });

  it("end to end: the mini met it, linuxbox held a copy and the owner cleared it there; the mini reads the record at its return and closes", async () => {
    const { mini, linuxbox, id } = await copied();
    const mine = mini.store.openChallenges("gsearch")[0]!.id;
    // The owner's own look on linuxbox.
    at(HOLD_MS + 40_000);
    linuxbox.registry.resolveChallengeAs(id, "human", undefined, { record: "look" });
    expect(linuxbox.store.wallClearings("gsearch", 0)).toMatchObject([{ metOn: "mini", wall: "domain:google.com", how: "look", by: "linuxbox" }]);
    // Linuxbox's next renewal writes it into the document it holds.
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    const written = fs.docs.get("users/owner/bridge/v1/holds/gsearch");
    expect(JSON.stringify(written?.data["counts"])).toContain('"cleared"');
    // The mini, a standby with its old row, reads the document.
    at(HOLD_MS + 40_000 + 5 * 60_000 + READ_EVERY_MS + 1_000);
    await mini.holds.tick();
    expect(mini.store.challenge(mine)!.resolution).toBe("auto");
  });

  it("an older build's document (no `cleared` key) is read as before, and the key survives a round trip bounded at 200", async () => {
    const { decodeHold, encodeHold, CLEARED_MAX } = await import("../src/holds/document.ts");
    const many = Array.from({ length: CLEARED_MAX + 50 }, (_, i) => rec(BASE + i, { at: BASE + 1_000 + i }));
    const enc = encodeHold({ holder: "linuxbox", holdUntil: BASE + 1, counts: {}, pauses: {}, breaker: { trippedAt: null, interstitials: [] }, cleared: many } as never) as any;
    expect(enc.counts.cleared.cleared).toHaveLength(CLEARED_MAX);
    const back = decodeHold({ ...enc, holdUntil: BASE + 1 })!;
    expect(back.cleared).toHaveLength(CLEARED_MAX);
    expect(back.countsUnread).toBeUndefined();
    const plain = decodeHold({ holder: "linuxbox", holdUntil: BASE + 1, counts: {}, pauses: {}, breaker: {} })!;
    expect(plain.cleared).toBeUndefined();
    const junk = decodeHold({ ...enc, counts: { cleared: { cleared: [{ wall: 1 }, "x", { ...rec(BASE), how: "other" }, rec(BASE)] } }, holdUntil: BASE + 1 })!;
    expect(junk.cleared).toHaveLength(1);
  });
});

describe("(b) a wall that waits for his look", () => {
  it("is closed only by a `look`: a probe that passed on another machine, later than the last failure, leaves it open", async () => {
    const mini = makeNode("mini", fs);
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
    await flush();
    const row = mini.store.openChallenges("gsearch")[0]!;
    const detected = Date.parse(row.detected_at);
    // The ladder is used up here: two probes let through, the owner must look.
    mini.store.noteWallProbe(row.id, 2, new Date(detected + 1_000));
    at(5 * 60_000);
    const probe: Rec = { metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 120_000, how: "probe", by: "linuxbox" };
    mini.state.reconcile("gsearch", docOf("linuxbox", [probe], {}, BASE + 5 * 60_000));
    expect(mini.store.challenge(row.id)!.resolved_at).toBeNull();
    mini.state.reconcile("gsearch", docOf("linuxbox", [{ ...probe, how: "look" }], {}, BASE + 5 * 60_000));
    expect(mini.store.challenge(row.id)!.resolution).toBe("auto");
  });

  it("card WL3: a wall with ladder steps left is NOT closed by another machine's probe (it keeps its own ladder); the record is kept and carried on", async () => {
    const mini = makeNode("mini", fs);
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
    await flush();
    const row = mini.store.openChallenges("gsearch")[0]!;
    const detected = Date.parse(row.detected_at);
    at(5 * 60_000);
    const probe: Rec = { metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 120_000, how: "probe", by: "linuxbox" };
    mini.state.reconcile("gsearch", docOf("linuxbox", [probe], {}, BASE + 5 * 60_000));
    expect(mini.store.challenge(row.id)!.resolved_at).toBeNull();
    // Kept, so that the next holder writes it on (an older build's word is carried), and a look still closes it.
    expect(mini.store.wallClearings("gsearch", 0)).toMatchObject([{ how: "probe", by: "linuxbox" }]);
    mini.state.reconcile("gsearch", docOf("linuxbox", [{ ...probe, how: "look" }], {}, BASE + 5 * 60_000));
    expect(mini.store.challenge(row.id)!.resolution).toBe("auto");
  });
});

describe("(b) who says what", () => {
  it("only the owner's own word on a wall is a `look`; the others his sweep closes, a plain `human`, a refresh and a sign-in record nothing", async () => {
    const { resolveChallenge } = await import("../src/api/actions.ts");
    const { linuxbox, id } = await copied();
    const second = newChallengeFrom("gsearch", { until: BASE + 3_600_000, reason: "x", ladderStep: 0, kind: "captcha", origin: "https://www.google.com/other", detectedAt: BASE + 500 }, ["captcha", "login"] as never, "mini");
    linuxbox.store.insertChallenge(second);
    at(HOLD_MS + 40_000);
    resolveChallenge(linuxbox.registry, id, "human");
    expect(linuxbox.store.openChallenges("gsearch")).toEqual([]);
    const written = linuxbox.store.wallClearings("gsearch", 0);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ how: "look" });
  });

  it("a plain close, even `human`, records nothing", async () => {
    const { linuxbox, id } = await copied();
    linuxbox.registry.resolveChallengeAs(id, "human");
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
  });
});

describe("(b) what is recorded", () => {
  it("only a clearing that happened here: not a close on another node's word, an abandonment, or a wall met here", async () => {
    const { mini, linuxbox, id } = await copied();
    // The mini's heartbeat stops listing the wall: AW1 closes the copy on linuxbox, which is another node's word, not an event here.
    mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    beat(fs, "mini", t, mini.holds.heartbeatFields());
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolution).toBe("auto");
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
  });

  it("not an abandonment, and not a wall this node met itself", async () => {
    const { linuxbox, id } = await copied();
    linuxbox.registry.resolveChallengeAs(id, "abandoned");
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
    const own = linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/own", reason: "x", during: "session" });
    await flush();
    void own;
    linuxbox.registry.resolveChallengeAs(linuxbox.store.openChallenges("gsearch")[0]!.id, "human");
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
  });

  it("a record is carried by the next holder: read from a document, written into the one that holder writes, until 14 days", async () => {
    const mini = makeNode("mini", fs);
    const r: Rec = { metOn: "other", wall: "domain:google.com", detectedAt: BASE - 1_000, at: BASE - 500, how: "look", by: "linuxbox" };
    mini.state.seed("gsearch", docOf("linuxbox", [r]) as never, BASE);
    expect(mini.state.snapshot("gsearch", BASE).cleared).toEqual([r]);
    // 14 days and a bit on, it is gone from what is written (and, with the next clearing, from the store).
    expect(mini.state.snapshot("gsearch", BASE + 15 * DAY).cleared).toBeUndefined();
  });
});

describe("(c) a web seat's check and long-run stop", () => {
  const SEAT = "seat-claude";
  const SITE = "claude.ai";
  function seatNode(name: string) {
    const doc = baseConfig() as any;
    doc.node = name;
    const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, logger: pino({ level: "silent" }) } as never);
    return { registry, store: registry.store, state: new RegistryHoldState({ registry, busy: () => false }) };
  }
  const seatRec = (wall: string, detectedAt: number, over: Partial<Rec> = {}): Rec => ({ metOn: "", wall, detectedAt, at: detectedAt + 60_000, how: "look", by: "linuxbox", ...over });

  it("a check closes on a record of the same time, later than the hold; no record, or another time, leaves it", () => {
    const n = seatNode("mini");
    n.store.holdSeatSite(SITE, "challenge", null, new Date(BASE));
    n.state.reconcile(SEAT, docOf("linuxbox", undefined, { "seat:challenge": { until: null, reason: "x", ladderStep: 0 } }));
    n.state.reconcile(SEAT, docOf("linuxbox", [seatRec("seat:challenge", BASE + 1)]));
    n.state.reconcile(SEAT, docOf("linuxbox", [seatRec("seat:challenge", BASE, { at: BASE })]));
    expect(n.store.seatSiteHolds(new Date(BASE + 120_000)).some((h) => h.kind === "challenge")).toBe(true);
    n.state.reconcile(SEAT, docOf("linuxbox", [seatRec("seat:challenge", BASE)]));
    expect(n.store.seatSiteHolds(new Date(BASE + 120_000)).some((h) => h.kind === "challenge")).toBe(false);
  });

  it("a seat's stop waits for his look: a `probe` record never closes it", () => {
    const n = seatNode("mini");
    n.store.holdSeatSite(SITE, "challenge", null, new Date(BASE));
    n.store.markSeatLongStop(SITE as never, new Date(BASE));
    n.state.reconcile(SEAT, docOf("linuxbox", [seatRec("seat:challenge", BASE, { how: "probe" }), seatRec("route:long", BASE, { how: "probe" })]));
    expect(n.store.seatSiteHolds(new Date(BASE + 120_000)).some((h) => h.kind === "challenge")).toBe(true);
    expect(n.store.seatLongStops()).toHaveLength(1);
  });

  it("a long-run stop closes the same way; an allowance is left to its own `until`", () => {
    const n = seatNode("mini");
    n.store.markSeatLongStop(SITE as never, new Date(BASE));
    n.store.holdSeatSite(SITE, "allowance", new Date(BASE + 3_600_000), new Date(BASE));
    n.state.reconcile(SEAT, docOf("linuxbox", [seatRec("route:long", BASE), seatRec("seat:allowance", BASE)]));
    expect(n.store.seatLongStops()).toEqual([]);
    expect(n.store.seatSiteHolds(new Date(BASE + 60_000)).some((h) => h.kind === "allowance")).toBe(true);
  });

  it("the owner's look here is recorded (a real acknowledgement), for the node that held it; a stop it did not hold is not", () => {
    const n = seatNode("linuxbox");
    n.store.holdSeatSite(SITE, "challenge", null, new Date(BASE));
    expect(n.registry.acknowledgeAttention(`seat:challenge:${SITE}`)).toBe(true);
    expect(n.store.wallClearings(SEAT, 0)).toMatchObject([{ wall: "seat:challenge", detectedAt: BASE, how: "look", by: "linuxbox", metOn: "" }]);
    expect(n.registry.acknowledgeAttention(`seat:long:${SITE}`)).toBe(false);
    expect(n.store.wallClearings(SEAT, 0)).toHaveLength(1);
  });
});

describe("(d) a notice owed across a restart", () => {
  /** A mini that had a wall and an unsent notice (the line was down), then restarted at `restartMs` on the same store; linuxbox holds gsearch meanwhile. */
  async function restarted(restartMs: number) {
    const store = new Store(":memory:");
    const build = (startedAt: Date) => {
      const doc = baseConfig() as any;
      doc.node = "mini";
      doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
      doc.defaults.google_search_profile = "gsearch";
      doc.holds = { enabled: true, identities: ["gsearch"], peers: ["linuxbox"] };
      const registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt, bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, logger: pino({ level: "silent" }) } as never);
      const sent: string[] = [];
      let down = false;
      registry.setNotifier({ name: "ntfy", async send(n) { if (down) throw new TypeError("fetch failed"); sent.push(n.url ?? ""); } });
      const holds = new Holds({
        node: "mini",
        store: new HoldsStore(() => ({ store: fs.client("mini"), owner: "owner" })),
        state: new RegistryHoldState({ registry, busy: () => false }),
        identities: () => ["gsearch"],
        prefer: () => ({}),
        peers: () => ["linuxbox"],
        ready: () => true,
        record: () => undefined,
        log: () => undefined,
      });
      registry.setHolds(holds);
      return { registry, holds, sent, setDown: (v: boolean) => (down = v) };
    };
    const before = build(new Date(BASE - 3_600_000));
    before.setDown(true);
    const { id } = before.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
    await flush();
    expect(store.deferredNotifications()).toMatchObject([{ challenge_id: id, unsent: true }]);
    const detected = Date.parse(store.challenge(id)!.detected_at);
    at(restartMs);
    const after = build(new Date(BASE + restartMs));
    return { store, id, detected, after };
  }

  it("is not sent before the holder's document has been read (within 15 s of the start); it goes once it is read and the wall stands", async () => {
    const { id, after } = await restarted(5 * 60_000);
    await fs.client("linuxbox").commit("users/owner/bridge/v1/holds/gsearch", { holder: "linuxbox", holdUntil: new Date(BASE + 5 * 60_000 + 100_000), counts: {}, pauses: {}, breaker: { trippedAt: null, interstitials: [] } }, { serverTimestamps: ["updatedAt"] } as never);
    at(5 * 60_000 + 5_000);
    expect(after.holds.decided("gsearch")).toBe(false);
    expect(await after.registry.flushDeferredNotifications(Date.now())).toEqual([]);
    await after.holds.tick();
    expect(after.holds.decided("gsearch")).toBe(true);
    expect(await after.registry.flushDeferredNotifications(Date.now())).toEqual([id]);
    expect(after.sent).toHaveLength(1);
  });

  it("is not sent at all when the holder's document records the wall as cleared: the read closes it first", async () => {
    const { id, store, detected, after } = await restarted(5 * 60_000);
    const cleared = [{ metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 120_000, how: "look", by: "linuxbox" }];
    await fs.client("linuxbox").commit("users/owner/bridge/v1/holds/gsearch", { holder: "linuxbox", holdUntil: new Date(BASE + 5 * 60_000 + 100_000), counts: { cleared: { cleared } }, pauses: {}, breaker: { trippedAt: null, interstitials: [] } }, { serverTimestamps: ["updatedAt"] } as never);
    at(5 * 60_000 + 5_000);
    expect(await after.registry.flushDeferredNotifications(Date.now())).toEqual([]);
    await after.holds.tick();
    expect(store.challenge(id)!.resolution).toBe("auto");
    expect(await after.registry.flushDeferredNotifications(Date.now())).toEqual([]);
    expect(after.sent).toEqual([]);
  });

  it("does not wait for ever: 15 s after the start it is sent whether or not the document was read", async () => {
    const { id, after } = await restarted(5 * 60_000);
    at(5 * 60_000 + 20_000);
    expect(after.holds.decided("gsearch")).toBe(false);
    expect(await after.registry.flushDeferredNotifications(Date.now())).toEqual([id]);
  });
});
