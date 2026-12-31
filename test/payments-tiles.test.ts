/**
 * Payments cards P1 (tiles) and P2 (tiles): each tile links to its provider's own page, taken from the catalog and never written into the view,
 * and the Nous Plus tile says what its "out" is when the plan credit has only not been read lately. Fixtures only: no page is opened.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOverview, type OverviewInput } from "../src/payments/overview.ts";
import { allPages, keyTilePageOf, planTilePageOf, planVerdictPageOf, PROVIDERS } from "../src/payments/providers.ts";
import type { AccountView, SubscriptionView } from "../src/payments/service.ts";
import { elapsedWords, keyCards, planRows, READ_NO_RESULT, readingWords, readOutcome } from "../src/ui/payments-view.js";

const NOW = new Date("2026-12-17T17:35:00Z");

const account = (id: string, provider: string): AccountView =>
  ({ id, provider, label: id, fingerprint: "x", shared: true, capPerDayUsd: null, createdAt: "", updatedAt: "", verifiedAt: null, verifiedOk: true, verifiedCode: null, creditLeftUsd: null, kind: "inference", source: "keychain", usable: true, capped: false, spentTodayUsd: 0, enteredAs: null, reading: null, balanceUsd: null, spentThisMonthUsd: null, dailySpendUsd: null, runwayDays: null }) as unknown as AccountView;
const sub = (id: string, provider: string, plan: string, surfaces: string[]): SubscriptionView => ({ id, provider, providerName: provider, plan, priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces, note: "", allowance: { out: false, note: "" } }) as unknown as SubscriptionView;
const TOTALS = { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const input = (over: Partial<OverviewInput>): OverviewInput => ({ now: NOW, accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, ...over });
const name = (id: string) => id;

describe("each tile links to a page of the catalog", () => {
  it("picks a plan's usage page, else its plan page, and a key's balance page, else its key page", () => {
    expect(planTilePageOf("openai")).toBe("https://chatgpt.com/settings/usage");
    expect(planTilePageOf("google")).toBe("https://gemini.google.com/usage");
    expect(planTilePageOf("opencode")).toBe("https://opencode.ai/console");
    // Card P1b: where a page states the tile's verdict (Nous's plan credit), the tile opens it, not the usage page that comes first in the table.
    expect(planTilePageOf("nous")).toBe("https://portal.nousresearch.com/billing");
    expect(planVerdictPageOf("nous")?.id).toBe("nous:billing");
    for (const p of PROVIDERS) if (p.id !== "nous") expect(planVerdictPageOf(p.id)).toBeNull();
    // Brave's plan page reads only `plan`: it is the one there is.
    expect(planTilePageOf("brave")).toBe("https://api-dashboard.search.brave.com/app/subscriptions/active");
    // No claude.ai page is in the catalog (the extension cannot open the Claude app's settings), so no address is made up for it.
    expect(planTilePageOf("anthropic")).toBeNull();
    expect(planTilePageOf("not-a-provider")).toBeNull();

    expect(keyTilePageOf("nous")).toBe("https://portal.nousresearch.com/billing");
    expect(keyTilePageOf("openai")).toBe("https://platform.openai.com/settings/organization/billing/overview");
    expect(keyTilePageOf("anthropic")).toBe("https://platform.claude.com/settings/billing");
    // No console page reads a balance for these: the key page.
    expect(keyTilePageOf("openrouter")).toBe("https://openrouter.ai/keys");
    expect(keyTilePageOf("google")).toBe("https://aistudio.google.com/apikey");
    expect(keyTilePageOf("other:thing")).toBeNull();
  });

  it("only ever returns an https address that the table holds", () => {
    const held = new Set([...allPages().map((p) => p.url), ...PROVIDERS.flatMap((p) => [...(p.keysUrl ? [p.keysUrl] : []), ...(p.tileUrl ? [p.tileUrl] : [])])]);
    for (const p of PROVIDERS) for (const url of [planTilePageOf(p.id), keyTilePageOf(p.id)]) if (url) {
      expect(url.startsWith("https://")).toBe(true);
      expect(held.has(url)).toBe(true);
    }
  });

  it("carries the address on the overview's plan and key tiles, and on the rows the page draws", () => {
    const ov = buildOverview(input({ accounts: [account("n1", "nous"), account("n2", "nous"), account("o", "openrouter"), account("x", "other:thing")], subscriptions: [sub("gp", "google", "Google AI Pro", ["gemini"]), sub("cl", "anthropic", "Claude Pro", ["claude.ai"])] }));
    expect(ov.plans.find((p) => p.id === "gp")!.pageUrl).toBe("https://gemini.google.com/usage");
    expect(ov.plans.find((p) => p.id === "cl")).not.toHaveProperty("pageUrl");
    expect(ov.plans.find((p) => p.id === "gp")).not.toHaveProperty("readPageId");
    expect(ov.payg.find((p) => p.id === "n1")!.pageUrl).toBe("https://portal.nousresearch.com/billing");
    expect(ov.payg.find((p) => p.id === "x")).not.toHaveProperty("pageUrl");

    const rows = planRows(ov, name);
    expect(rows.find((r) => r.id === "gp")!.pageUrl).toBe("https://gemini.google.com/usage");
    expect(rows.find((r) => r.id === "cl")!.pageUrl).toBeNull();
    const cards = keyCards(ov, name);
    const all = [...cards.need, ...cards.read, ...cards.rest];
    expect(all.find((c) => c.provider === "nous")!.pageUrl).toBe("https://portal.nousresearch.com/billing");
    expect(all.find((c) => c.provider === "other:thing")!.pageUrl).toBeNull();
  });

  it("offers 'Read now' only where a page states the tile's verdict, and posts to the read route the daemon already has", () => {
    const ov = buildOverview(input({ subscriptions: [sub("np", "nous", "Nous Plus", ["hermes"]), sub("gp", "google", "Google AI Pro", ["gemini"])] }));
    expect(ov.plans.find((p) => p.id === "np")).toMatchObject({ pageUrl: "https://portal.nousresearch.com/billing", readPageId: "nous:billing" });
    const rows = planRows(ov, name);
    expect(rows.find((r) => r.id === "np")!.readPageId).toBe("nous:billing");
    expect(rows.find((r) => r.id === "gp")!.readPageId).toBeNull();
    // The id is one the table holds, so the route knows it.
    expect(allPages().map((p) => p.id)).toContain("nous:billing");
    const source = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(source).toContain('call("POST", `/api/payments/pages/${encodeURIComponent(pageId)}/read`)');
    // The plan tile draws the button only for a row that has a page id.
    expect(source).toContain("if (r.readPageId) alw.append(readNowBlock(r));");
    // A refusal of the route reaches the owner in the route's own words, on the tile and at the top.
    expect(source).toContain('Object.assign(state, { busy: false, text: error.message, tone: "bad" });');
  });

  it("draws the link with the new-tab attributes, and the view holds no address of its own", () => {
    const source = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(source).toContain('target: "_blank", rel: "noopener noreferrer"');
    for (const file of ["payments.js", "payments-view.js"]) {
      const text = readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
      expect(text).not.toMatch(/chatgpt\.com|gemini\.google\.com|portal\.nousresearch\.com|opencode\.ai\/console/);
    }
  });
});

describe("the Nous Plus tile says what its out is", () => {
  const plus = sub("np", "nous", "Nous Plus", ["hermes"]);
  const credit = (at: string, subscriptionUsd: number) => ({ nous: { subscriptionUsd, topupUsd: 4.25, spentPeriodUsd: null, at } });
  const noteOf = (over: Partial<OverviewInput>) => {
    const ov = buildOverview(input({ subscriptions: [plus], allowance: { hermes: { out: true } }, ...over }));
    return { meter: ov.plans[0]!.meters[0]!, note: planRows(ov, name, NOW.getTime())[0]!.note };
  };

  it("names the last plan credit and its age when the reading is old, not 'out of allowance'", () => {
    const { meter, note } = noteOf({ planCredit: credit("2026-12-17T10:20:00.000Z", 19.60) });
    expect(meter).toMatchObject({ surface: "hermes", state: "out", waitingForRead: { creditUsd: 19.60, at: "2026-12-17T10:20:00.000Z" } });
    expect(note).toEqual({ tone: "grey", text: "plan credit $19.60 when last read (7 h ago); not read since, so hermes waits for a read" });
  });

  it("says the page has not been read where no plan credit was ever read", () => {
    const { meter, note } = noteOf({});
    expect(meter.waitingForRead).toEqual({});
    expect(note).toEqual({ tone: "grey", text: "the billing page has not been read, so hermes waits for a read" });
  });

  it("keeps 'out of allowance' for a fresh reading that is low, or an out that is not Nous's", () => {
    const low = noteOf({ planCredit: credit("2026-12-17T17:00:00.000Z", 2.5) });
    expect(low.meter).not.toHaveProperty("waitingForRead");
    expect(low.note).toEqual({ tone: "warn", text: "out of allowance" });
    // Exactly at the two-hour line is still fresh, as planCreditVerdict has it.
    expect(noteOf({ planCredit: credit("2026-12-17T15:35:00.000Z", 2.5) }).meter).not.toHaveProperty("waitingForRead");
    const other = buildOverview(input({ subscriptions: [sub("co", "openai", "ChatGPT Plus", ["codex"])], allowance: { codex: { out: true } } }));
    expect(other.plans[0]!.meters[0]).not.toHaveProperty("waitingForRead");
    expect(planRows(other, name)[0]!.note).toEqual({ tone: "warn", text: "out of allowance" });
    // A hermes surface on another provider's plan has no Nous credit to wait for.
    const elsewhere = buildOverview(input({ subscriptions: [sub("ox", "openai", "Odd", ["hermes"])], allowance: { hermes: { out: true } } }));
    expect(elsewhere.plans[0]!.meters[0]).not.toHaveProperty("waitingForRead");
  });

  it("says nothing of a read while hermes is not out", () => {
    const ov = buildOverview(input({ subscriptions: [plus], allowance: { hermes: { out: false } }, planCredit: credit("2026-12-17T10:20:00.000Z", 19.60) }));
    expect(ov.plans[0]!.meters[0]).not.toHaveProperty("waitingForRead");
  });
});

describe("Read now shows what is happening (card P1c)", () => {
  const plus = sub("np", "nous", "Nous Plus", ["hermes"]);
  const credit = (at: string, subscriptionUsd: number) => ({ nous: { subscriptionUsd, topupUsd: 4.25, spentPeriodUsd: null, at } });
  const rowOf = (over: Partial<OverviewInput>) => {
    const ov = buildOverview(input({ subscriptions: [plus], ...over }));
    return { ov, row: planRows(ov, name, NOW.getTime())[0]! };
  };

  it("shows the plan credit with its age whenever there is a reading, fresh or stale", () => {
    const fresh = rowOf({ planCredit: credit("2026-12-17T17:33:00.000Z", 19.60) });
    expect(fresh.ov.plans[0]).toMatchObject({ readPageLabel: "Nous billing", planCredit: { subscriptionUsd: 19.60, topupUsd: 4.25, at: "2026-12-17T17:33:00.000Z" } });
    expect(fresh.row.credit).toBe("plan credit $19.60, read 2 min ago");
    expect(fresh.row.readPageLabel).toBe("Nous billing");
    // Not drawn twice: where hermes is out for want of a read, the note names the credit and the age already.
    const stale = rowOf({ allowance: { hermes: { out: true } }, planCredit: credit("2026-12-17T10:20:00.000Z", 19.60) });
    expect(stale.ov.plans[0]!.planCredit!.subscriptionUsd).toBe(19.60);
    expect(stale.row.credit).toBe("");
    expect(stale.row.note!.text).toContain("hermes waits for a read");
    // A low fresh credit keeps its figure beside "out of allowance".
    const low = rowOf({ allowance: { hermes: { out: true } }, planCredit: credit("2026-12-17T17:30:00.000Z", 2.5) });
    expect(low.row.credit).toBe("plan credit $2.50, read 5 min ago");
    expect(low.row.note).toEqual({ tone: "warn", text: "out of allowance" });
    // Nothing read, nothing shown; and a plan with no verdict page has no credit line at all.
    expect(rowOf({}).row.credit).toBe("");
    const google = buildOverview(input({ subscriptions: [sub("gp", "google", "Google AI Pro", ["gemini"])], planCredit: credit("2026-12-17T17:33:00.000Z", 19.60) }));
    expect(google.plans[0]).not.toHaveProperty("planCredit");
  });

  it("words the running read and the outcome", () => {
    expect(elapsedWords(0)).toBe("0:00");
    expect(elapsedWords(12_900)).toBe("0:12");
    expect(elapsedWords(125_000)).toBe("2:05");
    expect(readingWords("Nous billing", "12:20:31", 12_000)).toBe("Reading the Nous billing page\u2026 (started 12:20:31, 0:12)");
    expect(readOutcome({ code: "ok", at: "12:21:12", credit: { subscriptionUsd: 19.60 } })).toEqual({ tone: "ok", text: "Read at 12:21:12: plan credit $19.60 left" });
    expect(readOutcome({ code: "ok", at: "12:21:12" })).toEqual({ tone: "ok", text: "Read at 12:21:12." });
    const words = { not_opened: "the page did not open" };
    expect(readOutcome({ code: "not_opened", at: "12:21:12", codeWords: words, fix: { text: "Nous Research: onebrowser could not open its Nous billing page. In your Chrome, allow portal.nousresearch.com in the Claude extension's site permissions.", href: "https://portal.nousresearch.com/billing" } })).toEqual({
      tone: "bad",
      text: "Could not read at 12:21:12: the page did not open. Nous Research: onebrowser could not open its Nous billing page. In your Chrome, allow portal.nousresearch.com in the Claude extension's site permissions.",
      href: "https://portal.nousresearch.com/billing",
    });
    expect(readOutcome({ code: "failed", at: "12:21:12", codeWords: words, fix: null })).toEqual({ tone: "bad", text: "Could not read at 12:21:12: failed." });
    expect(READ_NO_RESULT).toBe("No result yet; the tile will update when it lands");
  });

  it("polls a GET every 5 seconds for at most 3 minutes, starts nothing but the press, and keeps the route's refusal words", () => {
    const source = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(source).toContain("const READ_POLL_MS = 5000;");
    expect(source).toContain("const READ_GIVE_UP_MS = 3 * 60_000;");
    // Card PD1: the press, and opening the page (the refresher's readPage), which asks the same route and so keeps its once-an-hour limit, holds and refusals.
    expect(source.match(/encodeURIComponent\(pageId\)\}\/read/g)).toHaveLength(2);
    expect(source).toContain("page.lastAt !== state.before");
    expect(source).toContain('querySelectorAll("[data-read-started]")');
  });
});
