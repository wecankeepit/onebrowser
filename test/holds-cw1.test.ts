/**
 * Card CW1 (24 December 2026, docs/third-machine.md fault 3): with three machines, a wall met on one and copied by the others ends everywhere once it is
 * cleared. A wall is taken in from a standby's heartbeat only from the node that met it; a copy closes on a clearing's record or on the holder's word. Reusing
 * the WL1 harness with three nodes.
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

function makeNode(name: string, fs: FakeFirestore, nodes: string[] = ["mini", "linuxbox", "macbook"]) {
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


type Rec = { metOn: string; wall: string; detectedAt: number; at: number; how: "probe" | "look"; by: string };
const docOf = (holder: string, cleared: Rec[] | undefined, pauses: Record<string, unknown> = {}, updatedAt = BASE + 30_000) =>
  ({ holder, holdUntil: BASE + 100_000, updatedAt, counts: {}, ...(cleared ? { cleared } : {}), pauses, breaker: { trippedAt: null, interstitials: [] } }) as never;
const row = (n: Node) => n.store.openChallenges("gsearch");
const adopted = (n: Node) => n.store.queryEvents({ profile: "gsearch", limit: 200 } as never).filter((e: { type: string }) => e.type === "holds.pause_adopted").length;

/**
 * The probe's setting: the mini meets a check; the macbook takes the hold and copies it; it hands the hold to linuxbox, which has the copy from the
 * macbook's document. Then the macbook, a standby, reads linuxbox's document once while it lists the wall. Returns the clock.
 */
async function three() {
  const mini = makeNode("mini", fs), linuxbox = makeNode("linuxbox", fs), macbook = makeNode("macbook", fs);
  await mini.holds.tick();
  mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
  await flush();
  at(1000);
  await mini.holds.tick();
  let t = READ_EVERY_MS + 2000;
  at(t);
  await macbook.holds.tick();
  t = HOLD_MS + 20_000;
  at(t);
  await macbook.holds.tick();
  expect(macbook.holds.held("gsearch")).toBe(true);
  await (macbook.holds as any).release("gsearch", "test");
  t += 40_000;
  at(t);
  await linuxbox.holds.tick();
  t += HOLD_MS;
  at(t);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  expect(row(linuxbox)).toHaveLength(1);
  expect(row(macbook)).toHaveLength(1);
  expect(row(macbook)[0]).toMatchObject({ copied_from: "mini" });
  // The macbook, a standby, reads linuxbox's document (every READ_EVERY) while it lists the copy.
  t += READ_EVERY_MS + 1000;
  at(t);
  await macbook.holds.tick();
  return { mini, linuxbox, macbook, t };
}

/** One round: the standbys beat, the holder renews (reads the heartbeats), every node ticks. */
async function round(n: { mini: Node; linuxbox: Node; macbook: Node }, t: number) {
  at(t);
  beat(fs, "mini", t, n.mini.holds.heartbeatFields());
  beat(fs, "macbook", t, n.macbook.holds.heartbeatFields());
  await n.linuxbox.holds.tick();
  await n.macbook.holds.tick();
  await n.mini.holds.tick();
}

