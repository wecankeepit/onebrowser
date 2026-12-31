/**
 * Card P1d (contract multi-node §14.2a): an open long run, and what is owed to the owner's account, survive the node that started them: the web seat's hold
 * carries them (`counts.runs`, `counts.owed`), the node that takes the hold adopts them once, a node that comes back follows the document, and the hold's
 * document is written before a start is answered `running` or a change is made on the page. Fixtures only: no browser, no socket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { OWED_KEY, RUNS_KEY, RUNS_MAX, decodeHold, encodeHold } from "../src/holds/document.ts";
import { SEAT_IDENTITY } from "../src/holds/seats-reading-job.ts";
import { HOME_ARCHIVE } from "../src/home-archive/index.ts";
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
const read = (store: Store, site: SeatSite, good = true) =>
  store.putSeatCatalog({ site, readAt: AT, catalog: catalogOf(site), dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: good ? { box: true, send: true, modelButton: true, temporaryOn: false } : { box: false, send: false, modelButton: false, temporaryOn: false } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

/** `signedIn`: this node's Chrome has been read on all three sites with their controls found (a seat's hold is taken only by such a node). */
function makeNode(name: string, fs: FakeFirestore, identities = IDENTITIES, signedIn = true, wrap?: (client: ReturnType<FakeFirestore["client"]>) => ReturnType<FakeFirestore["client"]>) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities, peers: ["mini", "linuxbox"].filter((n) => n !== name) };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: wrap ? wrap(fs.client(name)) : fs.client(name), owner: "owner" })),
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


const SITE: SeatSite = "claude.ai";
const ID = SEAT_IDENTITY[SITE];
const ADDRESS = "https://claude.ai/chat/00000000-aaaa-bbbb-cccc-0123456789ab";
const run = (store: Store, id: string, startedAt: number, over: Partial<Parameters<Store["putSeatRun"]>[0]> = {}) =>
  store.putSeatRun({ id, site: SITE, mode: "research", caller: "route", requestId: `req-${id}`, startTurn: null, inputChars: 40, inputFnv: 7, gateLen: 12, gateFnv: 9, by: { model: "m" }, address: ADDRESS, startedAt: new Date(BASE + startedAt).toISOString(), nextCheckAt: new Date(BASE + startedAt + 600_000).toISOString(), checks: 0, state: "running", finishedAt: null, reportChars: null, reportFnv: null, ...over });
const doc = (node: ReturnType<typeof makeNode>) => fs0(node).docs.get(HOLD_PATH(ID))!.data as any;
const fs0 = (node: ReturnType<typeof makeNode>) => (node as any).fs as FakeFirestore;
const withFs = (name: string, fs: FakeFirestore, identities = IDENTITIES, wrap?: Parameters<typeof makeNode>[4]) => Object.assign(makeNode(name, fs, identities, true, wrap), { fs });
const events = (n: ReturnType<typeof makeNode>, type: string) => n.registry.events.filter((e) => e.type === type);

