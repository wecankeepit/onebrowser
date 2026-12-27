/**
 * Card AW1 (23 December 2026): a check copied from the other node closes here when that node says it is gone.
 *
 * tapesearch's `captcha` of 15:40:15Z on the mini was copied from linuxbox's document; the owner cleared it on linuxbox at 16:27:52Z; it still stood on the
 * mini, whose own session was fine. A copied wall, with nothing seen on this node itself, closes (`auto`) when the node it came from stops listing it in a
 * fresh heartbeat or in its hold document. One this node has met itself stays.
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

describe("a wall copied from the other node", () => {
  it("is marked with the node it came from; the wall the mini met itself is not marked", async () => {
    const { mini } = await copied();
    expect(mini.store.openChallenges("gsearch")[0]!.copied_from ?? null).toBeNull();
  });

  it("closes as `auto` when that node's fresh heartbeat no longer lists it", async () => {
    const { mini, linuxbox, id } = await copied();
    // The owner clears it on the mini; the mini's next heartbeat has no stop for gsearch.
    mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    beat(fs, "mini", t, mini.holds.heartbeatFields());
    await renew(linuxbox, t);
    const row = linuxbox.store.challenge(id)!;
    expect(row.resolved_at).not.toBeNull();
    expect(row.resolution).toBe("auto");
    expect(linuxbox.store.openChallenges("gsearch")).toEqual([]);
  });

  it("stays while that node's fresh heartbeat still lists it", async () => {
    const { mini, linuxbox, id } = await copied();
    const t = HOLD_MS + 70_000;
    beat(fs, "mini", t, mini.holds.heartbeatFields());
    expect(Object.keys((mini.holds.heartbeatFields() as any).standbyPauses["gsearch"])).toEqual(["domain:google.com"]);
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolved_at).toBeNull();
  });

  it("stays when that node's heartbeat is stale or missing: a node that stopped beating says nothing", async () => {
    const { mini, linuxbox, id } = await copied();
    const mini_gone = () => mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    mini_gone(); // the wall is gone on the mini, but its last word is old
    beat(fs, "mini", 10_000, {}); // after the wall was met, but far older than the 120 s the other nodes wait
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolved_at).toBeNull();
  });

  it("stays when the heartbeat is fresh but was written before the wall was met (it cannot speak of what came after)", async () => {
    const { mini, linuxbox, id } = await copied();
    mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    // A second wall copied from the mini, met 10 s before now; the mini's heartbeat is 30 s old and says nothing of it.
    const later = newChallengeFrom("gsearch", { until: BASE + t + 3_600_000, reason: "x", ladderStep: 0, kind: "cf_challenge", origin: "https://other.example/x", detectedAt: BASE + t - 10_000 }, ["captcha", "cf_challenge"] as never, "mini");
    linuxbox.store.insertChallenge(later);
    beat(fs, "mini", t - 30_000, {});
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(later.id)!.resolved_at).toBeNull();
    expect(linuxbox.store.challenge(id)!.resolution).toBe("auto");
  });

  it("is also marked when taken in from a standby's heartbeat, and closes when that standby stops listing it", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    // The mini, a standby, meets a check of its own and says so in its heartbeat.
    const own = mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: WALL, reason: "a check", during: "session" });
    await flush();
    beat(fs, "mini", 60_000, mini.holds.heartbeatFields());
    await renew(linuxbox, 60_000);
    const [taken] = linuxbox.store.openChallenges("gsearch");
    expect(taken).toMatchObject({ kind: "captcha", copied_from: "mini" });
    mini.store.resolveChallenge(own.id, "human");
    beat(fs, "mini", 100_000, mini.holds.heartbeatFields());
    await renew(linuxbox, 100_000);
    expect(linuxbox.store.challenge(taken!.id)!.resolution).toBe("auto");
  });

  it("stays once this node has met the wall itself, though the other node no longer lists it", async () => {
    const { mini, linuxbox, id } = await copied();
    // Linuxbox's own session meets the same check: the row is the same one, and is now this node's own as well.
    linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?again`, reason: "a check", during: "session" });
    expect(linuxbox.store.challenge(id)!.copied_from ?? null).toBeNull();
    mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    beat(fs, "mini", t, mini.holds.heartbeatFields());
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolved_at).toBeNull();
  });
});

describe("a copied wall and the holder's document", () => {
  const node = () => makeNode("mini", fs);
  const copy = (n: Node, from: string, detectedAt: number, kind = "captcha") => {
    const pause = { until: BASE + 3_600_000, reason: "captcha on google.com", ladderStep: 0, kind, origin: WALL, detectedAt };
    const row = newChallengeFrom("gsearch", pause, ["captcha", "cf_challenge", "login"] as never, from);
    n.store.insertChallenge(row);
    return row;
  };
  const doc = (holder: string, pauses: Record<string, unknown>, updatedAt: number) => ({
    holder,
    holdUntil: BASE + 100_000,
    updatedAt,
    counts: {},
    pauses,
    breaker: { trippedAt: null, interstitials: [] },
  }) as never;

  it("closes when the holder it came from wrote a document that does not list it, after the wall was met", () => {
    const n = node();
    const row = copy(n, "linuxbox", BASE - 3_600_000);
    n.state.reconcile("gsearch", doc("linuxbox", {}, BASE));
    expect(n.store.challenge(row.id)).toMatchObject({ resolution: "auto" });
  });

  it("stays when the document lists the wall", () => {
    const n = node();
    const row = copy(n, "linuxbox", BASE - 3_600_000);
    n.state.reconcile("gsearch", doc("linuxbox", { "domain:google.com": { until: null, reason: "x", ladderStep: 0, kind: "captcha" } }, BASE));
    expect(n.store.challenge(row.id)!.resolved_at).toBeNull();
  });

  it("stays when the wall was met after the document was written (a later fact), or the document is another node's", () => {
    const n = node();
    const later = copy(n, "linuxbox", BASE + 5000);
    n.state.reconcile("gsearch", doc("linuxbox", {}, BASE));
    expect(n.store.challenge(later.id)!.resolved_at).toBeNull();
    const other = copy(n, "linuxbox", BASE - 3_600_000);
    n.state.reconcile("gsearch", doc("thirdnode", {}, BASE));
    expect(n.store.challenge(other.id)!.resolved_at).toBeNull();
  });

  it("stays when it is this node's own (no mark), whatever the document says", () => {
    const n = node();
    const own = n.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: WALL, reason: "x", during: "session" });
    n.state.reconcile("gsearch", doc("linuxbox", {}, BASE + 1000));
    expect(n.store.challenge(own.id)!.resolved_at).toBeNull();
  });

  it("is never a `login` wall (a site profile's are each node's own), and a document with no time says nothing", () => {
    const n = node();
    const login = copy(n, "linuxbox", BASE - 3_600_000, "login");
    n.state.reconcile("gsearch", doc("linuxbox", {}, BASE));
    expect(n.store.challenge(login.id)!.resolved_at).toBeNull();
    const row = copy(n, "linuxbox", BASE - 3_600_000);
    n.state.reconcile("gsearch", { ...(doc("linuxbox", {}, BASE) as object), updatedAt: null } as never);
    expect(n.store.challenge(row.id)!.resolved_at).toBeNull();
  });
});


/**
 * The manager's two faults (23 December 2026), as sequences over real `Holds` with a real heartbeat between them (the fake Firestore holds each node's
 * heartbeat as `heartbeatFields()` writes it): a heartbeat speaks only after this node took the hold; and a wall comes back to the node that met it never.
 */
