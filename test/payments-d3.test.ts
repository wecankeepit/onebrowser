/**
 * Dashboard card D3 (plan 12:59 of 8 December 2026): the integrated view. One view model from the store only, drawn at the top of
 * the Payments page. Fixtures and fakes only: no provider is called, every key is made up.
 */
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { buildOverview, LOW_RUNWAY_DAYS, type OverviewInput } from "../src/payments/overview.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments, type AccountView, type SubscriptionView } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { absent } from "./docs-here.ts";

const KEY = "MADEUP-d3_key_example789.xyz";
const NOW = new Date("2026-12-08T18:00:00Z");

function account(over: Partial<AccountView> & { id: string; provider: string }): AccountView {
  return {
    label: over.id,
    fingerprint: "deadbeef",
    shared: true,
    capPerDayUsd: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    verifiedAt: "2026-12-08T17:00:00Z",
    verifiedOk: true,
    verifiedCode: null,
    creditLeftUsd: null,
    kind: "inference",
    source: "keychain",
    usable: true,
    spentTodayUsd: 0,
    enteredAs: null,
    reading: null,
    balanceUsd: null,
    spentThisMonthUsd: null,
    dailySpendUsd: null,
    runwayDays: null,
    ...over,
  } as AccountView;
}

function sub(over: Partial<SubscriptionView> & { id: string; provider: string }): SubscriptionView {
  return { providerName: over.provider, plan: over.id, priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces: [], note: "", allowance: { out: false, note: "" }, ...over } as SubscriptionView;
}

const TOTALS = { monthlyUsd: 120, priced: 2, unpriced: 0, balanceUsd: 50.5, balanceAccounts: 2, meteredUsd: 6.6, meteredAccounts: 1, runwayDays: null, shortestRunwayDays: null };

function input(over: Partial<OverviewInput> = {}): OverviewInput {
  return { now: NOW, accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, ...over };
}

describe("the overview's top figures", () => {
  it("adds the plans and the metered spend, carries the prepaid balance, and finds the shortest runway and the next renewal", () => {
    const ov = buildOverview(
      input({
        accounts: [account({ id: "a", provider: "deepseek", runwayDays: 30.2, dailySpendUsd: 1 }), account({ id: "b", provider: "moonshot", runwayDays: 8.4, dailySpendUsd: 2 }), account({ id: "c", provider: "openrouter" })],
        subscriptions: [sub({ id: "late", provider: "anthropic", renews: "2026-12-30" }), sub({ id: "soon", provider: "openai", plan: "ChatGPT Plus", renews: "2026-12-12" })],
      }),
    );
    expect(ov.at).toBe("2026-12-08T18:00:00.000Z");
    expect(ov.top).toMatchObject({ monthUsd: 126.6, plansUsd: 120, meteredUsd: 6.6, prepaidUsd: 50.5, shortestRunway: { accountId: "b", days: 8.4 }, nextRenewal: { subscriptionId: "soon", plan: "ChatGPT Plus", date: "2026-12-12" } });
  });

  it("has no runway and no renewal where nothing says either", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "a", provider: "deepseek" })], subscriptions: [sub({ id: "s", provider: "anthropic" })] }));
    expect(ov.top.shortestRunway).toBeNull();
    expect(ov.top.nextRenewal).toBeNull();
  });
});