describe("what a web seat's hold carries of an open run and of what is owed (§14.2a)", () => {
  it("says an empty `runs` and `owed` while nothing is open, and carries each open run whole, the address with it, never the prompt or an answer", () => {
    const mini = withFs("mini", new FakeFirestore());
    const empty = mini.state.snapshot(ID, BASE);
    expect(empty.runs).toEqual([]);
    expect(empty.owed).toEqual({});
    run(mini.store, "a".repeat(24), -HOUR);
    run(mini.store, "b".repeat(24), -30 * 60_000, { state: "timeout" });
    run(mini.store, "c".repeat(24), -20 * 60_000, { state: "done", finishedAt: new Date(BASE).toISOString() });
    run(mini.store, "d".repeat(24), -10 * 60_000, { state: "failed", address: null });
    const got = mini.state.snapshot(ID, BASE);
    expect(got.runs!.map((r) => [r.id[0], r.state])).toEqual([["a", "running"], ["b", "timeout"]]);
    expect(got.runs![0]).toEqual({ id: "a".repeat(24), mode: "research", caller: "route", requestId: `req-${"a".repeat(24)}`, startedAt: BASE - HOUR, nextCheckAt: BASE - HOUR + 600_000, checks: 0, state: "running", gateLen: 12, gateFnv: 9, inputChars: 40, inputFnv: 7, by: { model: "m" }, address: ADDRESS });
    // Another site's runs are not this site's.
    run(mini.store, "e".repeat(24), -HOUR, { site: "chatgpt.com" });
    expect(mini.state.snapshot(ID, BASE).runs).toHaveLength(2);
    expect(mini.state.snapshot(SEAT_IDENTITY["chatgpt.com"], BASE).runs).toHaveLength(1);
  });

  it("carries the put-back owed (a model, a product) and the switches left off, of this site only", () => {
    const mini = withFs("mini", new FakeFirestore());
    mini.store.oweSeatRestore(SITE, "Sonnet 5.5", 3, new Date(BASE - 5_000), "research");
    mini.store.oweSeatProduct("chatgpt.com", "Codex", 4, new Date(BASE - 6_000));
    mini.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 7_000));
    mini.store.markSeatSwitch("chatgpt.com", "Other", new Date(BASE - 7_000));
    expect(mini.state.snapshot(ID, BASE).owed).toEqual({ restore: { found: "Sonnet 5.5", mode: "research", since: BASE - 5_000 }, switches: [{ switch: "Browser helper", markedAt: BASE - 7_000 }] });
    expect(mini.state.snapshot(SEAT_IDENTITY["chatgpt.com"], BASE).owed).toEqual({ product: { found: "Codex", since: BASE - 6_000 }, switches: [{ switch: "Other", markedAt: BASE - 7_000 }] });
    // A tool mark is not carried: it says nothing of the owner's account.
    expect(JSON.stringify(mini.state.snapshot(ID, BASE))).not.toContain("tool");
  });

  it("is written under the counts keys `runs` and `owed` as objects of their own, and read back whole; what cannot be read is left out, and an older build's document says nothing", () => {
    const mini = withFs("mini", new FakeFirestore());
    run(mini.store, "a".repeat(24), -HOUR);
    mini.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 7_000));
    const state = mini.state.snapshot(ID, BASE);
    const wire = encodeHold({ holder: "mini", holdUntil: BASE + 115_000, ...state });
    expect((wire["counts"] as any)[RUNS_KEY].runs).toHaveLength(1);
    expect((wire["counts"] as any)[OWED_KEY].switches).toHaveLength(1);
    const back = decodeHold(JSON.parse(JSON.stringify(wire)))!;
    expect(back.runs).toEqual(state.runs);
    expect(back.owed).toEqual(state.owed);
    expect(back.counts).toEqual({ ...state.counts });
    // Hand-edited or half-written entries are dropped one by one; the rest stands.
    const odd = decodeHold({ holder: "mini", holdUntil: BASE, counts: { [RUNS_KEY]: { runs: [{ id: "x" }, 5, { ...(wire["counts"] as any)[RUNS_KEY].runs[0], state: "done" }, (wire["counts"] as any)[RUNS_KEY].runs[0]] }, [OWED_KEY]: { restore: 3, switches: [{ switch: 1 }, { switch: "ok", markedAt: 5 }] } } })!;
    expect(odd.runs).toHaveLength(1);
    expect(odd.owed).toEqual({ switches: [{ switch: "ok", markedAt: 5 }] });
    // A document from a build that does not carry them has neither: nothing is said, so nothing is dropped from it.
    const old = decodeHold({ holder: "mini", holdUntil: BASE, counts: {} })!;
    expect(old.runs).toBeUndefined();
    expect(old.owed).toBeUndefined();
  });

  it("carries at most 20 runs a site, the oldest left out first, said once", () => {
    const mini = withFs("mini", new FakeFirestore());
    for (let i = 0; i < RUNS_MAX + 5; i++) run(mini.store, String(i).padStart(24, "0"), -HOUR + i * 1_000);
    const first = mini.state.snapshot(ID, BASE);
    expect(first.runs).toHaveLength(RUNS_MAX);
    expect(first.runs![0]!.id).toBe(String(5).padStart(24, "0"));
    expect(first.runs!.at(-1)!.id).toBe(String(RUNS_MAX + 4).padStart(24, "0"));
    mini.state.snapshot(ID, BASE + 1_000);
    expect(events(mini, "holds.runs_capped")).toHaveLength(1);
    expect(JSON.stringify(events(mini, "holds.runs_capped"))).not.toContain(ADDRESS);
  });
});