const publish = (fs: FakeFirestore, node: Node, ms: number) => beat(fs, node.name, ms, node.holds.heartbeatFields());
const openOf = (node: Node) => node.store.openChallenges("gsearch");
const sec = (n: number) => n * 1000;

describe("a hand-over with the wall open (fault 1: a heartbeat written while the other node held it says nothing)", () => {
  it("linuxbox holds with a captcha and hands the hold to the mini: the wall stands at the mini's first renewal, before and after linuxbox's next beat, until linuxbox clears it", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    at(0);
    await linuxbox.holds.tick();
    linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?x`, reason: "a check", during: "session" });
    await flush();
    // linuxbox's heartbeat while it holds the identity: fresh, written after the wall was met, and leaving the held identity out.
    at(sec(10));
    publish(fs, linuxbox, sec(10));
    expect((linuxbox.holds.heartbeatFields() as any).standbyPauses["gsearch"]).toBeUndefined();
    at(sec(20));
    await linuxbox.holds.release("gsearch");
    at(sec(25));
    await mini.holds.tick();
    expect(mini.holds.held("gsearch")).toBe(true);
    const [copy] = openOf(mini);
    expect(copy).toMatchObject({ kind: "captcha", copied_from: "linuxbox" });

    // The mini's first renewal, before linuxbox's next beat: the old beat (10 s) was written while linuxbox still held the identity.
    await renew(mini, sec(70));
    expect(mini.store.challenge(copy!.id)!.resolved_at).toBeNull();

    // After linuxbox's next beat, as a standby, which lists the wall: still there.
    publish(fs, linuxbox, sec(80));
    await renew(mini, sec(115));
    expect(mini.store.challenge(copy!.id)!.resolved_at).toBeNull();
    expect(openOf(mini)).toHaveLength(1);

    // The owner clears it on linuxbox; its next beat lists nothing; the mini's next renewal closes the copy, as `auto`.
    linuxbox.store.resolveChallenge(openOf(linuxbox)[0]!.id, "human");
    publish(fs, linuxbox, sec(120));
    await renew(mini, sec(160));
    expect(mini.store.challenge(copy!.id)).toMatchObject({ resolution: "auto" });
  });

  it("a heartbeat written within the clock margin of the take says nothing; one written after it does", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    at(0);
    await linuxbox.holds.tick();
    linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?x`, reason: "a check", during: "session" });
    await flush();
    at(sec(20));
    await linuxbox.holds.release("gsearch");
    at(sec(25)); // the mini takes the hold here
    await mini.holds.tick();
    const [copy] = openOf(mini);
    linuxbox.store.resolveChallenge(openOf(linuxbox)[0]!.id, "human");
    beat(fs, "linuxbox", sec(25) + CLOCK_MARGIN_MS - 1, { standbyPauses: {} });
    await renew(mini, sec(70));
    expect(mini.store.challenge(copy!.id)!.resolved_at).toBeNull();
    beat(fs, "linuxbox", sec(25) + CLOCK_MARGIN_MS, { standbyPauses: {} });
    await renew(mini, sec(115));
    expect(mini.store.challenge(copy!.id)).toMatchObject({ resolution: "auto" });
  });

  it("an older build's heartbeat (no `standbyPauses` field) says nothing, however fresh", async () => {
    const { mini, linuxbox, id } = await copied();
    mini.store.resolveChallenge(mini.store.openChallenges("gsearch")[0]!.id, "human");
    const t = HOLD_MS + 70_000;
    fs.setHeartbeat("owner", "mini", { lastSeen: new Date(BASE + t).toISOString() });
    await renew(linuxbox, t);
    expect(linuxbox.store.challenge(id)!.resolved_at).toBeNull();
  });
});

