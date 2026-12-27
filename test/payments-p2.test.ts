/**
 * Payments card P2 (plan 3b3a8e2, 7963bcd): the config block, the provider checks, the accounts' `usable`, the daemon's
 * own `.env` keys listed beside the owner's, the allowance per plan, and the profile's content. No provider is called
 * and no real key is read: `fetch` is a script, the `.env` is a map of made-up strings, the Keychain a `MemoryKeyStore`.
 */
import { describe, expect, it } from "vitest";
import { paymentsSchema } from "../src/config/schema.ts";
import { checkHeaders, checkKey, type CheckFetch } from "../src/payments/check.ts";
import { checkSpecOf } from "../src/payments/providers.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { fingerprintOf, MemoryKeyStore } from "../src/payments/key-store.ts";
import { allowanceOf, CHECK_EVERY_MS, Payments, type PaymentsDeps } from "../src/payments/service.ts";
import { Store } from "../src/store/index.ts";

const KEY = "MADEUP-p2key_0123456789.abcdef";
const ENV_GEMINI = "MADEUP-gemini_env_xxxxe-0001";
const ENV_NOUS = "MADEUP-xxxx_env_value-0002";

describe("the payments config block", () => {
  it("takes subscriptions and a publish switch that is off unless set", () => {
    const parsed = paymentsSchema.parse({ subscriptions: [{ id: "chatgpt-plus", provider: "openai", plan: "ChatGPT Plus", surfaces: ["chatgpt.com", "codex"], renews: "2026-12-14" }] });
    expect(parsed.publish).toBe(false);
    expect(parsed.subscriptions[0]).toMatchObject({ id: "chatgpt-plus", surfaces: ["chatgpt.com", "codex"], renews: "2026-12-14" });
    expect(paymentsSchema.parse({})).toEqual({ subscriptions: [], publish: false, pages: false, program_limits: false, seal: false, spend: false });
  });
  it("refuses a repeated id, a bad date, an unknown key", () => {
    const sub = { id: "a", provider: "openai", plan: "P", surfaces: [] };
    expect(paymentsSchema.safeParse({ subscriptions: [sub, sub] }).success).toBe(false);
    expect(paymentsSchema.safeParse({ subscriptions: [{ ...sub, renews: "14 Dec" }] }).success).toBe(false);
    expect(paymentsSchema.safeParse({ subscriptions: [], publsh: true }).success).toBe(false);
  });
});

