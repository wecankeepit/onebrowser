/**
 * Dashboard card D3b (plan entries of 8 December 2026, 14:40, 14:45 and 14:52): connected or not at a glance, and the plans' allowance
 * window by window. The overview's `channel`, `allowance` and `fallbackOrder`, the `plan_allowance` store, and the page. Fixtures and
 * fakes only: no provider is called and every key is made up.
 */
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { buildOverview, fallbackOrder, type Overview, type OverviewInput } from "../src/payments/overview.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments, type AccountView, type ReadingView, type SubscriptionView } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store, type PlanAllowanceRow } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { absent } from "./docs-here.ts";

const NOW = new Date("2026-12-08T18:00:00Z");
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const ahead = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

function account(over: Partial<AccountView> & { id: string; provider: string }): AccountView {
  return {
    label: over.id, fingerprint: "deadbeef", shared: true, capPerDayUsd: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
    verifiedAt: "2026-12-08T17:00:00Z", verifiedOk: true, verifiedCode: null, creditLeftUsd: null, kind: "inference", source: "keychain", usable: true,
    spentTodayUsd: 0, enteredAs: null, reading: null, balanceUsd: null, spentThisMonthUsd: null, dailySpendUsd: null, runwayDays: null, ...over,
  } as AccountView;
}
const reading = (over: Partial<ReadingView> = {}): ReadingView => ({ at: ago(1), ok: true, code: null, balanceUsd: 10, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ...over });
function sub(over: Partial<SubscriptionView> & { id: string; provider: string }): SubscriptionView {
  return { providerName: over.provider, plan: over.id, priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces: [], note: "", allowance: { out: false, note: "" }, ...over } as SubscriptionView;
}
const TOTALS = { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({ now: NOW, accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, ...over });
const chan = (ov: Overview, id: string) => [...ov.payg, ...ov.plans].find((x) => x.id === id)!.channel;

describe("a key's channel", () => {
  it("is connected when its own API or page answered in the last 48 hours, and says how and when", () => {
    const ov = buildOverview(input({
      accounts: [
        account({ id: "api", provider: "moonshot", reading: reading({ at: ago(3) }) }),
        account({ id: "page", provider: "mistral", reading: reading({ at: ago(47.9), source: "page" }) }),
        account({ id: "old", provider: "deepseek", reading: reading({ at: ago(48.1) }) }),
      ],
    }));
    expect(chan(ov, "api")).toEqual({ connected: true, via: "api", heardAt: ago(3) });
    expect(chan(ov, "page")).toEqual({ connected: true, via: "page", heardAt: ago(47.9) });
    expect(chan(ov, "old")).toEqual({ connected: false, reason: "stale", move: "onebrowser", fix: "the last reading is over 48 hours old" });
  });

  it("is not connected by a key that only passes its check", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "k", provider: "anthropic", verifiedOk: true })] }));
    expect(chan(ov, "k")).toMatchObject({ connected: false, reason: "no_reader", move: "onebrowser" });
  });

  it("names the reason and whose move it is, as the manager ruled, for each kind of key", () => {
    const ov = buildOverview(input({
      accounts: [
        account({ id: "refused", provider: "opencode", verifiedOk: false, verifiedCode: "unauthorized", usable: false }),
        account({ id: "refused-env", provider: "opencode", source: "env", verifiedOk: false, verifiedCode: "unauthorized", usable: false }),
        account({ id: "unproven", provider: "nous", verifiedOk: false, verifiedCode: "unproven", usable: false }),
        account({ id: "untestable", provider: "brave", verifiedOk: null, usable: false }),
        account({ id: "no-reader", provider: "openai" }),
        account({ id: "google", provider: "google", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) }),
        account({ id: "google-env", provider: "google", source: "env", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) }),
        account({ id: "failed", provider: "deepseek", reading: reading({ ok: false, code: "network", balanceUsd: null }) }),
      ],
    }));
    expect(chan(ov, "refused")).toEqual({ connected: false, reason: "refused", move: "you", fix: "replace the key, or remove it", href: "https://opencode.ai/console" });
    expect(chan(ov, "refused-env")).toMatchObject({ reason: "refused", move: "you", fix: "the daemon's own; remove from .env by hand" });
    expect(chan(ov, "unproven")).toMatchObject({ reason: "unproven", move: "onebrowser" });
    expect(chan(ov, "untestable")).toMatchObject({ reason: "untestable", move: "onebrowser", fix: "waits on reading the account page" });
    expect(chan(ov, "no-reader")).toMatchObject({ reason: "no_reader", move: "onebrowser" });
    expect(chan(ov, "google")).toEqual({ connected: false, reason: "no_cost_api", move: "you", fix: "choose: a billing export, or let onebrowser read the console", href: "https://console.cloud.google.com/billing/export" });
    expect(chan(ov, "google-env").fix).toContain("the daemon's own");
    expect(chan(ov, "failed")).toMatchObject({ reason: "stale", move: "onebrowser" });
  });

  it("a provider whose check is not trusted yet is unproven even before any key of it failed", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "n", provider: "nous" })], unproven: [{ provider: "nous", why: "accepted a made-up key" }] }));
    expect(chan(ov, "n")).toMatchObject({ reason: "unproven", move: "onebrowser" });
  });

  it("once he chose for Google, the move follows his choice", () => {
    const g = account({ id: "g", provider: "google", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) });
    const console_ = buildOverview(input({ accounts: [g], choices: { google: { choice: "console", at: ago(1) } } }));
    expect(chan(console_, "g")).toMatchObject({ reason: "no_cost_api", move: "onebrowser", choice: "console" });
    const exported = buildOverview(input({ accounts: [g], choices: { google: { choice: "export", at: ago(1) } } }));
    expect(chan(exported, "g")).toMatchObject({ reason: "no_cost_api", move: "you", choice: "export" });
    expect(chan(exported, "g").fix).toContain("billing export");
  });

  it("is his move, to sign in, when the page says signed out", () => {
    const states = [{ id: "mistral:console", provider: "mistral", kind: "console" as const, label: "billing", applies: true, code: "signed_out", held: false }];
    const ov = buildOverview(input({ accounts: [account({ id: "m", provider: "mistral" })], pages: { states, latest: {}, thirtyDays: {} } }));
    expect(chan(ov, "m")).toEqual({ connected: false, reason: "signed_out", move: "you", fix: "sign in in your Chrome" });
  });

  it("carries source so the page knows whether it may offer buttons", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "e", provider: "google", source: "env" }), account({ id: "k", provider: "moonshot" })] }));
    expect(ov.payg.map((p) => p.source)).toEqual(["env", "keychain"]);
  });
});

