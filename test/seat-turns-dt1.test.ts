/**
 * Card DT1 (contract multi-node §14.2c): a day's number of seat turns holds for the account, not for each machine. The client's share goes in the hold document under
 * `counts.turns_by`, a turn is named in the document before it opens its page, the documents of the seats a node does not hold add their turns to its day, and the day is that
 * of the `seats` block's zone. Fixtures only: a fake Firestore, in-memory stores.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { pino } from "pino";
import { loadEngines } from "../src/engines/index.ts";
import { Holds, WRITE_GAP_MS, WRITE_WAIT_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { decodeHold, encodeHold } from "../src/holds/document.ts";
import { RegistryHoldState, SEAT_COUNT_KEY } from "../src/holds/state.ts";
import { SEAT_IDENTITY } from "../src/holds/seats-reading-job.ts";
import { dayStart, nextDayStart } from "../src/seats/turn-day.ts";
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
const CLAUDE = SEAT_IDENTITY["claude.ai"];
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const turn = (store: Store, site: SeatSite, ms: number, id = `r${ms}`) => store.startSeatTurn({ requestId: id, site, mode: "chat", inputChars: 1, inputFnv: 1, method: "type", pieces: 1 }, new Date(BASE + ms));

const AT = "2026-11-10T23:45:00Z";
const TABLE: OpenRouterRow[] = [{ site: "claude.ai", names: "Haiku 5.5", openrouter: "test/claude-haiku-5.5" }];
const catalogOf = (site: string): SeatCatalog => catalogFrom(fromSecondReading(readingAnswer(`second-${site}`)), AT, { openrouter: TABLE, levels: {} })!.catalog;
const read = (store: Store, site: SeatSite) =>
  store.putSeatCatalog({ site, readAt: AT, catalog: catalogOf(site), dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: { box: true, send: true, modelButton: true } } as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The `seats` block of every node is the same: its zone, `daily_turns` 150. */
function makeNode(name: string, fs: FakeFirestore, zone = "America/New_York", hang?: { on: boolean }) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.seats = { timezone: zone, daily_turns: 150 };
  doc.holds = { enabled: true, identities: SEATS, peers: ["mini", "linuxbox"].filter((n) => n !== name) };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE } as never);
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => {
      const client = fs.client(name);
      if (!hang) return { store: client, owner: "owner" };
      // A Firestore that has gone silent: a commit made while `hang.on` never answers.
      return { store: { ...client, commit: (...args: Parameters<typeof client.commit>) => (hang.on ? new Promise<never>(() => {}) : client.commit(...args)) } as typeof client, owner: "owner" };
    }),
    state,
    identities: () => SEATS,
    prefer: () => ({}),
    peers: () => ["mini", "linuxbox"].filter((n) => n !== name),
    ready: () => true,
    record: () => {},
  });
  registry.setHolds(holds);
  for (const site of SEAT_SITES) read(registry.store, site);
  return { name, registry, holds, state, store: registry.store };
}
type Node = ReturnType<typeof makeNode>;
const since = new Date(BASE - 12 * HOUR);
const GL = "googlong:";