describe("needs you", () => {
  it("raises each kind with a stable id, a severity and the account or plan it is about", () => {
    const ov = buildOverview(
      input({
        accounts: [
          account({ id: "k1", provider: "deepseek", label: "DeepSeek main", verifiedOk: false, verifiedCode: "unauthorized", usable: false }),
          account({ id: "k2", provider: "moonshot", label: "Kimi", verifiedOk: false, verifiedCode: "no_credit", usable: false }),
          account({ id: "k3", provider: "openrouter", label: "OR", runwayDays: LOW_RUNWAY_DAYS - 0.1, dailySpendUsd: 1.5 }),
          account({ id: "k4", provider: "nous", label: "Nous", verifiedOk: false, verifiedCode: "unproven", usable: false }),
          account({ id: "k5", provider: "brave", label: "Brave", verifiedOk: null }),
          account({ id: "k6", provider: "other:acme", label: "Acme", verifiedOk: null }),
          account({ id: "g1", provider: "google", label: "Gemini a", reading: { at: "2026-12-08T17:00:00Z", ok: false, code: "no_cost_api", balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: "Google gives no spend through a key; it needs a Cloud Billing export to BigQuery, set up in the console", meters: null } }),
          account({ id: "g2", provider: "google", label: "Gemini b", reading: { at: "2026-12-08T17:00:00Z", ok: false, code: "no_cost_api", balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: "Google gives no spend through a key; it needs a Cloud Billing export to BigQuery, set up in the console", meters: null } }),
        ],
        subscriptions: [sub({ id: "gp", provider: "openai", plan: "ChatGPT Plus", renews: "2026-12-11", surfaces: ["codex"] })],
        unproven: [{ provider: "nous", why: "accepted a made-up key" }, { provider: "xai", why: "unavailable" }],
        allowance: { codex: { out: true, until: "2026-12-09T03:00:00Z" } },
      }),
    );
    const brief = ov.needsYou.map((n) => [n.id, n.kind, n.severity]);
    expect(brief).toEqual([
      ["refused:k1", "refused", "act"],
      ["no_credit:k2", "no_credit", "act"],
      ["low_runway:k3", "low_runway", "act"],
      ["near_limit:gp:codex", "near_limit", "act"],
      ["renewal_soon:gp", "renewal_soon", "info"],
      ["unproven:nous", "unproven", "info"],
      ["untestable", "untestable", "info"],
      ["no_reading:google", "no_reading", "info"],
    ]);
    const by = Object.fromEntries(ov.needsYou.map((n) => [n.id, n]));
    expect(by["refused:k1"]).toMatchObject({ accountId: "k1", text: "DeepSeek main: DeepSeek refuses this key. Replace it on this page, or remove it if it is retired." });
    expect(by["low_runway:k3"]!.text).toBe("OR: about 13.9 days of balance left at $1.50 a day.");
    expect(by["near_limit:gp:codex"]).toMatchObject({ subscriptionId: "gp", text: "ChatGPT Plus: codex is out, resets 2026-12-09T03:00:00Z." });
    expect(by["renewal_soon:gp"]!.text).toBe("ChatGPT Plus renews in 3 days (2026-12-11).");
    // xai has no account here, so its check is not something the owner needs told; nous does.
    expect(by["unproven:xai"]).toBeUndefined();
    expect(by["untestable"]!.text).toBe("2 keys cannot be tested: Brave, Acme.");
    // Google is one line for both accounts, in the reading's own words.
    expect(by["no_reading:google"]!.text).toBe("Google (Gemini API): Google gives no spend through a key; it needs a Cloud Billing export to BigQuery, set up in the console.");
    // The ids repeat when the input does.
    expect(buildOverview(input({ accounts: [account({ id: "k1", provider: "deepseek", verifiedOk: false, verifiedCode: "unauthorized" })] })).needsYou[0]!.id).toBe("refused:k1");
  });

  it("raises nothing for a healthy account, a runway of 14 days or more, a meter under 80%, or a renewal over a week off", () => {
    const ov = buildOverview(
      input({
        accounts: [account({ id: "a", provider: "deepseek", runwayDays: LOW_RUNWAY_DAYS, dailySpendUsd: 1, balanceUsd: 14 })],
        subscriptions: [sub({ id: "s", provider: "openai", renews: "2026-12-16", surfaces: ["codex"] })],
        allowance: { codex: { out: false } },
      }),
    );
    expect(ov.needsYou).toEqual([]);
  });

  it("does not call a key refused unless a proven check said so: an unproven or unchecked key is not 'refused'", () => {
    const ov = buildOverview(input({ accounts: [account({ id: "u", provider: "nous", verifiedOk: false, verifiedCode: "unproven" }), account({ id: "n", provider: "openai", verifiedOk: null }), account({ id: "t", provider: "openai", verifiedOk: false, verifiedCode: "network" })] }));
    expect(ov.needsYou.filter((n) => n.kind === "refused")).toEqual([]);
  });
});

