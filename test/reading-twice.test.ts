/**
 * Card w3-reading-twice (26 December 2026), two faults of a take-over: a node that had taken the other's catalog read the site again, because its own last
 * reading was old; and a seat was handed back while its reading still ran, so for a while two machines used one account. Made-up pages, a fake Firestore,
 * set clocks, no network.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { SEAT_READING_HANDBACK_CAP_MS, handbackCapMs, handbackCountsFrom } from "../src/holds/handback-caps.ts";
import { seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { jobBusyHook } from "../src/holds/job-wiring.ts";
import { jobBlock } from "../src/holds/jobs.ts";
import { HANDBACK_WAIT_MS, Holds } from "../src/holds/manager.ts";
import { SEAT_IDENTITY, SeatsReadingGate, shownByCatalog } from "../src/holds/seats-reading-job.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore } from "../src/holds/store.ts";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { Registry } from "../src/registry/index.ts";
import { catalogFrom, type SeatSite } from "../src/seats/catalog.ts";
import { PUT_BACK_TIMEOUT_MS, READING_TIMEOUT_MS, readModes, SeatReader } from "../src/seats/read.ts";
import { Store, type SeatCheck } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const GEM = "gemini.google.com" as const;
const CLAUDE = "claude.ai" as const;
const JOB = "job-seats-reading";
const START = Date.parse("2026-12-26T11:00:00.000Z");
const FOUND: SeatCheck = { box: true, send: true, modelButton: true, temporaryOn: false };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => void vi.useRealTimers());

function put(store: Store, site: SeatSite, readAt: string, plan?: string): void {
  const built = catalogFrom(fromSecondReading(answer(`second-${site}`)), readAt)!;
  const catalog = plan === undefined ? built.catalog : { ...built.catalog, plan };
  store.putSeatCatalog({ site, readAt, catalog, dropped: built.dropped, check: FOUND });
}

describe("another machine's reading of today, taken over, is not made again", () => {
  /** The 26 December take-over: the mini read Gemini at 09:21Z; linuxbox, whose own reading was four days old, takes the job and the catalog at 11:12:59Z. */
  function takeOver(miniPlan?: string) {
    vi.setSystemTime(Date.parse("2026-12-26T11:12:59.000Z"));
    const config = { holds: { enabled: true, identities: [JOB, "seat-gemini"] }, seats: { read_every_days: 1 } } as never;
    const node = (name: string) => {
      const store = new Store(":memory:");
      const gate = new SeatsReadingGate({ node: name, config: () => config, gate: () => null, holds: () => ({ usable: () => true }), catalogReadAt: (s) => shownByCatalog(store.seatCatalog(s)) });
      const adapter = seatsReadingAdapter({ store, gate, carry: { node: () => name, store, tables: () => ({}), onStored: () => undefined, record: () => undefined } });
      return { store, gate, adapter };
    };
    const mini = node("mini");
    const linuxbox = node("linuxbox");
    put(mini.store, GEM, "2026-12-26T09:21:00.000Z", miniPlan);
    put(linuxbox.store, GEM, "2026-12-22T09:20:00.000Z");
    linuxbox.adapter.import(mini.adapter.export() as Record<string, unknown>, { node: "mini", updatedAt: Date.now(), lastHolder: "mini" });
    const reader = { due: (_at: Date): SeatSite[] => [GEM], start: () => ({ started: Promise.resolve([]) }) };
    linuxbox.gate.wrap(reader);
    expect(linuxbox.gate.allows(GEM)).toBe(true);
    return { linuxbox, due: reader.due(new Date()) };
  }

  it("the catalog shows the mini's reading of this morning, so linuxbox starts none", () => {
    const { linuxbox, due } = takeOver();
    expect(linuxbox.store.seatCatalog(GEM)).toMatchObject({ readAt: "2026-12-22T09:20:00.000Z", taken: { by: "mini", readAt: "2026-12-26T09:21:00.000Z" } });
    expect(due).toEqual([]);
  });

  it("where the mini's catalog cannot be this machine's (another plan), the old one stays and linuxbox reads for itself", () => {
    const { linuxbox, due } = takeOver("another plan");
    expect(linuxbox.store.seatCatalog(GEM)!.taken).toBeUndefined();
    expect(due).toEqual([GEM]);
  });

  it("the newer of the two times is what the catalog shows: this machine's own later look counts too", () => {
    const taken = { readAt: "2026-12-26T09:21:00.000Z" };
    expect([shownByCatalog(null), shownByCatalog({ readAt: "2026-12-22T09:20:00.000Z" }), shownByCatalog({ readAt: "2026-12-22T09:20:00.000Z", taken }), shownByCatalog({ readAt: "2026-12-26T11:00:00.000Z", taken })]).toEqual([
      null,
      "2026-12-22T09:20:00.000Z",
      "2026-12-26T09:21:00.000Z",
      "2026-12-26T11:00:00.000Z",
    ]);
  });
});

