/**
 * Payments card P2b (plan daf8f76): the open provider catalog, subscriptions in the store, the probe route and the
 * totals. Fixtures and fakes only: no provider is called, and every key is a made-up string.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { isProviderId, perMonthUsd, providerById, providersFitting, PROVIDERS, shapeFits } from "../src/payments/providers.ts";
import { Payments } from "../src/payments/service.ts";
import { nextRenewal, PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Registry } from "../src/registry/index.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";
import { refusingStrangers } from "./payments-fakes.ts";

const TOKEN = "test-token-exampleqqqqqqqqqqqqqqqqq";
const KEY = "MADEUP-xxxxe_key_0123456789.xyz";

/** Made-up keys in each provider's public shape (nothing here is a real key), each written in two parts: a scanner takes a whole one for real. */
const SHAPES: Record<string, string> = {
  openrouter: "sk-or-v1-MADEUP01234" + "56789xxxxef0123456789",
  openai: "sk-proj-MADEUP012345" + "6789xxxxef0123456789",
  anthropic: "sk-ant-api03-MADEUP012" + "3456789abcdefexample789",
  google: "AIzaMADEUP012345678" + "9examplehijklmnopqrs",
  fireworks: "fw_MADEUP012" + "3456789xxxxef",
  mistral: "MADEUP0123456789" + "examplehijklmnop",
  deepinfra: "MADEUP0123456789" + "examplehijklmnop",
  brave: "BSAMADEUP01234" + "56789examplehij",
};