describe("plans with meters", () => {
  it("shows a surface's allowance (no percent, only out or ok) and a provider's usage windows as data", () => {
    const ov = buildOverview(
      input({
        subscriptions: [sub({ id: "cc", provider: "anthropic", plan: "Claude Max", surfaces: ["claude.ai", "claude-code", "unread"] }), sub({ id: "go", provider: "opencode", plan: "OpenCode Go", priceUsd: 10, perMonthUsd: 10, surfaces: ["opencode"] })],
        accounts: [
          account({ id: "oc", provider: "opencode", reading: { at: "2026-12-08T17:00:00Z", ok: true, code: null, balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: "words that are never read", meters: [{ window: "rolling", percent: 30, resetsAt: "2026-12-08T20:00:00.000Z" }, { window: "weekly", percent: 85, resetsAt: null }] } }),
          // A Zen key's reading has no meters, and a failed reading's are not used.
          account({ id: "zen", provider: "opencode", reading: { at: "2026-12-08T17:00:00Z", ok: false, code: "no_reading", balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: [{ window: "monthly", percent: 99, resetsAt: null }] } }),
        ],
        allowance: { "claude.ai": { out: false }, "claude-code": { out: true, until: "2026-12-08T22:00:00Z" } },
      }),
    );
    expect(ov.plans.find((p) => p.id === "cc")!.meters).toEqual([
      { surface: "claude.ai", percent: null, state: "ok", source: "program" },
      { surface: "claude-code", percent: 100, state: "out", resetsAt: "2026-12-08T22:00:00Z", source: "program" },
    ]);
    expect(ov.plans.find((p) => p.id === "go")!.meters).toEqual([
      { window: "rolling", percent: 30, resetsAt: "2026-12-08T20:00:00.000Z", source: "api" },
      { window: "weekly", percent: 85, source: "api" },
    ]);
    expect(ov.needsYou.map((n) => n.id)).toEqual(["near_limit:cc:claude-code", "near_limit:go:weekly"]);
  });
});

describe("pay per use", () => {
  it("carries the word, the balance, the spend and the runway, leaving out what is not known", () => {
    const ov = buildOverview(
      input({
        accounts: [
          account({ id: "or", provider: "openrouter", label: "OR", balanceUsd: 16.4, spentThisMonthUsd: 6.6, spentTodayUsd: 0.7, runwayDays: 8.2, dailySpendUsd: 2, reading: { at: "x", ok: true, code: null, balanceUsd: 16.4, spentUsd: 6.6, period: "month", spentTodayUsd: 0.7, usageNote: null, meters: null } }),
          account({ id: "gm", provider: "google", label: "G", reading: { at: "x", ok: false, code: "no_cost_api", balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null } }),
          account({ id: "br", provider: "brave", label: "B", verifiedOk: null, usable: false }),
          account({ id: "bad", provider: "deepseek", label: "D", verifiedOk: false, verifiedCode: "unauthorized", usable: false }),
          account({ id: "new", provider: "deepseek", label: "N", verifiedOk: null, usable: false }),
        ],
      }),
    );
    const by = Object.fromEntries(ov.payg.map((p) => [p.id, p]));
    expect(by["or"]).toMatchObject({ id: "or", provider: "openrouter", label: "OR", kind: "inference", word: "ok", usable: true, balanceUsd: 16.4, spentMonthUsd: 6.6, spentTodayUsd: 0.7, runwayDays: 8.2 });
    expect(by["gm"]).toMatchObject({ id: "gm", provider: "google", label: "G", kind: "inference", word: "ok", usable: true, readingCode: "no_cost_api" });
    expect(by["br"]!.word).toBe("untestable");
    expect(by["bad"]!.word).toBe("unauthorized");
    expect(by["new"]!.word).toBe("unchecked");
    expect("balanceUsd" in by["br"]!).toBe(false);
  });
});