describe("the client's share goes with the hold", () => {
  it("names the client and its times under `turns_by`, every time also in the total; the other callers' turns are in the total only", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    for (const [ms, id] of [[-3 * HOUR, "googlong:a"], [-1_000, "googlong:b"], [-2_000, "bmoretgif:c"], [-3_000, "r1"]] as const) turn(mini.store, "claude.ai", ms, id);
    turn(mini.store, "chatgpt.com", -4_000, "googlong:z");
    const snap = mini.state.snapshot(CLAUDE, BASE);
    expect(snap.counts[SEAT_COUNT_KEY]!.day).toBe(4);
    expect(snap.turnsBy).toEqual({ googlong: [BASE - 3 * HOUR, BASE - 1_000] });
    // As the hold document writes and reads it: an object of its own, never an `hour` list, and what is read is what was written.
    const written = encodeHold({ holder: "mini", holdUntil: BASE + 1000, ...snap });
    expect((written["counts"] as any).turns_by).toEqual({ hour: [], day: 0, googlong: [BASE - 3 * HOUR, BASE - 1_000] });
    const back = decodeHold({ ...written, holdUntil: BASE + 1000, updatedAt: BASE })!;
    expect(back.turnsBy).toEqual(snap.turnsBy);
    expect(back.countsUnread).toBeUndefined();
    // A site with no turn of the client says nothing of it; so does a document with none.
    expect(mini.state.snapshot(SEAT_IDENTITY["gemini.google.com"], BASE).turnsBy).toBeUndefined();
    expect(decodeHold({ holder: "mini", holdUntil: BASE, counts: { turns_by: { "Bad Name": [1], googlong: ["x", 5, -1, 7] } } })!.turnsBy).toEqual({ googlong: [5, 7] });
  });

  it("29 turns of googlong on one machine, then a hand-over: the other allows one more and not a second, and a second look at the document adds nothing", () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    for (let i = 0; i < 29; i++) turn(a.store, "claude.ai", -(100 + i) * 60_000, `googlong:${i}`);
    turn(a.store, "claude.ai", -50_000, "bmoretgif:x");
    const doc = a.state.snapshot(CLAUDE, BASE);
    b.state.seed(CLAUDE, doc, BASE);
    expect(b.store.countSeatTurnsSince(since, GL)).toBe(29);
    // Its ceiling (30): one more is admitted (29 < 30), and with that one the next is not.
    expect(b.store.countSeatTurnsSince(since, GL) >= 30).toBe(false);
    turn(b.store, "claude.ai", 1_000, "googlong:mine");
    expect(b.store.countSeatTurnsSince(since, GL) >= 30).toBe(true);
    // The total counts all of it, once.
    expect(b.store.countSeatTurnsSince(since)).toBe(31);
    b.state.seed(CLAUDE, doc, BASE + 2_000);
    expect(b.store.countSeatTurnsSince(since, GL)).toBe(30);
    expect(b.store.countSeatTurnsSince(since)).toBe(31);
    // What it writes on goes on counting the account's, and the first machine takes it back whole.
    const back = b.state.snapshot(CLAUDE, BASE + 2_000);
    expect(back.turnsBy!["googlong"]).toHaveLength(30);
    a.state.seed(CLAUDE, back, BASE + 3_000);
    expect(a.store.countSeatTurnsSince(since, GL)).toBe(30);
    expect(a.store.countSeatTurnsSince(since)).toBe(31);
    // What it adopted is not said as its own standby use in its heartbeat.
    expect(Object.keys(b.state.standbyUse(CLAUDE, BASE + 3_000)).filter((k) => k.startsWith("adopted:"))).toEqual([]);
  });

  it("is written with an empty `hour` and a `day` of 0, so that an older build reads the counts: no `countsUnread`, and the other counts unchanged; `hour` and `day` are never a client's name", () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    for (let i = 0; i < 3; i++) turn(a.store, "claude.ai", -(10 + i) * 60_000, `googlong:${i}`);
    const snap = a.state.snapshot(CLAUDE, BASE);
    const written = encodeHold({ holder: "mini", holdUntil: BASE + 1000, ...snap }) as { counts: Record<string, any> };
    expect(written.counts["turns_by"]).toMatchObject({ hour: [], day: 0, googlong: expect.any(Array) });
    // An older build's rule (decodeHold of before DT1): every counts entry needs an `hour` list of numbers.
    for (const [key, raw] of Object.entries(written.counts).filter(([k]) => k === SEAT_COUNT_KEY || k === "turns_by")) expect(key + (Array.isArray(raw["hour"]) && raw["hour"].every((n: unknown) => typeof n === "number") ? "" : " unread")).toBe(key);
    const back = decodeHold({ ...written, holdUntil: BASE + 1000, updatedAt: BASE } as never)!;
    expect(back.countsUnread).toBeUndefined();
    expect(back.counts[SEAT_COUNT_KEY]).toEqual(snap.counts[SEAT_COUNT_KEY]);
    expect(back.turnsBy).toEqual(snap.turnsBy);
    // A document naming `hour` or `day` as clients: they are not clients.
    expect(decodeHold({ holder: "mini", holdUntil: BASE, counts: { turns_by: { hour: [5, 6], day: [7], googlong: [8], bmoretgif: [9] } } } as never)!.turnsBy).toEqual({ googlong: [8], bmoretgif: [9] });
  });

  it("a hold document from before this card has no `turns_by`: the client's figure starts from this machine's own turns, as today; the total is counted as before", async () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    for (let i = 0; i < 5; i++) turn(a.store, "claude.ai", -(10 + i) * 60_000, `googlong:${i}`);
    await a.holds.tick();
    at(45_000);
    await a.holds.tick();
    const path = HOLD_PATH(CLAUDE);
    const doc = fs.docs.get(path)!.data as any;
    expect(doc.counts.turns_by.googlong).toHaveLength(5);
    delete doc.counts.turns_by;
    at(170_000);
    await b.holds.tick();
    at(215_000);
    await b.holds.tick();
    expect(b.holds.held(CLAUDE)).toBe(true);
    expect(b.store.countSeatTurnsSince(since)).toBe(5);
    expect(b.store.countSeatTurnsSince(since, GL)).toBe(0);
    // And never looser than today: its own turns still count.
    turn(b.store, "claude.ai", 215_000, "googlong:own");
    expect(b.store.countSeatTurnsSince(since, GL)).toBe(1);
  });
});

