/**
 * Payments card P2e (plan 11:12 of 8 December 2026): a check must prove it refuses a made-up key. From the owner's first real
 * reading: Nous's models list answered ok to any key, so an ok proved nothing and an OpenCode key was put under Nous.
 * Fixtures and fakes only: no provider is called, and every key is made up.
 */
import { describe, expect, it } from "vitest";
import { checkKey, madeUpKey, type CheckFetch } from "../src/payments/check.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { INTERPRET_SCHEMA, interpretPrompt, sanitize } from "../src/payments/interpret.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { checkSpecOf, PROVIDERS, shapeFits } from "../src/payments/providers.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { readFileSync } from "node:fs";

const KEY = "MADEUP-p2e_key_example789.xyz";

type Seen = { url: string; method: string; body: string | undefined; headers: Record<string, string> };

describe("a provider's own words for a bad key", () => {
  const answer = (status: number, body: unknown = {}): { fetch: CheckFetch; seen: Seen[] } => {
    const seen: Seen[] = [];
    return { seen, fetch: async (url, init) => (seen.push({ url, method: init.method, body: init.body, headers: init.headers }), { status, json: async () => body }) };
  };

  it("reads Google's 400 API_KEY_INVALID as unauthorized, and any other 400 as the provider's trouble", async () => {
    const bad = { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] } };
    expect(await checkKey("google", KEY, answer(400, bad).fetch)).toEqual({ ok: false, code: "unauthorized", creditLeftUsd: null });
    expect(await checkKey("google", KEY, answer(400, { error: { reason: "API_KEY_EXPIRED" } }).fetch)).toMatchObject({ code: "unauthorized" });
    expect(await checkKey("google", KEY, answer(400, { error: { message: "something else" } }).fetch)).toMatchObject({ ok: false, code: "unavailable" });
    expect(await checkKey("google", KEY, answer(403).fetch)).toMatchObject({ code: "unauthorized" });
    expect(await checkKey("google", KEY, answer(200).fetch)).toMatchObject({ ok: true });
  });

  it("checks Nous with the one authenticated call its OpenAPI lists: a POST of nothing to chat/completions, a 400 or 422 meaning the key was taken", async () => {
    const spec = checkSpecOf("nous")!;
    expect(spec).toMatchObject({ url: "https://inference-api.nousresearch.com/v1/chat/completions", method: "POST", body: "{}", accepted: [400, 422] });
    const taken = answer(422);
    expect(await checkKey("nous", KEY, taken.fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(taken.seen[0]).toMatchObject({ method: "POST", body: "{}", url: spec.url });
    expect(taken.seen[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    expect(await checkKey("nous", KEY, answer(400).fetch)).toMatchObject({ ok: true });
    expect(await checkKey("nous", KEY, answer(401).fetch)).toMatchObject({ code: "unauthorized" });
    expect(await checkKey("nous", KEY, answer(402).fetch)).toMatchObject({ code: "no_credit" });
    expect(await checkKey("nous", KEY, answer(429).fetch)).toMatchObject({ code: "unavailable" });
    // The key is in a header and nowhere else.
    expect(JSON.stringify([taken.seen[0]!.url, taken.seen[0]!.body])).not.toContain(KEY);
    // A GET check stays a GET with no body.
    const get = answer(200);
    await checkKey("openai", KEY, get.fetch);
    expect(get.seen[0]).toMatchObject({ method: "GET", body: undefined });
  });

  it("makes a made-up key in each provider's public shape, different each time, that fits no real key's check but its own shape", () => {
    for (const p of PROVIDERS.filter((x) => x.check)) {
      const a = madeUpKey(p.id);
      expect(shapeFits(p, a)).toBe(true);
      expect(madeUpKey(p.id)).not.toBe(a);
      expect(a).not.toContain("MADEUP");
    }
    expect(madeUpKey("anthropic")).toMatch(/^sk-ant-[A-Za-z0-9_-]{48}$/);
    expect(madeUpKey("google")).toMatch(/^AIza[A-Za-z0-9_-]{35}$/);
  });
});

describe("the proof that a check refuses a made-up key", () => {
  /** A provider whose check says ok to anything (`lax`), or only to the one real key (everything else). */
  function setup(opts: { lax?: string[]; down?: string[] } = {}) {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const events: { level?: string; type: string; msg: string }[] = [];
    const calls: { url: string; real: boolean }[] = [];
    let now = Date.parse("2026-12-08T15:00:00Z");
    let n = 0;
    let service: Payments;
    const fetch: CheckFetch = async (url, init) => {
      const real = Object.values(init.headers).some((v) => v.includes("MADEUP"));
      calls.push({ url, real });
      if ((opts.down ?? []).some((host) => url.includes(host))) return { status: 503, json: async () => ({}) };
      if (real || (opts.lax ?? []).some((host) => url.includes(host))) return { status: url.includes("nousresearch") ? 422 : 200, json: async () => ({}) };
      return { status: 401, json: async () => ({}) };
    };
    const accounts = new PaygAccounts({ store, keys, record: (e) => events.push(e), newId: (p) => `${p}-${++n}`, onKey: () => {} });
    service = new Payments({
      accounts,
      keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store, now: () => new Date(now) }),
      config: () => null,
      readings: () => ({}),
      fetch,
      record: (e) => events.push(e),
      now: () => now,
    });
    return { store, keys, events, accounts, service, calls, advance: (ms: number) => (now += ms) };
  }

  it("says unproven, never ok, for a check that took a made-up key, and does not call it with the real one", async () => {
    const t = setup({ lax: ["nousresearch"] });
    expect(await t.service.probe("nous", KEY)).toEqual({ word: "unproven" });
    expect(t.calls.filter((c) => c.real)).toEqual([]);
    expect(t.service.unproven()).toEqual([{ provider: "nous", why: "accepted a made-up key" }]);
    expect(t.events).toContainEqual({ level: "warn", type: "payments.proof", msg: "provider nous: unproven (accepted a made-up key)" });
    // A provider whose check refuses the made-up key reads as before.
    expect(await t.service.probe("openai", KEY)).toEqual({ word: "ok" });
    expect(t.service.unproven().map((u) => u.provider)).toEqual(["nous"]);
  });

  it("proves each provider once a day, not once a probe, and again after the day", async () => {
    const t = setup();
    await t.service.probe("openai", KEY);
    await t.service.probe("openai", KEY);
    expect(t.calls.filter((c) => !c.real)).toHaveLength(1);
    t.advance(24 * 3_600_000 + 1);
    await t.service.probe("openai", KEY);
    expect(t.calls.filter((c) => !c.real)).toHaveLength(2);
  });

  it("holds an account of an unproven check at unproven: not ok, not usable, whatever the key", async () => {
    const t = setup({ lax: ["nousresearch"] });
    const account = await t.accounts.create({ provider: "nous", label: "Nous", key: KEY });
    await t.service.check(account.id);
    expect((await t.service.accounts()).find((a) => a.id === account.id)).toMatchObject({ usable: false, verifiedOk: false, verifiedCode: "unproven" });
    expect(t.events.some((e) => e.type === "payments.check" && e.msg.includes("unproven"))).toBe(true);
    expect(JSON.stringify(t.events)).not.toContain("MADEUP");
  });

  it("carries a changed proof to the accounts at once: an ok kept from before is checked again and becomes unproven", async () => {
    const lax = setup({ lax: ["nousresearch"] });
    const kept = await lax.accounts.create({ provider: "nous", label: "Nous", key: KEY });
    // Recorded ok by an older daemon, before there was any proof.
    lax.accounts.recordCheck(kept.id, { ok: true, code: null, creditLeftUsd: null }, new Date());
    expect((await lax.service.accounts())[0]).toMatchObject({ usable: true });
    await lax.service.proveAll();
    await new Promise((r) => setTimeout(r, 20));
    expect((await lax.service.accounts())[0]).toMatchObject({ usable: false, verifiedOk: false, verifiedCode: "unproven" });
  });

  it("says in one event how many checks held, and which did not, by id and count only", async () => {
    const t = setup({ lax: ["nousresearch"] });
    await t.service.proveAll();
    const withCheck = PROVIDERS.filter((p) => p.check).length;
    const summary = t.events.filter((e) => e.type === "payments.proof").at(-1)!;
    expect(summary).toEqual({ level: "warn", type: "payments.proof", msg: `${withCheck - 1} of ${withCheck} checks proved to refuse a made-up key; unproven: nous` });
    const clean = setup();
    await clean.service.proveAll();
    expect(clean.events.filter((e) => e.type === "payments.proof").at(-1)).toEqual({ level: "info", type: "payments.proof", msg: `${withCheck} of ${withCheck} checks proved to refuse a made-up key` });
  });

  it("treats a proof it could not make as unproven, and tries again in five minutes", async () => {
    const t = setup({ down: ["api.openai.com"] });
    expect(await t.service.probe("openai", KEY)).toEqual({ word: "unproven" });
    expect(t.service.unproven()).toEqual([{ provider: "openai", why: "unavailable" }]);
    const before = t.calls.filter((c) => !c.real).length;
    await t.service.probe("openai", KEY);
    expect(t.calls.filter((c) => !c.real).length).toBe(before);
    t.advance(5 * 60_000 + 1);
    await t.service.probe("openai", KEY);
    expect(t.calls.filter((c) => !c.real).length).toBe(before + 1);
  });

  it("leaves a provider with no check alone: nothing to prove, nothing called", async () => {
    const t = setup();
    expect(await t.service.proven("brave")).toBe(true);
    expect(await t.service.probe("brave", KEY)).toEqual({ word: "unchecked" });
    expect(t.calls).toEqual([]);
  });
});