describe("the service and the route", () => {
  type Answer = { status: number; body: unknown };
  const GO = "https://opencode.ai/inference/go/v1/usage";
  const OPENCODE_GO = { usage: { rolling: { status: "ok", percent: 30, resetsAt: "2026-12-08T20:00:00.000Z" }, weekly: { status: "ok", percent: 85, resetsAt: "2026-12-14T00:00:00.000Z" }, monthly: { status: "ok", percent: 50, resetsAt: "2026-12-31T00:00:00.000Z" } } };
  const MS_BAL = "https://api.moonshot.ai/v1/users/me/balance";

  function setup(answers: Record<string, Answer>) {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const calls: string[] = [];
    const now = Date.parse("2026-12-08T15:00:00Z");
    let n = 0;
    const inner: CheckFetch = async (url) => {
      calls.push(url);
      const a = answers[url] ?? { status: 200, body: {} };
      return { status: a.status, json: async () => a.body };
    };
    const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
    const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
    const service = new Payments({
      accounts,
      keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions,
      config: () => null,
      readings: () => ({ opencode: { out: false } }),
      ledger: new PaygReadings(store),
      fetch: refusingStrangers(inner),
      now: () => now,
    });
    return { store, accounts, subscriptions, service, calls };
  }

  it("stores a Go key's meters as data, and the overview reads them from there", async () => {
    const t = setup({ [GO]: { status: 200, body: OPENCODE_GO } });
    const key = await t.accounts.create({ provider: "opencode", label: "Go", key: KEY });
    t.subscriptions.create({ provider: "opencode", plan: "OpenCode Go", priceUsd: 10, interval: "month", surfaces: ["opencode"] });
    await t.service.check(key.id);
    expect(t.store.latestPaygReading(key.id)!.meters).toEqual([
      { window: "rolling", percent: 30, resetsAt: "2026-12-08T20:00:00.000Z" },
      { window: "weekly", percent: 85, resetsAt: "2026-12-14T00:00:00.000Z" },
      { window: "monthly", percent: 50, resetsAt: "2026-12-31T00:00:00.000Z" },
    ]);
    const ov = await t.service.overview();
    expect(ov.plans[0]!.meters).toEqual([
      { surface: "opencode", percent: null, state: "ok", source: "program" },
      { window: "rolling", percent: 30, resetsAt: "2026-12-08T20:00:00.000Z", source: "api" },
      { window: "weekly", percent: 85, resetsAt: "2026-12-14T00:00:00.000Z", source: "api" },
      { window: "monthly", percent: 50, resetsAt: "2026-12-31T00:00:00.000Z", source: "api" },
    ]);
    expect(ov.needsYou).toContainEqual({ id: expect.stringMatching(/^near_limit:.*:weekly$/), kind: "near_limit", severity: "act", text: expect.stringContaining("weekly is at 85%"), subscriptionId: expect.any(String) });
  });

  it("changes only when the meters change: a reading with other meters is kept again", async () => {
    const answers: Record<string, Answer> = { [GO]: { status: 200, body: OPENCODE_GO } };
    const t = setup(answers);
    const key = await t.accounts.create({ provider: "opencode", label: "Go", key: KEY });
    await t.service.check(key.id);
    await t.service.check(key.id);
    expect(t.store.paygReadings({ accountId: key.id })).toHaveLength(1);
    answers[GO] = { status: 200, body: { usage: { ...OPENCODE_GO.usage, weekly: { status: "ok", percent: 86, resetsAt: "2026-12-14T00:00:00.000Z" } } } };
    await t.service.check(key.id);
    expect(t.store.paygReadings({ accountId: key.id })).toHaveLength(2);
  });

  async function app() {
    const t = setup({ [MS_BAL]: { status: 200, body: { code: 0, data: { available_balance: 23.53, voucher_balance: 3.53, cash_balance: 20 }, status: true } } });
    const account = await t.accounts.create({ provider: "moonshot", label: "Kimi", key: KEY });
    t.subscriptions.create({ provider: "anthropic", plan: "Claude Pro", priceUsd: 20, interval: "month", surfaces: ["claude.ai"] });
    await t.service.check(account.id);
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: t.accounts, view: t.service, subscriptions: t.subscriptions }, async () => true);
    return { server, t, account };
  }

  it("serves GET /api/payments/overview from the store, calling no provider, with no key, fingerprint or provider text in it", async () => {
    const { server, t, account } = await app();
    const before = t.calls.length;
    const res = await server.inject({ method: "GET", url: "/api/payments/overview" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(t.calls.length).toBe(before);
    const body = res.json() as ReturnType<typeof buildOverview>;
    expect(Object.keys(body).sort()).toEqual(["at", "keysSharedByDefault", "needsYou", "payg", "plans", "top"]);
    expect(body.top).toMatchObject({ monthUsd: 20, plansUsd: 20, meteredUsd: 0, prepaidUsd: 23.53, shortestRunway: null, nextRenewal: null });
    expect(body.payg).toMatchObject([{ id: account.id, provider: "moonshot", label: "Kimi", kind: "inference", word: "ok", usable: true, balanceUsd: 23.53 }]);
    expect(body.plans).toMatchObject([{ id: expect.any(String), provider: "anthropic", plan: "Claude Pro", priceUsd: 20, interval: "month", renews: null, meters: [] }]);
    const text = res.body;
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(account.fingerprint);
    expect(text).not.toContain("fingerprint");
  });
});