describe("the document names a turn before the turn opens its page", () => {
  it("a machine that dies right after a turn begins: the next holder counts it, for the total and for the client", async () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    await a.holds.tick();
    expect(a.holds.held(CLAUDE)).toBe(true);
    for (let i = 0; i < 3; i++) turn(a.store, "claude.ai", 1_000 + i, `googlong:${i}`);
    // The runner's start: the turn's row, then the document, written out of turn and spaced.
    at(7_000);
    expect(await a.holds.writeNow(CLAUDE, { spaced: true })).toBe(true);
    const written = fs.docs.get(HOLD_PATH(CLAUDE))!.data as any;
    expect(written.counts[SEAT_COUNT_KEY].day).toBe(3);
    expect(written.counts.turns_by.googlong).toHaveLength(3);
    // It dies (no more ticks); the other takes the hold when it has run out.
    at(170_000);
    await b.holds.tick();
    at(215_000);
    await b.holds.tick();
    expect(b.holds.held(CLAUDE)).toBe(true);
    expect(b.store.countSeatTurnsSince(since)).toBe(3);
    expect(b.store.countSeatTurnsSince(since, GL)).toBe(3);
  });

  it("is written no sooner than WRITE_GAP_MS after the last write of that document, and a plain `writeNow` is not held", async () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    await a.holds.tick();
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (typeof ms === "number" && ms >= 1_000) {
        waits.push(ms);
        return real(fn, 0, ...args);
      }
      return real(fn, ms, ...args);
    }) as never);
    at(2_000);
    expect(await a.holds.writeNow(CLAUDE)).toBe(true);
    expect(waits).toEqual([]);
    at(3_000);
    expect(await a.holds.writeNow(CLAUDE, { spaced: true })).toBe(true);
    // The gap's wait, then the timer that limits the write itself.
    expect(waits).toHaveLength(2);
    expect(waits[0]).toBeLessThanOrEqual(WRITE_GAP_MS);
    expect(waits[0]).toBeGreaterThan(0);
    expect(waits[1]).toBe(WRITE_WAIT_MS);
    // After the gap it writes at once.
    at(20_000);
    waits.length = 0;
    expect(await a.holds.writeNow(CLAUDE, { spaced: true })).toBe(true);
    expect(waits).toEqual([WRITE_WAIT_MS]);
  });
});

