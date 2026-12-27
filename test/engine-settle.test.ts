/**
 * The settle wait's own rules, against a fake page whose answer changes on a
 * schedule; the whole path runs against a real stale list in
 * engine-drive.e2e.test.ts.
 */
import { describe, expect, it } from "vitest";
import { settleResults } from "../src/consumers/googlong/fetch.ts";
import { registerEngine, SETTLE_BOUND_MS, type EngineRecipe } from "../src/engines/index.ts";

/** A page whose parser answers `answers[i]` from `at[i]` ms after the start. */
function pageChanging(answers: unknown[], at: number[]) {
  const started = Date.now();
  let calls = 0;
  return {
    calls: () => calls,
    page: {
      evaluate: async () => {
        calls += 1;
        const elapsed = Date.now() - started;
        let index = 0;
        for (let i = 0; i < at.length; i++) if (elapsed >= at[i]!) index = i;
        return answers[index];
      },
    } as never,
  };
}
const answer = (titles: string[]) => ({ sawContainer: true, candidates: titles.length, results: titles.map((t) => ({ url: `https://x/${t}`, title: t })) });

describe("a settle", () => {
  it("waits out a list that is replaced, and takes it once it has held still", async () => {
    const { page } = pageChanging([answer(["stranger"]), answer(["public figure"])], [0, 300]);
    const started = Date.now();
    expect(await settleResults(page, "x", 400, 5_000, 20)).toBe(true);
    // At least the replacement's time plus the quiet period.
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  });

  it("counts the container and the count, not only the rows", async () => {
    const stale = { sawContainer: true, candidates: 18, results: [] };
    const none = { sawContainer: true, candidates: 0, results: [] };
    const { page } = pageChanging([stale, none], [0, 200]);
    const started = Date.now();
    expect(await settleResults(page, "x", 300, 5_000, 20)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
  });

  it("gives up at its bound when the answer never holds still", async () => {
    const answers = Array.from({ length: 40 }, (_, i) => answer([`row ${i}`]));
    const { page } = pageChanging(answers, answers.map((_, i) => i * 50));
    expect(await settleResults(page, "x", 300, 1_000, 20)).toBe(false);
  });

  it("is declared within a drive step's bound, or the recipe does not register", () => {
    const base = {
      engine: "x", profile: "anon", describe: "x", url: () => "https://example.test/",
      cadence: { minGapMs: 0, jitterMs: 0, perHour: 1, perDay: 1 },
      parser: "(() => ({ sawContainer: false, results: [], candidates: 0 }))()",
    };
    expect(() => registerEngine({ ...base, id: "settle_zero", settleMs: 0 } as EngineRecipe)).toThrow(/settleMs/);
    expect(() => registerEngine({ ...base, id: "settle_long", settleMs: SETTLE_BOUND_MS } as EngineRecipe)).toThrow(/settleMs/);
    expect(() => registerEngine({ ...base, id: "settle_ok", settleMs: 1_500 } as EngineRecipe)).not.toThrow();
  });
});