describe("the node that takes the hold adopts them (§14.2a, rulings 1 and 3)", () => {
  /** The mini starts a run, owes the owner's account three things, and its hold document is written. */
  async function miniWithRun() {
    const fs = new FakeFirestore();
    const mini = withFs("mini", fs);
    const linuxbox = withFs("linuxbox", fs);
    await mini.holds.tick();
    run(mini.store, "a".repeat(24), -60_000);
    mini.store.oweSeatRestore(SITE, "Sonnet 5.5", 3, new Date(BASE - 5_000), "research");
    mini.store.oweSeatProduct(SITE, "Code", 4, new Date(BASE - 6_000));
    mini.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 7_000));
    return { fs, mini, linuxbox };
  }

  it("writeNow puts them in the document at once, the address in it and nowhere else; and a node that does not hold it writes nothing", async () => {
    const { fs, mini, linuxbox } = await miniWithRun();
    expect(await mini.holds.writeNow(ID)).toBe(true);
    const written = (fs.docs.get(HOLD_PATH(ID))!.data as any).counts;
    expect(written[RUNS_KEY].runs[0]).toMatchObject({ id: "a".repeat(24), address: ADDRESS, state: "running" });
    expect(written[OWED_KEY]).toMatchObject({ restore: { found: "Sonnet 5.5", mode: "research" }, product: { found: "Code" }, switches: [{ switch: "Browser helper" }] });
    expect(JSON.stringify(mini.registry.events)).not.toContain(ADDRESS);
    const before = fs.docs.get(HOLD_PATH(ID))!.data;
    expect(await linuxbox.holds.writeNow(ID)).toBe(false);
    expect(fs.docs.get(HOLD_PATH(ID))!.data).toEqual(before);
    // An identity this node does not govern has nothing to write, and does not hold the caller up.
    const solo = withFs("solo", new FakeFirestore(), ["anon"]);
    expect(await solo.holds.writeNow(ID)).toBe(true);
  });

  it("is adopted once by the node that takes over: the run (id, address, deadlines), the owed model, product and switch; again changes nothing", async () => {
    const { mini, linuxbox } = await miniWithRun();
    await mini.holds.writeNow(ID);
    at(170_000);
    await linuxbox.holds.tick();
    at(215_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(ID)).toBe(true);
    expect(linuxbox.store.seatRun("a".repeat(24))).toMatchObject({ site: SITE, mode: "research", caller: "route", requestId: `req-${"a".repeat(24)}`, address: ADDRESS, state: "running", checks: 0, gateLen: 12, gateFnv: 9, inputChars: 40, inputFnv: 7, by: { model: "m" }, startedAt: new Date(BASE - 60_000).toISOString(), nextCheckAt: new Date(BASE + 540_000).toISOString() });
    expect(linuxbox.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Sonnet 5.5", mode: "research" });
    expect(linuxbox.store.seatProductOwed(SITE)).toMatchObject({ product: "Code" });
    expect(linuxbox.store.seatSwitchMarks()).toMatchObject([{ site: SITE, name: "Browser helper" }]);
    // Taken in again, a run is one row, never a second one (its state is the document's: see below).
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE + 300_000);
    expect(linuxbox.store.openSeatRuns(SITE)).toHaveLength(1);
  });

  it("a node that comes back without the hold visits nothing and drops what the document no longer lists; one that takes the hold follows the document", async () => {
    const { mini, linuxbox } = await miniWithRun();
    await mini.holds.writeNow(ID);
    // The linuxbox has older rows of its own: a run the mini ended (not listed), a put-back the mini made, a switch the mini put back, and one the document still lists.
    run(linuxbox.store, "z".repeat(24), -HOUR);
    run(linuxbox.store, "a".repeat(24), -60_000);
    linuxbox.store.oweSeatRestore(SITE, "Haiku", 1, new Date(BASE - 2 * HOUR), null);
    linuxbox.store.oweSeatProduct(SITE, "Cowork", 1, new Date(BASE - 2 * HOUR));
    linuxbox.store.markSeatSwitch(SITE, "Gone helper", new Date(BASE - 2 * HOUR));
    linuxbox.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 7_000));
    at(45_000);
    await mini.holds.tick();
    at(60_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(ID)).toBe(false);
    expect(linuxbox.store.openSeatRuns(SITE).map((r) => r.id[0])).toEqual(["a"]);
    expect(linuxbox.store.seatRun("z".repeat(24))).toMatchObject({ state: "failed", address: null, endedWhy: "handed over" });
    expect(linuxbox.store.seatSwitchMarks().map((m) => m.name)).toEqual(["Browser helper"]);
    // What the document lists it keeps as it has it (the first found); once the holder has put them back and says so, they go.
    expect(linuxbox.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Haiku" });
    expect(linuxbox.store.seatProductOwed(SITE)).toMatchObject({ product: "Cowork" });
    mini.store.clearSeatRestore(SITE);
    mini.store.clearSeatProduct(SITE);
    mini.store.clearSeatSwitch(SITE, "Browser helper");
    at(110_000);
    await mini.holds.tick();
    at(120_000);
    await linuxbox.holds.tick();
    expect(linuxbox.store.seatRestoreOwed(SITE)).toBeNull();
    expect(linuxbox.store.seatProductOwed(SITE)).toBeNull();
    expect(linuxbox.store.seatSwitchMarks()).toEqual([]);
  });

  it("a row made after the document was written is a later fact of this node's own and stays; a document that says nothing of runs (an older build) touches nothing", async () => {
    const { mini, linuxbox } = await miniWithRun();
    await mini.holds.writeNow(ID);
    at(30_000);
    run(linuxbox.store, "n".repeat(24), 20_000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.store.seatRun("n".repeat(24))!.state).toBe("running");
    // An older build's document: neither key; the rows stand.
    const bare = withFs("linuxbox", new FakeFirestore());
    run(bare.store, "q".repeat(24), -HOUR);
    bare.state.reconcile(ID, { holder: "mini", holdUntil: BASE + 100_000, counts: {}, pauses: {}, breaker: { trippedAt: null, interstitials: [] }, updatedAt: BASE });
    expect(bare.store.seatRun("q".repeat(24))!.state).toBe("running");
  });
});

