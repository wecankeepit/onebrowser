/**
 * Dashboard card D3c (plan 11:03 of 9 December 2026): every item that wants the owner links to the address of its next step, a plan row's
 * label comes from the evidence, and the Claude plan's windows come from every daemon Claude Code stream. Fixtures and fakes only: no
 * provider is called and every key is made up.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BrowseStream, setRateLimitSink } from "../src/browse/stream.ts";
import { ChatLog, knownIds, sanitizeChat, type ChatSnapshot } from "../src/payments/chat.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { buildOverview, type Overview, type OverviewInput } from "../src/payments/overview.ts";
import { rateLimitFeed, STREAM_READING_EVERY_MS } from "../src/payments/program-limits.ts";
import { allPages, GOOGLE_EXPORT_URL, keysUrlOf, PROVIDERS } from "../src/payments/providers.ts";
import type { AccountView, ReadingView, SubscriptionView } from "../src/payments/service.ts";
import { Store } from "../src/store/index.ts";
import { keyCards, keyOutcomeWords, linkParts, planRows } from "../src/ui/payments-view.js";
import { absent } from "./docs-here.ts";

const NOW = new Date("2026-12-09T16:00:00Z");
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

function account(over: Partial<AccountView> & { id: string; provider: string }): AccountView {
  return {
    label: over.id, fingerprint: "deadbeef", shared: true, capPerDayUsd: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
    verifiedAt: "2026-12-09T15:00:00Z", verifiedOk: true, verifiedCode: null, creditLeftUsd: null, kind: "inference", source: "keychain", usable: true,
    spentTodayUsd: 0, enteredAs: null, reading: null, balanceUsd: null, spentThisMonthUsd: null, dailySpendUsd: null, runwayDays: null, ...over,
  } as AccountView;
}
const reading = (over: Partial<ReadingView> = {}): ReadingView => ({ at: ago(1), ok: true, code: null, balanceUsd: 10, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ...over });
function sub(over: Partial<SubscriptionView> & { id: string; provider: string }): SubscriptionView {
  return { providerName: over.provider, plan: over.id, priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces: [], note: "", allowance: { out: false, note: "" }, ...over } as SubscriptionView;
}
const TOTALS = { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({ now: NOW, accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, ...over });

/** The page states of the catalog for the given provider, each with the code given by page id (the others unread). */
function states(codes: Record<string, string>) {
  return allPages().map((p) => ({ id: p.id, provider: p.id.slice(0, p.id.indexOf(":")), kind: p.kind, label: p.label, applies: true, code: codes[p.id] ?? null, held: false, url: p.url, reads: p.reads }));
}
const pagesInput = (codes: Record<string, string>, latest: NonNullable<OverviewInput["pages"]>["latest"] = {}): OverviewInput["pages"] => ({ states: states(codes), latest, thirtyDays: {} });
const plan = (ov: Overview, id: string) => ov.plans.find((p) => p.id === id)!;
const rowOf = (ov: Overview, id: string) => planRows(ov, (x: string) => x).find((r) => r.id === id)!;

describe("the provider catalog's key pages", () => {
  it("gives a key page only as an https address of the provider's own, with no query, and none where its docs name none", () => {
    for (const p of PROVIDERS) if (p.keysUrl) expect(p.keysUrl).toMatch(/^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9_/-]*)?$/);
    expect(keysUrlOf("openai")).toBe("https://platform.openai.com/api-keys");
    expect(keysUrlOf("anthropic")).toBe("https://platform.claude.com/keys/api-keys");
    // Nous's docs could not be read and Brave's name none: no address, never a guess.
    expect(keysUrlOf("nous")).toBeNull();
    expect(keysUrlOf("brave")).toBeNull();
    expect(keysUrlOf("other:thing")).toBeNull();
    expect(GOOGLE_EXPORT_URL).toBe("https://console.cloud.google.com/billing/export");
  });
});