describe("a wall met on one machine, copied by two, then cleared on the first (three machines)", () => {
  it("ends on all three, and is not taken in again at the renewals that follow", async () => {
    const n = await three();
    let t = n.t;
    n.mini.store.resolveChallenge(row(n.mini)[0]!.id, "human");
    const before = adopted(n.linuxbox);
    for (let i = 0; i < 8; i++) {
      t += READ_EVERY_MS + 1000;
      await round(n, t);
    }
    expect(row(n.mini)).toEqual([]);
    expect(row(n.linuxbox)).toEqual([]);
    expect(row(n.macbook)).toEqual([]);
    expect(adopted(n.linuxbox)).toBe(before);
    // The copy on the macbook closed on the holder's word, said so.
    const closed = n.macbook.store.recentEvents(200).map((e) => e.msg).join("\n");
    expect(closed).toMatch(/hold document of linuxbox no longer lists this copy of a wall met on mini/);
  });

  it("the holder does not take in a standby's copy of a wall that another node met: only the node that met it is believed", async () => {
    const n = await three();
    let t = n.t;
    // linuxbox's copy closes (the owner's look on it); the macbook's heartbeat still lists its copy, which names the mini as the node that met it.
    n.linuxbox.registry.resolveChallengeAs(row(n.linuxbox)[0]!.id, "human");
    // The mini, still holding the wall itself, beats with it listed too (it is the origin's own word): that one is taken in.
    const listed = (n.macbook.holds.heartbeatFields() as any).standbyPauses["gsearch"];
    expect(Object.values<any>(listed)[0].metOn).toBe("mini");
    t += 40_000;
    at(t);
    beat(fs, "macbook", t, n.macbook.holds.heartbeatFields());
    beat(fs, "mini", t, { standbyPauses: {} });
    await n.linuxbox.holds.tick();
    expect(row(n.linuxbox)).toEqual([]);
    // From the mini itself, which met it, it is taken in as before.
    t += 40_000;
    at(t);
    beat(fs, "mini", t, { standbyPauses: { gsearch: listed } });
    await n.linuxbox.holds.tick();
    expect(row(n.linuxbox)).toHaveLength(1);
  });

  it("an older build's pause (no `metOn`) is taken in as it was: it cannot be told from a wall that peer met", () => {
    const linuxbox = makeNode("linuxbox", fs);
    at(1000);
    const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: BASE + 500 };
    linuxbox.state.mergeStandby("gsearch", {}, { "domain:google.com": pause } as never, BASE + 1000, "macbook");
    expect(row(linuxbox)).toHaveLength(1);
  });
});

describe("a copy closes on the holder's word only where that is certain", () => {
  it("not while this node has not seen the holder list it (the holder may not have taken it in yet)", async () => {
    const mini = makeNode("mini", fs), macbook = makeNode("macbook", fs);
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: BASE - 1000, metOn: "mini" } as never, ["captcha"] as never, "mini"));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], {}));
    expect(row(macbook)).toHaveLength(1);
    void mini;
  });

  it("seen listed, then no longer: closed `auto`, once the document of a live hold leaves it out; a document of a hold that has run out says nothing", async () => {
    const macbook = makeNode("macbook", fs);
    const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "mini" };
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini"));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": pause }));
    expect(row(macbook)).toHaveLength(1);
    // A hold that has run out (its document is old): no word.
    at(500_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], {}));
    expect(row(macbook)).toHaveLength(1);
    at(40_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], {}, BASE + 40_000));
    // One document that leaves it out is not enough: two different ones in a row.
    expect(row(macbook)).toHaveLength(1);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], {}, BASE + 40_000));
    expect(row(macbook)).toHaveLength(1);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], {}, BASE + 70_000));
    expect(row(macbook)).toHaveLength(0);
  });

  it("the same site met anew after the clearing is another wall: the old copy closes (it was seen listed, and the holder's pause now has another moment)", async () => {
    const macbook = makeNode("macbook", fs);
    const old = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "mini" };
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", old as never, ["captcha"] as never, "mini"));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": old }));
    at(40_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": { ...old, detectedAt: BASE + 35_000 } }, BASE + 40_000));
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": { ...old, detectedAt: BASE + 35_000 } }, BASE + 70_000));
    expect(row(macbook)).toHaveLength(0);
  });
});