/** A client whose peer-heartbeat reads and whose hold writes wait for a test to let them go. */
function gates() {
  const open = { reads: null as null | Promise<void>, commits: null as null | Promise<void> };
  const release: { reads: () => void; commits: () => void } = { reads: () => {}, commits: () => {} };
  const close = (which: "reads" | "commits") => {
    open[which] = new Promise<void>((resolve) => (release[which] = () => resolve()));
  };
  const wrap = (client: ReturnType<FakeFirestore["client"]>): ReturnType<FakeFirestore["client"]> => ({
    ...client,
    get: async (path) => {
      if (path.includes("/status/heartbeat") && open.reads) await open.reads;
      return client.get(path);
    },
    commit: async (path, data, options) => {
      if (open.commits) await open.commits;
      return client.commit(path, data, options);
    },
  });
  return { wrap, close, release };
}

// §11, the manager's reading of 6ccf78c2: a write queued behind a release, or one that lapsed while it waited, never takes a hold back.
describe("a queued write never takes back a hold that was given up (the write chain)", () => {
  async function held(identity = ID) {
    const g = gates();
    const fs = new FakeFirestore();
    const mini = withFs("mini", fs, [identity], g.wrap);
    await mini.holds.tick();
    expect(mini.holds.held(identity)).toBe(true);
    return { g, fs, mini };
  }
  const stored = (fs: FakeFirestore, identity = ID) => Date.parse((fs.docs.get(HOLD_PATH(identity))!.data as any).holdUntil);

  it("a release asked for while a renewal waits in its read of the peers: the release stands, the renewal writes nothing", async () => {
    for (const identity of [ID, "anon"]) {
      const { g, fs, mini } = await held(identity);
      at(45_000);
      g.close("reads");
      const renewing = mini.holds.tick();
      await flush();
      const released = mini.holds.release(identity);
      expect(mini.holds.held(identity)).toBe(false);
      g.release.reads();
      await Promise.all([renewing, released]);
      expect(mini.holds.held(identity), identity).toBe(false);
      expect(stored(fs, identity), identity).toBe(BASE + 45_000);
      // Nothing after it brings it back: the next ticks find it released, and a peer may take it at once.
      at(46_000);
      expect(fs.writes.filter((w) => w.path === HOLD_PATH(identity)).at(-1)!.at).toBe(BASE + 45_000);
    }
  });

  it("a write asked for by a caller that is queued behind a release writes nothing; one already out when the release is asked for lands and the release follows", async () => {
    const { g, fs, mini } = await held();
    run(mini.store, "a".repeat(24), -60_000);
    at(10_000);
    g.close("commits");
    const outNow = mini.holds.writeNow(ID);
    await flush();
    const queued = mini.holds.writeNow(ID);
    await flush();
    const released = mini.holds.release(ID);
    const behind = mini.holds.writeNow(ID);
    g.release.commits();
    expect(await outNow).toBe(false);
    expect(await queued).toBe(false);
    expect(await behind).toBe(false);
    await released;
    expect(mini.holds.held(ID)).toBe(false);
    expect(stored(fs)).toBe(BASE + 10_000);
    // The document the release left is the last write, and carries the run.
    expect((fs.docs.get(HOLD_PATH(ID))!.data as any).counts[RUNS_KEY].runs).toHaveLength(1);
  });

  it("a hold that lapsed while the write waited is not written again", async () => {
    const { g, fs, mini } = await held();
    at(45_000);
    g.close("reads");
    const renewing = mini.holds.tick();
    await flush();
    const writes = fs.writes.filter((w) => w.path === HOLD_PATH(ID)).length;
    at(130_000);
    g.release.reads();
    await renewing;
    expect(fs.writes.filter((w) => w.path === HOLD_PATH(ID)).length).toBe(writes);
    expect(mini.holds.held(ID)).toBe(false);
    expect(stored(fs)).toBe(BASE + 115_000);
  });
});