describe("a plan's channel", () => {
  it("is connected by a program's meter, a provider's meters, a stored allowance or a page, within 48 hours", () => {
    const stored: PlanAllowanceRow = { subscriptionId: "stored", at: ago(30), source: "page", windows: [{ window: "weekly", usedPercent: 9, resetsAt: ahead(100) }], extras: {}, ok: true, code: null };
    const ov = buildOverview(input({
      subscriptions: [sub({ id: "prog", provider: "anthropic", surfaces: ["claude.ai"] }), sub({ id: "stored", provider: "openai" }), sub({ id: "page", provider: "google" }), sub({ id: "none", provider: "nous" }), sub({ id: "go", provider: "opencode" })],
      allowance: { "claude.ai": { out: false } },
      planAllowance: { stored },
      pages: { states: [], latest: { page: { plan: "AI Pro", renewsOn: null, usage: null, at: ago(5) } }, thirtyDays: {} },
      accounts: [account({ id: "go-key", provider: "opencode", reading: reading({ at: ago(2), balanceUsd: null, meters: [{ window: "rolling", percent: 1, resetsAt: ahead(2) }] }) })],
    }));
    // A program's state keeps no time of hearing, so none is made up.
    expect(chan(ov, "prog")).toEqual({ connected: true, via: "program" });
    expect(chan(ov, "stored")).toEqual({ connected: true, via: "page", heardAt: ago(30) });
    expect(chan(ov, "page")).toEqual({ connected: true, via: "page", heardAt: ago(5) });
    expect(chan(ov, "go")).toEqual({ connected: true, via: "api", heardAt: ago(2) });
    // Card D3c: a plan whose pages have not been read is not onebrowser's to fix.
    expect(chan(ov, "none")).toEqual({ connected: false, reason: "not_read_yet", fix: "its account page has not been read yet" });
  });

  it("is stale over 48 hours and his move when its page says signed out", () => {
    const stored: PlanAllowanceRow = { subscriptionId: "old", at: ago(60), source: "page", windows: [{ window: "weekly", usedPercent: 9, resetsAt: ahead(100) }], extras: {}, ok: true, code: null };
    const states = [{ id: "google:limits", provider: "google", kind: "plan" as const, label: "limits", applies: true, code: "signed_out", held: false }];
    const ov = buildOverview(input({ subscriptions: [sub({ id: "old", provider: "openai" }), sub({ id: "out", provider: "google" })], planAllowance: { old: stored }, pages: { states, latest: {}, thirtyDays: {} } }));
    expect(chan(ov, "old")).toMatchObject({ connected: false, reason: "stale", move: "onebrowser" });
    expect(chan(ov, "out")).toMatchObject({ connected: false, reason: "signed_out", move: "you", fix: "sign in in your Chrome" });
  });
});