describe("an item that wants the owner carries the address of its next step", () => {
  it("links a refused key to the provider's key page, on the item and on the key's line", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "oa", provider: "openai", verifiedOk: false, verifiedCode: "unauthorized", usable: false }), account({ id: "nous", provider: "nous", verifiedOk: false, verifiedCode: "unauthorized", usable: false })] }));
    expect(ov.needsYou.find((n) => n.id === "refused:oa")?.href).toBe("https://platform.openai.com/api-keys");
    expect(ov.payg.find((p) => p.id === "oa")!.channel).toMatchObject({ move: "you", reason: "refused", href: "https://platform.openai.com/api-keys" });
    // Where the catalog has no key page there is no link.
    expect(ov.needsYou.find((n) => n.id === "refused:nous")).not.toHaveProperty("href");
    expect(ov.payg.find((p) => p.id === "nous")!.channel).not.toHaveProperty("href");
    const line = keyCards(ov, (x: string) => x).need.flatMap((c: { lines: { id: string; href: string | null }[] }) => c.lines).find((l: { id: string }) => l.id === "oa");
    expect(line?.href).toBe("https://platform.openai.com/api-keys");
  });

  it("links a signed-out or redirected page to that page's own address, a plan's and a key's", () => {
    const ov = buildOverview(input({
      accounts: [account({ id: "mi", provider: "mistral" })],
      subscriptions: [sub({ id: "gpt", provider: "openai" })],
      pages: pagesInput({ "mistral:billing": "redirected", "openai:chatgpt-usage": "signed_out" }),
    }));
    expect(ov.needsYou.find((n) => n.id === "signed_out:mistral:billing")?.href).toBe("https://admin.mistral.ai/organization/billing");
    expect(ov.needsYou.find((n) => n.id === "signed_out:openai:chatgpt-usage")?.href).toBe("https://chatgpt.com/settings/usage");
    expect(ov.payg[0]!.channel).toMatchObject({ move: "you", reason: "signed_out", href: "https://admin.mistral.ai/organization/billing" });
    expect(plan(ov, "gpt").channel).toMatchObject({ connected: false, move: "you", reason: "signed_out", href: "https://chatgpt.com/settings/usage" });
  });

  it("asks for the extension's site permission, with the usage page's address, where a page did not open", () => {
    const ov = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai", plan: "ChatGPT Plus" })], pages: pagesInput({ "openai:chatgpt-billing": "not_opened", "openai:chatgpt-usage": "not_opened" }) }));
    const item = ov.needsYou.find((n) => n.id === "permission:openai:chatgpt-usage")!;
    expect(item).toMatchObject({ kind: "permission", severity: "act", href: "https://chatgpt.com/settings/usage" });
    expect(item.text).toContain("allow chatgpt.com in the Claude extension's site permissions");
    expect(plan(ov, "gpt").channel).toMatchObject({ connected: false, move: "you", reason: "permission", fix: "allow chatgpt.com in the Claude extension's site permissions", href: "https://chatgpt.com/settings/usage" });
  });

  // Card claude-pages-out: claude.ai's Settings cannot be opened by the extension under any permission, so no page of it is asked for.
  it("asks for no permission for a Claude plan, which has no page, and still shows its weekly meter from the rate-limit feed", () => {
    const row = { subscriptionId: "ultra", at: ago(1), source: "program" as const, windows: [{ window: "Weekly limit", usedPercent: 12, resetsAt: "2026-12-14T13:00:00.000Z" }], extras: {}, ok: true, code: "ok" };
    const ov = buildOverview(input({ subscriptions: [sub({ id: "ultra", provider: "anthropic", plan: "Claude Ultra", surfaces: ["claude.ai", "claude-code"] })], planAllowance: { ultra: row }, pages: pagesInput({}) }));
    expect(ov.needsYou.filter((n) => /claude\.ai|permission/.test(`${n.id} ${n.text}`))).toEqual([]);
    // Heard from the daemon's own rate-limit feed (a stored program reading), not from a page: connected, with no reason and no move of the owner's.
    expect(plan(ov, "ultra").channel).toMatchObject({ connected: true, via: "api" });
    expect(plan(ov, "ultra").channel).not.toHaveProperty("reason");
    expect(plan(ov, "ultra").allowance).toMatchObject({ source: "program", windows: [{ window: "Weekly limit", usedPercent: 12 }] });
    expect(rowOf(ov, "ultra").note?.text ?? "").not.toMatch(/no usage meter|allow claude\.ai/);
    // With no reading yet, nothing is claimed either: not "no usage meter on its page", and no "allow".
    const bare = buildOverview(input({ subscriptions: [sub({ id: "ultra", provider: "anthropic", plan: "Claude Ultra", surfaces: ["claude.ai"] })], pages: pagesInput({}) }));
    expect(rowOf(bare, "ultra").note?.text ?? "").not.toMatch(/no usage meter|allow claude\.ai/);
    expect(plan(bare, "ultra").channel.reason).not.toBe("no_meter");
  });

  it("links a challenge to its page, and Google's spend choice to the Cloud Billing export page, before and after he chose", () => {
    const ov = buildOverview(input({
      accounts: [account({ id: "g", provider: "google", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null, usageNote: "Google gives no spend through a key" }) })],
      pages: pagesInput({ "brave:dashboard": "challenge" }),
    }));
    expect(ov.payg[0]!.channel).toMatchObject({ reason: "no_cost_api", move: "you", href: GOOGLE_EXPORT_URL });
    expect(ov.needsYou.find((n) => n.id === "no_reading:google")?.href).toBe(GOOGLE_EXPORT_URL);
    const exported = buildOverview(input({ accounts: [account({ id: "g", provider: "google", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) })], choices: { google: { choice: "export", at: ago(1) } } }));
    expect(exported.payg[0]!.channel).toMatchObject({ choice: "export", href: GOOGLE_EXPORT_URL });
    const brave = buildOverview(input({ accounts: [account({ id: "b", provider: "brave" })], pages: pagesInput({ "brave:dashboard": "challenge" }) }));
    expect(brave.needsYou.find((n) => n.id === "challenge:brave:dashboard")?.href).toBe("https://api-dashboard.search.brave.com/app/dashboard");
  });

  it("makes the address a link on the page's data: a key line's, a plan note's", () => {
    const ov = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], pages: pagesInput({ "openai:chatgpt-usage": "signed_out" }) }));
    expect(rowOf(ov, "gpt").note).toEqual({ tone: "warn", text: "your move · sign in in your Chrome", href: "https://chatgpt.com/settings/usage" });
  });
});

