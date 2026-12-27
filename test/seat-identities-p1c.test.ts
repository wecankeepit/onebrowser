/**
 * Card P1c (contract multi-node §14.2): the three web seats as hold identities (`seat-chatgpt`, `seat-gemini`, `seat-claude`), what their hold carries
 * (a site's turns, its own limit and check, the long runs' stop), what the claim gate and the catalog say, and the Archive's ended stop carried in
 * its hold (the H3 gap). Fixtures only: no browser, no socket. No `seat-*` is in any config; these tests govern them by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState, SEAT_ADOPTED_KEY, SEAT_COUNT_KEY, SEAT_LONG_KEY } from "../src/holds/state.ts";
import { identitiesFor, makeClaimGate } from "../src/holds/gate.ts";
import { SEAT_IDENTITY, SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { ARCHIVE_PAUSE_KEY, ARCHIVE_PAUSE_MS, ARCHIVE_RECOVERED, ARCHIVE_REPEAT_PAUSE_MS, HOME_ARCHIVE } from "../src/home-archive/index.ts";
import { catalogSites } from "../src/consumers/googlong/seat.ts";
import { SEAT_SITES, type SeatSite } from "../src/seats/catalog.ts";
import { catalogFrom, type OpenRouterRow, type SeatCatalog } from "../src/seats/catalog.ts";
import { answer as readingAnswer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const SEATS = Object.values(SEAT_IDENTITY);
const IDENTITIES = ["anon", "gsearch", "abcd-video", HOME_ARCHIVE, ...SEATS];
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const turn = (store: Store, site: SeatSite, ms: number, id = `r${ms}`) => store.startSeatTurn({ requestId: id, site, mode: "chat", inputChars: 1, inputFnv: 1, method: "type", pieces: 1 }, new Date(BASE + ms));

const AT = "2026-11-10T23:45:00Z";
const TABLE: OpenRouterRow[] = [{ site: "claude.ai", names: "Haiku 5.5", openrouter: "test/claude-haiku-5.5" }];
const catalogOf = (site: string): SeatCatalog => catalogFrom(fromSecondReading(readingAnswer(`second-${site}`)), AT, { openrouter: TABLE, levels: {} })!.catalog;
/** The site read by the owner's hand in this node's Chrome: controls found (`good`), or none. */
const read = (store: Store, site: SeatSite, good = true, readAt = AT) =>
  store.putSeatCatalog({ site, readAt, catalog: catalogOf(site), dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: good ? { box: true, send: true, modelButton: true, temporaryOn: false } : { box: false, send: false, modelButton: false, temporaryOn: false } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

/** `signedIn`: this node's Chrome has been read on all three sites with their controls found (a seat's hold is taken only by such a node). */
function makeNode(name: string, fs: FakeFirestore, identities = IDENTITIES, signedIn = true) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities, peers: ["mini", "linuxbox"].filter((n) => n !== name) };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => identities,
    prefer: () => ({}),
    peers: () => ["mini", "linuxbox"].filter((n) => n !== name),
    ready: () => true,
    record: () => {},
  });
  registry.setHolds(holds);
  if (signedIn) for (const site of SEAT_SITES) read(registry.store, site);
  return { name, registry, holds, state, store: registry.store };
}