describe("the allowance and the figures", () => {
  const rows: Record<string, PlanAllowanceRow> = {
    claude: { subscriptionId: "claude", at: ago(0.2), source: "program", windows: [{ window: "weekly", usedPercent: 9, resetsAt: ahead(24 * 5) }], extras: { resetsBanked: 3, credits: 0, creditsUnit: "usd", creditsOn: false }, ok: true, code: null },
    chatgpt: { subscriptionId: "chatgpt", at: ago(26), source: "page", windows: [{ window: "5-hour", usedPercent: 0, resetsAt: ahead(3) }, { window: "weekly", usedPercent: 10, resetsAt: ahead(24 * 2) }], extras: { credits: 53 }, ok: true, code: null },
  };
  const subs = [sub({ id: "claude", provider: "anthropic", plan: "Claude Ultra" }), sub({ id: "chatgpt", provider: "openai", plan: "ChatGPT Plus" }), sub({ id: "nous", provider: "nous", plan: "Nous" })];

  it("carries each plan's windows and extras as stored, and marks one read over 24 hours ago stale", () => {
    const ov = buildOverview(input({ subscriptions: subs, planAllowance: rows }));
    const by = Object.fromEntries(ov.plans.map((p) => [p.id, p]));
    expect(by["claude"]!.allowance).toEqual({ at: ago(0.2), source: "program", windows: rows["claude"]!.windows, extras: { resetsBanked: 3, credits: 0, creditsUnit: "usd", creditsOn: false }, stale: false });
    expect(by["chatgpt"]!.allowance!.stale).toBe(true);
    expect(by["nous"]!.allowance).toBeUndefined();
  });

  it("draws nothing for a reading that failed", () => {
    const bad: PlanAllowanceRow = { ...rows["claude"]!, ok: false, code: "signed_out" };
    const ov = buildOverview(input({ subscriptions: subs.slice(0, 1), planAllowance: { claude: bad } }));
    expect(ov.plans[0]!.allowance).toBeUndefined();
  });

  it("ranks by the least of (100 - used) / max(days to reset, 1/24) over the windows, unread plans last", () => {
    const ov = buildOverview(input({ subscriptions: subs, planAllowance: rows }));
    // claude: 91 / 5 = 18.2. chatgpt: min(100 / (3/24) = 800, 90 / 2 = 45) = 45.
    expect(ov.top.fallbackOrder).toEqual(["chatgpt", "claude", "nous"]);
    // A window that resets within the hour counts as 1/24 of a day, not less.
    const soon = [{ id: "a", allowance: { at: "x", source: "page" as const, stale: false, extras: {}, windows: [{ window: "w", usedPercent: 90, resetsAt: ahead(0.01) }] } }, { id: "b", allowance: { at: "x", source: "page" as const, stale: false, extras: {}, windows: [{ window: "w", usedPercent: 10, resetsAt: ahead(24 * 100) }] } }, { id: "c" }];
    // a: 10 / (1/24) = 240; b: 90 / 100 = 0.9.
    expect(fallbackOrder(soon, NOW)).toEqual(["a", "b", "c"]);
  });

  it("puts a plan read but with no reset time after the scored ones, and a plan not read last, whatever the order given (live: google first)", () => {
    const read = (windows: { window: string; usedPercent: number; resetsAt: string | null }[]) => ({ at: "x", source: "page" as const, stale: false, extras: {}, windows });
    const plans = [
      { id: "google" },
      { id: "openai", allowance: read([{ window: "5-hour limit", usedPercent: 100, resetsAt: null }, { window: "Weekly limit", usedPercent: 89, resetsAt: null }]) },
      { id: "anthropic", allowance: read([{ window: "w", usedPercent: 20, resetsAt: ahead(24) }]) },
      { id: "nous" },
      { id: "kimi", allowance: read([{ window: "w", usedPercent: 10, resetsAt: null }]) },
    ];
    // anthropic is scored; then the read plans with no reset time, the most left first (kimi 90, openai 0); then google and nous, as given.
    expect(fallbackOrder(plans, NOW)).toEqual(["anthropic", "kimi", "openai", "google", "nous"]);
  });

  it("says how many plans are read, the tightest window, and how many of all are connected", () => {
    const ov = buildOverview(input({
      subscriptions: subs, planAllowance: rows,
      accounts: [account({ id: "kimi", provider: "moonshot", reading: reading({ at: ago(1) }) }), account({ id: "oai", provider: "openai" })],
    }));
    expect(ov.top.headroom).toEqual({ read: 2, of: 3, tightest: { subscriptionId: "chatgpt", window: "weekly", leftPercent: 90 } });
    // claude (stored, 0.2 h) and chatgpt (stored page reading 26 h ago) and kimi are connected; nous and oai are not.
    expect(ov.top.connected).toEqual({ n: 3, of: 5 });
  });
});