describe("follow-ups to c8b86e5f", () => {
  it("links a plan that needs his move to its usage page, the one with the meter, rather than its billing page", () => {
    const ov = buildOverview(input({ subscriptions: [sub({ id: "ultra", provider: "google", surfaces: ["gemini.google.com"] })], pages: pagesInput({ "google:one-membership": "not_opened", "google:gemini-usage": "not_opened" }) }));
    expect(plan(ov, "ultra").channel.href).toBe("https://gemini.google.com/usage");
    const out = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], pages: pagesInput({ "openai:chatgpt-billing": "signed_out", "openai:chatgpt-usage": "signed_out" }) }));
    expect(plan(out, "gpt").channel.href).toBe("https://chatgpt.com/settings/usage");
    // Only the billing page needs the owner: its address.
    const only = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], pages: pagesInput({ "openai:chatgpt-billing": "signed_out" }) }));
    expect(plan(only, "gpt").channel.href).toBe("https://chatgpt.com/settings/billing");
  });

  it("links a renewal that is close to the plan's billing page from the catalog", () => {
    const soon = new Date(NOW.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);
    const ov = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai", renews: soon }), sub({ id: "nous2", provider: "nous", renews: soon }), sub({ id: "oc", provider: "opencode", renews: soon })], pages: pagesInput({}) }));
    expect(ov.needsYou.find((n) => n.id === "renewal_soon:gpt")?.href).toBe("https://chatgpt.com/settings/billing");
    expect(ov.needsYou.find((n) => n.id === "renewal_soon:nous2")?.href).toBe("https://portal.nousresearch.com/manage-subscription");
    // OpenCode's page reads no renewal: no address, never a guess.
    expect(ov.needsYou.find((n) => n.id === "renewal_soon:oc")).not.toHaveProperty("href");
    // Without page states there is none either.
    expect(buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai", renews: soon })] })).needsYou[0]).not.toHaveProperty("href");
  });
});