describe("the provider catalog", () => {
  it("seeds P2's six, the new inference and media and search providers, and the subscription plans of five", () => {
    const ids = PROVIDERS.map((p) => p.id);
    for (const id of ["openrouter", "openai", "anthropic", "google", "nous", "moonshot", "fireworks", "deepseek", "mistral", "deepinfra", "fal", "opencode", "brave", "exa"]) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(providerById("brave")!.kind).toBe("search");
    expect(providerById("fal")!.kind).toBe("media");
    expect(providerById("openai")!.plans.map((p) => p.name)).toEqual(expect.arrayContaining(["ChatGPT Plus", "ChatGPT Pro"]));
    expect(providerById("anthropic")!.plans.map((p) => p.name)).toEqual(expect.arrayContaining(["Claude Pro", "Claude Max", "Claude Ultra"]));
    expect(providerById("google")!.plans.map((p) => p.name)).toEqual(expect.arrayContaining(["Google AI Pro", "Google AI Ultra"]));
    expect(providerById("nous")!.plans.length).toBeGreaterThan(0);
    expect(providerById("opencode")!.plans.length).toBeGreaterThan(0);
  });

  it("holds the prices read from the providers' own pages on 8 December 2026, and ChatGPT's unknown", () => {
    const price = (provider: string, id: string) => providerById(provider)!.plans.find((p) => p.id === id)!;
    expect([price("anthropic", "claude-pro").priceUsd, price("anthropic", "claude-max").priceUsd, price("anthropic", "claude-ultra").priceUsd]).toEqual([20, 100, 200]);
    expect(price("anthropic", "claude-pro-annual")).toMatchObject({ priceUsd: 200, interval: "year" });
    expect([price("google", "google-ai-plus").priceUsd, price("google", "google-ai-pro").priceUsd, price("google", "google-ai-ultra").priceUsd]).toEqual([4.99, 19.99, 99.99]);
    expect([price("nous", "nous-plus").priceUsd, price("nous", "nous-super").priceUsd, price("nous", "nous-ultra").priceUsd]).toEqual([20, 100, 200]);
    expect([price("opencode", "opencode-go").priceUsd, price("opencode", "opencode-go-plus").priceUsd]).toEqual([10, 40]);
    expect(price("openai", "chatgpt-plus")).toMatchObject({ priceUsd: null, source: null, asOf: null });
    expect(price("anthropic", "claude-max")).toMatchObject({ source: "https://claude.com/pricing", asOf: "2026-12-08" });
  });

  it("uses bloomwinnow's ids for the providers it knows (contract §11), and brave and exa their own", () => {
    const ids = PROVIDERS.map((p) => p.id);
    for (const id of ["openrouter", "openai", "anthropic", "google", "xai", "moonshot", "zai", "alibaba", "fireworks", "deepseek", "mistral", "deepinfra", "nous", "opencode", "fal", "brave", "exa"]) expect(ids, id).toContain(id);
    expect(providerById("xai")!.keyShapes[0]).toMatchObject({ prefix: "xai-" });
    // Every provider bloomwinnow can spend a key of is checked here: an unchecked key never reads usable, so nothing could use it.
    for (const id of ["zai", "alibaba", "fal", "fish", "perplexity", "manus", "letta", "moonshot-cn"]) expect(providerById(id)!.check, id).not.toBeNull();
    expect(providerById("xai")!.check).not.toBeNull();
  });

  it("never states a price without the page it was read from and the day, and a check holds no key", () => {
    for (const p of PROVIDERS) {
      for (const plan of p.plans) {
        if (plan.priceUsd !== null) {
          expect(plan.source, `${p.id}/${plan.id} source`).toMatch(/^https:\/\//);
          expect(plan.asOf, `${p.id}/${plan.id} asOf`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        } else {
          expect(plan.source === null || /^https:\/\//.test(plan.source)).toBe(true);
        }
      }
      if (p.check) expect(p.check.url).toMatch(/^https:\/\/[^?]*(\?(pageSize=1|limit=1|endpoint_id=fal-ai\/flux\/schnell))?$/);
    }
  });

  it("knows a provider id, other:<name>, and the bare other, and nothing else", () => {
    expect(isProviderId("deepseek")).toBe(true);
    expect(isProviderId("other:Acme AI")).toBe(true);
    expect(isProviderId("other")).toBe(true);
    for (const bad of ["nope", "other:", "other:<script>", "OpenAI", "", 5, null, "other:" + "x".repeat(41)]) expect(isProviderId(bad)).toBe(false);
  });

  it("matches a key's public shape to the providers it could be, prefix first", () => {
    for (const [id, key] of Object.entries(SHAPES)) {
      expect(shapeFits(providerById(id)!, key), `${id} shape`).toBe(true);
      // A bare 32-character key fits several providers (mistral, deepinfra, nous…): the check settles it, not the shape.
      expect(providersFitting(key, 20).map((p) => p.id), `${id} candidates`).toContain(id);
    }
    expect(providersFitting(SHAPES["anthropic"]!, 3)[0]!.id).toBe("anthropic");
    expect(providersFitting(SHAPES["openrouter"]!, 3)[0]!.id).toBe("openrouter");
    expect(providersFitting("not a key at all", 3)).toEqual([]);
  });

  it("spreads a yearly plan over twelve months and leaves an unknown price unknown", () => {
    expect(perMonthUsd(20, "month")).toBe(20);
    expect(perMonthUsd(240, "year")).toBe(20);
    expect(perMonthUsd(100, "year")).toBe(8.33);
    expect(perMonthUsd(null, "month")).toBeNull();
  });
});

describe("an account's kind", () => {
  const make = () => {
    const store = new Store(":memory:");
    return { store, accounts: new PaygAccounts({ store, keys: new MemoryKeyStore() }) };
  };
  it("is the catalog's for a catalog provider whatever the caller says, and the caller's for a provider of his own naming", async () => {
    const { accounts } = make();
    expect((await accounts.create({ provider: "brave", label: "b", key: "MADEUP-brave_0123456789", kind: "inference" })).kind).toBe("search");
    expect((await accounts.create({ provider: "fal", label: "f", key: "MADEUP-fal_0123456789" })).kind).toBe("media");
    expect((await accounts.create({ provider: "openai", label: "o", key: "MADEUP-oa_0123456789" })).kind).toBe("inference");
    expect((await accounts.create({ provider: "other:Acme", label: "a", key: "MADEUP-acme_0123456789" })).kind).toBe("inference");
    expect((await accounts.create({ provider: "other:Maps", label: "m", key: "MADEUP-maps_0123456789", kind: "search" })).kind).toBe("search");
    await expect(accounts.create({ provider: "other:X", label: "x", key: "MADEUP-x_0123456789", kind: "weather" })).rejects.toMatchObject({ code: "bad_kind" });
  });
});

describe("migration 058", () => {
  it("keeps every account row and opens the provider to any catalog id", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const upTo = MIGRATIONS.findIndex((m) => m.name === "057-payg-check-result");
    for (const m of MIGRATIONS.slice(0, upTo + 1)) db.exec(m.sql);
    db.prepare("INSERT INTO payg_accounts (id, provider, label, fingerprint, shared, cap_per_day_usd, created_at, updated_at, verified_at, verified_ok, verified_code, credit_left_usd) VALUES ('openrouter-1','openrouter','OR','1d6e57ca',1,5,'a','b','c',1,NULL,3.5)").run();
    expect(() => db.prepare("INSERT INTO payg_accounts (id, provider, label, fingerprint, created_at, updated_at) VALUES ('x','deepseek','d','00000000','a','b')").run()).toThrow();
    db.exec(MIGRATIONS[upTo + 1]!.sql);
    expect(db.prepare("SELECT * FROM payg_accounts WHERE id = 'openrouter-1'").get()).toMatchObject({ provider: "openrouter", label: "OR", fingerprint: "1d6e57ca", shared: 1, cap_per_day_usd: 5, verified_ok: 1, credit_left_usd: 3.5 });
    db.prepare("INSERT INTO payg_accounts (id, provider, label, fingerprint, created_at, updated_at) VALUES ('x','deepseek','d','00000000','a','b')").run();
    db.prepare("INSERT INTO payg_subscriptions (id, provider, plan, interval, created_at, updated_at) VALUES ('s','other:Acme','Plan','year','a','b')").run();
    expect(() => db.prepare("INSERT INTO payg_subscriptions (id, provider, plan, interval, created_at, updated_at) VALUES ('t','x','Plan','week','a','b')").run()).toThrow();
    db.close();
  });
});

describe("subscriptions", () => {
  const make = () => {
    const store = new Store(":memory:");
    const events: { type: string; msg: string }[] = [];
    let n = 0;
    const subs = new PaygSubscriptions({ store, record: (e) => events.push(e), newId: (p) => `sub-${p}-${++n}`, now: () => new Date("2026-12-08T10:00:00Z") });
    return { store, subs, events };
  };

  it("creates, changes and removes a plan, with the catalog's surfaces when none are named", () => {
    const { subs, events } = make();
    const plus = subs.create({ provider: "openai", plan: "ChatGPT Plus", priceUsd: "20", interval: "month", renewDay: "14" });
    expect(plus).toMatchObject({ id: "sub-openai-1", provider: "openai", plan: "ChatGPT Plus", priceUsd: 20, interval: "month", renewDay: 14, surfaces: ["chatgpt.com", "codex"] });
    const own = subs.create({ provider: "other:Acme AI", plan: "Pro", priceUsd: 240, interval: "year", surfaces: ["acme"], note: "  team  " });
    expect(own).toMatchObject({ provider: "other:Acme AI", priceUsd: 240, interval: "year", renewDay: null, surfaces: ["acme"], note: "team" });
    expect(subs.update(plus.id, { priceUsd: null, renewDay: "" })).toMatchObject({ priceUsd: null, renewDay: null });
    expect(subs.update(plus.id, { priceUsd: "22.5", interval: "year" })).toMatchObject({ priceUsd: 22.5, interval: "year" });
    expect(subs.remove(own.id)).toEqual({ id: own.id, removed: true });
    expect(subs.list().map((s) => s.id)).toEqual([plus.id]);
    expect(events.map((e) => e.type)).toEqual(["payments.subscription_added", "payments.subscription_added", "payments.subscription_changed", "payments.subscription_changed", "payments.subscription_removed"]);
  });

  it("refuses a bad provider, plan, price, interval, day or surfaces in fixed words", () => {
    const { subs } = make();
    const code = (input: Parameters<PaygSubscriptions["create"]>[0]) => {
      try {
        subs.create(input);
        return "created";
      } catch (e) {
        return (e as { code: string }).code;
      }
    };
    const ok = { provider: "openai", plan: "P", interval: "month" };
    expect(code({ ...ok, provider: "nope" })).toBe("bad_provider");
    expect(code({ ...ok, plan: "  " })).toBe("bad_plan");
    expect(code({ ...ok, priceUsd: "-3" })).toBe("bad_price");
    expect(code({ ...ok, interval: "week" })).toBe("bad_interval");
    expect(code({ ...ok, renewDay: "32" })).toBe("bad_renew_day");
    expect(code({ ...ok, surfaces: "codex" })).toBe("bad_surfaces");
    expect(code(ok)).toBe("created");
    expect(() => subs.update("nope", { note: "x" })).toThrow(/no such subscription/);
    expect(() => subs.update("nope", {})).toThrow(/send a field/);
  });

  it("imports config's plans once, without a price, and leaves ones the store has", () => {
    const { subs } = make();
    const entry = { id: "claude-max", provider: "anthropic", plan: "Claude Max", surfaces: ["claude-code"], renews: "2026-12-20" };
    expect(subs.importConfig([entry, { id: "odd", provider: "Weird Co", plan: "X", surfaces: [] }, { id: "bad", provider: "bad/name", plan: "X", surfaces: [] }])).toBe(2);
    expect(subs.get("claude-max")).toMatchObject({ priceUsd: null, interval: "month", renewDay: 20, surfaces: ["claude-code"], note: "imported from config" });
    expect(subs.get("odd").provider).toBe("other:Weird Co");
    subs.update("claude-max", { priceUsd: 100 });
    expect(subs.importConfig([entry])).toBe(0);
    expect(subs.get("claude-max").priceUsd).toBe(100);
  });

  it("works out the next renewal from the day of the month", () => {
    expect(nextRenewal(14, new Date("2026-12-08T10:00:00Z"))).toBe("2026-12-14");
    expect(nextRenewal(8, new Date("2026-12-08T10:00:00Z"))).toBe("2026-12-08");
    expect(nextRenewal(5, new Date("2026-12-08T10:00:00Z"))).toBe("2027-01-05");
    expect(nextRenewal(31, new Date("2027-02-10T10:00:00Z"))).toBe("2027-02-28");
  });
});

describe("the routes of P2b", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "payments-p2b-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const json = { "content-type": "application/json" };

  async function harness(fetcher?: CheckFetch) {
    const configFile = join(dir, `profiles-${Math.random().toString(36).slice(2)}.yaml`);
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const keys = new MemoryKeyStore();
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _enc, done) => (lines.push(String(chunk)), done()) });
    const logger = pino({ level: "trace", serializers: { req: (r: { method?: string; url?: string }) => ({ method: r.method, url: r.url }) } }, sink);
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetched: CheckFetch = refusingStrangers(fetcher ?? (async (url, init) => (calls.push({ url, headers: init.headers }), { status: 200, json: async () => ({ data: { limit_remaining: 12.5 } }) })));
    // eslint-disable-next-line prefer-const
    let view: Payments;
    const accounts = new PaygAccounts({ store, keys, record: (e) => registry.record(e), onKey: (id) => void view.check(id) });
    const subscriptions = new PaygSubscriptions({ store, record: (e) => registry.record(e) });
    view = new Payments({ accounts, subscriptions, keys, secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((n) => [n, false])) }, config: () => null, readings: () => ({ codex: { out: false } }), fetch: fetched });
    const app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, payments: { accounts, view, subscriptions }, farEnd: ONE_ACCOUNT });
    injectAsOnPort(app);
    await app.ready();
    const send = (method: string, url: string, headers: Record<string, string>, payload?: string) => app.inject({ method: method as "GET", url, headers: { ...FROM_THE_PAGE, authorization: `Bearer ${TOKEN}`, ...headers }, ...(payload !== undefined ? { payload } : {}) });
    return { app, store, keys, lines, calls, send, close: async () => (await app.close(), store.close()) };
  }

  it("serves the catalog as data: names, shapes, plans and whether a check exists, with no check address and no key", async () => {
    const h = await harness();
    try {
      const res = await h.send("GET", "/api/payments/providers", {});
      expect(res.statusCode).toBe(200);
      const { providers } = res.json() as { providers: { id: string; checked: boolean; plans: { name: string }[] }[] };
      expect(providers.map((p) => p.id)).toContain("deepseek");
      expect(providers.find((p) => p.id === "brave")!.checked).toBe(false);
      expect(providers.find((p) => p.id === "openai")!.checked).toBe(true);
      expect(res.body).not.toMatch(/https:\/\/api\.|"url"|"auth"/);
    } finally {
      await h.close();
    }
  });

  it("adds, changes and removes a subscription with the browser's content type; totals count the month", async () => {
    const h = await harness();
    try {
      const a = await h.send("POST", "/api/payments/subscriptions", json, JSON.stringify({ provider: "openai", plan: "ChatGPT Plus", priceUsd: "20", interval: "month", renewDay: "14" }));
      expect(a.statusCode).toBe(201);
      const b = await h.send("POST", "/api/payments/subscriptions", { "content-type": "application/x-www-form-urlencoded" }, new URLSearchParams({ provider: "anthropic", plan: "Claude Max 20x", priceUsd: "1200", interval: "year" }).toString());
      expect(b.statusCode).toBe(201);
      const c = await h.send("POST", "/api/payments/subscriptions", json, JSON.stringify({ provider: "nous", plan: "Nous", interval: "month" }));
      expect(c.statusCode).toBe(201);
      const subs = (await h.send("GET", "/api/payments/subscriptions", {})).json().subscriptions as { id: string; plan: string; perMonthUsd: number | null; surfaces: string[]; allowance: { note: string } }[];
      expect(subs.map((s) => [s.plan, s.perMonthUsd])).toEqual([["ChatGPT Plus", 20], ["Claude Max 20x", 100], ["Nous", null]]);
      expect(subs[0]!.surfaces).toEqual(["chatgpt.com", "codex"]);
      expect(subs[0]!.allowance.note).toContain("codex: ok");
      expect((await h.send("GET", "/api/payments/totals", {})).json()).toEqual({ monthlyUsd: 120, priced: 2, unpriced: 1, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null });
      const patched = await h.send("PATCH", `/api/payments/subscriptions/${c.json().subscription.id}`, json, JSON.stringify({ priceUsd: "20" }));
      expect(patched.json().subscription.priceUsd).toBe(20);
      const gone = await h.send("DELETE", `/api/payments/subscriptions/${a.json().subscription.id}`, {});
      expect(gone.json().removed).toBe(true);
      const bad = await h.send("POST", "/api/payments/subscriptions", json, JSON.stringify({ provider: "nope", plan: "x" }));
      expect([bad.statusCode, bad.json().error]).toEqual([400, "bad_provider"]);
    } finally {
      await h.close();
    }
  });

  it("gives the owner in person the changes: a relayed request changes nothing", async () => {
    const h = await harness();
    try {
      const relayed = { ...json, "x-forwarded-for": "100.84.65.35" };
      const res = await h.send("POST", "/api/payments/subscriptions", relayed, JSON.stringify({ provider: "openai", plan: "x", interval: "month" }));
      expect(res.statusCode).toBe(403);
      expect((await h.send("POST", "/api/payments/probe", relayed, JSON.stringify({ provider: "openai", key: KEY }))).statusCode).toBe(403);
      expect(h.calls).toEqual([]);
      expect(h.store.paygSubscriptions()).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  it("probes a key without keeping it: the word and a balance, no row, no item, and the key in no answer, event or log", async () => {
    const h = await harness();
    try {
      const res = await h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "openrouter", key: KEY }));
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ word: "ok", balanceUsd: 12.5 });
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.url).toBe("https://openrouter.ai/api/v1/key");
      expect(h.calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
      expect(h.store.paygAccounts()).toHaveLength(0);
      expect(h.keys.calls).toEqual([]);
      const none = await h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "brave", key: KEY }));
      expect(none.json()).toEqual({ word: "unchecked" });
      const other = await h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "other:Acme", key: KEY }));
      expect(other.json()).toEqual({ word: "unchecked" });
      expect(h.calls).toHaveLength(1);
      const wrong = await h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "nope", key: KEY }));
      expect(wrong.statusCode).toBe(400);
      const badKey = await h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "openai", key: "has a space in it" }));
      expect(badKey.json().error).toBe("bad_key");
      const everything = [res.body, none.body, other.body, wrong.body, badKey.body, ...h.lines, JSON.stringify(h.store.recentEvents(500))].join("\n");
      expect(everything).not.toContain("MADEUP");
    } finally {
      await h.close();
    }
  });

  it("answers a failure as its word, and the eleventh probe in a minute as paced", async () => {
    const h = await harness(async () => ({ status: 401, json: async () => ({ error: KEY }) }));
    try {
      const word = async () => h.send("POST", "/api/payments/probe", json, JSON.stringify({ provider: "openai", key: KEY }));
      const first = await word();
      expect(first.json()).toEqual({ word: "unauthorized" });
      for (let i = 1; i < 10; i++) expect((await word()).statusCode).toBe(200);
      const paced = await word();
      expect([paced.statusCode, paced.json().error]).toEqual([429, "paced"]);
      expect(paced.body + h.lines.join("")).not.toContain("MADEUP");
    } finally {
      await h.close();
    }
  });

  it("reports the balances providers state, beside the monthly fees", async () => {
    const h = await harness();
    try {
      await h.send("POST", "/api/payments/accounts", json, JSON.stringify({ provider: "openrouter", label: "OR", key: KEY }));
      await new Promise((r) => setTimeout(r, 30));
      const totals = (await h.send("GET", "/api/payments/totals", {})).json();
      expect(totals).toMatchObject({ balanceUsd: 12.5, balanceAccounts: 1 });
    } finally {
      await h.close();
    }
  });
});
