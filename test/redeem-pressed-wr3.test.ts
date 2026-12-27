/**
 * Card WR3 (contract multi-node §14.1, 25 December 2026): a redeem control was pressed and nobody knows whether it took (the answer is missing, says no, the run was cut off). The
 * time is kept before the press and told in the hold document; while it stands, a due run reads the access before it asks for a new code. (The run's part: recipe-run.test.ts;
 * the document's: profile-identities-p3.test.ts.)
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { renewThroughTheOperator, type ConfirmSteps } from "../src/recipes/bcpl-wsj.ts";
import { NOT_PRESSED, PRESSED_NO_ANSWER, pressedWords, type RecipeContext, type RefreshResult } from "../src/recipes/index.ts";
import { Store } from "../src/store/index.ts";

const HOUR = 3_600_000;
const full = { characters: 4_400, paragraphs: 22, page: 6_000 };
const teaser = { characters: 700, paragraphs: 5, page: 3_000 };
const wall: RefreshResult = { ok: false, reason: "blocked", step: "entitlement", kind: "captcha", detail: "a captcha stood in the way", url: "https://www.wsj.com/articles/x" };
const noHold = { ran_at: null, next_due: null, expires_at: null, held_since: null, local_held_since: null, cleared_at: null };
const steps = (signIn: RefreshResult | null, read: Awaited<ReturnType<ConfirmSteps["read"]>>): ConfirmSteps => ({ signIn: vi.fn(async () => signIn), read: vi.fn(async () => read) });

const run = async (opts: { expires: string | null; pressed: string | null; read: Awaited<ReturnType<ConfirmSteps["read"]>>; signIn?: RefreshResult | null; params?: Record<string, string> }) => {
  const beginsHandOff = vi.fn(async () => false);
  const stand = steps(opts.signIn ?? null, opts.read);
  const context = {
    step() {},
    params: opts.params ?? {},
    previous: { expires_at: opts.expires, last_at: new Date(Date.now() - HOUR).toISOString(), hold: noHold, redeemPressedAt: opts.pressed },
    beginsHandOff,
  } as unknown as RecipeContext;
  const result = await renewThroughTheOperator(context, "https://catalog.example/v", false, false, stand);
  return { result, asked: beginsHandOff.mock.calls.length, signedIn: (stand.signIn as ReturnType<typeof vi.fn>).mock.calls.length, read: (stand.read as ReturnType<typeof vi.fn>).mock.calls.length };
};
const past = () => new Date(Date.now() - 2 * HOUR).toISOString();
const pressedAt = () => new Date(Date.now() - 6 * HOUR).toISOString();

describe("while a press stands, a due run reads the access before it asks for a new code", () => {
  it("a fresh sign-in and one read; the pass there is a good run with the end unknown, and no code is asked for", async () => {
    const out = await run({ expires: past(), pressed: pressedAt(), read: full });
    expect(out).toMatchObject({ asked: 0, signedIn: 1 });
    expect(out.result).toMatchObject({ ok: true });
    expect(out.result).not.toHaveProperty("expires_at");
    expect((out.result as { detail: string }).detail).toContain("no new code asked for");
  });

  it("also where the end is not known at all, and where the read before already showed the pass (the fresh sign-in is the evidence)", async () => {
    expect((await run({ expires: null, pressed: pressedAt(), read: teaser })).asked).toBe(1);
    const out = await run({ expires: past(), pressed: pressedAt(), read: full });
    expect(out.result.ok).toBe(true);
  });

  it("a teaser after the fresh sign-in is the one thing that leads on to a new code", async () => {
    const out = await run({ expires: past(), pressed: pressedAt(), read: teaser });
    expect(out.asked).toBe(1);
    expect(out.signedIn).toBe(1);
    // The read before, and the one after the fresh sign-in.
    expect(out.read).toBe(2);
  });

  it("a wall, or a sign-in that stops, is the failure it is: no code is asked for", async () => {
    expect((await run({ expires: past(), pressed: pressedAt(), read: wall })).asked).toBe(0);
    const stopped = await run({ expires: past(), pressed: pressedAt(), read: full, signIn: { ...wall, step: "wsj-sign-in" } });
    expect(stopped.asked).toBe(0);
    expect(stopped.result).toMatchObject({ ok: false, step: "wsj-sign-in" });
    expect(stopped.read).toBe(1);
  });

  it("with no press standing nothing is read first: a teaser past the end asks for the code at once, as before", async () => {
    const out = await run({ expires: past(), pressed: null, read: teaser });
    expect(out).toMatchObject({ asked: 1, signedIn: 0 });
  });
});

describe("the words of a failure say whether a redeem was pressed", () => {
  const failed = { ok: false, reason: "step_failed", step: "redeem", detail: "the page said nothing" } as const;
  it("once, in the same words wherever they are set", () => {
    const said = pressedWords(failed, true) as { detail: string };
    expect(said.detail).toBe(`the page said nothing; ${PRESSED_NO_ANSWER}`);
    expect((pressedWords(said as never, false) as { detail: string }).detail).toBe(said.detail);
    expect((pressedWords(failed, false) as { detail: string }).detail).toBe(`the page said nothing; ${NOT_PRESSED}`);
  });
});

describe("pgcmls: told before the press, and its words", () => {
  const source = readFileSync(new URL("../src/recipes/pgcmls-nytimes.ts", import.meta.url), "utf8");
  it("asks `pressing` before the REDEEM control is clicked, and presses nothing when it cannot be told", () => {
    const asked = source.indexOf("context.pressing && !(await context.pressing())");
    const clicked = source.indexOf("await redeemButton.click(");
    expect(asked).toBeGreaterThan(0);
    expect(clicked).toBeGreaterThan(asked);
    expect(source.slice(asked, clicked)).toContain("PRESS_NOT_TOLD");
    expect(source).toContain("state.pressed = true;");
  });
  it("puts the words on the failures of the redeem, the NYT login and the confirmation", () => {
    expect(source).toContain('result.step === "redeem" || result.step === "confirm" || result.step === "nyt-login"');
    expect(source).toContain("pressedWords(result, state.pressed)");
  });
});

describe("bcpl's words after the browse call has begun", () => {
  const source = readFileSync(new URL("../src/recipes/bcpl-wsj.ts", import.meta.url), "utf8");
  it("a call that stopped says pressed (nobody knows); a complete answer names a press or none; a call never made is certain", () => {
    const stopped = source.slice(source.indexOf("if (!outcome.ok) {"), source.indexOf("if (!answer.succeeded) {"));
    expect(stopped).toContain("}, true) as RefreshResult");
    expect(stopped).not.toContain("unpressed");
    const answered = source.slice(source.indexOf("if (!answer.succeeded) {"), source.indexOf("context.redeemed?.(endsAt)"));
    expect(answered).toContain("if (!answer.pressed) context.unpressed?.();");
    expect(answered).toContain("}, Boolean(answer.pressed)) as RefreshResult");
    const notRunning = source.slice(source.indexOf("if (!running) {"), source.indexOf("const outcome = await running;"));
    expect(notRunning).toContain("context.unpressed?.();");
    expect(notRunning).toContain("${NOT_PRESSED}");
  });
});

describe("the store's mark", () => {
  it("keeps the later time, and is cleared", () => {
    const store = new Store(":memory:");
    expect(store.redeemPressedAt("bcpl")).toBeNull();
    store.setRedeemPressed("bcpl", "2026-12-25T10:00:00.000Z");
    store.setRedeemPressed("bcpl", "2026-12-25T09:00:00.000Z");
    expect(store.redeemPressedAt("bcpl")).toBe("2026-12-25T10:00:00.000Z");
    store.clearRedeemPressed("bcpl");
    expect(store.redeemPressedAt("bcpl")).toBeNull();
    expect(store.refreshHold("bcpl")).toMatchObject({ ran_at: null, held_since: null });
  });
});

describe("the mark is changed by nothing but its own rule", () => {
  it("raiseRefreshEnd, setRefreshGood, setRefreshHold and the local hold leave it; an older press never replaces a newer one", () => {
    const store = new Store(":memory:");
    store.setRedeemPressed("bcpl", "2026-12-25T10:00:00.000Z");
    store.raiseRefreshEnd("bcpl", "2026-12-28T00:00:00.000Z");
    store.setRefreshGood("bcpl", "2026-12-25T09:00:00.000Z", "2026-12-25T15:00:00.000Z", "2026-12-26T00:00:00.000Z");
    store.setRefreshHold("bcpl", { held_since: "2026-12-25T09:30:00.000Z", cleared_at: "2026-12-25T09:40:00.000Z" });
    store.setLocalRefreshHold("bcpl", "2026-12-25T09:50:00.000Z", "2026-12-26T00:00:00.000Z");
    store.clearLocalRefreshHold("bcpl");
    store.setRedeemPressed("bcpl", "2026-12-25T08:00:00.000Z");
    expect(store.redeemPressedAt("bcpl")).toBe("2026-12-25T10:00:00.000Z");
  });
  it("the local hold keeps the end known when it began, not the end of a later stop", () => {
    const store = new Store(":memory:");
    store.setLocalRefreshHold("bcpl", "2026-12-25T09:50:00.000Z", "2026-12-26T00:00:00.000Z");
    store.setLocalRefreshHold("bcpl", "2026-12-25T11:00:00.000Z", "2026-12-28T00:00:00.000Z");
    expect(store.localHeldEnd("bcpl")).toBe("2026-12-26T00:00:00.000Z");
    expect(store.refreshHold("bcpl").local_held_since).toBe("2026-12-25T11:00:00.000Z");
    store.clearLocalRefreshHold("bcpl");
    expect(store.localHeldEnd("bcpl")).toBeNull();
  });
});