describe("a plan row's label comes from the evidence", () => {
  it("says no usage meter on its page where the page was read ok or not_on_page and no program reports one", () => {
    const ov = buildOverview(input({
      subscriptions: [sub({ id: "nous", provider: "nous" }), sub({ id: "gai", provider: "google" })],
      // Card gemini-usage: Google's meter is looked for on its usage page, which is read here and states none.
      pages: pagesInput({ "nous:subscription": "ok", "google:one-membership": "not_on_page", "google:gemini-usage": "not_on_page" }, { nous: { plan: "PLUS (LEGACY)", renewsOn: null, usage: null, at: ago(2) } }),
    }));
    for (const id of ["nous", "gai"]) {
      expect(rowOf(ov, id).note).toEqual({ tone: "grey", text: "no usage meter on its page" });
      expect(rowOf(ov, id).move).toBeNull();
    }
    // Nous's page was heard from, so it still counts as connected exactly as before; Google's was not.
    expect(plan(ov, "nous").channel).toMatchObject({ connected: true, reason: "no_meter" });
    expect(plan(ov, "gai").channel).toMatchObject({ connected: false, reason: "no_meter" });
    expect(ov.top.connected.n).toBe(1);
    // Card gemini-usage: the membership page read and the usage page not yet: no claim of "no usage meter" is made for Google.
    const early = buildOverview(input({ subscriptions: [sub({ id: "gai", provider: "google" })], pages: pagesInput({ "google:one-membership": "not_on_page" }) }));
    expect(rowOf(early, "gai").note?.text).not.toBe("no usage meter on its page");
  });

  it("keeps a plan connected through the page's reading as before, and labels it without a meter", () => {
    const ov = buildOverview(input({ subscriptions: [sub({ id: "nous", provider: "nous" })], pages: pagesInput({ "nous:subscription": "ok" }, { nous: { plan: "PLUS", renewsOn: null, usage: null, at: ago(2) } }) }));
    expect(plan(ov, "nous").channel).toMatchObject({ connected: true, via: "page", reason: "no_meter", fix: "no usage meter on its page" });
    expect(ov.top.connected.n).toBe(1);
    expect(rowOf(ov, "nous").note?.text).toBe("no usage meter on its page");
  });

  it("says your move for a page signed out or not opened, with the address, and onebrowser's to fix only for a failure of its own", () => {
    const ov = buildOverview(input({
      subscriptions: [sub({ id: "gpt", provider: "openai" }), sub({ id: "ultra", provider: "google" }), sub({ id: "oc", provider: "opencode" }), sub({ id: "plus", provider: "nous" })],
      pages: pagesInput({ "openai:chatgpt-usage": "signed_out", "google:gemini-usage": "not_opened", "opencode:console": "scan_failed", "nous:subscription": "dropped" }),
    }));
    expect(rowOf(ov, "gpt").note).toMatchObject({ tone: "warn", text: "your move · sign in in your Chrome", href: "https://chatgpt.com/settings/usage" });
    expect(rowOf(ov, "ultra").note).toMatchObject({ tone: "warn", text: "your move · allow gemini.google.com in the Claude extension's site permissions", href: "https://gemini.google.com/usage" });
    expect(rowOf(ov, "oc").note?.text).toBe("its account page could not be read · onebrowser's to fix");
    expect(rowOf(ov, "plus").note?.text).toContain("onebrowser's to fix");
    expect(rowOf(ov, "gpt").move).toBe("you");
  });

  it("never says onebrowser's to fix for a page not read yet, one that shows keys, or one that states no meter", () => {
    const ov = buildOverview(input({
      subscriptions: [sub({ id: "gpt", provider: "openai" }), sub({ id: "oc", provider: "opencode" }), sub({ id: "plus", provider: "nous" })],
      pages: pagesInput({ "opencode:console": "key_on_page", "nous:subscription": "not_on_page" }),
    }));
    expect(rowOf(ov, "gpt").note?.text).toBe("its account page has not been read yet");
    expect(rowOf(ov, "oc").note?.text).toBe("its page shows keys, so it is not read");
    expect(rowOf(ov, "plus").note?.text).toBe("no usage meter on its page");
    for (const id of ["gpt", "oc", "plus"]) expect(rowOf(ov, id).note?.text).not.toContain("onebrowser's to fix");
  });

  it("does not look for a meter on a billing page alone where another of the provider's pages reads usage and has not been read", () => {
    const ov = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], pages: pagesInput({ "openai:chatgpt-billing": "ok" }) }));
    expect(rowOf(ov, "gpt").note?.text).toBe("its account page has not been read yet");
  });

  it("leaves a plan whose allowance windows are read as it was", () => {
    const row = { subscriptionId: "gpt", at: ago(1), source: "page" as const, windows: [{ window: "5-hour", usedPercent: 10, resetsAt: null }], extras: {}, ok: true, code: "ok" };
    const ov = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], planAllowance: { gpt: row }, pages: pagesInput({ "openai:chatgpt-usage": "ok" }) }));
    expect(plan(ov, "gpt").channel).toEqual({ connected: true, via: "page", heardAt: ago(1) });
    expect(rowOf(ov, "gpt").note).toBeNull();
  });
});

