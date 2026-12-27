/**
 * Card HG1 (26 December 2026): HeyGen on the Payments page. The call is `GET /v3/users/me` with `x-api-key` (developers.heygen.com/docs/reference/get-current-user.md,
 * read on anon through the daemon on 25 December 2026); its answer holds the billing fields and also the user's name and e-mail, of which nothing may reach the store, an
 * event, a log or a sentence. Credits are never dollars. An account kept as `other:heygen` is a HeyGen account without anything stored being changed. Fixtures and fakes only:
 * HeyGen is never called, every key and every name below is made up.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tileNote } from "../src/payments/overview.ts";
import { KeyCopies } from "../src/payments/key-copies.ts";
import { keyCards } from "../src/ui/payments-view.js";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { checkKey, madeUpKey, type CheckFetch } from "../src/payments/check.ts";
import { fingerprintOf, MemoryKeyStore } from "../src/payments/key-store.ts";
import { catalogIdOf, checkSpecOf, isProviderId, keyTilePageOf, keysUrlOf, providerById, providerName, PROVIDERS, providersFitting, publishedKind, readSpecOf } from "../src/payments/providers.ts";
import { PaygReadings, parseReading, readKey } from "../src/payments/readings.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";

const KEY = "MADEUP-hg1_key_example789.xyz";
const URL = "https://api.heygen.com/v3/users/me";
/** What the answer says besides billing: all of it made up, none of it may be kept. */
const WHO = { username: "user_madeup_x1", email: "made.up.person@example.test", first_name: "Madeupfirst", last_name: "Madeuplast" };
const WALLET_USD = { data: { ...WHO, billing_type: "wallet", wallet: { currency: "usd", remaining_balance: 125.5, auto_reload: { enabled: true, threshold_usd: 10, amount_usd: 50, refill_to_usd: null } }, subscription: null, usage_based: null } };
const WALLET_CREDITS = { data: { ...WHO, billing_type: "wallet", wallet: { currency: "credits", remaining_balance: 8200, auto_reload: null }, subscription: null, usage_based: null } };
const SUBSCRIPTION = { data: { ...WHO, billing_type: "subscription", wallet: null, subscription: { plan: "creator", credits: { premium_credits: { remaining: 500, resets_at: "2027-01-01T00:00:00Z" }, add_on_credits: { remaining: 120, resets_at: null } } }, usage_based: null } };
const USAGE_BASED = { data: { ...WHO, billing_type: "usage_based", wallet: null, subscription: null, usage_based: { spending_current_usd: 42.5, spending_cap_usd: 100, included_credits: 4444, remaining_credits: 4426.9 } } };

type Seen = { url: string; method: string; headers: Record<string, string> };
const answer = (status: number, body: unknown): { fetch: CheckFetch; seen: Seen[] } => {
  const seen: Seen[] = [];
  return { seen, fetch: async (url, init) => (seen.push({ url, method: init.method, headers: init.headers }), { status, json: async () => body }) };
};

describe("the catalog entry", () => {
  it("is HeyGen, media, with one GET by x-api-key whose answer carries the check and the reading", () => {
    const p = providerById("heygen")!;
    expect(p).toMatchObject({ id: "heygen", name: "HeyGen", kind: "media" });
    expect(p.aliases).toContain("heygen");
    expect(p.check).toEqual({ url: URL, auth: "x-api-key", balance: "heygen" });
    expect(readSpecOf("heygen")).toEqual({ url: URL, auth: "x-api-key", parse: "heygen" });
    expect(new Set(PROVIDERS.map((x) => x.id)).size).toBe(PROVIDERS.length);
  });

  it("links the billing page for the tile, reads no page, and never the v2 quota route", () => {
    expect(keyTilePageOf("heygen")).toBe("https://platform.heygen.com/billing");
    expect(providerById("heygen")!.pages ?? []).toEqual([]);
    expect(keysUrlOf("heygen")).toBeNull();
    expect(JSON.stringify(providerById("heygen"))).not.toContain("remaining_quota");
  });
});