describe("the store and the route", () => {
  type Answer = { status: number; body: unknown };
  const KEY = "MADEUP-d3b_key_example789.xyz";
  const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";

  function setup() {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    let n = 0;
    const answers: Record<string, Answer> = {};
    const inner: CheckFetch = async (url) => {
      const a = answers[url] ?? { status: 200, body: {} };
      return { status: a.status, json: async () => a.body };
    };
    const now = Date.parse("2026-12-08T15:00:00Z");
    const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
    const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
    const allowances = new PlanAllowances(store);
    const service = new Payments({
      accounts, keys, subscriptions, allowances, config: () => null, readings: () => ({}), ledger: new PaygReadings(store), fetch: refusingStrangers(inner), now: () => now,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    });
    return { store, accounts, subscriptions, allowances, service, answers };
  }

  it("keeps each plan's newest reading and removes a plan's readings with the plan", () => {
    const t = setup();
    const plan = t.subscriptions.create({ provider: "anthropic", plan: "Claude Ultra", priceUsd: 200, interval: "month", surfaces: [] });
    const row = (at: string, used: number): PlanAllowanceRow => ({ subscriptionId: plan.id, at, source: "program", windows: [{ window: "weekly", usedPercent: used, resetsAt: "2026-12-14T00:00:00.000Z" }], extras: { resetsBanked: 3, creditsOn: false }, ok: true, code: null });
    t.allowances.record(row("2026-12-08T10:00:00.000Z", 5));
    t.allowances.record(row("2026-12-08T12:00:00.000Z", 9));
    expect(t.allowances.latest()[plan.id]).toEqual(row("2026-12-08T12:00:00.000Z", 9));
    t.subscriptions.remove(plan.id);
    expect(t.allowances.latest()[plan.id]).toBeUndefined();
  });

  it("serves a stored allowance in the overview and refuses a choice that is not to be made", async () => {
    const t = setup();
    const plan = t.subscriptions.create({ provider: "anthropic", plan: "Claude Ultra", priceUsd: 200, interval: "month", surfaces: [] });
    t.allowances.record({ subscriptionId: plan.id, at: "2026-12-08T14:30:00.000Z", source: "page", windows: [{ window: "weekly", usedPercent: 9, resetsAt: "2026-12-14T00:00:00.000Z" }], extras: { resetsBanked: 2 }, ok: true, code: null });
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: t.accounts, view: t.service, subscriptions: t.subscriptions }, async () => true);
    const ov = (await server.inject({ method: "GET", url: "/api/payments/overview" })).json() as Overview;
    expect(ov.plans[0]!.allowance).toMatchObject({ source: "page", stale: false, extras: { resetsBanked: 2 } });
    expect(ov.plans[0]!.channel).toEqual({ connected: true, via: "page", heardAt: "2026-12-08T14:30:00.000Z" });
    expect(ov.top.fallbackOrder).toEqual([plan.id]);
    const nothing = await server.inject({ method: "POST", url: "/api/payments/choices", payload: { provider: "google", choice: "console" } });
    expect(nothing.statusCode).toBe(400);
    expect(nothing.json()).toMatchObject({ error: "no_choice_to_make" });
    const bad = await server.inject({ method: "POST", url: "/api/payments/choices", payload: { provider: "google", choice: "both" } });
    expect(bad.statusCode).toBe(400);
  });

  it("records his choice for Google as a note and the next overview follows it", async () => {
    const t = setup();
    t.answers[GOOGLE] = { status: 200, body: {} };
    const key = await t.accounts.create({ provider: "google", label: "Gemini a", key: KEY });
    await t.service.check(key.id);
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: t.accounts, view: t.service, subscriptions: t.subscriptions }, async () => true);
    const before = (await server.inject({ method: "GET", url: "/api/payments/overview" })).json() as Overview;
    expect(before.payg[0]!.channel).toMatchObject({ reason: "no_cost_api", move: "you" });
    const res = await server.inject({ method: "POST", url: "/api/payments/choices", payload: { provider: "google", choice: "console" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ provider: "google", choice: "console" });
    const after = (await server.inject({ method: "GET", url: "/api/payments/overview" })).json() as Overview;
    expect(after.payg[0]!.channel).toMatchObject({ reason: "no_cost_api", move: "onebrowser" });
    expect(res.body).not.toContain(KEY);
  });

  it("adds migration 063 with both tables, and the schema stays append-only", () => {
    expect(readFileSync(new URL("./migrations.lock", import.meta.url), "utf8")).toContain("063-plan-allowance");
    const store = new Store(":memory:");
    store.setPaygChoice("google", "export", "2026-12-08T10:00:00.000Z");
    store.setPaygChoice("google", "console", "2026-12-08T11:00:00.000Z");
    expect(store.paygChoices()).toEqual({ google: { choice: "console", at: "2026-12-08T11:00:00.000Z" } });
  });
});