describe("links in text", () => {
  it("cuts a text into pieces and https addresses, leaving out a closing stop", () => {
    expect(linkParts("Sign in at https://chatgpt.com/settings/usage. Then wait.")).toEqual([{ text: "Sign in at " }, { text: "https://chatgpt.com/settings/usage", href: "https://chatgpt.com/settings/usage" }, { text: ". Then wait." }]);
    expect(linkParts("no address here")).toEqual([{ text: "no address here" }]);
    expect(linkParts("http://insecure.example and javascript:alert(1)")).toEqual([{ text: "http://insecure.example and javascript:alert(1)" }]);
  });

  it("tells a notice's address in the chat, and lets an answer repeat an address the snapshot gave", () => {
    const store = new Store(":memory:");
    const log = new ChatLog({ store, now: () => NOW });
    log.sync([{ id: "signed_out:x", severity: "act", text: "Sign in to OpenAI.", href: "https://chatgpt.com/settings/usage" }, { id: "n", severity: "act", text: "No address." }]);
    expect(log.list().map((m: { text: string }) => m.text)).toEqual(["Sign in to OpenAI. https://chatgpt.com/settings/usage", "No address."]);
    const overview = buildOverview(input({ subscriptions: [sub({ id: "gpt", provider: "openai" })], pages: pagesInput({ "openai:chatgpt-usage": "signed_out" }) }));
    const snapshot: ChatSnapshot = { overview, accounts: [] };
    const answer = sanitizeChat({ reply: "Sign in at https://chatgpt.com/settings/usage and I will read it again.", actions: [] }, knownIds(snapshot));
    expect(answer.reply).toContain("https://chatgpt.com/settings/usage");
    expect(answer.dropped).toBe(0);
  });
});

describe("the Claude plan's windows from every daemon Claude Code stream (card D3c, step 5)", () => {
  const event = (info: object) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: info });
  const window = (utilization: number) => ({ utilization, resetsAt: 1_797_000_000, status: "allowed" });
  const result = JSON.stringify({ type: "result", subtype: "success", result: "done", is_error: false, duration_ms: 5 });
  const rules = { devices: ["d"], hosts: null, maxSteps: 5, mode: "search" as const };
  const begun = () => {
    const stream = new BrowseStream(rules, () => NOW);
    stream.line(JSON.stringify({ type: "system", subtype: "init", tools: ["WebSearch", "WebFetch"] }));
    return stream;
  };

  it("hands the latest of each window to the sink when the call ends with a result, and not before", () => {
    const seen: { windows: unknown; at: Date }[] = [];
    setRateLimitSink((windows, at) => void seen.push({ windows, at }));
    try {
      const stream = begun();
      stream.line(event({ unifiedWindows: { five_hour: window(0.1), seven_day: window(0.2) } }));
      stream.line(event({ unifiedWindows: { five_hour: window(0.15) } }));
      expect(seen).toEqual([]);
      stream.line(result);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.windows).toEqual([
        { window: "Weekly limit", usedPercent: 20, resetsAt: "2026-12-11T14:40:00.000Z" },
        { window: "5-hour limit", usedPercent: 15, resetsAt: "2026-12-11T14:40:00.000Z" },
      ]);
      // A call that stated none hands over nothing; a sink that throws never stops a call.
      begun().line(result);
      expect(seen).toHaveLength(1);
      setRateLimitSink(() => { throw new Error("no"); });
      const stops = begun();
      stops.line(event({ unifiedWindows: { five_hour: window(0.1) } }));
      expect(stops.line(result)).toBeNull();
      expect(stops.summary.finished).toBe(true);
    } finally {
      setRateLimitSink(null);
    }
  });

  it("keeps nothing of the lines in the stream's summary", () => {
    const stream = begun();
    stream.line(event({ unifiedWindows: { five_hour: window(0.5) } }));
    stream.line(result);
    expect(JSON.stringify(stream.summary)).not.toContain("1797000000");
    expect(JSON.stringify(stream.summary)).not.toContain("five_hour");
  });

  it("writes at most one row every ten minutes, for each plan that lists claude-code", () => {
    const store = new Store(":memory:");
    const base = { interval: "month" as const, renewDay: null, note: "" };
    store.insertPaygSubscription({ ...base, id: "ultra", provider: "anthropic", plan: "Claude Ultra", priceUsd: 200, surfaces: ["claude.ai", "claude-code"] } as never);
    store.insertPaygSubscription({ ...base, id: "gpt", provider: "openai", plan: "ChatGPT Plus", priceUsd: 20, surfaces: ["chatgpt.com", "codex"] } as never);
    const allowances = new PlanAllowances(store);
    const events: { type: string; msg: string }[] = [];
    const feed = rateLimitFeed({ store, allowances, record: (e) => events.push(e) });
    const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
    feed([{ window: "5-hour limit", usedPercent: 10, resetsAt: null }], at(0));
    feed([{ window: "5-hour limit", usedPercent: 12, resetsAt: null }], at(9));
    feed([], at(11));
    expect(allowances.bySource()["ultra"]).toHaveLength(1);
    expect(allowances.latest()["gpt"]).toBeUndefined();
    expect(allowances.latest()["ultra"]).toMatchObject({ source: "program", windows: [{ window: "5-hour limit", usedPercent: 10 }] });
    feed([{ window: "5-hour limit", usedPercent: 14, resetsAt: null }], new Date(NOW.getTime() + STREAM_READING_EVERY_MS + 1));
    expect(allowances.latest()["ultra"]).toMatchObject({ windows: [{ usedPercent: 14 }] });
    expect(events.map((e) => e.type)).toEqual(["payments.program_limits", "payments.program_limits"]);
    expect(events[0]!.msg).toBe("claude-code: 1 window read from a daemon turn, kept for 1 plan");
  });
});

