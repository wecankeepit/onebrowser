/**
 * Card c1: one test turn a site a day after its scheduled reading, at level 1, peers first, never retried; passed only
 * answered, with the nonce, the level's model and the page put back.
 */
import { describe, expect, it } from "vitest";
import { seatsSchema } from "../src/config/schema.ts";
import { SEATS_READING_ELSEWHERE, SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { dailyTest, DAILY_WAIT_MS, type DailyTestDeps } from "../src/seats/daily.ts";
import { withRefusing, type LevelTable, type SeatCatalog } from "../src/seats/catalog.ts";
import type { SeatAnswer, SeatTurnRequest } from "../src/seats/turn.ts";

const CATALOG = {
  site: "claude.ai",
  modes: [{ id: "chat", label: "Claude", via: ["Claude"], searchAlwaysOn: true, effort: { label: "Effort", kind: "effort", values: ["Low", "Medium", "High"] }, models: [{ label: "Haiku 5.5", names: "Haiku 5.5", state: null }] }],
} as unknown as SeatCatalog;
const LEVELS: LevelTable = { "claude.ai": { 1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" } } };

function deps(over: Partial<DailyTestDeps> & { reply?: (request: SeatTurnRequest) => SeatAnswer } = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  const notes: [string, string | null][] = [];
  const asked: SeatTurnRequest[] = [];
  let t = Date.parse("2026-11-24T09:20:00Z");
  const nonceOf = (r: SeatTurnRequest) => /NONCE-([0-9a-f]+)/.exec(String(r.input[0]!.content))![1];
  const reply =
    over.reply ??
    ((r: SeatTurnRequest) => ({ ok: true, turnId: 300, response: { text: `The sky scatters blue light.\nNONCE-${nonceOf(r)}`, by: { site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", names: "Haiku 5.5", effort: "Low", tools: [], label: "Haiku 5.5 Low" } }, input: { chars: 1, fnv: 1, rawDiffers: false }, trace: [] }) as unknown as SeatAnswer);
  const d: DailyTestDeps = {
    enabled: () => true,
    levels: () => LEVELS,
    catalog: () => CATALOG,
    busy: () => false,
    turn: async (r) => {
      asked.push(r);
      return reply(r);
    },
    restored: () => true,
    record: (e) => events.push(e),
    note: (site, why) => notes.push([site, why]),
    now: () => new Date(t),
    sleep: async (ms) => {
      t += ms;
    },
    ...over,
  };
  return { d, events, notes, asked };
}

describe("the daily test turn (card c1)", () => {
  it("asks, after its wait, whether this node may make it, and makes no turn where it may not (card V5)", async () => {
    let n = 0;
    const { d, asked } = deps({ busy: () => n++ < 2, blocked: () => (n > 2 ? "another machine reads this site now" : null) });
    expect(await dailyTest(d, "claude.ai", true)).toMatchObject({ result: "skipped", why: "another machine reads this site now" });
    expect(asked).toEqual([]);
  });

  it("makes no turn where a connector of the owner's account is on, which no temporary chat can turn off, and takes an old failure's row away", async () => {
    const on = withRefusing(CATALOG, "chat", { kind: "tools", toolsOn: ["connector"] });
    const { d, asked, notes } = deps({ catalog: () => on });
    expect(await dailyTest(d, "claude.ai", true)).toMatchObject({ result: "skipped", why: expect.stringContaining("a connector of the owner's account is on") });
    expect(asked).toEqual([]);
    expect(notes).toEqual([["claude.ai", null]]);
    // Any other refusal is still tried and told.
    const other = deps({ catalog: () => withRefusing(CATALOG, "chat", { kind: "tools", toolsOn: ["connector", "image"] }) });
    expect((await dailyTest(other.d, "claude.ai", true)).result).toBe("passed");
    expect(other.asked).toHaveLength(1);
  });

  // Card V5's hookup in main.ts, as a function: the daemon hands the test turn the readings' own gate (`blockWhy`), so the turn and the reading say the same words.
  it("is held back by the readings' gate itself, in its words, and goes on where that gate lets the site through", async () => {
    const config = { holds: { enabled: true, identities: ["job-seats-reading"] }, seats: { read_every_days: 1 } } as never;
    let held = false;
    const gate = new SeatsReadingGate({ node: "mini", config: () => config, gate: () => (held ? "job-seats-reading: held by linuxbox" : null), holds: () => ({ usable: () => true }) });
    const { d, asked } = deps({ blocked: (site) => gate.blockWhy(site) });
    held = true;
    expect(await dailyTest(d, "claude.ai", true)).toMatchObject({ result: "skipped", why: SEATS_READING_ELSEWHERE });
    expect(asked).toEqual([]);
    expect(SEATS_READING_ELSEWHERE).toBe("another machine reads this site now");
    held = false;
    expect(gate.blockWhy("claude.ai")).toBeNull();
    expect((await dailyTest(d, "claude.ai", true)).result).toBe("passed");
    expect(asked).toHaveLength(1);
  });

  it("card SR1: another node's reading of this slot counts, but not where the catalog here shows nothing under two reading periods old; with none here it counts", () => {
    const at = new Date("2026-12-24T09:15:00Z");
    const ago = (hours: number) => new Date(at.getTime() - hours * 3_600_000).toISOString();
    const due = (days: number, mark: number, own: number | null | undefined) => {
      const config = { holds: { enabled: true, identities: ["job-seats-reading"] }, seats: { read_every_days: days } } as never;
      const gate = new SeatsReadingGate({ node: "mini", config: () => config, gate: () => null, holds: () => ({ usable: () => true }), ...(own === undefined ? {} : { catalogReadAt: () => (own === null ? null : ago(own)) }) });
      const reader = { due: () => ["claude.ai" as const], start: () => ({ started: Promise.resolve([]) }) };
      gate.wrap(reader as never);
      gate.mark("claude.ai", ago(mark));
      return (reader.due as (at: Date) => string[])(at).length === 1;
    };
    // Daily: the other node read it 5 hours ago. Here two days old at most: enough. Older: read. None here: the first reading is the owner's to ask for.
    expect([due(1, 5, 30), due(1, 5, 48), due(1, 5, 49), due(1, 5, null)]).toEqual([false, false, true, false]);
    // Every seven days: a reading six days old stands for a catalog up to fourteen days old.
    expect([due(7, 144, 14 * 24), due(7, 144, 14 * 24 + 1)]).toEqual([false, true]);
    // The other node's reading too old to count: read, whatever is here. Nobody says what is here: as before.
    expect([due(1, 12, 30), due(1, 5, undefined)]).toEqual([true, false]);
  });

  it("is off by default in the config", () => {
    expect(seatsSchema.parse({}).daily_test).toBe(false);
    expect(seatsSchema.parse({ daily_test: true }).daily_test).toBe(true);
  });

  it("sends level 1 with a fresh nonce as a caller of its own, and passes on the nonce, the model and the put-back", async () => {
    const { d, events, notes, asked } = deps();
    expect(await dailyTest(d, "claude.ai", true)).toEqual({ site: "claude.ai", result: "passed", why: null });
    expect(asked[0]).toMatchObject({ site: "claude.ai", mode: "chat", level: 1, acceptSiteSearch: true, caller: "daily", step: "respond", tools: [] });
    expect(asked[0]!.requestId).toMatch(/^daily:claude\.ai:2026-11-24:[0-9a-f]{8}$/);
    expect(asked[0]).not.toHaveProperty("chat");
    expect(events).toEqual([{ level: "info", type: "seat.daily_test", msg: "claude.ai: passed (turn 300)" }]);
    expect(notes).toEqual([["claude.ai", null]]);
  });

  it("fails, said and noted for the owner, on a missing nonce, another model, a page not put back or no answer; never retried", async () => {
    const wrong = deps({ reply: (r) => ({ ok: true, turnId: 301, response: { text: "no nonce", by: { modelLabel: "Sonnet 5.5" } }, input: {}, trace: [] }) as unknown as SeatAnswer, restored: () => false });
    expect(await dailyTest(wrong.d, "claude.ai", true)).toMatchObject({ result: "failed", why: "the nonce is not in the reply; by.modelLabel is not level 1's model; the page was not put back" });
    expect(wrong.events.at(-1)).toMatchObject({ level: "warn", msg: "claude.ai: failed (turn 301); the nonce is not in the reply; by.modelLabel is not level 1's model; the page was not put back" });
    expect(wrong.notes).toEqual([["claude.ai", "the nonce is not in the reply; by.modelLabel is not level 1's model; the page was not put back"]]);
    const refused = deps({ reply: () => ({ ok: false, turnId: null, error: "unavailable", detail: "x", message: "x", trace: [] }) as unknown as SeatAnswer });
    expect(await dailyTest(refused.d, "claude.ai", true)).toMatchObject({ result: "failed", why: "not answered (unavailable)" });
    expect(refused.asked).toHaveLength(1);
  });

  it("is skipped, said, where the reading did not store, no level 1 holds, or peers hold the runner its whole wait", async () => {
    const a = deps();
    expect(await dailyTest(a.d, "claude.ai", false)).toMatchObject({ result: "skipped", why: "its scheduled reading did not store" });
    const b = deps({ levels: () => ({ "claude.ai": { 1: { mode: "chat", modelLabel: "Haiku 6", effort: "Low" } } }) });
    expect(await dailyTest(b.d, "claude.ai", true)).toMatchObject({ result: "skipped", why: "level 1 does not hold against its catalog (model)" });
    const c = deps({ busy: () => true });
    expect(await dailyTest(c.d, "claude.ai", true)).toMatchObject({ result: "skipped", why: "peers' turns held the runner for its whole wait" });
    expect([a.asked, b.asked, c.asked].every((x) => x.length === 0)).toBe(true);
    expect(c.events.at(-1)).toMatchObject({ type: "seat.daily_test", msg: "claude.ai: skipped; peers' turns held the runner for its whole wait" });
    // Off: nothing at all.
    const off = deps({ enabled: () => false });
    expect(await dailyTest(off.d, "claude.ai", true)).toMatchObject({ result: "skipped" });
    expect(off.events).toEqual([]);
  });

  it("waits for a peer's turn to finish, then goes", async () => {
    let n = 0;
    const w = deps({ busy: () => n++ < 3 });
    expect(await dailyTest(w.d, "claude.ai", true)).toMatchObject({ result: "passed" });
    expect(DAILY_WAIT_MS).toBe(2 * 3_600_000);
  });
});