describe("a web seat's hold: what it carries", () => {
  it("is the site's turns (this hour listed, today counted), its own limit and check, and the long runs' stop; never the sign-in, never another site's", () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    for (const ms of [-5 * HOUR, -4 * HOUR]) turn(mini.store, "claude.ai", ms);
    for (const ms of [-1_000, -600_000, -1_800_000]) turn(mini.store, "claude.ai", ms);
    turn(mini.store, "chatgpt.com", -1_000);
    mini.store.holdSeatSite("claude.ai", "challenge", null, new Date(BASE - 60_000));
    mini.store.holdSeatSite("claude.ai", "allowance", new Date(BASE + HOUR), new Date(BASE - 60_000));
    mini.store.holdSeatSite("claude.ai", "signed_out", null, new Date(BASE - 60_000));
    mini.store.markSeatLongStop("claude.ai", new Date(BASE - 30_000));
    const claude = mini.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE);
    expect(claude.counts[SEAT_COUNT_KEY]!.hour).toEqual([BASE - 1_800_000, BASE - 600_000, BASE - 1_000]);
    expect(claude.counts[SEAT_COUNT_KEY]!.day).toBe(5);
    expect(Object.keys(claude.pauses).sort()).toEqual([SEAT_LONG_KEY, "seat:allowance", "seat:challenge"]);
    expect(claude.pauses["seat:challenge"]).toMatchObject({ until: null, kind: "captcha" });
    expect(claude.pauses["seat:allowance"]).toMatchObject({ until: BASE + HOUR, kind: "rate_limit" });
    expect(claude.pauses[SEAT_LONG_KEY]).toMatchObject({ until: null });
    const chatgpt = mini.state.snapshot(SEAT_IDENTITY["chatgpt.com"], BASE);
    expect(chatgpt.counts[SEAT_COUNT_KEY]!.day).toBe(1);
    expect(chatgpt.pauses).toEqual({});
    expect(mini.state.snapshot(SEAT_IDENTITY["gemini.google.com"], BASE)).toMatchObject({ counts: {}, pauses: {} });
  });

  it("is taken in by the node that takes the hold: the day's budget counts the account's turns once, the stops stand, nothing is signed out, and again changes nothing", () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    for (const ms of [-5 * HOUR, -4 * HOUR, -600_000, -1_000]) turn(mini.store, "claude.ai", ms);
    // The linuxbox held it before, and the mini took that turn in when it took the hold over: the same turn is not counted twice.
    turn(linuxbox.store, "claude.ai", -300_000);
    mini.state.seed(SEAT_IDENTITY["claude.ai"], linuxbox.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE), BASE);
    mini.store.holdSeatSite("claude.ai", "challenge", null, new Date(BASE - 60_000));
    mini.store.holdSeatSite("claude.ai", "signed_out", null, new Date(BASE - 60_000));
    mini.store.markSeatLongStop("claude.ai", new Date(BASE - 30_000));
    const doc = mini.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE);
    const since = new Date(BASE - 12 * HOUR);
    expect(linuxbox.store.countSeatTurnsSince(since)).toBe(1);
    linuxbox.state.seed(SEAT_IDENTITY["claude.ai"], doc, BASE);
    expect(linuxbox.store.countSeatTurnsSince(since)).toBe(5);
    linuxbox.state.seed(SEAT_IDENTITY["claude.ai"], doc, BASE);
    linuxbox.state.seed(SEAT_IDENTITY["claude.ai"], doc, BASE + 1_000);
    expect(linuxbox.store.countSeatTurnsSince(since)).toBe(5);
    // A caller's own ceiling counts only its own request ids, as before.
    expect(linuxbox.store.countSeatTurnsSince(since, "googlong:")).toBe(0);
    expect(linuxbox.store.seatSiteHolds(new Date(BASE)).map((h) => [h.site, h.kind])).toEqual([["claude.ai", "challenge"]]);
    expect(linuxbox.store.seatLongStops().map((s) => s.site)).toEqual(["claude.ai"]);
    // What it now publishes is the whole account's, and what it adopted is not said as its own standby use.
    const back = linuxbox.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE);
    expect(back.counts[SEAT_COUNT_KEY]!.day).toBe(5);
    expect(linuxbox.state.standbyUse(SEAT_IDENTITY["claude.ai"], BASE)).not.toHaveProperty(SEAT_ADOPTED_KEY);
    // A node that takes it back finds the same count.
    mini.state.seed(SEAT_IDENTITY["claude.ai"], back, BASE);
    expect(mini.store.countSeatTurnsSince(since)).toBe(5);
  });

  it("a stop that is over, or a count from another day, is not brought across", () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    mini.store.holdSeatSite("claude.ai", "allowance", new Date(BASE + 60_000), new Date(BASE - 60_000));
    const doc = mini.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE);
    linuxbox.state.seed(SEAT_IDENTITY["claude.ai"], doc, BASE + 120_000);
    expect(linuxbox.store.seatSiteHolds(new Date(BASE + 120_000))).toEqual([]);
    turn(mini.store, "claude.ai", -1_000);
    const counted = mini.state.snapshot(SEAT_IDENTITY["claude.ai"], BASE);
    linuxbox.state.seed(SEAT_IDENTITY["claude.ai"], counted, BASE + 36 * HOUR);
    expect(linuxbox.store.countSeatTurnsSince(new Date(BASE + 24 * HOUR))).toBe(0);
  });

  it("through the hold document itself: the mini's turns and stops are what the linuxbox finds when it takes over", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    for (const ms of [-2_000, -1_000]) turn(mini.store, "claude.ai", ms);
    mini.store.holdSeatSite("claude.ai", "challenge", null, new Date(BASE - 500));
    at(45_000);
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(SEAT_IDENTITY["claude.ai"]))!.data as any;
    expect(written.counts[SEAT_COUNT_KEY].hour).toHaveLength(2);
    expect(written.pauses["seat:challenge"]).toMatchObject({ until: null });
    at(170_000);
    await linuxbox.holds.tick();
    at(215_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(SEAT_IDENTITY["claude.ai"])).toBe(true);
    expect(linuxbox.store.countSeatTurnsSince(new Date(BASE - HOUR))).toBe(2);
    expect(linuxbox.store.seatSiteHolds(new Date(BASE + 215_000)).map((h) => h.kind)).toEqual(["challenge"]);
  });
});