describe("no data entry (the owner's ruling of 8 December 2026)", () => {
  it("asks the reading for no renewal day, no date and no number, and its schema has no field for one", () => {
    const prompt = interpretPrompt("Claude Max $100", []);
    expect(prompt).toMatch(/Never write or ask about a renewal date or day/);
    expect(prompt).toMatch(/never ask for a price, a date, a number, an amount/);
    expect(JSON.stringify(INTERPRET_SCHEMA)).not.toMatch(/renew/i);
  });

  it("drops a renewal day the model sends anyway", () => {
    const out = sanitize({ subscriptions: [{ provider: "anthropic", plan: "Claude Max", priceUsd: 100, interval: "month", renewDay: 14, confidence: "high", sources: [] }], keys: [], newProviders: [] }, []);
    expect(out.subscriptions[0]).not.toHaveProperty("renewDay");
  });

  it("has no renewal field on the page: not in the add form, the review or a plan's row, and no 'from the daemon's config' copy", () => {
    const html = readFileSync("src/ui/payments.html", "utf8");
    const js = readFileSync("src/ui/payments.js", "utf8");
    expect(html).not.toMatch(/renew/i);
    expect(html).not.toContain("daemon's config");
    expect(js).not.toMatch(/renewDay|sub-day|renews on day/);
  });
});

describe("the page waits out a probe's pacing and never moves a key on an unproven check", () => {
  const js = readFileSync("src/ui/payments.js", "utf8");
  it("loops until the review is gone, with no count of tries", () => {
    const probe = /async function probe\([\s\S]*?\n}\n/.exec(js)![0];
    expect(probe).toContain("for (;;)");
    expect(probe).not.toMatch(/attempt\s*</);
    expect(probe).toContain("the review was closed");
  });

  it("chooses a provider by a passed check only: unproven and unchecked are never a fallback's choice", () => {
    expect(js).toContain('const PASSED = new Set(["ok", "no_credit"])');
    // Only the fits' loop moves a key, and only on PASSED.
    expect(/for \(const provider of fits\)[\s\S]*?if \(PASSED\.has\(result\.word\)\)/.test(js)).toBe(true);
    expect(js).toContain('last.word === "unproven"');
  });
});