describe("a turn's start does not wait long for the document", () => {
  it("waits at most WRITE_WAIT_MS for the write itself, then goes on with false; the write is still on its way, and the turn is not lost", async () => {
    const fs = new FakeFirestore();
    const hang = { on: false };
    const a = makeNode("mini", fs, "America/New_York", hang);
    await a.holds.tick();
    expect(a.holds.held(CLAUDE)).toBe(true);
    hang.on = true;
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (typeof ms === "number" && ms >= 1_000) {
        waits.push(ms);
        return real(fn, 0, ...args);
      }
      return real(fn, ms, ...args);
    }) as never);
    at(20_000);
    expect(await a.holds.writeNow(CLAUDE, { spaced: true })).toBe(false);
    expect(waits).toEqual([WRITE_WAIT_MS]);
    expect(WRITE_WAIT_MS).toBeLessThanOrEqual(5_000);
  });
});

describe("the 25-hour day", () => {
  it("1 November 2026, New York: the first hour's times are not added again at every read; the figures stay, for the total and for the client", () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    const start = dayStart("America/New_York", new Date(Date.UTC(2026, 10, 1, 12, 0, 0)));
    const end = nextDayStart("America/New_York", new Date(Date.UTC(2026, 10, 1, 12, 0, 0)));
    expect(end - start).toBe(25 * HOUR);
    const now = end - 20 * 60_000;
    // A's turns: three in the first hour of the day, which is more than 24 h before `now`, and two late in the day.
    const t = (ms: number) => ms - BASE;
    for (const [ms, id] of [[start + 5 * 60_000, "googlong:a"], [start + 10 * 60_000, "googlong:b"], [start + 20 * 60_000, "bmoretgif:c"], [end - 30 * 60_000, "googlong:d"], [end - 25 * 60_000, "googlong:e"]] as const) turn(a.store, "claude.ai", t(ms), id);
    expect(now - (start + 5 * 60_000)).toBeGreaterThan(24 * HOUR);
    const docOf = () => ({ holder: "mini", holdUntil: now + 100_000, updatedAt: now - 1_000, ...a.state.snapshot(CLAUDE, now) });
    vi.setSystemTime(now);
    const count = () => [b.store.countSeatTurnsSince(new Date(start)), b.store.countSeatTurnsSince(new Date(start), GL), b.store.standbyUse(CLAUDE, start)];
    b.state.reconcile(CLAUDE, docOf());
    const first = count();
    expect(first[0]).toBe(5);
    expect(first[1]).toBe(4);
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(now + (i + 1) * 30_000);
      b.state.reconcile(CLAUDE, { ...docOf(), updatedAt: now + (i + 1) * 30_000 - 1_000 });
    }
    const rows = (n: Node) => Object.values((n.store.standbyUse(CLAUDE, start - HOUR) as Record<string, number[]>)).flat().length;
    expect(b.store.countSeatTurnsSince(new Date(start))).toBe(5);
    expect(b.store.countSeatTurnsSince(new Date(start), GL)).toBe(4);
    // Rows by key: not one more than the first read made.
    expect(rows(b)).toBe(Object.values(first[2] as Record<string, number[]>).flat().length);
  });

  it("the maintenance keeps adopted rows as long as the longest day (26 h), and no longer than that", async () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    a.store.appendStandbyUse(CLAUDE, "adopted:seat", BASE - 25 * HOUR);
    a.store.appendStandbyUse(CLAUDE, "adopted:seat", BASE - 27 * HOUR);
    // The maintenance's own tick (the fake clock stands at BASE).
    await new MaintenanceScheduler({ registry: a.registry, logger: pino({ level: "silent" }) }).tick(BASE);
    expect(a.store.standbyUse(CLAUDE, BASE - 30 * HOUR)["adopted:seat"]).toEqual([BASE - 25 * HOUR]);
  });
});