describe("the hold's own answers (§14.2)", () => {
  it("peerHolds is true only while a live peer's hold is ahead, and never for this node's own", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    const id = SEAT_IDENTITY["claude.ai"];
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(mini.holds.peerHolds(id)).toBe(false);
    expect(linuxbox.holds.peerHolds(id)).toBe(true);
    at(300_000);
    expect(linuxbox.holds.peerHolds(id)).toBe(false);
  });

  it("seat_catalog is claimed by a node holding any of the three; a seat request by the node holding its site; and by no one else", async () => {
    const fs = new FakeFirestore();
    const other = makeNode("linuxbox", fs, ["anon", SEAT_IDENTITY["claude.ai"]]);
    const mini = makeNode("mini", fs, ["anon", "gsearch", "abcd-video", HOME_ARCHIVE, ...SEATS]);
    await other.holds.tick();
    await mini.holds.tick();
    expect(other.holds.held(SEAT_IDENTITY["claude.ai"])).toBe(true);
    expect(mini.holds.held(SEAT_IDENTITY["claude.ai"])).toBe(false);
    expect(mini.holds.held(SEAT_IDENTITY["chatgpt.com"])).toBe(true);
    const document = (route: string, body: Record<string, unknown> = {}) => ({ id: "r", route, body, status: "pending" as const, createdAt: new Date().toISOString(), deadlineAt: null });
    const gate = (node: ReturnType<typeof makeNode>) => makeClaimGate({ holds: node.holds, registry: node.registry, publishes: () => true });
    expect(identitiesFor(document("seat_catalog"), { registry: mini.registry, now: Date.now() })).toEqual(SEATS);
    // The mini holds two of the three: it answers the catalog, for those; the seat of the third is not its to take.
    expect(gate(mini)(document("seat_catalog"))).toBe(true);
    expect(gate(mini)(document("seat", { site: "chatgpt.com" }))).toBe(true);
    expect(gate(mini)(document("seat", { site: "claude.ai" }))).toBe(false);
    // The other node holds one: its catalog, and that site's seat, and nothing of the others (it governs them not, and is not the mini).
    expect(gate(other)(document("seat_catalog"))).toBe(true);
    expect(gate(other)(document("seat", { site: "claude.ai" }))).toBe(true);
    expect(gate(other)(document("seat", { site: "chatgpt.com" }))).toBe(false);
    // A node holding none of the three claims no catalog.
    const none = makeNode("linuxbox", new FakeFirestore(), ["anon"]);
    expect(gate(none)(document("seat_catalog"))).toBe(false);
  });
});