describe("a copy is skipped only where this node knows better (the manager's condition 1)", () => {
  const met = BASE - 1000;
  const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: met, metOn: "mini" };
  const merge = (n: Node, origins?: (node: string) => { at: number; listed: Record<string, unknown> } | null) => n.state.mergeStandby("gsearch", {}, { "domain:google.com": pause } as never, BASE + 1000, "macbook", origins as never);

  it("the origin is off or silent and this node has read nothing of it: the standby's copy is taken in, once, and names the origin", () => {
    const linuxbox = makeNode("linuxbox", fs);
    at(1000);
    merge(linuxbox, () => null);
    merge(linuxbox, () => null);
    expect(row(linuxbox)).toHaveLength(1);
    expect(row(linuxbox)[0]).toMatchObject({ copied_from: "mini" });
  });

  it("the end to end: the mini met it and slept after the macbook copied it; linuxbox takes the identity and has the wall from the macbook's heartbeat alone", async () => {
    const mini = makeNode("mini", fs), linuxbox = makeNode("linuxbox", fs), macbook = makeNode("macbook", fs);
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini"));
    await linuxbox.holds.tick();
    let t = READ_EVERY_MS + 2000;
    at(t);
    await linuxbox.holds.tick();
    t = HOLD_MS + 20_000;
    at(t);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    for (let i = 0; i < 3; i++) {
      t += 40_000;
      at(t);
      beat(fs, "macbook", t, macbook.holds.heartbeatFields());
      await linuxbox.holds.tick();
    }
    expect(row(linuxbox)).toHaveLength(1);
    expect(row(linuxbox)[0]).toMatchObject({ copied_from: "mini" });
    void mini;
  });

  it("the end to end, the origin alive: the mini beats after the wall without listing it, so the macbook's copy is not taken in by linuxbox", async () => {
    const mini = makeNode("mini", fs), linuxbox = makeNode("linuxbox", fs), macbook = makeNode("macbook", fs);
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini"));
    await linuxbox.holds.tick();
    let t = READ_EVERY_MS + 2000;
    at(t);
    await linuxbox.holds.tick();
    t = HOLD_MS + 20_000;
    at(t);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    for (let i = 0; i < 3; i++) {
      t += 40_000;
      at(t);
      beat(fs, "macbook", t, macbook.holds.heartbeatFields());
      beat(fs, "mini", t, mini.holds.heartbeatFields());
      await linuxbox.holds.tick();
    }
    expect(row(linuxbox)).toEqual([]);
    // Not taken in and closed again (AW1) at every pass: never taken in.
    expect(adopted(linuxbox)).toBe(0);
  });

  it("closed here: it had that very wall (the same node and moment) and it was closed: not taken in again", () => {
    const linuxbox = makeNode("linuxbox", fs);
    at(1000);
    merge(linuxbox, () => null);
    linuxbox.registry.resolveChallengeAs(row(linuxbox)[0]!.id, "human");
    merge(linuxbox, () => null);
    expect(row(linuxbox)).toEqual([]);
  });

  it("a clearing's record by the origin names it: not taken in; a record of another wall or by another machine does not", () => {
    const linuxbox = makeNode("linuxbox", fs);
    at(1000);
    linuxbox.registry.store.noteWallClearing({ identity: "gsearch", metOn: "mini", wall: "domain:google.com", detectedAt: met + 5, at: BASE, how: "probe", by: "mini" });
    linuxbox.registry.store.noteWallClearing({ identity: "gsearch", metOn: "mini", wall: "domain:google.com", detectedAt: met, at: BASE, how: "probe", by: "linuxbox" });
    merge(linuxbox, () => null);
    expect(row(linuxbox)).toHaveLength(1);
    const other = makeNode("macbook", fs);
    other.registry.store.noteWallClearing({ identity: "gsearch", metOn: "mini", wall: "domain:google.com", detectedAt: met, at: BASE, how: "probe", by: "mini" });
    merge(other, () => null);
    expect(row(other)).toEqual([]);
  });

  it("the origin's own heartbeat, written after the wall's moment, no longer lists it: not taken in; one that still lists it, or was written before the wall, does not say so", () => {
    const listed = (at: number, key: Record<string, unknown>) => () => ({ at, listed: key });
    const a = makeNode("linuxbox", fs);
    at(1000);
    merge(a, listed(BASE, {}));
    expect(row(a)).toEqual([]);
    const b = makeNode("linuxbox", fs);
    merge(b, listed(BASE, { "domain:google.com": pause }));
    expect(row(b)).toHaveLength(1);
    const c = makeNode("linuxbox", fs);
    merge(c, listed(met - 5000, {}));
    expect(row(c)).toHaveLength(1);
    const d = makeNode("linuxbox", fs);
    merge(d, listed(BASE, { "domain:google.com": { ...pause, detectedAt: met + 7000 } }));
    expect(row(d)).toEqual([]);
  });
});