/** Two machines with the daemon's own hold manager, seat reader, reading gate and the join `main.ts` uses; linuxbox holds, then the mini is wanted back. */
function pair() {
  const identities = [JOB, "seat-gemini", "seat-claude"];
  const fs = new FakeFirestore();
  const make = (name: "mini" | "linuxbox") => {
    const doc = baseConfig() as any;
    doc.node = name;
    const other = name === "mini" ? "linuxbox" : "mini";
    doc.holds = { enabled: true, identities, peers: [other] };
    const parsed = parseConfig(yaml(doc));
    const registry = new Registry({ config: parsed, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const store = registry.store;
    put(store, GEM, "2026-12-25T09:20:00.000Z");
    put(store, CLAUDE, "2026-12-25T09:20:00.000Z");
    const prefer: Record<string, string> = Object.fromEntries(identities.map((id) => [id, "linuxbox"]));
    /** The browse calls under way: each ends when the test says so, with a failure it names; `asked` is what each was asked. */
    const browsing: ((failure?: string) => void)[] = [];
    const asked: BrowseRequest[] = [];
    const said: string[] = [];
    /** A seat turn running here, as the daemon's busy hook sees one. */
    const turn = { on: false };
    let holds: Holds | null = null;
    // The reader's join to the holds and the restart answer, as `main.ts` wires it.
    const reader = new SeatReader({
      store,
      config: () => seatsSchema.parse({}),
      browse: (request) => new Promise<BrowseOutcome>((done) => (asked.push(request), browsing.push((failure = "the reading did not answer") => done({ ok: false, failure, answer: null, pages: [], actions: [], steps: 1, usage: null, modelUsage: null, webSearches: null, model: "claude-sonnet-5-5", terminalReason: "completed", permissionDenials: [], tabsLeftOpen: [], device: "d", listed: [], effort: 2, ms: 1 })))),
      makeRunning: () => false,
      record: (event) => void said.push(event.type),
      leaving: (site) => holds?.handingOver(SEAT_IDENTITY[site]) === true,
      hold: (label) => {
        const id = registry.activity.begin(label, "seats");
        return () => registry.activity.end(id);
      },
    });
    const events: { at: number; type: string; msg: string }[] = [];
    const jobBusy = jobBusyHook({ states: () => null, pages: { jobBusy: () => false }, paymentsReading: () => false, paymentsAnswering: () => false, batteryRunning: () => null, readingSite: () => reader.reading });
    const state = new RegistryHoldState({
      registry,
      busy: (identity) => (turn.on && Object.values(SEAT_IDENTITY).includes(identity)) || jobBusy(identity),
    });
    holds = new Holds({
      node: name,
      store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
      state,
      identities: () => identities,
      prefer: () => prefer,
      peers: () => [other],
      handbackCapMs: (identity) => handbackCapMs(identity, reader.reading),
      handbackCountsFrom: (identity) => handbackCountsFrom(identity, (site) => reader.endedAt(site)),
      ready: () => true,
      record: (event) => events.push({ at: Date.now(), type: event.type, msg: event.msg }),
    });
    registry.setHolds(holds);
    const gate = new SeatsReadingGate({ node: name, config: () => parsed, gate: (job) => jobBlock(holds, job, name), holds: () => holds, catalogReadAt: (s) => shownByCatalog(store.seatCatalog(s)) });
    gate.wrap(reader);
    return { name, holds: holds!, prefer, reader, gate, browsing, asked, said, turn, registry, events, beatAt: -Infinity };
  };
  const mini = make("mini");
  const linuxbox = make("linuxbox");
  const step = async (seconds: number) => {
    for (let s = 0; s < seconds; s += 5) {
      vi.setSystemTime(Date.now() + 5_000);
      for (const n of [mini, linuxbox]) {
        if (Date.now() - n.beatAt >= 30_000) {
          n.beatAt = Date.now();
          fs.setHeartbeat("owner", n.name, { lastSeen: new Date().toISOString(), ...n.holds.heartbeatFields() });
        }
        await n.holds.tick();
      }
    }
  };
  const wantBack = (...ids: string[]) => {
    for (const id of ids.length ? ids : identities) mini.prefer[id] = linuxbox.prefer[id] = "mini";
  };
  const released = (identity: string) => linuxbox.events.filter((e) => e.type === "holds.released" && e.msg.startsWith(`${identity}:`));
  return { mini, linuxbox, step, wantBack, released };
}

describe("a seat is not handed back under its reading", () => {
  it("the seat and the readings job stay until the reading has ended, past the usual ten minutes; nothing new starts meanwhile", async () => {
    const { mini, linuxbox, step, wantBack, released } = pair();
    await step(300);
    expect([JOB, "seat-gemini", "seat-claude"].map((id) => linuxbox.holds.usable(id))).toEqual([true, true, true]);
    const begun = linuxbox.reader.start([GEM, CLAUDE]);
    if (!("started" in begun)) throw new Error("not started");
    expect(linuxbox.reader.reading).toBe(GEM);
    wantBack();
    await step(20 * 60);
    expect(HANDBACK_WAIT_MS).toBeLessThan(20 * 60_000);
    expect([linuxbox.holds.usable("seat-gemini"), linuxbox.holds.usable(JOB), mini.holds.usable("seat-gemini"), mini.holds.usable(JOB)]).toEqual([true, true, false, false]);
    expect([released("seat-gemini"), released(JOB)]).toEqual([[], []]);
    // The seat nothing was on has gone back, and no new reading starts where the hand-back waits.
    expect(mini.holds.usable("seat-claude")).toBe(true);
    expect([linuxbox.gate.allows(GEM), linuxbox.gate.allows(CLAUDE)]).toEqual([false, false]);
    const endedAt = Date.now();
    linuxbox.browsing[0]!();
    const outcomes = await begun.started;
    expect(outcomes.map((o) => o.site)).toEqual([GEM, CLAUDE]);
    // The round's next site was not opened.
    expect(linuxbox.browsing).toHaveLength(1);
    expect(linuxbox.reader.reading).toBeNull();
    await step(200);
    expect([mini.holds.usable("seat-gemini"), mini.holds.usable(JOB)]).toEqual([true, true]);
    for (const identity of ["seat-gemini", JOB]) expect(released(identity)[0]!.at).toBeGreaterThan(endedAt);
  });

  it("only the readings job wanted back: it waits for the reading, and no other site's reading starts here though its seat stays", async () => {
    const { linuxbox, step, wantBack, released } = pair();
    await step(300);
    linuxbox.reader.start([GEM]);
    wantBack(JOB);
    await step(300);
    expect(released(JOB)).toEqual([]);
    expect(linuxbox.holds.usable("seat-claude")).toBe(true);
    expect(linuxbox.gate.allows(CLAUDE)).toBe(false);
    linuxbox.browsing[0]!();
  });

  it("only that seat wanted back: no new reading of it starts here, and another site's may", async () => {
    const { linuxbox, step, wantBack, released } = pair();
    await step(300);
    linuxbox.reader.start([GEM]);
    wantBack("seat-gemini");
    await step(300);
    expect(released("seat-gemini")).toEqual([]);
    expect([linuxbox.gate.allows(GEM), linuxbox.gate.allows(CLAUDE)]).toEqual([false, true]);
    linuxbox.browsing[0]!();
  });

  it("a reading that never ends is not waited for beyond its own longest time", async () => {
    const { mini, linuxbox, step, wantBack } = pair();
    await step(300);
    linuxbox.reader.start([GEM]);
    wantBack();
    await step(SEAT_READING_HANDBACK_CAP_MS / 1000 - 120);
    expect(mini.holds.usable("seat-gemini")).toBe(false);
    await step(600);
    expect(mini.holds.usable("seat-gemini")).toBe(true);
  });

  it("the longer time is only for the seat being read, and it is one session and the put-back", () => {
    expect(SEAT_READING_HANDBACK_CAP_MS).toBeGreaterThan(READING_TIMEOUT_MS + PUT_BACK_TIMEOUT_MS);
    expect(SEAT_READING_HANDBACK_CAP_MS).toBe(27 * 60_000);
    expect([handbackCapMs("seat-gemini", GEM), handbackCapMs("seat-gemini"), handbackCapMs("seat-claude", GEM)]).toEqual([SEAT_READING_HANDBACK_CAP_MS, HANDBACK_WAIT_MS, HANDBACK_WAIT_MS]);
  });
});

/** One mode's pick, as our page code answers it. */
function picked(request: BrowseRequest): void {
  request.rules!.snippets!.onResult("", JSON.stringify({ seat: "pick", mode: readModes(GEM)[0]!.id, checked: ["A"], slider: null, switch: [] }), false);
}
const PUT_BACK = /^Put gemini\.google\.com's model pickers back/;
/** Lets what the last answer started run on. */
const settle = () => new Promise((done) => setImmediate(done));

describe("a reading with a hand-back waiting", () => {
  async function refusedCode(wanted: boolean) {
    const { linuxbox, step, wantBack } = pair();
    await step(300);
    const begun = linuxbox.reader.start([GEM]);
    if (!("started" in begun)) throw new Error("not started");
    await settle();
    if (wanted) {
      wantBack("seat-gemini");
      await step(120);
    }
    expect(linuxbox.holds.handingOver("seat-gemini")).toBe(wanted);
    picked(linuxbox.asked[0]!);
    linuxbox.browsing[0]!("snippet: a code of its own");
    await settle();
    return { linuxbox, begun };
  }

  it("does not run a second session after a refused code: only the put-back follows", async () => {
    const { linuxbox, begun } = await refusedCode(true);
    expect(linuxbox.asked).toHaveLength(2);
    expect(linuxbox.asked[1]!.prompt).toMatch(PUT_BACK);
    linuxbox.browsing[1]!();
    await begun.started;
    expect(linuxbox.asked).toHaveLength(2);
    expect(linuxbox.said).toContain("seat.read_not_retried");
    expect(linuxbox.said).not.toContain("seat.read_retried");
  });

  it("with none waiting the second session runs as before", async () => {
    const { linuxbox, begun } = await refusedCode(false);
    expect(linuxbox.asked[1]!.prompt).toMatch(/^A reading of https:\/\/gemini\.google\.com\//);
    linuxbox.browsing[1]!();
    await settle();
    linuxbox.browsing[2]!();
    await begun.started;
    expect(linuxbox.said).toContain("seat.read_retried");
  });
});

describe("a long reading, then a turn", () => {
  it("the usual ten minutes are counted from the reading's end, so the turn is not handed over under; past them the seat goes as before", async () => {
    const { mini, linuxbox, step, wantBack, released } = pair();
    await step(300);
    linuxbox.reader.start([GEM]);
    await settle();
    wantBack("seat-gemini");
    await step(20 * 60);
    linuxbox.turn.on = true;
    const endedAt = Date.now();
    linuxbox.browsing[0]!();
    await settle();
    expect(linuxbox.reader.endedAt(GEM)).toBe(endedAt);
    await step(9 * 60);
    expect([released("seat-gemini"), mini.holds.usable("seat-gemini")]).toEqual([[], false]);
    await step(4 * 60);
    expect(released("seat-gemini")[0]!.at - endedAt).toBeGreaterThanOrEqual(HANDBACK_WAIT_MS);
    expect(mini.holds.usable("seat-gemini")).toBe(true);
  });

  it("the time is a seat's own", () => {
    const at = (site: SeatSite) => (site === GEM ? 5 : null);
    expect([handbackCountsFrom("seat-gemini", at), handbackCountsFrom("seat-claude", at), handbackCountsFrom(JOB, at)]).toEqual([5, null, null]);
  });
});

describe("a restart and a reading", () => {
  it("restart-safety names a running reading and its put-back, and is quiet a while after", async () => {
    const { linuxbox, step } = pair();
    await step(300);
    expect(linuxbox.registry.restartSafety()).toMatchObject({ safe: true, busy: [] });
    const begun = linuxbox.reader.start([GEM]);
    if (!("started" in begun)) throw new Error("not started");
    await settle();
    expect(linuxbox.registry.restartSafety()).toMatchObject({ safe: false, busy: [expect.stringMatching(/^seat reading gemini\.google\.com /)] });
    picked(linuxbox.asked[0]!);
    linuxbox.browsing[0]!("the reading ran out of time");
    await settle();
    expect(linuxbox.asked[1]!.prompt).toMatch(PUT_BACK);
    expect(linuxbox.registry.restartSafety().busy[0]).toMatch(/^seat reading gemini\.google\.com /);
    linuxbox.browsing[1]!();
    await begun.started;
    await step(120);
    expect(linuxbox.registry.restartSafety()).toMatchObject({ safe: true });
  });
});

describe("the daemon joins them", () => {
  it("main.ts gives the hand-back the site being read and its time, and the gate what the catalog shows", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("readingSite: () => seatReader.reading");
    expect(main).toContain("handbackCapMs: (identity) => handbackCapMs(identity, seatReader.reading),");
    expect(main).toContain("handbackCountsFrom: (identity) => handbackCountsFrom(identity, (site) => seatReader.endedAt(site)),");
    expect(main).toContain("leaving: (site) => registry.holds?.handingOver(SEAT_IDENTITY[site]) === true,");
    expect(main).toContain('const id = registry.activity.begin(label, "seats");');
    expect(main).toContain("catalogReadAt: (site) => shownByCatalog(store.seatCatalog(site))");
  });
});