describe("seat_catalog says the sites another node holds as held elsewhere", () => {
  it("lists the others as not drivable, with no catalog, and the held ones as it always did", () => {
    const sites = catalogSites([], true, null, undefined, (site) => site !== "claude.ai");
    expect(sites.map((s) => s.site)).toEqual([...SEAT_SITES]);
    for (const s of sites.filter((x) => x.site !== "claude.ai")) expect(s).toMatchObject({ drivable: false, reason: "held elsewhere", byMode: [], catalog: null });
    expect(sites.find((s) => s.site === "claude.ai")!.reason).not.toBe("held elsewhere");
    expect(catalogSites([], true, null).every((s) => s.reason !== "held elsewhere")).toBe(true);
  });
});

describe("the Archive's ended stop rides in its hold (the H3 gap)", () => {
  async function stopped(fs: FakeFirestore) {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.homeArchive.told(429, "replay");
    await flush();
    return { mini, linuxbox };
  }

  it("a node that takes the hold after the stop has ended stops for a day, not an hour, on the first refusal", async () => {
    const fs = new FakeFirestore();
    const { mini, linuxbox } = await stopped(fs);
    expect(mini.registry.homeArchive.pausedUntil()).toBe(BASE + ARCHIVE_PAUSE_MS);
    // The stop ends; the mini renews, and its document says the stop was and is over.
    at(ARCHIVE_PAUSE_MS + 60_000);
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(HOME_ARCHIVE))!.data as any;
    expect(written.pauses[ARCHIVE_PAUSE_KEY]).toMatchObject({ until: BASE + ARCHIVE_PAUSE_MS });
    // The linuxbox takes it over (the mini goes quiet) and, refused at once, stops it for a day.
    at(ARCHIVE_PAUSE_MS + 60_000 + 130_000);
    await linuxbox.holds.tick();
    at(ARCHIVE_PAUSE_MS + 60_000 + 170_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(0);
    const now = Date.now();
    linuxbox.registry.homeArchive.told(429, "replay");
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(now + ARCHIVE_REPEAT_PAUSE_MS);
  });

  it("after an answer of another kind (recovered) the memory is gone on the next holder too: the first refusal stops it for an hour", async () => {
    const fs = new FakeFirestore();
    const { mini, linuxbox } = await stopped(fs);
    at(ARCHIVE_PAUSE_MS + 60_000);
    mini.registry.homeArchive.told(200, "replay");
    await flush();
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(HOME_ARCHIVE))!.data as any;
    expect(written.pauses[ARCHIVE_PAUSE_KEY]).toMatchObject({ until: 0, reason: ARCHIVE_RECOVERED });
    at(ARCHIVE_PAUSE_MS + 60_000 + 130_000);
    await linuxbox.holds.tick();
    at(ARCHIVE_PAUSE_MS + 60_000 + 170_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    const now = Date.now();
    linuxbox.registry.homeArchive.told(429, "replay");
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(now + ARCHIVE_PAUSE_MS);
  });

  it("an open stop is adopted as before, and an ended one never lowers a later one", () => {
    const fs = new FakeFirestore();
    const node = makeNode("linuxbox", fs);
    const archive = node.registry.homeArchive;
    archive.pause("429 on a cdx", 2 * HOUR);
    const open = archive.pausedUntil();
    node.state.seed(HOME_ARCHIVE, { counts: {}, pauses: { [ARCHIVE_PAUSE_KEY]: { until: BASE - HOUR, reason: "429", ladderStep: 0 } }, breaker: { trippedAt: null, interstitials: [] } }, BASE);
    expect(archive.pausedUntil()).toBe(open);
    archive.adoptMemory(0, ARCHIVE_RECOVERED);
    expect(archive.pausedUntil()).toBe(open);
  });
});

describe("the wiring (main.ts)", () => {
  it("hands the peer-hold answer to the runner and the queue, the held-elsewhere answer to the catalog, and lists a site drivable only where it is held", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main.match(/^ {4}peerHolds: seatPeerHolds,$/gm)).toHaveLength(2);
    expect(main).toContain("registry.holds?.peerHolds(SEAT_IDENTITY[site]) === true");
    expect(main).toContain("seatLimits(), seatPublish(), seatElsewhere),");
    expect(main).toContain("drivable: (stored) => !answersOnly() && seatDrivable(stored) && !(stored && seatElsewhere(stored.site)),");
    // The heartbeat's `surfaces` leaves out the site whose seat another node holds.
    expect(main).toContain("webHeartbeat({ store, runner: seatRunner, elsewhere: seatElsewhere,");
  });
});

