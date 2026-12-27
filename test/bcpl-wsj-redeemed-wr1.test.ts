/**
 * Card WR1 (25 December 2026): the library's code was redeemed in the owner's Chrome and what came after, on bcpl, did not end in a confirmed renewal (a wall at the
 * WSJ sign-in or at the article, a sign-in that stopped, a page that did not render). The stored end did not move, so the next check was `!inPass` and asked the library
 * for a second code. Now such an end stays a FAILURE with its own step and words (a wall met is raised as before), and carries the new end (`redeemed`); the next check is
 * inside the pass, and no path inside the pass reaches `beginsHandOff`. (The run's own part, with the throw and the time limit: recipe-run.test.ts.)
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { confirmRedeemed, GRANTED_ELSEWHERE, noteWsjReached, PASS_MS, realSteps, renewThroughTheOperator, type ConfirmSteps } from "../src/recipes/bcpl-wsj.ts";
import { REDEEMED_WORDS, redeemedFailure, type RecipeContext, type RefreshResult } from "../src/recipes/index.ts";

const HOUR = 3_600_000;
const said = { pressed: "REGISTER", final: "/p/x/welcome" };
const wall: RefreshResult = { ok: false, reason: "blocked", step: "entitlement", kind: "captcha", detail: "a captcha stood in the way", url: "https://www.wsj.com/articles/x" };
const full = { characters: 4_400, paragraphs: 22, page: 6_000 };
const teaser = { characters: 700, paragraphs: 5, page: 3_000 };
const steps = (signIn: RefreshResult | null, read: Awaited<ReturnType<ConfirmSteps["read"]>>): ConfirmSteps => ({ signIn: async () => signIn, read: async () => read });
const noHold: { ran_at: string | null; next_due: string | null; expires_at: string | null; held_since: string | null; local_held_since: string | null; cleared_at: string | null } = { ran_at: null, next_due: null, expires_at: null, held_since: null, local_held_since: null, cleared_at: null };

describe("a redemption the confirmation could not read", () => {
  it("stays a failure with its own step and words, carries the new end, and raises nothing less than before", async () => {
    const ends = new Date(Date.now() + PASS_MS).toISOString();
    const context = { step() {} } as unknown as RecipeContext;
    for (const [name, run, step, reason] of [
      ["a wall at the fresh sign-in", steps({ ...wall, step: "wsj-sign-in" }, full), "wsj-sign-in", "blocked"],
      ["a wall at the article", steps(null, wall), "entitlement", "blocked"],
      ["a sign-in that stopped", steps({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: "asks for a code", url: "https://sso.example/x" }, full), "wsj-sign-in", "login_required"],
      ["a page that did not render", steps(null, { ok: false, reason: "step_failed", step: "entitlement", detail: "did not render", quiet: true }), "entitlement", "step_failed"],
    ] as const) {
      const result = await confirmRedeemed(context, said, run, ends);
      expect(result.ok, name).toBe(false);
      if (result.ok) continue;
      expect(result.step, name).toBe(step);
      expect(result.reason, name).toBe(reason);
      expect(result.redeemed, name).toEqual({ expires_at: ends });
      if (reason === "blocked") expect(result.kind).toBe("captcha");
      // Said as not confirmed, never in the words of a confirmed renewal (`gates.mjs` reads R by them).
      expect(result.detail).toContain(`${REDEEMED_WORDS} bcpl:`);
      expect(result.detail).not.toContain("renewed through the owner's Chrome");
    }
  });

  it("keeps the meaning of what it did read: a teaser after the fresh sign-in is the held, named stop and carries the end too; a full article is the confirmed renewal and carries none", async () => {
    const context = { step() {} } as unknown as RecipeContext;
    const ends = new Date(Date.now() + PASS_MS).toISOString();
    const held = await confirmRedeemed(context, said, steps(null, teaser), ends);
    expect(held).toMatchObject({ ok: false, step: "entitlement", beginsHold: true, redeemed: { expires_at: ends } });
    expect((held as { detail: string }).detail).toContain(GRANTED_ELSEWHERE);
    const good = await confirmRedeemed(context, said, steps(null, full), ends);
    expect(good).toMatchObject({ ok: true, expires_at: ends });
    expect(good).not.toHaveProperty("redeemed");
    expect((good as { detail: string }).detail).toContain("renewed through the owner's Chrome");
  });

  it("says the redemption once, whoever marks the failure (the recipe's own return, or the run after a throw)", () => {
    const first = redeemedFailure(wall as Extract<RefreshResult, { ok: false }>, "2030-01-01T00:00:00.000Z", "bcpl");
    expect(redeemedFailure(first as Extract<RefreshResult, { ok: false }>, "2031-01-01T00:00:00.000Z", "bcpl")).toBe(first);
    expect((first as { detail: string }).detail.match(/redeemed in the owner's Chrome/g)).toHaveLength(1);
  });
});

describe("a run that has ended signs in to nothing more", () => {
  it("the check of the redemption after the time limit types nothing and reads nothing, and still carries the end", async () => {
    const ends = new Date(Date.now() + PASS_MS).toISOString();
    const signIn = vi.fn(async () => null);
    const read = vi.fn(async () => full);
    const context = { step() {}, ended: () => true } as unknown as RecipeContext;
    const result = await confirmRedeemed(context, said, { signIn, read }, ends);
    expect(result).toMatchObject({ ok: false, step: "entitlement", redeemed: { expires_at: ends } });
    expect(signIn).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
  it("one that ends between the sign-in and the read does not read", async () => {
    let over = false;
    const read = vi.fn(async () => full);
    const context = { step() {}, ended: () => over } as unknown as RecipeContext;
    const result = await confirmRedeemed(context, said, { signIn: async () => ((over = true), null), read }, new Date(Date.now() + PASS_MS).toISOString());
    expect(result.ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("inside the pass no path reaches a new hand-off", () => {
  const run = async (expires: string | null, read: Awaited<ReturnType<ConfirmSteps["read"]>>, hold = noHold, signIn: RefreshResult | null = null, params: Record<string, string> = {}) => {
    const beginsHandOff = vi.fn(async () => false);
    const context = { step() {}, params, previous: { expires_at: expires, last_at: new Date(Date.now() - HOUR).toISOString(), hold }, beginsHandOff } as unknown as RecipeContext;
    const result = await renewThroughTheOperator(context, "https://catalog.example/v", false, false, steps(signIn, read));
    return { result, asked: beginsHandOff.mock.calls.length };
  };
  const inside = new Date(Date.now() + 40 * HOUR).toISOString();
  const held = { ...noHold, held_since: new Date(Date.now() - 2 * HOUR).toISOString() };

  it("a full article, a teaser, a wall at either read, a sign-in that stops, a standing hold, a fresh sign-in asked for: the library is never asked for a code", async () => {
    for (const [name, outcome] of [
      ["full", await run(inside, full)],
      ["teaser", await run(inside, teaser)],
      ["wall at the first read", await run(inside, wall)],
      ["teaser, then the fresh sign-in stops", await run(inside, teaser, noHold, wall)],
      ["teaser under a standing hold", await run(inside, teaser, held)],
      ["a fresh sign-in asked for, teaser", await run(inside, teaser, noHold, null, { wsj_resign_in_at: new Date(Date.now() + HOUR).toISOString() })],
    ] as const) {
      expect(outcome.asked, name).toBe(0);
    }
  });

  it("past the end it is asked once (the code the redemption would have spent): so the moved end is what stands between a failed redemption and a second code", async () => {
    for (const read of [teaser, full]) {
      expect((await run(new Date(Date.now() - HOUR).toISOString(), read)).asked).toBe(1);
    }
    expect((await run(null, teaser)).asked).toBe(1);
  });
});

describe("the steps a caller stands in with are the ones used to the end", () => {
  it("renewThroughTheOperator hands its own `steps` to the confirmation, not the real ones", () => {
    const source = readFileSync(new URL("../src/recipes/bcpl-wsj.ts", import.meta.url), "utf8");
    expect(source).toContain("answer.final }, steps, endsAt);");
    expect(source).not.toContain("realSteps, endsAt);");
  });
});

describe("`notReached` is said only while no page of WSJ has been reached in the run (repair 10)", () => {
  const noArticle = () => ({ step() {}, params: {}, frontPageLinks: () => [], carriedArticle: () => null }) as unknown as RecipeContext;
  it("the first read with no article says it; the same ending after a WSJ sign-in does not", async () => {
    const first = await realSteps.read(noArticle());
    expect(first).toMatchObject({ ok: false, step: "entitlement", notReached: true });
    const after = noArticle();
    noteWsjReached(after);
    const late = await realSteps.read(after);
    expect(late).toMatchObject({ ok: false, step: "entitlement" });
    expect(late).not.toHaveProperty("notReached");
  });
});