describe("the page's view", async () => {
  const { keyCards, planRows, figures, fallbackLine, notes, ago: agoText } = await import("../src/ui/payments-view.js");
  const nameOf = (id: string): string => ({ moonshot: "Moonshot", deepseek: "DeepSeek", deepinfra: "DeepInfra", openai: "OpenAI", anthropic: "Anthropic", mistral: "Mistral", fireworks: "Fireworks", fal: "FAI (fal)", brave: "Brave", exa: "Exa", google: "Google", nous: "Nous", opencode: "OpenCode" })[id] ?? id;

  // Today as the manager counted it: 7 connected (3 balances, 4 plan meters), 15 not; the owner's move: the OpenCode key and three Google keys.
  const states = [] as never[];
  const today = buildOverview(input({
    accounts: [
      account({ id: "moonshot", provider: "moonshot", label: "Moonshot", balanceUsd: 23.53, reading: reading({ at: ago_(1), balanceUsd: 23.53 }) }),
      account({ id: "deepseek", provider: "deepseek", label: "DeepSeek", balanceUsd: 4.2, runwayDays: 30.4, dailySpendUsd: 0.4, reading: reading({ at: ago_(2), balanceUsd: 4.2 }) }),
      account({ id: "deepinfra", provider: "deepinfra", label: "DeepInfra", spentThisMonthUsd: 1.5, reading: reading({ at: ago_(2), balanceUsd: null, spentUsd: 1.5, period: "month" }) }),
      account({ id: "oc", provider: "opencode", label: "OpenCode key", verifiedOk: false, verifiedCode: "unauthorized", usable: false }),
      account({ id: "g1", provider: "google", label: "Gemini a", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) }),
      account({ id: "g2", provider: "google", label: "Gemini b", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) }),
      account({ id: "g3", provider: "google", label: "Gemini c", reading: reading({ ok: false, code: "no_cost_api", balanceUsd: null }) }),
      account({ id: "oai", provider: "openai", label: "OpenAI" }),
      account({ id: "ant", provider: "anthropic", label: "Anthropic" }),
      account({ id: "mis", provider: "mistral", label: "Mistral" }),
      account({ id: "fw", provider: "fireworks", label: "Fireworks" }),
      account({ id: "fal", provider: "fal", label: "FAI (fal)", verifiedOk: null, usable: false }),
      account({ id: "brave", provider: "brave", label: "Brave", verifiedOk: null, usable: false }),
      account({ id: "exa", provider: "exa", label: "Exa", verifiedOk: null, usable: false }),
      account({ id: "n1", provider: "nous", label: "Nous a", verifiedOk: false, verifiedCode: "unproven", usable: false }),
      account({ id: "n2", provider: "nous", label: "Nous b", verifiedOk: false, verifiedCode: "unproven", usable: false }),
    ],
    subscriptions: [
      sub({ id: "claude", provider: "anthropic", plan: "Claude Ultra", priceUsd: 200, perMonthUsd: 200, surfaces: ["claude.ai"] }),
      sub({ id: "gpt", provider: "openai", plan: "ChatGPT Plus", surfaces: ["codex"] }),
      sub({ id: "gai", provider: "google", plan: "Google AI Pro", surfaces: ["antigravity"] }),
      sub({ id: "go", provider: "opencode", plan: "OpenCode Go", priceUsd: 10, perMonthUsd: 10, surfaces: ["opencode"] }),
      sub({ id: "nousplan", provider: "nous", plan: "Nous", priceUsd: null, perMonthUsd: null }),
    ],
    allowance: { "claude.ai": { out: false }, codex: { out: false }, antigravity: { out: false }, opencode: { out: false } },
    unproven: [{ provider: "nous", why: "accepted a made-up key" }],
    totals: { ...TOTALS, monthlyUsd: 230, balanceUsd: 27.73, balanceAccounts: 2, meteredUsd: 1.5, meteredAccounts: 1 },
    planAllowance: {
      claude: { subscriptionId: "claude", at: ago_(0.2), source: "program", windows: [{ window: "weekly", usedPercent: 9, resetsAt: ahead(24 * 5) }], extras: { resetsBanked: 3, credits: 0, creditsUnit: "usd", creditsOn: false }, ok: true, code: null },
      gpt: { subscriptionId: "gpt", at: ago_(0.3), source: "program", windows: [{ window: "5-hour", usedPercent: 0, resetsAt: ahead(4) }, { window: "weekly", usedPercent: 10, resetsAt: ahead(24 * 3) }], extras: { credits: 53 }, ok: true, code: null },
    },
  }));
  void states;
  function ago_(h: number): string { return ago(h); }
  void agoText;

  it("counts connected: three balances and the plan with stored allowance, program meters and no more", () => {
    // Moonshot, DeepSeek, DeepInfra; Claude, ChatGPT (stored), Google AI Pro, OpenCode Go (program meters). 21 = 16 keys + 5 plans.
    expect(today.top.connected).toEqual({ n: 7, of: 21 });
  });

  it("puts each provider in one place: his move first, then the keys read, then the rest as names", () => {
    const cards = keyCards(today, nameOf);
    expect(cards.need.map((c) => c.name)).toEqual(["OpenCode", "Google"]);
    expect(cards.need[1]!.lines.map((l) => l.label)).toEqual(["Gemini a", "Gemini b", "Gemini c"]);
    expect(cards.need[1]!.lines.every((l) => l.choose && l.status === "no spend by key")).toBe(true);
    expect(cards.need[0]!.lines[0]).toMatchObject({ status: "refused", canChange: true, move: "you" });
    expect(cards.read.map((c) => c.name)).toEqual(["Moonshot", "DeepSeek", "DeepInfra"]);
    expect(cards.read[0]!.lines[0]!.status).toBe("$23.53");
    expect(cards.read[1]!.lines[0]).toMatchObject({ status: "$4.20", sub: "about 30.4 days left" });
    expect(cards.read[2]!.lines[0]!.status).toBe("$1.50 this month");
    expect(cards.rest.map((c) => c.name)).toEqual(["OpenAI", "Anthropic", "Mistral", "Fireworks", "FAI (fal)", "Brave", "Exa", "Nous"]);
    expect(cards.rest.flatMap((c) => c.lines.map((l) => l.status))).toEqual(["can't read yet", "can't read yet", "can't read yet", "can't read yet", "can't verify yet", "can't verify yet", "can't verify yet", "can't verify yet", "can't verify yet"]);
    const providers = [...cards.need, ...cards.read, ...cards.rest].map((c) => c.provider);
    expect(new Set(providers).size).toBe(providers.length);
  });

  it("makes four figures with his move in them, leaves out what is unknown, and names the connected count", () => {
    const f = figures(today, nameOf);
    expect(f.figures.map((x) => x.key)).toEqual(["month", "headroom", "prepaid", "move"]);
    expect(f.figures[0]).toMatchObject({ value: "$231.50", sub: "plans $230.00 + metered $1.50" });
    expect(f.figures[1]).toMatchObject({ value: "2 of 5 read", sub: "tightest: ChatGPT Plus weekly, 90% left" });
    expect(f.figures[2]).toMatchObject({ value: "$27.73", sub: "2 balances" });
    expect(f.figures[3]).toMatchObject({ value: "4", tone: "warn" });
    expect(f.figures[3]!.sub).toBe("OpenCode key, Gemini a, Gemini b, Gemini c");
    expect(f.connected).toBe("7 of 21 connected");
    const bare = figures(buildOverview(input()), nameOf);
    expect(bare.figures.map((x) => x.key)).toEqual(["month", "move"]);
  });

  it("makes a table row for each plan, a bar for each window read, and a grey reason for a plan with none", () => {
    const rows = planRows(today, nameOf, NOW.getTime());
    expect(rows.map((r) => r.name)).toEqual(["Claude Ultra", "ChatGPT Plus", "Google AI Pro", "OpenCode Go", "Nous"]);
    expect(rows[0]).toMatchObject({ price: "$200.00/mo", read: "read 12 min ago", connected: true, windows: [{ name: "weekly", used: 9, tone: "ok" }], extras: ["3 resets banked", "$0.00 credits", "credits off"] });
    expect(rows[1]!.windows.map((w) => [w.name, w.used])).toEqual([["5-hour", 0], ["weekly", 10]]);
    expect(rows[1]!.extras).toEqual(["53 credits"]);
    // A program meter has no time of hearing: "in use", never "heard N ago" and never "live".
    expect(rows[2]!.read).toBe("in use");
    // The provider line is the company: the catalog's "(Gemini API)" is for the key cards.
    expect(planRows(today, (id) => (id === "google" ? "Google (Gemini API)" : id), NOW.getTime())[2]!.provider).toBe("Google");
    expect(rows[2]!.note).toEqual({ tone: "grey", text: "not out of allowance · the windows are not read yet" });
    expect(rows[4]!.note).toEqual({ tone: "grey", text: "its account page has not been read yet" });
    expect(fallbackLine(today).map((p) => [p.name, p.read])).toEqual([["ChatGPT Plus", true], ["Claude Ultra", true], ["Google AI Pro", false], ["OpenCode Go", false], ["Nous", false]]);
  });

  it("shows a stale reading as stale, and a plan whose key is refused or page signed out in amber with his move first", () => {
    const states2 = [{ id: "google:limits", provider: "google", kind: "plan" as const, label: "limits", applies: true, code: "signed_out", held: false }];
    const ov = buildOverview(input({
      subscriptions: [sub({ id: "a", provider: "anthropic", plan: "A" }), sub({ id: "g", provider: "google", plan: "G" })],
      planAllowance: { a: { subscriptionId: "a", at: ago_(30), source: "page", windows: [{ window: "weekly", usedPercent: 85, resetsAt: ahead(24) }], extras: {}, ok: true, code: null } },
      pages: { states: states2, latest: {}, thirtyDays: {} },
    }));
    const rows = planRows(ov, nameOf, NOW.getTime());
    expect(rows.map((r) => r.name)).toEqual(["G", "A"]);
    expect(rows[0]!.note).toEqual({ tone: "warn", text: "your move · sign in in your Chrome" });
    expect(rows[1]).toMatchObject({ stale: true, read: "stale · read 30 h ago", windows: [{ tone: "warn" }] });
  });

  it("shows no daemon word", () => {
    const seen: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") seen.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    const cards = keyCards(today, nameOf);
    // `reason` and `provider` are for the page's logic, not drawn; what is drawn is each line's label, status, sub, fix and alerts.
    for (const c of [...cards.need, ...cards.read, ...cards.rest]) {
      walk(c.name);
      for (const l of c.lines) walk([l.label, l.status, l.sub, l.alerts]);
    }
    walk(figures(today, nameOf));
    walk(planRows(today, nameOf, NOW.getTime()).map(({ id: _id, pageUrl: _page, ...r }) => r));
    walk(notes(today));
    for (const text of seen) expect(text, text).not.toMatch(/unauthorized|unproven|untestable|no_cost_api|no_reader|no_reading|reading:|not known yet|claude-code|antigravity|\bcodex\b|\bopencode\b/);
  });

  it("is a grid that falls to one column, with the chat beside it from 1200 px, and draws by textContent only", () => {
    const css = readFileSync(new URL("../src/ui/payments.css", import.meta.url), "utf8");
    const js = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    const view = readFileSync(new URL("../src/ui/payments-view.js", import.meta.url), "utf8");
    expect(css).toMatch(/max-width: 87\.5rem/);
    expect(css).toMatch(/@media \(min-width: 1200px\)[\s\S]*#chat \{ grid-column: 2/);
    expect(css).toMatch(/@media \(max-width: 700px\)/);
    for (const text of [js, view]) expect(text).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(js).toContain('"/api/payments/choices"');
    expect(js).toContain("Let onebrowser read console");
    expect(js).toContain("Billing export");
    expect(js).toContain("Replace key");
  });
});