describe("the migration", () => {
  it("adds a meters column that holds only JSON", () => {
    const store = new Store(":memory:");
    store.addPaygReading({ accountId: "a", at: "2026-12-08T10:00:00Z", balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: [{ window: "rolling", percent: 1, resetsAt: null }], source: "api", ok: true, code: null });
    store.addPaygReading({ accountId: "b", at: "2026-12-08T10:00:00Z", balanceUsd: 1, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ok: true, code: null });
    expect(store.latestPaygReading("a")!.meters).toEqual([{ window: "rolling", percent: 1, resetsAt: null }]);
    expect(store.latestPaygReading("b")!.meters).toBeNull();
    expect(readFileSync(new URL("../test/migrations.lock", import.meta.url), "utf8")).toContain("060-payg-reading-meters");
  });
});

describe("the page", () => {
  const html = readFileSync(new URL("../src/ui/payments.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");

  it("has the overview at the top of the page, above the paste box: the figures, then the subscriptions, then the keys (card D3b)", () => {
    const at = (id: string) => html.indexOf(`id="${id}"`);
    for (const id of ["overview", "ov-figures", "ov-plans", "ov-need", "ov-read", "ov-rest"]) expect(at(id), id).toBeGreaterThan(-1);
    expect(at("overview")).toBeLessThan(at("paste-h"));
    expect(at("ov-figures")).toBeLessThan(at("ov-plans"));
    expect(at("ov-plans")).toBeLessThan(at("ov-need"));
    expect(at("ov-need")).toBeLessThan(at("ov-read"));
    expect(at("ov-read")).toBeLessThan(at("ov-rest"));
  });

  it("reads the overview, refreshes it every 60 seconds, and writes values by textContent only", () => {
    expect(js).toContain('"/api/payments/overview"');
    expect(js).toMatch(/setInterval\([\s\S]*?60_000\)/);
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    // Every id the script reads for the overview is on the page.
    for (const id of ["ov-figures", "ov-connected", "sub-head", "keys-head", "ov-plans", "ov-plans-empty", "ov-fallback", "ov-need", "k-need-block", "ov-read", "k-read-block", "ov-rest", "k-rest-block", "ov-payg-empty", "ov-notes", "ov-at"]) expect(html).toContain(`id="${id}"`);
  });
});

describe("the documents", () => {
  it.skipIf(absent("docs/api.md"))("describes the overview route and migration 060", () => {
    const docs = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");
    expect(docs).toContain("GET /api/payments/overview");
    expect(docs).toContain("### The integrated view (card D3)");
    expect(docs).toContain("060");
  });
});