describe("a cleared wall does not come back (fault 2: a copy is not the copier's own)", () => {
  it("the mini met it, linuxbox copied it, he clears it on the mini: the mini never takes it in again, and linuxbox's copy closes", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    at(0);
    await mini.holds.tick();
    const own = mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?x`, reason: "a check", during: "session" });
    await flush();
    at(sec(10));
    await mini.holds.release("gsearch");
    at(sec(15));
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    const [copy] = openOf(linuxbox);
    expect(copy).toMatchObject({ copied_from: "mini" });

    // The owner clears it on the mini. linuxbox lists its copy as "met on the mini".
    mini.store.resolveChallenge(own.id, "human");
    at(sec(20));
    await linuxbox.holds.release("gsearch");
    const doc = fs.docs.get("users/owner/bridge/v1/holds/gsearch")!.data as any;
    expect(doc.pauses["domain:google.com"]).toMatchObject({ metOn: "mini" });
    publish(fs, linuxbox, sec(25));
    expect((linuxbox.holds.heartbeatFields() as any).standbyPauses["gsearch"]["domain:google.com"]).toMatchObject({ metOn: "mini" });

    // The mini takes the hold back and renews twice, reading linuxbox's heartbeat each time: the wall is not its own to take in.
    at(sec(30));
    await mini.holds.tick();
    expect(mini.holds.held("gsearch")).toBe(true);
    expect(openOf(mini)).toEqual([]);
    publish(fs, linuxbox, sec(60));
    await renew(mini, sec(80));
    publish(fs, linuxbox, sec(100));
    await renew(mini, sec(125));
    expect(openOf(mini)).toEqual([]);
    expect(mini.store.openChallenges("gsearch", )).toEqual([]);

    // linuxbox, a standby now, reads the mini's document, which does not list the wall: its copy closes (the mini's word).
    at(sec(140));
    await linuxbox.holds.tick();
    expect(linuxbox.store.challenge(copy!.id)).toMatchObject({ resolution: "auto" });
    expect(openOf(linuxbox)).toEqual([]);
  });

  it("three nodes: a copy that came through a third node is closed only by the node that met the wall", async () => {
    const nodes = ["mini", "linuxbox", "mbp"];
    const mini = makeNode("mini", fs, nodes);
    const linuxbox = makeNode("linuxbox", fs, nodes);
    const mbp = makeNode("mbp", fs, nodes);
    at(0);
    await mini.holds.tick();
    const own = mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?x`, reason: "a check", during: "session" });
    await flush();
    at(sec(10));
    await mini.holds.release("gsearch");
    at(sec(15));
    await linuxbox.holds.tick();
    expect(openOf(linuxbox)[0]).toMatchObject({ copied_from: "mini" });
    at(sec(20));
    await linuxbox.holds.release("gsearch");
    at(sec(25));
    await mbp.holds.tick();
    expect(mbp.holds.held("gsearch")).toBe(true);
    // The mbp got it from linuxbox's document, and knows it was the mini that met it.
    const [copy] = openOf(mbp);
    expect(copy).toMatchObject({ kind: "captcha", copied_from: "mini" });

    // linuxbox, a standby with its own copy, does not list... it lists it (its copy is open), as the mini's. The mini still lists its own.
    publish(fs, linuxbox, sec(30));
    publish(fs, mini, sec(30));
    await renew(mbp, sec(75));
    expect(mbp.store.challenge(copy!.id)!.resolved_at).toBeNull();

    // linuxbox's copy goes (say it closed it by hand): its word says nothing of the mini's wall. The mbp's copy stays: only the mini's word closes it.
    linuxbox.store.resolveChallenge(openOf(linuxbox)[0]!.id, "human");
    publish(fs, linuxbox, sec(80));
    publish(fs, mini, sec(80));
    await renew(mbp, sec(120));
    expect(mbp.store.challenge(copy!.id)!.resolved_at).toBeNull();

    // The owner clears it on the mini; the mini's word no longer lists it: now the mbp's copy closes. linuxbox's heartbeat (listing nothing) changed nothing before.
    mini.store.resolveChallenge(own.id, "human");
    publish(fs, mini, sec(125));
    publish(fs, linuxbox, sec(125));
    await renew(mbp, sec(165));
    expect(mbp.store.challenge(copy!.id)).toMatchObject({ resolution: "auto" });
  });

  it("a pause from an older build (no `metOn`) is taken in as before and nothing closes it", () => {
    const n = makeNode("mini", fs);
    n.state.mergeStandby("gsearch", {}, { "domain:google.com": { until: BASE + 3_600_000, reason: "x", ladderStep: 0, kind: "captcha", origin: WALL, detectedAt: BASE - 60_000 } }, BASE);
    const [row] = n.store.openChallenges("gsearch");
    expect(row).toBeDefined();
    expect(row!.copied_from ?? null).toBeNull();
    n.state.clearedOnOrigin("gsearch", "linuxbox", {}, BASE + 1000, "heartbeat");
    expect(n.store.challenge(row!.id)!.resolved_at).toBeNull();
  });
});