describe("the documents", () => {
  it.skipIf(absent("docs/api.md"))("describes channel, the allowance table, the choice route and migration 063", () => {
    const docs = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");
    expect(docs).toContain("### Connected or not, and the allowance table (card D3b)");
    for (const word of ["POST /api/payments/choices", "plan_allowance", "payg_choices", "063", "top.fallbackOrder", "shown only"]) expect(docs, word).toContain(word);
  });
});

describe("credits are whole credits", () => {
  it("rounds 52.49 to 52 in the overview (so the page and the chat snapshot agree), keeping the stored figure as read", () => {
    const row = { subscriptionId: "gpt", at: new Date(NOW.getTime() - 6 * 60_000).toISOString(), source: "program" as const, windows: [{ window: "weekly", usedPercent: 11, resetsAt: new Date(NOW.getTime() + 3 * 86_400_000).toISOString() }], extras: { credits: 52.49 }, ok: true, code: null };
    const sub = { id: "gpt", provider: "openai", providerName: "OpenAI", plan: "ChatGPT Plus", priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: 5, surfaces: [], note: "", allowance: { out: false, note: "" } } as never;
    const ov = buildOverview(input({ subscriptions: [sub], planAllowance: { gpt: row } }));
    expect(ov.plans[0]!.allowance!.extras).toEqual({ credits: 52, creditsUnit: "credits" });
    expect(row.extras.credits).toBe(52.49);
    // Dollars keep their cents and say so on the page; a row from before units counted credits.
    const usd = buildOverview(input({ subscriptions: [sub], planAllowance: { gpt: { ...row, extras: { credits: 4.2, creditsUnit: "usd" as const } } } }));
    expect(usd.plans[0]!.allowance!.extras).toEqual({ credits: 4.2, creditsUnit: "usd" });
  });
});