// The manager's reading of 6ccf78c2 (fault 2): a node that takes the hold follows the document, not its own older rows.
describe("a node that takes the hold follows the document, not its own older rows (§14.2a, ruling 1)", () => {
  const RUN = "a".repeat(24);
  const pair = () => {
    const fs = new FakeFirestore();
    return { mini: withFs("mini", fs), linuxbox: withFs("linuxbox", fs) };
  };

  it("a run the other node checked four times and then set timeout is the document's state when this node takes the hold back", () => {
    const { mini, linuxbox } = pair();
    run(mini.store, RUN, -60_000);
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE);
    expect(linuxbox.store.seatRun(RUN)).toMatchObject({ checks: 0, state: "running" });
    // The linuxbox held it meanwhile: four checks, then past its limit, timeout with its late visit owed.
    linuxbox.store.updateSeatRun(RUN, { checks: 4, nextCheckAt: new Date(BASE + 900_000).toISOString() });
    const during = linuxbox.state.snapshot(ID, BASE + 100_000);
    expect(during.runs![0]).toMatchObject({ checks: 4, state: "running" });
    linuxbox.store.updateSeatRun(RUN, { state: "timeout", finishedAt: new Date(BASE + 200_000).toISOString() });
    const later = linuxbox.state.snapshot(ID, BASE + 200_000);
    expect(later.runs![0]).toMatchObject({ checks: 4, state: "timeout" });
    mini.state.seed(ID, later, BASE + 300_000);
    expect(mini.store.seatRun(RUN)).toMatchObject({ checks: 4, state: "timeout", address: ADDRESS, nextCheckAt: new Date(BASE + 900_000).toISOString() });
    expect(mini.store.seatRun(RUN)!.finishedAt).not.toBeNull();
    // A run the document still lists as running, on a row that has only the document's older figures, is brought up to it.
    const stale = pair();
    run(stale.mini.store, RUN, -60_000);
    stale.mini.state.seed(ID, during, BASE + 400_000);
    expect(stale.mini.store.seatRun(RUN)).toMatchObject({ checks: 4, state: "running", finishedAt: null, nextCheckAt: new Date(BASE + 900_000).toISOString() });
  });

  it("a row ended `handed over` because the document it read did not list the run is opened again by a later document that does", () => {
    const { mini, linuxbox } = pair();
    run(linuxbox.store, RUN, -60_000);
    const before = { holder: "mini", holdUntil: BASE + 100_000, counts: {}, pauses: {}, breaker: { trippedAt: null, interstitials: [] }, runs: [], owed: {}, updatedAt: BASE } as never;
    linuxbox.state.reconcile(ID, before);
    expect(linuxbox.store.seatRun(RUN)).toMatchObject({ state: "failed", endedWhy: "handed over", address: null });
    run(mini.store, RUN, -60_000);
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE + 50_000);
    expect(linuxbox.store.seatRun(RUN)).toMatchObject({ state: "running", address: ADDRESS, finishedAt: null, endedWhy: null });
    expect(linuxbox.store.openSeatRuns(SITE)).toHaveLength(1);
  });

  // Written down before its start control is pressed: a node that dies then leaves a run that may have started.
  it("a run recorded before its press goes over with that word, its address read or not, and holds the site's one slot there; known to run, or with no word (an older build), it is a run like any other", async () => {
    for (const address of [ADDRESS, null]) {
      const { mini, linuxbox } = pair();
      await mini.holds.tick();
      run(mini.store, RUN, -1_000, { address, endedWhy: "starting" });
      expect(await mini.holds.writeNow(ID)).toBe(true);
      const wire = (mini.fs.docs.get(HOLD_PATH(ID))!.data as any).counts[RUNS_KEY].runs[0];
      expect(wire).toMatchObject({ id: RUN, state: "running", starting: true, address });
      // The mini dies here. The linuxbox takes the hold once it has run out.
      at(170_000);
      await linuxbox.holds.tick();
      at(215_000);
      await linuxbox.holds.tick();
      expect(linuxbox.holds.held(ID)).toBe(true);
      expect(linuxbox.store.seatRunRunning(SITE)).toMatchObject({ id: RUN, address, endedWhy: "starting" });
      // It carries it on; the mini, back again, keeps its own row by it.
      expect(linuxbox.state.snapshot(ID, BASE + 215_000).runs).toMatchObject([{ id: RUN, starting: true }]);
      at(220_000);
      await mini.holds.tick();
      expect(mini.store.seatRunRunning(SITE)).toMatchObject({ id: RUN, endedWhy: "starting" });
      at(0);
    }
    const { mini, linuxbox } = pair();
    run(mini.store, RUN, -1_000, { endedWhy: "starting" });
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE);
    mini.store.updateSeatRun(RUN, { endedWhy: null });
    const known = mini.state.snapshot(ID, BASE);
    expect(known.runs![0]).not.toHaveProperty("starting");
    linuxbox.state.seed(ID, known, BASE + 1_000);
    expect(linuxbox.store.seatRunRunning(SITE)).toMatchObject({ id: RUN, endedWhy: null });
  });

  it("a node that died before the hold's document had the run pressed nothing: the site is free on the other, and its own row ends when it reads so", async () => {
    const { mini, linuxbox } = pair();
    await mini.holds.tick();
    at(1_000);
    run(mini.store, RUN, 1_000, { endedWhy: "starting" });
    at(170_000);
    await linuxbox.holds.tick();
    at(215_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(ID)).toBe(true);
    expect(linuxbox.store.seatRunRunning(SITE)).toBeNull();
    at(220_000);
    await mini.holds.tick();
    expect(mini.store.seatRunRunning(SITE)).toBeNull();
  });

  it("a run this node itself finished (a report, or an end other than handed over) is left as it is", () => {
    const { mini, linuxbox } = pair();
    run(mini.store, RUN, -60_000);
    run(mini.store, "b".repeat(24), -60_000);
    run(linuxbox.store, RUN, -60_000);
    linuxbox.store.updateSeatRun(RUN, { state: "done", finishedAt: new Date(BASE).toISOString(), reportChars: 9, reportFnv: 3 });
    run(linuxbox.store, "b".repeat(24), -60_000);
    linuxbox.store.updateSeatRun("b".repeat(24), { state: "failed", finishedAt: new Date(BASE).toISOString(), endedWhy: "undelivered" });
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE + 10_000);
    expect(linuxbox.store.seatRun(RUN)).toMatchObject({ state: "done", reportChars: 9 });
    expect(linuxbox.store.seatRun("b".repeat(24))).toMatchObject({ state: "failed", endedWhy: "undelivered" });
  });

  it("where this node and the document both owe a put-back and name a different value, the older is right", () => {
    const { mini, linuxbox } = pair();
    // The document's is older: the row is replaced.
    mini.store.oweSeatRestore(SITE, "Sonnet 5.5", 1, new Date(BASE - 2 * HOUR), "research");
    mini.store.oweSeatProduct(SITE, "Chat", 1, new Date(BASE - 2 * HOUR));
    mini.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 2 * HOUR));
    linuxbox.store.oweSeatRestore(SITE, "Opus 5.6", 2, new Date(BASE - HOUR), null);
    linuxbox.store.oweSeatProduct(SITE, "Code", 2, new Date(BASE - HOUR));
    linuxbox.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - HOUR));
    linuxbox.state.seed(ID, mini.state.snapshot(ID, BASE), BASE);
    expect(linuxbox.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Sonnet 5.5", mode: "research" });
    expect(linuxbox.store.seatProductOwed(SITE)).toMatchObject({ product: "Chat" });
    expect(linuxbox.store.seatSwitchMarks()[0]!.markedAt).toBe(new Date(BASE - 2 * HOUR).toISOString());
    // The row's is older: it stands.
    const newer = pair();
    newer.mini.store.oweSeatRestore(SITE, "Sonnet 5.5", 1, new Date(BASE - HOUR), "research");
    newer.mini.store.oweSeatProduct(SITE, "Chat", 1, new Date(BASE - HOUR));
    newer.mini.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - HOUR));
    newer.linuxbox.store.oweSeatRestore(SITE, "Opus 5.6", 2, new Date(BASE - 2 * HOUR), null);
    newer.linuxbox.store.oweSeatProduct(SITE, "Code", 2, new Date(BASE - 2 * HOUR));
    newer.linuxbox.store.markSeatSwitch(SITE, "Browser helper", new Date(BASE - 2 * HOUR));
    newer.linuxbox.state.seed(ID, newer.mini.state.snapshot(ID, BASE), BASE);
    expect(newer.linuxbox.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Opus 5.6" });
    expect(newer.linuxbox.store.seatProductOwed(SITE)).toMatchObject({ product: "Code" });
    // Card GL1: the same debt (the same time), its thinking level read since by the holder's turn: the row takes the level; another value of the same time does not replace it.
    for (const [there, want] of [["Neon Low", "Neon Low"], ["Hydrogen Low", "Neon"]] as const) {
      const same = pair();
      same.mini.store.oweSeatRestore(SITE, there, 1, new Date(BASE - HOUR), null);
      same.linuxbox.store.oweSeatRestore(SITE, "Neon", null, new Date(BASE - HOUR), null);
      same.linuxbox.state.seed(ID, same.mini.state.snapshot(ID, BASE), BASE);
      expect(same.linuxbox.store.seatRestoreOwed(SITE)).toMatchObject({ found: want });
    }
    expect(newer.linuxbox.store.seatSwitchMarks()[0]!.markedAt).toBe(new Date(BASE - 2 * HOUR).toISOString());
  });
});