describe("the holder's word, the manager's condition 2", () => {
  const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "mini" };
  it("a holder that changes in between: the copy was listed by C, B's first document does not list it yet: it stays, B must have listed it itself", () => {
    const macbook = makeNode("macbook", fs);
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini"));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": pause }));
    for (const updated of [40_000, 70_000, 100_000, 130_000]) {
      at(updated);
      macbook.state.reconcile("gsearch", docOf("mini2", [], {}, BASE + updated));
    }
    expect(row(macbook)).toHaveLength(1);
  });
  it("a document that could not be read whole says nothing; a stop that waits for his look is closed by a record only", async () => {
    const macbook = makeNode("macbook", fs);
    const id = macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini")) as unknown;
    void id;
    const rowId = row(macbook)[0]!.id;
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": pause }));
    for (const updated of [40_000, 70_000, 100_000]) {
      at(updated);
      macbook.state.reconcile("gsearch", { ...(docOf("linuxbox", [], {}, BASE + updated) as object), holdUntil: BASE + 900_000, countsUnread: true } as never);
    }
    expect(row(macbook)).toHaveLength(1);
    macbook.store.noteWallProbe(rowId, 9, new Date(BASE));
    for (const updated of [130_000, 160_000, 190_000]) {
      at(updated);
      macbook.state.reconcile("gsearch", { ...(docOf("linuxbox", [], {}, BASE + updated) as object), holdUntil: BASE + 900_000 } as never);
    }
    expect(row(macbook)).toHaveLength(1);
  });
});

describe("nothing is looser", () => {
  it("a `login` wall is never closed by the holder's word nor by a record", async () => {
    const macbook = makeNode("macbook", fs);
    const pause = { until: BASE + 3_600_000, reason: "login on google.com", ladderStep: 0, kind: "login", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "mini" };
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["login"] as never, "mini"));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [], { "domain:google.com": pause }));
    at(40_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [{ metOn: "mini", wall: "domain:google.com", detectedAt: BASE - 1000, at: BASE + 10_000, how: "look", by: "mini" }], {}));
    expect(row(macbook)).toHaveLength(1);
  });

  it("with two machines a wall copied from the holder closes as before (AW1), and the holder's own word needs no `seen` mark", async () => {
    const mini = makeNode("mini", fs, ["mini", "linuxbox"]);
    const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "linuxbox" };
    mini.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "linuxbox"));
    at(30_000);
    mini.state.reconcile("gsearch", docOf("linuxbox", [], {}));
    expect(row(mini)).toHaveLength(0);
  });
});

// The documents below are built by hand: a wall ended on the machine that met it, by a refresh or a sign-in, writes no record today (a `look` or a passed probe does).
describe("a copy closes on a clearing's record, on a machine that is not the holder (the records are built by hand)", () => {
  const rec = (detected: number, over: Partial<Rec> = {}): Rec => ({ metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 20_000, how: "probe", by: "mini", ...over });
  async function copy() {
    const macbook = makeNode("macbook", fs);
    const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: BASE - 1000, metOn: "mini" };
    macbook.registry.store.insertChallenge(newChallengeFrom("gsearch", pause as never, ["captcha"] as never, "mini"));
    return { macbook, id: row(macbook)[0]!.id, detected: BASE - 1000 };
  }
  it("the record of the node it was copied from, naming that very wall: closed `auto`", async () => {
    const { macbook, id, detected } = await copy();
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [rec(detected)]));
    expect(macbook.store.challenge(id)!.resolution).toBe("auto");
  });
  it("not a record of another wall (another moment), nor of another node, nor one made by another machine (a clearing of its own copy), nor one earlier than the wall", async () => {
    const { macbook, detected } = await copy();
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [rec(detected + 5000), rec(detected, { metOn: "macbook" }), rec(detected, { by: "linuxbox" }), rec(detected, { at: detected - 1 })]));
    expect(row(macbook)).toHaveLength(1);
  });
  it("a stop that waits for his look is closed only by a look, as for a wall met here", async () => {
    const { macbook, id, detected } = await copy();
    macbook.store.noteWallProbe(id, 9, new Date(BASE));
    at(30_000);
    macbook.state.reconcile("gsearch", docOf("linuxbox", [rec(detected, { at: BASE + 10_000 })]));
    expect(macbook.store.challenge(id)!.resolved_at).toBeNull();
    macbook.state.reconcile("gsearch", docOf("linuxbox", [rec(detected, { at: BASE + 10_000, how: "look" })]));
    expect(macbook.store.challenge(id)!.resolution).toBe("auto");
  });
});