describe("a web seat is taken only by a node whose own Chrome is signed in to its site (§14.2)", () => {
  const ids = ["anon", SEAT_IDENTITY["claude.ai"]];

  it("a node that has never read the site, or found no controls, or was told to sign in, says signed out and never takes the hold; one signed in does", async () => {
    const fs = new FakeFirestore();
    const node = makeNode("linuxbox", fs, ids, false);
    const id = SEAT_IDENTITY["claude.ai"];
    for (const [label, ready] of [
      ["never read", () => {}],
      ["no controls found", () => read(node.store, "claude.ai", false)],
      ["asked to sign in", () => { read(node.store, "claude.ai"); node.store.holdSeatSite("claude.ai", "signed_out", null, new Date(BASE)); }],
    ] as const) {
      ready();
      expect(node.state.signedOut(id), label).toBe(true);
      expect(node.state.mayTake(id), label).toBe(false);
      await node.holds.tick();
      expect(node.holds.held(id), label).toBe(false);
      expect(fs.docs.get(HOLD_PATH(id)), label).toBeUndefined();
    }
    expect(node.holds.heartbeatFields()["signedOut"]).toContain(id);
    node.store.clearSeatSiteHold("claude.ai", "signed_out", new Date(BASE));
    read(node.store, "claude.ai");
    expect(node.state.signedOut(id)).toBe(false);
    expect(node.state.signedIn(id, BASE)).toBe(true);
    expect(node.state.mayTake(id)).toBe(true);
    at(40_000);
    await node.holds.tick();
    expect(node.holds.held(id)).toBe(true);
    expect(node.holds.heartbeatFields()["signedOut"]).not.toContain(id);
  });

  it("a signed-out node leaves a free hold to a peer, which is alive and signed in, even with no one else to take it", async () => {
    const fs = new FakeFirestore();
    const out = makeNode("linuxbox", fs, ids, false);
    await out.holds.tick();
    expect(out.holds.held(SEAT_IDENTITY["claude.ai"])).toBe(false);
    const inn = makeNode("mini", fs, ids);
    await inn.holds.tick();
    expect(inn.holds.held(SEAT_IDENTITY["claude.ai"])).toBe(true);
  });

  // The repair: signed in once with a last reading gone wrong is not signed out (§14.1: an id in neither list says nothing, and nothing is released on it).
  const events = (n: ReturnType<typeof makeNode>, type: string) => n.registry.events.filter((e) => e.type === type);
  const dailyReading = (n: ReturnType<typeof makeNode>) => new SeatsReadingGate({ node: n.name, config: () => ({ holds: { enabled: true, identities: ids } }) as never, gate: () => null, holds: () => n.holds, now: () => Date.now() }).allows("claude.ai");

  it("signed in once, the last reading bad: neither list, may take its seat after a restart, and the daily reading then runs", async () => {
    const fs = new FakeFirestore();
    const node = makeNode("mini", fs, ids);
    const id = SEAT_IDENTITY["claude.ai"];
    read(node.store, "claude.ai", false);
    expect(node.store.seatControlsFoundAt("claude.ai")).not.toBeNull();
    expect(node.state.signedOut(id)).toBe(false);
    expect(node.state.signedIn(id, BASE)).toBe(false);
    expect(node.state.mayTake(id)).toBe(true);
    // A restart: a new node over the same store reads the same rows. It is alone, so it takes its seat, and the reading is asked for only now.
    expect(dailyReading(node)).toBe(false);
    await node.holds.tick();
    expect(node.holds.held(id)).toBe(true);
    expect(dailyReading(node)).toBe(true);
    const fields = node.holds.heartbeatFields();
    expect(fields["signedOut"]).not.toContain(id);
    expect(fields["signedIn"]).not.toContain(id);
  });

  it("the same with a signed-in peer alive: the peer keeps the hold and this node is released from nothing and releases nothing; it takes the hold when the peer is gone", async () => {
    const fs = new FakeFirestore();
    const peer = makeNode("linuxbox", fs, ids);
    const node = makeNode("mini", fs, ids);
    const id = SEAT_IDENTITY["claude.ai"];
    read(node.store, "claude.ai", false);
    await peer.holds.tick();
    at(1_000);
    await node.holds.tick();
    expect(peer.holds.held(id)).toBe(true);
    expect(node.holds.held(id)).toBe(false);
    expect(node.holds.heartbeatFields()["signedOut"]).not.toContain(id);
    expect(node.holds.heartbeatFields()["signedIn"]).not.toContain(id);
    // The peer stops renewing: the hold lapses, and this node takes it.
    at(300_000);
    await node.holds.tick();
    at(345_000);
    await node.holds.tick();
    expect(node.holds.held(id)).toBe(true);
    // The other way round: a holder that is "unsure" is not released to a peer on that account, however long it lasts.
    const holder = makeNode("mini", new FakeFirestore(), ids);
    read(holder.store, "claude.ai", false);
    await holder.holds.tick();
    at(1_000_000);
    await holder.holds.tick();
    at(1_700_000);
    await holder.holds.tick();
    expect(holder.holds.held(id)).toBe(true);
  });

  it("a node never read says signed out; a catalog that exists with no controls ever found is never; and a store seeded from a catalog already marked not drivable is signed in once", () => {
    const node = makeNode("mini", new FakeFirestore(), ids, false);
    const id = SEAT_IDENTITY["claude.ai"];
    expect(node.state.signedOut(id)).toBe(true);
    read(node.store, "claude.ai", false);
    expect(node.store.seatControlsFoundAt("claude.ai")).toBeNull();
    expect(node.state.signedOut(id)).toBe(true);
    expect(node.state.mayTake(id)).toBe(false);
    read(node.store, "claude.ai");
    expect(node.store.seatControlsFoundAt("claude.ai")).toBe(AT);
    read(node.store, "claude.ai", false);
    expect(node.store.seatControlsFoundAt("claude.ai")).toBe(AT);
    read(node.store, "claude.ai", true, "2026-11-11T00:00:00Z");
    expect(node.store.seatControlsFoundAt("claude.ai")).toBe("2026-11-11T00:00:00Z");
  });

  it("signed out, then signed in again: the hold's end is said, once, with its way out; the node says signed in once a reading finds the controls", async () => {
    const node = makeNode("mini", new FakeFirestore(), ids);
    const id = SEAT_IDENTITY["claude.ai"];
    node.store.holdSeatSite("claude.ai", "signed_out", new Date(BASE + 3_600_000), new Date(BASE));
    expect(node.state.signedOut(id)).toBe(true);
    expect(node.state.mayTake(id)).toBe(false);
    expect(events(node, "holds.seat_signed_out_over")).toHaveLength(0);
    // The owner's hour is over: nothing saw the owner sign in, the last reading was a good one.
    at(3_700_000);
    expect(node.state.signedOut(id)).toBe(false);
    expect(node.state.signedIn(id, BASE + 3_700_000)).toBe(true);
    expect(node.state.mayTake(id)).toBe(true);
    const said = events(node, "holds.seat_signed_out_over");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toContain("daily reading of a held seat, or a reading by hand");
    // A bad reading in the meantime is "neither", and says so.
    node.store.holdSeatSite("claude.ai", "signed_out", null, new Date(BASE + 3_800_000));
    read(node.store, "claude.ai", false);
    expect(node.state.signedOut(id)).toBe(true);
    node.store.clearSeatSiteHold("claude.ai", "signed_out", new Date(BASE + 3_900_000));
    expect(node.state.signedOut(id)).toBe(false);
    expect(node.state.signedIn(id, BASE + 3_900_000)).toBe(false);
    expect(events(node, "holds.seat_signed_out_over").map((e) => e.msg).some((m) => m.includes("this node says neither"))).toBe(true);
    expect(events(node, "holds.seat_signed_out_over")).toHaveLength(2);
  });

  it("every other identity is taken as before, whatever the seats say", () => {
    const node = makeNode("linuxbox", new FakeFirestore());
    expect(node.state.mayTake("anon")).toBe(true);
    expect(node.state.mayTake(HOME_ARCHIVE)).toBe(true);
  });
});