describe("seats held by different machines: the day's number runs over all three sites", () => {
  it("the documents of the seats a machine does not hold add their turns, each time once: ChatGPT on one, Claude on the other, together 150, neither starts another", () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    for (let i = 0; i < 100; i++) turn(a.store, "chatgpt.com", -(10 + i) * 1_000 - 2 * HOUR);
    for (let i = 0; i < 50; i++) turn(b.store, "claude.ai", -(10 + i) * 1_000 - 2 * HOUR, `googlong:${i}`);
    const docOf = (n: Node, identity: string) => ({ holder: n.name, holdUntil: BASE + 100_000, updatedAt: BASE - 1_000, ...n.state.snapshot(identity, BASE) });
    // Each reads the other's document as a standby does (the manager's `#read` hands it over): twice, and the sum stays.
    for (let round = 0; round < 2; round++) {
      a.state.reconcile(CLAUDE, docOf(b, CLAUDE));
      b.state.reconcile(SEAT_IDENTITY["chatgpt.com"], docOf(a, SEAT_IDENTITY["chatgpt.com"]));
    }
    expect(a.store.countSeatTurnsSince(since)).toBe(150);
    expect(b.store.countSeatTurnsSince(since)).toBe(150);
    // The client's share too.
    expect(a.store.countSeatTurnsSince(since, GL)).toBe(50);
    // A's own document for its own seat does not take B's turns in as its own: it says only what its site had.
    expect(a.state.snapshot(SEAT_IDENTITY["chatgpt.com"], BASE).counts[SEAT_COUNT_KEY]!.day).toBe(100);
    // One more turn on each side, and the sum is 152 on both after the next reading.
    turn(a.store, "chatgpt.com", -1_000);
    turn(b.store, "claude.ai", -500);
    a.state.reconcile(CLAUDE, docOf(b, CLAUDE));
    b.state.reconcile(SEAT_IDENTITY["chatgpt.com"], docOf(a, SEAT_IDENTITY["chatgpt.com"]));
    expect(a.store.countSeatTurnsSince(since)).toBe(152);
    expect(b.store.countSeatTurnsSince(since)).toBe(152);
  });

  it("through the manager: a standby that reads a holder's document counts its turns", async () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs);
    const b = makeNode("linuxbox", fs);
    await a.holds.tick();
    for (let i = 0; i < 4; i++) turn(a.store, "chatgpt.com", 1_000 + i);
    at(45_000);
    await a.holds.tick();
    at(50_000);
    await b.holds.tick();
    expect(b.holds.held(SEAT_IDENTITY["chatgpt.com"])).toBe(false);
    expect(b.store.countSeatTurnsSince(since)).toBe(4);
  });
});

describe("the day is that of the seats block's zone", () => {
  /** A zone whose midnight is not the process's, whatever the process's zone is. */
  const ZONE = new Date(BASE).getTimezoneOffset() === -840 ? "Pacific/Pago_Pago" : "Pacific/Kiritimati";

  it("the turns before the zone's midnight are yesterday's, in the snapshot, in a document taken in, and in the count; a document of the day before is not taken in", () => {
    const fs = new FakeFirestore();
    const a = makeNode("mini", fs, ZONE);
    const b = makeNode("linuxbox", fs, ZONE);
    const start = dayStart(ZONE, new Date(BASE));
    const next = nextDayStart(ZONE, new Date(BASE));
    expect(next - start).toBeGreaterThanOrEqual(23 * HOUR);
    expect(next - start).toBeLessThanOrEqual(25 * HOUR);
    const now = start + 3 * HOUR;
    const t = (ms: number) => ms - BASE;
    turn(a.store, "claude.ai", t(start - HOUR), "googlong:y");
    turn(a.store, "claude.ai", t(start + HOUR), "googlong:t1");
    turn(a.store, "claude.ai", t(start + 2 * HOUR), "googlong:t2");
    const snap = a.state.snapshot(CLAUDE, now);
    expect(snap.counts[SEAT_COUNT_KEY]).toMatchObject({ day: 2, dayStart: start });
    expect(snap.turnsBy!["googlong"]).toEqual([start + HOUR, start + 2 * HOUR]);
    b.state.seed(CLAUDE, snap, now);
    expect(b.store.countSeatTurnsSince(new Date(start))).toBe(2);
    expect(b.store.countSeatTurnsSince(new Date(start), GL)).toBe(2);
    // A document of the day before (its dayStart is yesterday's) is not brought into today.
    const old = a.state.snapshot(CLAUDE, start - 30 * 60_000);
    const c = makeNode("linuxbox", fs, ZONE);
    c.state.seed(CLAUDE, old, next + HOUR);
    expect(c.store.countSeatTurnsSince(new Date(next))).toBe(0);
  });
});