describe("CW1's second reading (the Linux worker's probes P1, P2, P5, P7, P8 made real)", () => {
  const PAUSE = (detected: number, over: Record<string, unknown> = {}) => ({ until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind: "captcha", origin: WALL.split("?")[0], detectedAt: detected, metOn: "mini", ...over });
  const WHO = ["mini", "linuxbox", "macbook"] as const;
  const rows = (n: { mini: Node; linuxbox: Node; macbook: Node }) => Object.fromEntries(WHO.map((k) => [k, row(n[k]).length]));
  const waitForLook = async (n: { mini: Node; linuxbox: Node; macbook: Node }) => {
    const { wallState } = await import("../src/challenge/ladder.ts");
    for (const k of WHO) {
      const r = row(n[k])[0]!;
      for (let p = 1; p <= 12; p++) n[k].store.noteWallProbe(r.id, p, new Date(BASE + 1000));
      expect((wallState(row(n[k])[0]! as never, Date.now()) as { ownerMustLook?: boolean }).ownerMustLook).toBe(true);
    }
  };

  describe("2: a `look` closes a copy whoever wrote it", () => {
    it("the owner looks on the holder's copy: the origin's row, the holder's and the third machine's copy all close (end to end, a record the look writes itself)", async () => {
      const n = await three();
      let t = n.t;
      await waitForLook(n);
      for (let i = 0; i < 2; i++) {
        t += READ_EVERY_MS + 1000;
        await round(n, t);
      }
      expect(rows(n)).toEqual({ mini: 1, linuxbox: 1, macbook: 1 });
      n.linuxbox.registry.resolveChallengeAs(row(n.linuxbox)[0]!.id, "human", undefined, { record: "look" });
      for (let i = 0; i < 40 && Object.values(rows(n)).some((c) => c > 0); i++) {
        t += READ_EVERY_MS + 1000;
        await round(n, t);
      }
      expect(rows(n)).toEqual({ mini: 0, linuxbox: 0, macbook: 0 });
    });

    it("by hand: a look record by the holder closes a copy whose wall waits for it, and a probe's record by the holder still does not (`auto` stays as strict)", async () => {
      const macbook = makeNode("macbook", fs);
      const detected = BASE - 1000;
      macbook.store.insertChallenge(newChallengeFrom("gsearch", PAUSE(detected) as never, ["captcha"] as never, "mini"));
      const id = row(macbook)[0]!.id;
      macbook.store.noteWallProbe(id, 9, new Date(BASE));
      const rec = (over: Partial<Rec>): Rec => ({ metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: BASE + 10_000, how: "look", by: "linuxbox", ...over });
      at(30_000);
      macbook.state.reconcile("gsearch", docOf("linuxbox", [rec({ how: "probe" })]));
      expect(macbook.store.challenge(id)!.resolved_at).toBeNull();
      macbook.state.reconcile("gsearch", docOf("linuxbox", [rec({})]));
      expect(macbook.store.challenge(id)!.resolution).toBe("auto");
      // Not another wall's look, nor one of another origin.
      const other = makeNode("macbook", fs);
      other.store.insertChallenge(newChallengeFrom("gsearch", PAUSE(detected) as never, ["captcha"] as never, "mini"));
      other.state.reconcile("gsearch", docOf("linuxbox", [rec({ detectedAt: detected + 5000 }), rec({ metOn: "macbook" })]));
      expect(row(other)).toHaveLength(1);
    });
  });

  describe("1: the origin no longer governs the identity", () => {
    async function holder() {
      const linuxbox = makeNode("linuxbox", fs);
      for (const ms of [0, 30_000, 60_000, 90_000, 120_000, 150_000]) {
        at(ms);
        await linuxbox.holds.tick();
      }
      return linuxbox;
    }
    const macbookLists = { governs: ["gsearch"], standbyPauses: { gsearch: { "domain:google.com": PAUSE(BASE + 100_000) } } };

    it("its heartbeat lists nothing of it because it governs none of it: the macbook's copy of its wall is taken in; where it still governs it and lists nothing, it is not (as before)", async () => {
      const gone = await holder();
      beat(fs, "mini", 150_000, { governs: ["anon"], standbyPauses: {} });
      beat(fs, "macbook", 150_000, macbookLists);
      at(165_000);
      await gone.holds.tick();
      expect(gone.holds.held("gsearch")).toBe(true);
      expect(row(gone)).toHaveLength(1);

      fs = new FakeFirestore();
      const still = await holder();
      beat(fs, "mini", 150_000, { governs: ["gsearch"], standbyPauses: {} });
      beat(fs, "macbook", 150_000, macbookLists);
      at(165_000);
      await still.holds.tick();
      expect(row(still)).toHaveLength(0);
      // An older build's heartbeat (no `governs`) is as before: it speaks.
      fs = new FakeFirestore();
      const older = await holder();
      beat(fs, "mini", 150_000, { standbyPauses: {} });
      beat(fs, "macbook", 150_000, macbookLists);
      at(165_000);
      await older.holds.tick();
      expect(row(older)).toHaveLength(0);
    });

    it("the same for a copy this node holds from it (AW1): a heartbeat that lists nothing, of a node that governs none of it, closes nothing; one that governs it does", async () => {
      for (const [governs, closed] of [[["anon"], false], [["gsearch"], true], [undefined, true]] as const) {
        fs = new FakeFirestore();
        const linuxbox = await holder();
        linuxbox.store.insertChallenge(newChallengeFrom("gsearch", PAUSE(BASE - 1000) as never, ["captcha"] as never, "mini"));
        expect(row(linuxbox)).toHaveLength(1);
        beat(fs, "mini", 150_000, { ...(governs ? { governs } : {}), standbyPauses: {} });
        at(165_000);
        await linuxbox.holds.tick();
        expect(row(linuxbox).length === 0, JSON.stringify(governs)).toBe(closed);
      }
    });
  });

  describe("3: two documents in a row start again when any holder lists the wall in between", () => {
    function setup() {
      const linuxbox = makeNode("linuxbox", fs);
      const detected = BASE - 60_000;
      linuxbox.store.insertChallenge(newChallengeFrom("gsearch", { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: detected } as never, ["captcha"] as never, "studio"));
      const pause = { "domain:google.com": PAUSE(detected, { metOn: "studio" }) };
      return (holder: string, listed: boolean, up: number) => {
        linuxbox.state.reconcile("gsearch", docOf(holder, undefined, listed ? pause : {}, BASE + up));
        return row(linuxbox).length;
      };
    }
    it("macbook lists it, leaves it out once, linuxbox's list it, macbook leaves it out once: it stays; two in a row of the same holder close it", () => {
      const step = setup();
      expect([step("macbook", true, 1000), step("macbook", false, 2000), step("mini", true, 3000), step("mini", true, 4000), step("macbook", false, 5000)]).toEqual([1, 1, 1, 1, 1]);
      expect([step("macbook", false, 6000)]).toEqual([0]);
    });
    it("without a listing in between it closes at the second document, as before", () => {
      const step = setup();
      expect([step("macbook", true, 1000), step("macbook", false, 2000), step("macbook", false, 3000)]).toEqual([1, 1, 0]);
    });
  });

  describe("what is left as it was (P3, P7, P8)", () => {
    it("P8: the holder's copy closes by a refresh with no record while the origin is off: the other copies close with it, and the origin's word brings the wall back if it still stands", async () => {
      const n = await three();
      let t = n.t;
      n.linuxbox.registry.resolveChallengeAs(row(n.linuxbox)[0]!.id, "auto", "a refresh of the profile");
      const seen: Record<string, number>[] = [];
      for (let i = 0; i < 6; i++) {
        t += READ_EVERY_MS + 1000;
        at(t);
        beat(fs, "macbook", t, n.macbook.holds.heartbeatFields());
        await n.linuxbox.holds.tick();
        await n.macbook.holds.tick();
        seen.push(rows(n));
      }
      expect(seen.at(-1)).toEqual({ mini: 1, linuxbox: 0, macbook: 0 });
      for (let i = 0; i < 6; i++) {
        t += READ_EVERY_MS + 1000;
        await round(n, t);
      }
      expect(rows(n)).toEqual({ mini: 1, linuxbox: 1, macbook: 0 });
    });
  });
});