describe("an account kept as other:heygen is a HeyGen account", () => {
  it("is found by the catalog under the names an operator may type, and only those", () => {
    for (const id of ["other:heygen", "other:HeyGen", "other:Hey Gen", "other:hey-gen", "other:HEYGEN"]) {
      expect(providerById(id)?.id, id).toBe("heygen");
      expect(checkSpecOf(id), id).toEqual(checkSpecOf("heygen"));
      expect(readSpecOf(id), id).toEqual(readSpecOf("heygen"));
      expect(providerName(id), id).toBe("HeyGen");
      expect(keyTilePageOf(id), id).toBe("https://platform.heygen.com/billing");
      expect(isProviderId(id), id).toBe(true);
    }
    for (const id of ["other:heygen2", "other:hey", "other:heygenx", "other:google-maps-places", "other"]) {
      expect(providerById(id), id).toBeNull();
      expect(checkSpecOf(id), id).toBeNull();
    }
  });

  function setup(answers: Record<string, { status: number; body: unknown }>) {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const events: { level?: string; type: string; msg: string }[] = [];
    const calls: { url: string; headers: Record<string, string> }[] = [];
    let n = 0;
    const accounts = new PaygAccounts({ store, keys, record: (e) => events.push(e), newId: (p) => `${p.replace(/[^a-z0-9]/g, "")}-${++n}`, onKey: () => {} });
    const inner: CheckFetch = async (url, init) => {
      calls.push({ url, headers: init.headers });
      const a = answers[url] ?? { status: 200, body: {} };
      return { status: a.status, json: async () => a.body };
    };
    const service = new Payments({
      accounts,
      keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store, now: () => new Date("2026-12-26T12:00:00Z") }),
      config: () => null,
      readings: () => ({}),
      ledger: new PaygReadings(store),
      fetch: refusingStrangers(inner),
      record: (e) => events.push(e),
      now: () => Date.parse("2026-12-26T12:00:00Z"),
    });
    return { store, keys, accounts, service, events, calls };
  }

  it("is checked and read by the heygen entry with the stored row, its key and its kind left as they were", async () => {
    const t = setup({ [URL]: { status: 200, body: WALLET_USD } });
    // An account kept before this card, as the owner's own box wrote it (capitals kept), with a label, a cap and sharing, and the kind they chose.
    t.store.insertPaygAccount({ id: "heygen-old", provider: "other:HeyGen", label: "My HeyGen", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: 5, kind: "media" }, new Date("2026-12-20T00:00:00Z"));
    await t.keys.put("heygen-old", KEY);
    const before = JSON.stringify(t.store.paygAccount("heygen-old"));
    await t.service.check("heygen-old");
    const row = t.store.paygAccount("heygen-old")!;
    expect(row).toMatchObject({ id: "heygen-old", provider: "other:HeyGen", label: "My HeyGen", capPerDayUsd: 5, kind: "media", shared: true, fingerprint: fingerprintOf(KEY), verifiedOk: true, creditLeftUsd: 125.5 });
    // Only the check's own columns moved.
    const { verifiedAt: _a, verifiedOk: _b, verifiedCode: _c, creditLeftUsd: _d, updatedAt: _e, ...rest } = row;
    const { verifiedAt: _f, verifiedOk: _g, verifiedCode: _h, creditLeftUsd: _i, updatedAt: _j, ...was } = JSON.parse(before);
    expect(rest).toEqual(was);
    expect(await t.keys.get("heygen-old")).toBe(KEY);
    const view = (await t.service.accounts())[0]!;
    expect(view).toMatchObject({ provider: "other:HeyGen", usable: true, balanceUsd: 125.5 });
    expect(t.calls.filter((c) => c.url === URL).every((c) => c.headers["x-api-key"] !== undefined && c.headers["authorization"] === undefined)).toBe(true);
    // A new one typed in the box is a media account; one entered under the catalog's own id is the same to the check.
    const a = await t.accounts.create({ provider: "other:heygen", label: "HeyGen new", key: "MADEUP-hg1_new_example789" });
    expect(t.store.paygAccount(a.id)).toMatchObject({ provider: "other:heygen", kind: "media" });
    const b = await t.accounts.create({ provider: "heygen", label: "HeyGen 2", key: "MADEUP-hg1_xxxxr_0123456789" });
    expect(t.store.paygAccount(b.id)).toMatchObject({ provider: "heygen", kind: "media" });
  });

  it("tells the page which catalog entry an account is, so before its first check the page does not say it cannot be tested", async () => {
    const t = setup({ [URL]: { status: 200, body: WALLET_USD } });
    t.store.insertPaygAccount({ id: "heygen-old", provider: "other:HeyGen", label: "My HeyGen", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: null, kind: "media" }, new Date("2026-12-20T00:00:00Z"));
    await t.keys.put("heygen-old", KEY);
    await t.accounts.create({ provider: "other:Some Other Thing", label: "x", key: "MADEUP-hg1_x_0123456789" });
    const views = await t.service.accounts();
    const hey = views.find((v) => v.id === "heygen-old")!;
    const other = views.find((v) => v.id !== "heygen-old")!;
    expect(hey).toMatchObject({ provider: "other:HeyGen", catalogId: "heygen", verifiedAt: null });
    expect(other).toMatchObject({ provider: "other:Some Other Thing", catalogId: null });
    expect(catalogIdOf("heygen")).toBe("heygen");
    expect(catalogIdOf("other:Some Other Thing")).toBeNull();
    // The page's own two functions, as the page has them, over the catalog list the server sends.
    const js = readFileSync("src/ui/payments.js", "utf8");
    const take = (name: string): string => new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`).exec(js)![0];
    const catalog = PROVIDERS.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, kind: p.kind, keyShapes: p.keyShapes, checked: p.check !== null, plans: p.plans }));
    const checked = new Function("catalog", "when", `${take("notTested")}\n${take("checked")}\nreturn checked;`)(catalog, () => "now") as (a: unknown) => string;
    expect(checked(hey)).toBe("not checked yet");
    expect(checked(other)).toBe("not tested: Some Other Thing has no free way to test a key");
    // An answer from a server that sends no catalogId reads as it did.
    expect(checked({ ...hey, catalogId: undefined })).toContain("not tested");
  });

  it("is refused by a 401, and a made-up key is what proves the check", async () => {
    const t = setup({ [URL]: { status: 401, body: { error: { code: "unauthorized", message: "Invalid or expired API key. Verify your x-api-key header.", param: null, doc_url: null } } } });
    const a = await t.accounts.create({ provider: "other:heygen", label: "HeyGen", key: KEY });
    await t.service.check(a.id);
    expect(t.store.paygAccount(a.id)).toMatchObject({ verifiedOk: false, verifiedCode: "unauthorized" });
    expect(madeUpKey("other:heygen")).toHaveLength(20);
    expect(madeUpKey("heygen")).toHaveLength(20);
  });

  it("keeps nothing of the user's name or e-mail anywhere: store, events, readings, views", async () => {
    const t = setup({ [URL]: { status: 200, body: SUBSCRIPTION } });
    const a = await t.accounts.create({ provider: "other:heygen", label: "HeyGen", key: KEY });
    await t.service.check(a.id);
    // A second kind of answer, and an answer that is billing-less, through the same account.
    const dump = () => JSON.stringify([t.events, t.store.paygAccounts(), t.store.paygReadings({ accountId: a.id }), t.store.paygReadings({}), JSON.stringify(t.accounts.list())]);
    for (const body of [WALLET_USD, WALLET_CREDITS, USAGE_BASED, { data: { ...WHO, billing_type: "mystery" } }, { data: WHO }]) {
      const t2 = setup({ [URL]: { status: 200, body } });
      const b = await t2.accounts.create({ provider: "other:heygen", label: "HeyGen", key: KEY });
      await t2.service.check(b.id);
      const text = JSON.stringify([t2.events, t2.store.paygAccounts(), t2.store.paygReadings({}), await t2.service.accounts(), await t2.service.totals()]);
      for (const secret of [WHO.email, WHO.first_name, WHO.last_name, WHO.username, "made.up", "MADEUP"]) expect(text, `${secret} in ${JSON.stringify(body).slice(0, 60)}`).not.toContain(secret);
    }
    const text = dump();
    for (const secret of [WHO.email, WHO.first_name, WHO.last_name, WHO.username, "made.up", "MADEUP"]) expect(text, secret).not.toContain(secret);
    // What was kept of the subscription: the reading's own numbers and words.
    expect(t.store.paygReadings({ accountId: a.id })[0]).toMatchObject({ ok: true, balanceUsd: null });
  });
});

describe("what the parser keeps of an answer: billing fields only, credits never as dollars", () => {
  it("a wallet in dollars is a balance", () => {
    expect(parseReading("heygen", WALLET_USD)).toEqual({ balanceUsd: 125.5, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null });
  });

  it("a wallet in credits is a count in the note and no balance", () => {
    expect(parseReading("heygen", WALLET_CREDITS)).toEqual({ balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: "8200 credits left", meters: null });
  });

  it("a subscription is its plan and its two pools, with their reset times, in the note", () => {
    expect(parseReading("heygen", SUBSCRIPTION)).toEqual({
      balanceUsd: null,
      spentUsd: null,
      period: null,
      spentTodayUsd: null,
      usageNote: "plan creator; premium 500 credits, resets 2027-01-01T00:00:00.000Z; add-on 120 credits",
      meters: null,
    });
  });

  it("a usage-based account is its spend in dollars and the credits as credits", () => {
    expect(parseReading("heygen", USAGE_BASED)).toEqual({
      balanceUsd: null,
      spentUsd: 42.5,
      period: null,
      spentTodayUsd: null,
      usageNote: "spent $42.50; spend cap $100.00; included 4444 credits; 4426.9 credits left",
      meters: null,
    });
  });

  it("says nothing for what it does not know: no type, a type with its object empty, a plan outside the list, junk", () => {
    for (const body of [null, 3, "x", [], { data: null }, { data: [] }, { data: WHO }, { data: { ...WHO, billing_type: "mystery" } }, { data: { billing_type: "wallet", wallet: null } }, { data: { billing_type: "wallet", wallet: { currency: "usd", remaining_balance: null } } }, { data: { billing_type: "wallet", wallet: { currency: "pounds", remaining_balance: 3 } } }, { data: { billing_type: "usage_based", usage_based: {} } }, { error: { code: "unauthorized" } }]) {
      expect(parseReading("heygen", body), JSON.stringify(body)).toBeNull();
    }
    const odd = parseReading("heygen", { data: { billing_type: "subscription", subscription: { plan: "made.up.person@example.test", credits: { premium_credits: { remaining: 5, resets_at: "not a time" } } } } });
    expect(odd?.usageNote).toBe("premium 5 credits");
  });

  it("is a GET with the key in x-api-key, and a refusal, a trouble and nothing usable each have their word", async () => {
    const ok = answer(200, WALLET_USD);
    expect(await readKey("heygen", KEY, ok.fetch)).toMatchObject({ ok: true, balanceUsd: 125.5 });
    expect(ok.seen).toHaveLength(1);
    expect(ok.seen[0]).toMatchObject({ url: URL, method: "GET" });
    expect(ok.seen[0]!.headers["x-api-key"]).toBe(KEY);
    expect(ok.seen[0]!.url).not.toContain(KEY);
    expect(await readKey("heygen", KEY, answer(401, {}).fetch)).toMatchObject({ ok: false, code: "no_reading" });
    expect(await readKey("heygen", KEY, answer(429, {}).fetch)).toMatchObject({ ok: false, code: "unavailable" });
    expect(await readKey("heygen", KEY, answer(200, { data: WHO }).fetch)).toMatchObject({ ok: false, code: "unreadable" });
  });
});

describe("the check: 401 refuses, and only a wallet in dollars says what is left", () => {
  it("refuses 401, accepts a good answer, takes the dollars of a wallet and no dollars from credits", async () => {
    expect(await checkKey("heygen", KEY, answer(401, { error: { code: "unauthorized" } }).fetch)).toEqual({ ok: false, code: "unauthorized", creditLeftUsd: null });
    expect(await checkKey("heygen", KEY, answer(200, WALLET_USD).fetch)).toEqual({ ok: true, code: null, creditLeftUsd: 125.5 });
    expect(await checkKey("heygen", KEY, answer(200, WALLET_CREDITS).fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(await checkKey("heygen", KEY, answer(200, SUBSCRIPTION).fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(await checkKey("heygen", KEY, answer(200, USAGE_BASED).fetch)).toEqual({ ok: true, code: null, creditLeftUsd: null });
    expect(await checkKey("heygen", KEY, answer(200, { data: { billing_type: "wallet", wallet: { currency: "usd", remaining_balance: 0 } } }).fetch)).toEqual({ ok: false, code: "no_credit", creditLeftUsd: 0 });
    expect(await checkKey("heygen", KEY, answer(503, {}).fetch)).toMatchObject({ ok: false, code: "unavailable" });
    expect(await checkKey("other:heygen", KEY, answer(200, WALLET_USD).fetch)).toMatchObject({ ok: true, creditLeftUsd: 125.5 });
  });
});


describe("repairs after the second reading", () => {
  afterEach(() => vi.useRealTimers());

  const bare = (answers: (url: string) => { status: number; body: unknown }, now: () => number, over: { store?: Store; trusting?: boolean } = {}) => {
    const store = over.store ?? new Store(":memory:");
    const keys = new MemoryKeyStore();
    const events: { level?: string; type: string; msg: string }[] = [];
    const calls: string[] = [];
    let n = 0;
    const accounts = new PaygAccounts({ store, keys, record: (e) => events.push(e), newId: (p) => `${p.replace(/[^a-z0-9]/g, "")}-${++n}`, onKey: () => {} });
    const inner: CheckFetch = async (url) => {
      const a = answers(url);
      return { status: a.status, json: async () => a.body };
    };
    const refusing = refusingStrangers(inner);
    // Every call is counted, a proof's too (its made-up key never reaches `inner`).
    const counting: CheckFetch = async (url, init) => (calls.push(url), over.trusting ? inner(url, init) : refusing(url, init));
    const service = new Payments({
      accounts,
      keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store, now: () => new Date(now()) }),
      config: () => ({}) as never,
      readings: () => ({}),
      ledger: new PaygReadings(store),
      fetch: counting,
      record: (e) => events.push(e),
      now,
    });
    return { store, keys, accounts, service, events, calls };
  };

  it("A: a proof asked for as other:HeyGen is the catalog's proof, so a day on there is one round and not one every five minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    const t = bare((url) => (url === URL ? { status: 200, body: WALLET_USD } : { status: 401, body: {} }), () => Date.now());
    const round = () => t.calls.filter((u) => u === "https://openrouter.ai/api/v1/key").length;
    t.service.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(round()).toBe(1);
    // A probe of a key named the owner's way, ten seconds after the boot round.
    expect((await t.service.probe("other:HeyGen", KEY)).word).toBe("ok");
    expect(round()).toBe(1);
    expect(t.service.unproven()).toEqual([]);
    // The account is gone (none was made), a day and an hour pass: the sweep looks every five minutes.
    await vi.advanceTimersByTimeAsync(25 * 3_600_000);
    t.service.stop();
    expect(round()).toBe(2);
  });

  it("A: an unproven HeyGen check is told under the catalog id, once, whichever way the account names it", async () => {
    const t = bare((url) => (url === URL ? { status: 200, body: WALLET_USD } : { status: 401, body: {} }), () => Date.parse("2026-12-26T12:00:00Z"), { trusting: true });
    const a = await t.accounts.create({ provider: "other:HeyGen", label: "HeyGen", key: KEY });
    await t.service.proveAll();
    expect(t.service.unproven()).toEqual([{ provider: "heygen", why: "accepted a made-up key" }]);
    await t.service.proven("other:HeyGen");
    await t.service.proven("heygen");
    expect(t.service.unproven()).toHaveLength(1);
    const ov = await t.service.overview();
    expect(ov.needsYou.filter((n) => n.kind === "unproven")).toHaveLength(1);
    expect(ov.payg.find((p) => p.id === a.id)!.channel).toMatchObject({ reason: "unproven" });
  });

  it("B: the same key does not go in again under the other name, nor beside a waiting account", async () => {
    const t = bare(() => ({ status: 200, body: WALLET_USD }), () => Date.parse("2026-12-26T12:00:00Z"));
    await t.accounts.create({ provider: "other:HeyGen", label: "HeyGen", key: KEY });
    await expect(t.accounts.create({ provider: "heygen", label: "again", key: KEY })).rejects.toMatchObject({ code: "duplicate_key" });
    const b = await t.accounts.create({ provider: "heygen", label: "second", key: "MADEUP-hg1_second_example789" });
    await expect(t.accounts.replaceKey(b.id, KEY)).rejects.toMatchObject({ code: "duplicate_key" });
    // Another provider's account with the same key is not a twin.
    await expect(t.accounts.create({ provider: "other:Some Other Thing", label: "x", key: KEY })).resolves.toMatchObject({ provider: "other:Some Other Thing" });
    // A row waiting for its key on this machine holds off a second account of the same provider, however it is named.
    const w = bare(() => ({ status: 200, body: {} }), () => Date.parse("2026-12-26T12:00:00Z"));
    w.store.insertPaygAccount({ id: "heygen-wait", provider: "other:HeyGen", label: "Waiting", fingerprint: "", shared: true, capPerDayUsd: null, kind: "media" }, new Date("2026-12-20T00:00:00Z"));
    await expect(w.accounts.create({ provider: "heygen", label: "new", key: KEY })).rejects.toMatchObject({ code: "no_key_here" });
  });

  it("B: a copy that comes from another machine is not taken when the same key is here under the other name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hg1-"));
    try {
      const store = new Store(":memory:");
      const keys = new MemoryKeyStore();
      store.insertPaygAccount({ id: "other-aaaaaaaa", provider: "other:HeyGen", label: "From the other machine", fingerprint: "", shared: true, capPerDayUsd: null, kind: "media" }, new Date("2026-12-20T00:00:00Z"));
      store.insertPaygAccount({ id: "heygen-bbbbbbbb", provider: "heygen", label: "Typed here", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: null, kind: "media" }, new Date("2026-12-20T00:00:00Z"));
      await keys.put("heygen-bbbbbbbb", KEY);
      const copies = new KeyCopies({ file: join(dir, "copies.json"), store, keys, now: () => Date.parse("2026-12-26T12:00:00Z") });
      const refusal = await copies.take({ id: "other-aaaaaaaa", provider: "other:HeyGen", keyAt: "2026-12-26T11:00:00.000Z", from: "mini", replace: true, value: KEY });
      expect(refusal).toBe("exists");
      expect(await keys.get("other-aaaaaaaa")).toBeNull();
      // The provider of a box still has to be the row's own, as it was.
      expect(await copies.take({ id: "other-aaaaaaaa", provider: "heygen", keyAt: "2026-12-26T11:00:00.000Z", from: "mini", replace: true, value: KEY })).toBe("mismatch");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C: a key that only fits is never offered to HeyGen, and the others are offered as they were on 25 December", () => {
    const letters = (n: number) => "aB3dE5gH7j".repeat(Math.ceil(n / 10)).slice(0, n);
    const ids = (token: string, limit = 3) => providersFitting(token, limit).map((p) => p.id);
    expect(ids(letters(40))).toEqual(["nous", "opencode", "zai"]);
    expect(ids(letters(40), 99)).toEqual(["nous", "opencode", "zai", "fal", "exa"]);
    expect(ids(letters(150))).toEqual(["nous", "opencode", "fal"]);
    expect(ids(letters(150), 99)).toEqual(["nous", "opencode", "fal"]);
    expect(ids(`${letters(30)}+/=${letters(10)}`, 99)).toEqual(["fal"]);
    expect(ids(`sk-${letters(20)}/+${letters(20)}`, 99)).toEqual(["fal"]);
    // It is still a provider an owner can name, and its own check and reading stand.
    expect(providerById("heygen")!.check).not.toBeNull();
    expect(PROVIDERS.filter((p) => p.shapeKnown === false).map((p) => p.id)).toEqual(["heygen", "tinker", "fish", "perplexity", "manus", "letta", "moonshot-cn"]);
  });

  it("D: a provider the catalog gives a kind publishes the catalog's, so HeyGen is never a model account at bloomwinnow", async () => {
    expect(publishedKind("other:HeyGen", "inference")).toBe("media");
    expect(publishedKind("other:Some Other Thing", "search")).toBe("search");
    expect(publishedKind("openrouter", "inference")).toBe("inference");
    const t = bare(() => ({ status: 200, body: WALLET_USD }), () => Date.parse("2026-12-26T12:00:00Z"));
    t.store.insertPaygAccount({ id: "heygen-old", provider: "other:HeyGen", label: "My HeyGen", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: null, kind: "inference" }, new Date("2026-12-20T00:00:00Z"));
    await t.keys.put("heygen-old", KEY);
    const profile = (await t.service.profile()).payg as { id: string; provider: string; kind: string }[];
    expect(profile.find((p) => p.id === "heygen-old")).toMatchObject({ provider: "other:HeyGen", kind: "media" });
    // What is stored is not touched.
    expect(t.store.paygAccount("heygen-old")!.kind).toBe("inference");
  });

  it("E: the reading's note is a grey line on the key's tile, a reset as a date in words, and no provider's text is in it", async () => {
    const t = bare((url) => (url === URL ? { status: 200, body: SUBSCRIPTION } : { status: 401, body: {} }), () => Date.parse("2026-12-26T12:00:00Z"));
    const a = await t.accounts.create({ provider: "other:HeyGen", label: "HeyGen", key: KEY });
    await t.service.proveAll();
    await t.service.check(a.id);
    const ov = await t.service.overview();
    const item = ov.payg.find((p) => p.id === a.id)!;
    expect(item.note).toBe("plan creator; premium 500 credits, resets 1 Jan 2027; add-on 120 credits");
    expect(JSON.stringify(ov)).not.toContain("T00:00:00");
    const line = [...keyCards(ov, (id: string) => providerName(id)).read, ...keyCards(ov, (id: string) => providerName(id)).need, ...keyCards(ov, (id: string) => providerName(id)).rest].flatMap((c: { lines: { id: string; note: string }[] }) => c.lines).find((l: { id: string }) => l.id === a.id)!;
    expect(line.note).toBe(item.note);
    const js = readFileSync("src/ui/payments.js", "utf8");
    expect(js).toMatch(/line\.note[\s\S]{0,120}className: "sub note"/);
    // A reading with no note, or one that failed, adds none.
    const none = bare((url) => (url === URL ? { status: 200, body: WALLET_USD } : { status: 401, body: {} }), () => Date.parse("2026-12-26T12:00:00Z"));
    const b = await none.accounts.create({ provider: "other:HeyGen", label: "HeyGen", key: KEY });
    await none.service.proveAll();
    await none.service.check(b.id);
    expect((await none.service.overview()).payg.find((p) => p.id === b.id)!.note).toBeUndefined();
  });

  it("F: a refused key's old note is not on its tile; the note shows only on a connected line", async () => {
    let now = Date.parse("2026-12-26T12:00:00Z");
    const t = bare((url) => (url === URL ? { status: 200, body: SUBSCRIPTION } : { status: 401, body: {} }), () => now);
    const a = await t.accounts.create({ provider: "other:HeyGen", label: "HeyGen", key: KEY });
    await t.service.proveAll();
    await t.service.check(a.id);
    const lineOf = async () => {
      const ov = await t.service.overview();
      const cards = keyCards(ov, (id: string) => providerName(id));
      return { item: ov.payg.find((p) => p.id === a.id)!, line: [...cards.read, ...cards.need, ...cards.rest].flatMap((c: { lines: { id: string; note: string; connected: boolean }[] }) => c.lines).find((l: { id: string }) => l.id === a.id)! };
    };
    const good = await lineOf();
    expect(good.line).toMatchObject({ connected: true, note: expect.stringContaining("premium 500 credits") });
    // The key is refused now; the last reading is still held, and with it the old note.
    now += 3 * 86_400_000;
    t.store.setPaygCheck(a.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date(now));
    const refused = await lineOf();
    expect(refused.item.note).toContain("premium 500 credits");
    expect(refused.line).toMatchObject({ connected: false, note: "" });
  });

  it("G: a usage-based account's note begins with what it has spent, no period said", () => {
    const note = parseReading("heygen", USAGE_BASED)!.usageNote!;
    expect(note.startsWith("spent $42.50; ")).toBe(true);
    expect(note).not.toMatch(/month|day|week|today/);
    expect(parseReading("heygen", { data: { billing_type: "usage_based", usage_based: { spending_cap_usd: 100 } } })!.usageNote).toBe("spend cap $100.00");
  });

  it("H: Moonshot's cash alone is not on the tile, beside a voucher it is, and the reading itself is as it was", async () => {
    expect(tileNote("cash $3.00")).toBeNull();
    expect(tileNote("cash $3.00; voucher $46.59")).toBe("cash $3.00; voucher $46.59");
    expect(tileNote("this week $2.10; limit $25.00")).toBe("this week $2.10; limit $25.00");
    // The reading keeps the cash (it is stored, carried and compared), so the parser is not changed.
    expect(parseReading("moonshot", { data: { available_balance: 3, voucher_balance: 0, cash_balance: 3 } })).toMatchObject({ balanceUsd: 3, usageNote: "cash $3.00" });
    const t = bare(() => ({ status: 200, body: { code: 0, data: { available_balance: 3, voucher_balance: 0, cash_balance: 3 }, status: true } }), () => Date.parse("2026-12-26T12:00:00Z"));
    const a = await t.accounts.create({ provider: "moonshot", label: "Moonshot", key: KEY });
    await t.service.proveAll();
    await t.service.check(a.id);
    const ov = await t.service.overview();
    expect(ov.payg.find((p) => p.id === a.id)!.note).toBeUndefined();
    expect((await t.service.accounts())[0]!.reading).toMatchObject({ usageNote: "cash $3.00" });
  });
});
