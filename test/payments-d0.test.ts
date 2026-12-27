/**
 * Dashboard card D0 (plan 12:13 of 8 December 2026): the grey line for a provider whose keys cannot be tested, and OpenCode's
 * Go key beside Zen's. Fixtures and fakes only: no provider is called.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkKey, type CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { checkSpecsOf, PROVIDERS } from "../src/payments/providers.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";

const ZEN = "https://opencode.ai/zen/v1/models";
const GO = "https://opencode.ai/inference/go/v1/usage";

/** Zen takes only `zen`, Go only `go`; anything else is refused by both. */
function opencode(accepts: { zen?: string; go?: string; goTakesAnything?: boolean }): { fetch: CheckFetch; calls: string[] } {
  const calls: string[] = [];
  const fetch: CheckFetch = async (url, init) => {
    calls.push(url);
    const given = (init.headers["authorization"] ?? "").replace(/^Bearer /, "");
    const ok = (url === ZEN && given === accepts.zen) || (url === GO && (accepts.goTakesAnything || given === accepts.go));
    return { status: ok ? 200 : 401, json: async () => ({ usage: { monthly: { status: "ok", percent: 50, resetsAt: "2026-12-31T00:00:00.000Z" } } }) };
  };
  return { fetch, calls };
}

describe("OpenCode's Go key beside Zen's", () => {
  it("lists the Zen check and then the Go usage call, both a bearer GET with the key in a header", () => {
    const specs = checkSpecsOf("opencode");
    expect(specs.map((s) => s.url)).toEqual([ZEN, GO]);
    expect(specs.every((s) => s.auth === "bearer" && (s.method ?? "GET") === "GET")).toBe(true);
    expect(checkSpecsOf("brave")).toEqual([]);
    expect(checkSpecsOf("openai")).toHaveLength(1);
  });

  it("takes a Zen key at Zen, and a Go key at Go after Zen refuses it", async () => {
    const t = opencode({ zen: "MADEUP-zen-key-0000000001", go: "MADEUP-go-key-00000000001" });
    expect(await checkKey("opencode", "MADEUP-zen-key-0000000001", t.fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(t.calls).toEqual([ZEN]);
    t.calls.length = 0;
    expect(await checkKey("opencode", "MADEUP-go-key-00000000001", t.fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(t.calls).toEqual([ZEN, GO]);
  });

  it("refuses a key only when both refuse it, and does not go on after a failure that is not a refusal", async () => {
    const t = opencode({ zen: "x", go: "y" });
    expect(await checkKey("opencode", "MADEUP-neither-key-000001", t.fetch)).toMatchObject({ ok: false, code: "unauthorized" });
    expect(t.calls).toEqual([ZEN, GO]);
    const down: string[] = [];
    const out = await checkKey("opencode", "MADEUP-k-0000000000000001", async (url) => (down.push(url), { status: 503, json: async () => ({}) }));
    expect(out).toMatchObject({ code: "unavailable" });
    expect(down).toEqual([ZEN]);
  });

  describe("the proof holds the whole list", () => {
    function setup(fetch: CheckFetch) {
      const store = new Store(":memory:");
      const keys = new MemoryKeyStore();
      const events: { type: string; msg: string }[] = [];
      const accounts = new PaygAccounts({ store, keys, record: (e) => events.push(e), onKey: () => {} });
      const service = new Payments({
        accounts,
        keys,
        secrets: { resolve: async () => { throw new Error("no"); }, presence: async (n) => Object.fromEntries(n.map((x) => [x, false])) },
        subscriptions: new PaygSubscriptions({ store }),
        config: () => null,
        readings: () => ({}),
        fetch,
        record: (e) => events.push(e),
      });
      return { service, events };
    }

    it("proves OpenCode when both refuse a made-up key, and then takes his Go key", async () => {
      const t = opencode({ go: "MADEUP-go-key-00000000001" });
      const s = setup(t.fetch);
      expect(await s.service.probe("opencode", "MADEUP-go-key-00000000001")).toEqual({ word: "ok" });
      expect(s.service.unproven()).toEqual([]);
      // The proof asked both: one made-up key refused at Zen and at Go, then the real key tried at Zen, then Go.
      expect(t.calls).toEqual([ZEN, GO, ZEN, GO]);
    });

    it("leaves OpenCode unproven when Go takes any key", async () => {
      const t = opencode({ goTakesAnything: true });
      const s = setup(t.fetch);
      expect(await s.service.probe("opencode", "MADEUP-go-key-00000000001")).toEqual({ word: "unproven" });
      expect(s.service.unproven()).toEqual([{ provider: "opencode", why: "accepted a made-up key" }]);
    });
  });

  it("is still one catalog provider with one key shape and the two Go plans", () => {
    const p = PROVIDERS.find((x) => x.id === "opencode")!;
    expect(p.plans.map((x) => x.id)).toEqual(["opencode-go", "opencode-go-plus"]);
  });
});

describe("the grey line", () => {
  const js = readFileSync("src/ui/payments.js", "utf8");
  it("reads 'not tested: <provider> has no free way to test a key', for a key under review and for an account", () => {
    expect(js).toContain("not tested: ${found ? found.name : String(providerId).replace(/^other:/, \"\")} has no free way to test a key");
    expect(js).toContain('found.result.word === "unchecked" ? notTested(found.provider)');
    expect(js).toContain("if (account.verifiedAt === null && (!found || !found.checked)) return notTested(account.catalogId || account.provider)");
    expect(js).not.toContain("no read-only call to check with");
  });
});