describe("card WL3: a page that comes through writes no record, three machines (contract multi-node §11.6b)", () => {
  // The two paths that write a record (registry `resolveChallengeAs` with `record`, and the seat's `#noteSeatClearing`) write `metOn` = the node a closed copy was copied from, or "" for a seat,
  // and `by` = the node that closed it: never the same node, so no record by the origin about its own wall exists in a real run, and CW1's `r.by === origin` is reached by hand-built records alone.
  const everyRecord = (n: { mini: Node; linuxbox: Node; macbook: Node }) => [n.mini, n.linuxbox, n.macbook].flatMap((node) => node.store.wallClearings("gsearch", 0));
  const PAGE = "https://www.google.com/search?q=a";

  it("the wall ends on its origin by a navigation: both copies still end by the listing (closing 6), and nothing is recorded by anyone", async () => {
    const n = await three();
    let t = n.t;
    expect(n.mini.registry.autoResolve("gsearch", PAGE, 200)?.resolution).toBe("auto");
    for (let i = 0; i < 8; i++) {
      t += READ_EVERY_MS + 1000;
      await round(n, t);
    }
    expect(row(n.mini)).toEqual([]);
    expect(row(n.linuxbox)).toEqual([]);
    expect(row(n.macbook)).toEqual([]);
    expect(everyRecord(n)).toEqual([]);
    const closed = n.macbook.store.recentEvents(200).map((e) => e.msg).join("\n");
    expect(closed).toMatch(/hold document of linuxbox no longer lists this copy of a wall met on mini/);
  });

  it("a navigation on a copy ends that copy and nothing else: the origin and the other copy stand, the copy is not taken in again, and no record by a `probe` or by the origin is written", async () => {
    const n = await three();
    let t = n.t;
    expect(n.macbook.registry.autoResolve("gsearch", PAGE, 200)?.copied_from).toBe("mini");
    for (let i = 0; i < 6; i++) {
      t += READ_EVERY_MS + 1000;
      await round(n, t);
    }
    expect(row(n.macbook)).toEqual([]);
    expect(row(n.mini)).toHaveLength(1);
    expect(row(n.linuxbox)).toHaveLength(1);
    const records = everyRecord(n);
    expect(records.filter((r) => r.how === "probe")).toEqual([]);
    expect(records.filter((r) => r.by === r.metOn)).toEqual([]);
    expect(records).toEqual([]);
  });

  it("his look on the holder's copy still ends the origin's wall and the other copy (§11.6)", async () => {
    const n = await three();
    let t = n.t;
    n.linuxbox.registry.resolveChallengeAs(row(n.linuxbox)[0]!.id, "human", undefined, { record: "look" });
    for (let i = 0; i < 8; i++) {
      t += READ_EVERY_MS + 1000;
      await round(n, t);
    }
    expect(row(n.mini)).toEqual([]);
    expect(row(n.macbook)).toEqual([]);
    const records = everyRecord(n);
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r) => r.how === "look" && r.by !== r.metOn)).toBe(true);
  });
});