describe("the provider checks", () => {
  const script = (status: number, body: unknown = {}) => {
    const calls: { url: string; headers: Record<string, string>; redirect: string }[] = [];
    const fetcher: CheckFetch = async (url, init) => {
      calls.push({ url, headers: init.headers, redirect: init.redirect });
      return { status, json: async () => body };
    };
    return { calls, fetcher };
  };

  it("asks each provider its own read-only route, with the key in a header and never in the URL", async () => {
    for (const provider of ["openrouter", "openai", "anthropic", "nous", "google"] as const) {
      const { calls, fetcher } = script(200, { data: {} });
      expect(await checkKey(provider, KEY, fetcher)).toMatchObject({ ok: true, code: null });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(checkSpecOf(provider)!.url);
      expect(calls[0]!.url).not.toContain(KEY);
      expect(Object.values(calls[0]!.headers).some((v) => v.includes(KEY))).toBe(true);
      expect(calls[0]!.redirect).toBe("manual");
    }
    expect(checkHeaders(checkSpecOf("anthropic")!, KEY)).toMatchObject({ "x-api-key": KEY, "anthropic-version": "2023-06-01" });
    expect(checkHeaders(checkSpecOf("google")!, KEY)).toHaveProperty("x-goog-api-key", KEY);
  });

  it("makes no call for a provider with no check", async () => {
    const { calls, fetcher } = script(200);
    for (const provider of ["other", "other:Acme", "fal", "brave", "exa"]) expect(await checkKey(provider, KEY, fetcher)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("names a failure in one short word and nothing of the provider's answer", async () => {
    const word = async (status: number) => (await checkKey("openai", KEY, script(status, { error: { message: `bad key ${KEY}` } }).fetcher))!.code;
    expect(await word(401)).toBe("unauthorized");
    expect(await word(403)).toBe("unauthorized");
    expect(await word(402)).toBe("no_credit");
    expect(await word(429)).toBe("unavailable");
    expect(await word(500)).toBe("unavailable");
    const thrown = await checkKey("openai", KEY, async () => { throw new Error(`connect failed ${KEY}`); });
    expect(thrown).toEqual({ ok: false, code: "network", creditLeftUsd: null });
    expect(JSON.stringify(thrown)).not.toContain("MADEUP");
  });

  it("reads openrouter's credit, and treats none left as no_credit", async () => {
    expect(await checkKey("openrouter", KEY, script(200, { data: { limit_remaining: 4.25 } }).fetcher)).toEqual({ ok: true, code: null, creditLeftUsd: 4.25 });
    expect(await checkKey("openrouter", KEY, script(200, { data: { limit_remaining: null } }).fetcher)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(await checkKey("openrouter", KEY, script(200, { data: { limit_remaining: 0 } }).fetcher)).toEqual({ ok: false, code: "no_credit", creditLeftUsd: 0 });
  });
});

describe("the allowance of a plan", () => {
  it("is out if any of its surfaces is out, until the latest, with the readings' words", () => {
    const readings = { codex: { out: true, until: "2026-12-08T20:00:00.000Z" }, "claude-code": { out: true, until: "2026-12-08T22:00:00.000Z" }, opencode: { out: false } };
    expect(allowanceOf(["codex", "claude-code", "opencode", "chatgpt.com"], readings)).toEqual({
      out: true,
      until: "2026-12-08T22:00:00.000Z",
      note: "codex: out until 2026-12-08T20:00:00.000Z; claude-code: out until 2026-12-08T22:00:00.000Z; opencode: ok; no reading kept for chatgpt.com",
    });
    expect(allowanceOf(["opencode"], readings)).toEqual({ out: false, note: "opencode: ok" });
    expect(allowanceOf(["chatgpt.com"], readings)).toEqual({ out: false, note: "no reading kept for chatgpt.com" });
    expect(allowanceOf([], readings)).toEqual({ out: false, note: "no surfaces listed for this plan" });
  });
});

describe("the page's accounts and the profile's content", () => {
  function setup(over: Partial<PaymentsDeps> & { env?: Record<string, string>; pass?: boolean } = {}) {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const events: { type: string; msg: string }[] = [];
    let n = 0;
    let now = Date.parse("2026-12-08T15:00:00Z");
    const calls: string[] = [];
    const env = over.env ?? { GEMINI_API_KEY: ENV_GEMINI, NOUS_API_KEY: ENV_NOUS };
    let service: Payments;
    const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
    subscriptions.importConfig([{ id: "claude-max", provider: "anthropic", plan: "Claude Max", surfaces: ["claude-code", "claude.ai"], renews: "2026-12-20" }]);
    const accounts = new PaygAccounts({ store, keys, sharedByDefault: () => true, record: (e) => events.push(e), newId: (p) => `${p}-${++n}`, onKey: (id) => void service.check(id) });
    service = new Payments({
      accounts,
      keys,
      secrets: {
        resolve: async (ref) => {
          const v = env[ref.replace(/^env:/, "")];
          if (v === undefined) throw new Error("not there");
          return v;
        },
        presence: async (names) => Object.fromEntries(names.map((name) => [name, env[name] !== undefined])),
      },
      subscriptions,
      config: () => ({ publish: false, pages: false, program_limits: false, seal: false, spend: false, subscriptions: [{ id: "claude-max", provider: "anthropic", plan: "Claude Max", surfaces: ["claude-code", "claude.ai"], renews: "2026-12-20" }] }),
      readings: () => ({ "claude-code": { out: false } }),
      fetch: refusingStrangers(async (url) => {
        calls.push(url);
        return over.pass === false ? { status: 401, json: async () => ({}) } : { status: 200, json: async () => ({ data: { limit_remaining: 3 } }) };
      }),
      record: (e) => events.push(e),
      now: () => now,
      ...over,
    });
    return { store, keys, events, accounts, service, calls, advance: (ms: number) => (now += ms) };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("checks a key on entry, records the answer, and calls the account usable only after an ok check under its cap", async () => {
    const t = setup();
    const created = await t.accounts.create({ provider: "openrouter", label: "OR", key: KEY, capPerDayUsd: "5" });
    expect((await t.service.accounts()).find((a) => a.id === created.id)).toMatchObject({ usable: false, verifiedAt: null });
    await settle();
    expect(t.calls).toEqual(["https://openrouter.ai/api/v1/key"]);
    const one = (await t.service.accounts()).find((a) => a.id === created.id)!;
    expect(one).toMatchObject({ source: "keychain", usable: true, verifiedOk: true, verifiedCode: null, creditLeftUsd: 3, spentTodayUsd: 0 });
    expect(JSON.stringify(t.events)).not.toContain("MADEUP");
    // Over its cap, the account is not usable (a cap of 0 is spent before any call).
    t.accounts.update(created.id, { capPerDayUsd: 0 });
    expect((await t.service.accounts()).find((a) => a.id === created.id)!.usable).toBe(false);
  });

  it("records a failed check as a word, and the account is not usable", async () => {
    const t = setup({ pass: false });
    const created = await t.accounts.create({ provider: "openai", label: "OA", key: KEY });
    await settle();
    expect((await t.service.accounts()).find((a) => a.id === created.id)).toMatchObject({ usable: false, verifiedOk: false, verifiedCode: "unauthorized" });
  });

  it("makes no call for an `other` account, which stays unchecked and not usable", async () => {
    const t = setup();
    const created = await t.accounts.create({ provider: "other", label: "misc", key: KEY });
    await settle();
    expect(t.calls).toEqual([]);
    expect((await t.service.accounts()).find((a) => a.id === created.id)).toMatchObject({ verifiedAt: null, usable: false });
  });

  it("names a Keychain that will not give the key up, without calling the provider", async () => {
    const t = setup();
    const created = await t.accounts.create({ provider: "openai", label: "OA", key: KEY });
    await settle();
    t.calls.length = 0;
    t.keys.failWith = Object.assign(new Error("locked"), { code: "locked" }) as never;
    await t.service.check(created.id);
    expect(t.calls).toEqual([]);
    expect((await t.service.accounts()).find((a) => a.id === created.id)).toMatchObject({ verifiedOk: false, verifiedCode: "keychain" });
  });

  it("sweeps an account at most once an hour", async () => {
    const t = setup({ env: {} });
    await t.accounts.create({ provider: "openai", label: "OA", key: KEY });
    await settle();
    expect(t.calls).toHaveLength(1);
    await t.service.sweep();
    expect(t.calls).toHaveLength(1);
    t.advance(CHECK_EVERY_MS - 1000);
    await t.service.sweep();
    expect(t.calls).toHaveLength(1);
  });

  it("lists the daemon's own .env keys with a fingerprint, never shared, and says when the same key is entered", async () => {
    const t = setup({ env: { GEMINI_API_KEY: ENV_GEMINI, MAPS_API_KEY: "MADEUP-xxxx_env_value-0003" } });
    const before = await t.service.accounts();
    const gemini = before.find((a) => a.id === "env-gemini")!;
    expect(gemini).toMatchObject({ source: "env", provider: "google", shared: false, fingerprint: fingerprintOf(ENV_GEMINI), envName: "GEMINI_API_KEY", enteredAs: null });
    expect(before.find((a) => a.id === "env-maps")).toMatchObject({ source: "env", provider: "other:google-maps-places", kind: "search", shared: false });
    expect(gemini.kind).toBe("inference");
    expect(before.find((a) => a.id === "env-nous")).toBeUndefined();
    const entered = await t.accounts.create({ provider: "google", label: "Gemini entered", key: ENV_GEMINI });
    // A minute on, the .env fingerprints are read again.
    t.advance(61_000);
    expect((await t.service.accounts()).find((a) => a.id === "env-gemini")!.enteredAs).toBe(entered.id);
    expect(JSON.stringify(await t.service.accounts())).not.toContain("MADEUP");
  });

  it("checks the .env keys through the same route, holding the answer in memory only", async () => {
    const t = setup({ env: { GEMINI_API_KEY: ENV_GEMINI } });
    await t.service.sweep();
    expect(t.calls).toEqual(["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"]);
    expect((await t.service.accounts()).find((a) => a.id === "env-gemini")).toMatchObject({ verifiedOk: true, usable: true });
    expect(t.store.paygAccounts()).toHaveLength(0);
  });

  it("builds the profile of §2 and §8: subscriptions with allowance, accounts with a fingerprint and no key", async () => {
    const t = setup();
    const created = await t.accounts.create({ provider: "openrouter", label: "OR", key: KEY, capPerDayUsd: "5" });
    await settle();
    const profile = await t.service.profile();
    // The plan was imported from config with its renewal day (20); the next renewal after 8 December is 20 December.
    expect(profile.subscriptions).toEqual([{ id: "claude-max", provider: "anthropic", plan: "Claude Max", priceUsd: null, interval: "month", surfaces: ["claude-code", "claude.ai"], allowance: { out: false, note: "claude-code: ok; no reading kept for claude.ai" }, renews: "2026-12-20" }]);
    const mine = (profile.payg as { id: string }[]).find((a) => a.id === created.id);
    expect(mine).toEqual({ id: created.id, provider: "openrouter", kind: "inference", label: "OR", fingerprint: fingerprintOf(KEY), shared: true, usable: true, cap: { perDayUsd: 5, spentTodayUsd: 0, perMonthUsd: null, spentMonthUsd: null }, verifiedAt: "2026-12-08T15:00:00.000Z" });
    expect((profile.payg as { id: string; shared: boolean }[]).find((a) => a.id === "env-gemini")).toMatchObject({ shared: false });
    expect(JSON.stringify(profile)).not.toContain("MADEUP");
    expect(JSON.stringify(profile)).not.toMatch(/"(key|hint|envName)"/);
  });
});