describe("the docs", () => {
  it.skipIf(absent("docs/api.md"))("name the addresses, the labels, the second read and the stream's windows", () => {
    const docs = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");
    for (const word of ["Next steps with addresses, and honest labels (card D3c)", "`keysUrl`", "https://console.cloud.google.com/billing/export", "`permission:<page>`", "`no_meter`", "Settle and read again", "daemon Claude Code stream"]) expect(docs).toContain(word);
  });
});

describe("what the entry check said of a key just stored or replaced (card D3c follow-up)", () => {
  const OR = "https://openrouter.ai/api/v1/key";
  const KEY = "MADEUP-d3c_key_example789.xyz";
  const NEW_KEY = "MADEUP-d3c_new_example210.xyz";
  type Answer = { status: number; body: unknown };

  async function rig(answers: Record<string, Answer>, opts: { provider?: string; slow?: boolean } = {}) {
    const [{ default: Fastify }, { registerPaymentsRoutes }, { PaygAccounts }, { MemoryKeyStore }, { PaygReadings }, { Payments }, { PaygSubscriptions }, { refusingStrangers }] = await Promise.all([
      import("fastify"), import("../src/api/payments.ts"), import("../src/payments/accounts.ts"), import("../src/payments/key-store.ts"), import("../src/payments/readings.ts"), import("../src/payments/service.ts"), import("../src/payments/subscriptions.ts"), import("./payments-fakes.ts"),
    ]);
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    let n = 0;
    let now = Date.parse("2026-12-09T18:00:00Z");
    const seen: string[] = [];
    // eslint-disable-next-line prefer-const
    let service: InstanceType<typeof Payments>;
    const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: (id) => void service.check(id) });
    const inner = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push(`${url} ${Object.values(init.headers).join(" ")}`.includes("MADEUP-d3c_new") ? "new" : "old");
      if (opts.slow) await new Promise((done) => setTimeout(done, 30));
      const a = answers[url] ?? { status: 200, body: {} };
      return { status: a.status, json: async () => a.body };
    };
    service = new Payments({
      accounts, keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store, now: () => new Date(now) }),
      config: () => null, readings: () => ({}), ledger: new PaygReadings(store),
      fetch: refusingStrangers(inner as never), now: () => now,
    });
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts, view: service, subscriptions: new PaygSubscriptions({ store }) }, async () => true);
    const first = await accounts.create({ provider: opts.provider ?? "openrouter", label: "OR", key: KEY });
    await service.check(first.id);
    return { server, service, first, seen, advance: (ms: number) => (now += ms) };
  }
  const OPENROUTER = { data: { limit: 25, limit_remaining: 18.4, usage_monthly: 6.6, usage_daily: 0.7, usage_weekly: 2 } };

  it("says accepted, and that a reading came in, when the provider takes the new key and states its account", async () => {
    const r = await rig({ [OR]: { status: 200, body: OPENROUTER } });
    r.advance(60_000);
    const answer = await r.server.inject({ method: "PUT", url: `/api/payments/accounts/${r.first.id}/key`, payload: { key: NEW_KEY } });
    expect(answer.statusCode).toBe(200);
    const body = answer.json() as { account: unknown; check: unknown };
    expect(body.check).toEqual({ result: "accepted", code: null, provider: "openrouter", providerName: "OpenRouter", keysUrl: "https://openrouter.ai/keys", reading: true });
    // The key is nowhere in the answer.
    expect(answer.body).not.toContain("MADEUP");
    expect(keyOutcomeWords(body.check, "x")).toEqual({ text: "OpenRouter accepted the new key, and its usage meters are read.", tone: "ok" });
  });

  it("says refused, with the provider's key page, when the provider refuses the new key; and stored without a check when it could not run", async () => {
    const r = await rig({ [OR]: { status: 401, body: {} } });
    r.advance(60_000);
    const refused = (await r.server.inject({ method: "PUT", url: `/api/payments/accounts/${r.first.id}/key`, payload: { key: NEW_KEY } })).json() as { check: { result: string; code: string; keysUrl: string } };
    expect(refused.check).toMatchObject({ result: "refused", code: "unauthorized", keysUrl: "https://openrouter.ai/keys", reading: false });
    expect(keyOutcomeWords(refused.check, "x")).toEqual({ text: "OpenRouter refused the new key (unauthorized): open the provider's key page", tone: "bad", href: "https://openrouter.ai/keys" });
    // A network failure is a check that could not say.
    const down = await rig({ [OR]: { status: 503, body: {} } });
    down.advance(60_000);
    const failed = (await down.server.inject({ method: "PUT", url: `/api/payments/accounts/${down.first.id}/key`, payload: { key: NEW_KEY } })).json() as { check: { result: string; code: string } };
    expect(failed.check).toMatchObject({ result: "not_run" });
    expect(keyOutcomeWords(failed.check, "x").text).toMatch(/^Stored; the check could not run \(\w+\)\.$/);
  });

  it("waits for the one entry check and does not make a second call to the provider; Add key says the same", async () => {
    const r = await rig({ [OR]: { status: 200, body: OPENROUTER } }, { slow: true });
    r.advance(60_000);
    const before = r.seen.length;
    const added = await r.server.inject({ method: "POST", url: "/api/payments/accounts", payload: { provider: "openrouter", label: "Two", key: NEW_KEY } });
    expect(added.statusCode).toBe(201);
    expect((added.json() as { check: { result: string } }).check.result).toBe("accepted");
    // One check call and one reading call for the new account: two requests, not four.
    expect(r.seen.length - before).toBeLessThanOrEqual(3);
    expect(added.body).not.toContain("MADEUP");
  });

  it("gives the plain words for the other outcomes, and the fallback where there is no check in the answer", () => {
    expect(keyOutcomeWords({ result: "accepted_no_credit", providerName: "DeepSeek", reading: false }, "x").text).toBe("DeepSeek accepted the new key, but says no credit is left.");
    expect(keyOutcomeWords({ result: "not_run", code: "pending", providerName: "Brave Search" }, "x").text).toMatch(/still running/);
    expect(keyOutcomeWords({ result: "accepted", providerName: "OpenCode", reading: false }, "x").text).toBe("OpenCode accepted the new key.");
    expect(keyOutcomeWords(undefined, "Key replaced.")).toEqual({ text: "Key replaced.", tone: "ok" });
    expect(keyOutcomeWords({ result: "refused", providerName: "Nous Research", keysUrl: null }, "x")).toEqual({ text: "Nous Research refused the new key (unauthorized): open the provider's key page", tone: "bad" });
  });

  it("marks each key line with its account, so the page can show it wherever it now sits", () => {
    const source = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(source).toContain("node.dataset.account = line.id;");
    expect(source).toContain("showAccount(flash)");
    // Every value reaches the DOM by textContent or a built element, never as markup.
    expect(source).not.toMatch(/innerHTML\s*=/);
  });
});
