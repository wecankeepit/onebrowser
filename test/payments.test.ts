/**
 * Payments card P1 (plan 3b3a8e2): the Keychain adapter, the accounts, and the entry form's routes. Every key here is a
 * made-up string, the Keychain is a script or a `MemoryKeyStore`, and no agent's own keys are read: the point pinned is
 * that a value goes to the store and to nothing else (not argv, not a row, an event, a log line, an error or an answer).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { KeychainStore, type SecurityResult, type SecurityRun } from "../src/payments/keychain.ts";
import { checkKeyValue, fingerprintOf, KeyStoreError, KeyValueError, MemoryKeyStore, PAYG_SERVICE } from "../src/payments/key-store.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";

const KEY = "MADEUP-key_0123456789.abcdefXYZ";
const KEY2 = "MADEUP-second_example210.zyxw";
const TOKEN = "test-token-exampleppppppppppppppppp";

describe("key values", () => {
  it("refuses what the Keychain entry cannot carry, in words that quote nothing", () => {
    for (const bad of ["abc\ndef12345", "abcdef\x00123", " abcdefgh1", "abcdefgh1 ", "abc def 12345", 'abcdef"gh12', "abcdef\\gh12", "abcdef'gh12", "tiny", "x".repeat(513), "ключ-ключ-ключ"]) {
      expect(() => checkKeyValue(bad)).toThrow(KeyValueError);
      try {
        checkKeyValue(bad);
      } catch (error) {
        expect((error as Error).message).not.toContain(bad.trim().slice(0, 6));
      }
    }
    expect(() => checkKeyValue(123 as unknown)).toThrow(KeyValueError);
    expect(checkKeyValue(KEY)).toBe(KEY);
    expect(checkKeyValue("AIza$%&()*+,-./:;<=>?@[]^_`{|}~")).toBeTruthy();
  });

  it("fingerprints as the first 8 hex of the SHA-256", () => {
    expect(fingerprintOf("abc")).toBe("ba7816bf");
    expect(fingerprintOf(KEY)).toMatch(/^[0-9a-f]{8}$/);
    expect(fingerprintOf(KEY)).not.toBe(fingerprintOf(KEY2));
  });
});

describe("the Keychain adapter", () => {
  const script = (results: Partial<SecurityResult>[]) => {
    const runs: SecurityRun[] = [];
    const run = async (r: SecurityRun): Promise<SecurityResult> => {
      runs.push(r);
      return { code: 0, stdout: "", stderr: "", timedOut: false, spawnFailed: false, ...(results.shift() ?? {}) };
    };
    return { runs, run };
  };

  it("writes through `security -i` on stdin: the value is in no argument", async () => {
    const { runs, run } = script([{}]);
    await new KeychainStore({ run }).put("openrouter-1a2b3c4d", KEY);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.args).toEqual(["-i"]);
    expect(runs[0]!.args.join(" ")).not.toContain(KEY);
    expect(runs[0]!.stdin).toBe(`add-generic-password -U -s ${PAYG_SERVICE} -a openrouter-1a2b3c4d -w "${KEY}"\n`);
  });

  it("refuses a value or an id the entry cannot carry before any program runs", async () => {
    const { runs, run } = script([]);
    const store = new KeychainStore({ run });
    await expect(store.put("x", 'bad"value1234')).rejects.toBeInstanceOf(KeyValueError);
    await expect(store.put("x", "line\nbreak1234")).rejects.toBeInstanceOf(KeyValueError);
    await expect(store.put("bad id", KEY)).rejects.toBeInstanceOf(KeyStoreError);
    await expect(store.get("../x")).rejects.toBeInstanceOf(KeyStoreError);
    expect(runs).toHaveLength(0);
  });

  it("reads with names only in argv, the value from stdout; an absent item is null", async () => {
    const { runs, run } = script([{ stdout: `${KEY}\n` }, { code: 44, stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n" }]);
    const store = new KeychainStore({ run });
    expect(await store.get("a-1")).toBe(KEY);
    expect(runs[0]!.args).toEqual(["find-generic-password", "-s", PAYG_SERVICE, "-a", "a-1", "-w"]);
    expect(await store.get("a-1")).toBeNull();
  });

  it("deletes, and says whether there was an item", async () => {
    const { runs, run } = script([{ stderr: "password has been deleted.\n" }, { code: 44 }]);
    const store = new KeychainStore({ run });
    expect(await store.delete("a-1")).toBe(true);
    expect(runs[0]!.args).toEqual(["delete-generic-password", "-s", PAYG_SERVICE, "-a", "a-1"]);
    expect(await store.delete("a-1")).toBe(false);
  });

  it("names a locked keychain, a prompt nobody answered, a refusal and a missing tool, none quoting the tool or the value", async () => {
    const cases: [Partial<SecurityResult>, string][] = [
      [{ code: 36, stderr: `security: User interaction is not allowed. ${KEY}` }, "locked"],
      [{ code: null, timedOut: true }, "prompt"],
      [{ code: 1, stderr: `User canceled the operation ${KEY}` }, "denied"],
      [{ code: null, spawnFailed: true }, "unavailable"],
      [{ code: 7, stderr: `something unexpected ${KEY}` }, "failed"],
      // `-i` reports its last command's status, and a failed command still says so.
      [{ code: 0, stderr: `security: add-generic-password: ${KEY}\n` }, "failed"],
    ];
    for (const [result, code] of cases) {
      const { run } = script([result]);
      const error = await new KeychainStore({ run }).put("a-1", KEY).catch((e) => e);
      expect(error).toBeInstanceOf(KeyStoreError);
      expect((error as KeyStoreError).code).toBe(code);
      expect((error as Error).message).not.toContain(KEY);
      expect((error as Error).message).not.toContain("unexpected");
    }
  });
});

describe("accounts", () => {
  const make = () => {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const events: { type: string; msg: string }[] = [];
    let n = 0;
    const accounts = new PaygAccounts({ store, keys, sharedByDefault: () => true, record: (e) => events.push(e), newId: (p) => `${p}-${++n}` });
    return { store, keys, events, accounts };
  };

  it("stores the key and a row with a fingerprint and no value anywhere", async () => {
    const { store, keys, events, accounts } = make();
    const account = await accounts.create({ provider: "openrouter", label: " Main ", key: KEY, capPerDayUsd: "5" });
    expect(account).toMatchObject({ id: "openrouter-1", provider: "openrouter", label: "Main", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: 5, verifiedAt: null, verifiedOk: null });
    expect(await keys.get("openrouter-1")).toBe(KEY);
    const dump = JSON.stringify([account, accounts.list(), events, (store as unknown as { paygAccounts(): unknown }).paygAccounts()]);
    expect(dump).not.toContain(KEY);
    expect(dump).not.toContain(KEY.slice(0, 12));
    // The whole database, as text, holds no copy: there is no column for it.
    expect(JSON.stringify(accounts.list())).not.toContain("MADEUP");
  });

  it("refuses a bad provider, label, cap or key in fixed words, and a duplicate key", async () => {
    const { keys, accounts } = make();
    const code = async (input: Parameters<PaygAccounts["create"]>[0]) => ((await accounts.create(input).catch((e) => e)) as { code: string }).code;
    expect(await code({ provider: "nope", label: "x", key: KEY })).toBe("bad_provider");
    expect(await code({ provider: "openai", label: " ", key: KEY })).toBe("bad_label");
    expect(await code({ provider: "openai", label: "x", key: KEY, capPerDayUsd: "-1" })).toBe("bad_cap");
    expect(await code({ provider: "openai", label: "x", key: "a b c d e f g h" })).toBe("bad_key");
    expect(keys.size).toBe(0);
    await accounts.create({ provider: "openai", label: "first", key: KEY });
    expect(await code({ provider: "openai", label: "again", key: KEY })).toBe("duplicate_key");
    expect(keys.size).toBe(1);
  });

  it("leaves no item behind when the row cannot be written, and none when the Keychain refuses", async () => {
    const { store, keys, accounts } = make();
    keys.failWith = new KeyStoreError("locked", "the Keychain is locked or cannot ask here (storing); unlock it on the Mac and try again");
    const refused = (await accounts.create({ provider: "openai", label: "x", key: KEY }).catch((e) => e)) as { status: number; code: string };
    expect([refused.status, refused.code]).toEqual([503, "keychain_locked"]);
    expect(store.paygAccounts()).toHaveLength(0);
    keys.failWith = null;
    store.insertPaygAccount({ id: "dup-1", provider: "openai", label: "x", fingerprint: "00000000", shared: true, capPerDayUsd: null, kind: "inference" });
    const clash = new PaygAccounts({ store, keys, newId: () => "dup-1" });
    await expect(clash.create({ provider: "openai", label: "y", key: KEY2 })).rejects.toMatchObject({ code: "store_failed" });
    expect(keys.has("dup-1")).toBe(false);
  });

  it("changes label, cap and shared; replaces a key with a new fingerprint and a cleared check", async () => {
    const { store, keys, accounts, events } = make();
    const { id } = await accounts.create({ provider: "google", label: "g", key: KEY });
    store.paygAccount(id);
    expect(accounts.update(id, { label: "Gemini", capPerDayUsd: 2.5, shared: false })).toMatchObject({ label: "Gemini", capPerDayUsd: 2.5, shared: false });
    expect(accounts.update(id, { capPerDayUsd: null }).capPerDayUsd).toBeNull();
    expect(() => accounts.update(id, {})).toThrow(/send a label/);
    expect(() => accounts.update("nope", { label: "x" })).toThrow(/no such account/);
    const replaced = await accounts.replaceKey(id, KEY2);
    expect(replaced.fingerprint).toBe(fingerprintOf(KEY2));
    expect(await keys.get(id)).toBe(KEY2);
    await expect(accounts.replaceKey(id, KEY2)).rejects.toMatchObject({ code: "same_key" });
    expect(JSON.stringify(events)).not.toContain("MADEUP");
  });

  it("removes the item and the row; the sentence says a shared key must also be revoked at the provider", async () => {
    const { keys, accounts } = make();
    const shared = await accounts.create({ provider: "openai", label: "s", key: KEY });
    const alone = await accounts.create({ provider: "openai", label: "a", key: KEY2, shared: false });
    expect((await accounts.remove(shared.id)).message).toMatch(/revoke it at the provider/);
    expect((await accounts.remove(shared.id).catch((e) => e)).code).toBe("no_such_account");
    expect((await accounts.remove(alone.id)).message).not.toMatch(/shared with the paired service/);
    expect(keys.size).toBe(0);
    expect(accounts.list()).toHaveLength(0);
  });
});

/** The accounts and the page's view of them, with nothing to ask a provider. */
function made(store: Store, keys: MemoryKeyStore, record: (e: { level: "info" | "warn" | "error"; type: string; msg: string }) => void, fetcher?: CheckFetch) {
  const accounts = new PaygAccounts({ store, keys, record });
  const subscriptions = new PaygSubscriptions({ store, record });
  const view = new Payments({
    accounts,
    subscriptions,
    keys,
    secrets: { resolve: async () => { throw new Error("no .env here"); }, presence: async (names) => Object.fromEntries(names.map((n) => [n, false])) },
    config: () => null,
    readings: () => ({}),
    fetch: fetcher ?? (async () => { throw new Error("no provider is called in a test"); }),
  });
  return { accounts, view, subscriptions };
}

describe("the entry form's routes", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "payments-routes-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function harness() {
    const configFile = join(dir, `profiles-${Math.random().toString(36).slice(2)}.yaml`);
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const keys = new MemoryKeyStore();
    // Every line the daemon would log, at the most talkative level.
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _enc, done) => (lines.push(String(chunk)), done()) });
    const logger = pino({ level: "trace", serializers: { req: (r: { method?: string; url?: string }) => ({ method: r.method, url: r.url }) } }, sink);
    const app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, payments: made(store, keys, (e) => registry.record(e)), farEnd: ONE_ACCOUNT });
    injectAsOnPort(app);
    await app.ready();
    const send = (method: string, url: string, headers: Record<string, string>, payload?: string) => app.inject({ method: method as "GET", url, headers: { ...FROM_THE_PAGE, authorization: `Bearer ${TOKEN}`, ...headers }, ...(payload !== undefined ? { payload } : {}) });
    return { app, store, keys, lines, send, close: async () => (await app.close(), store.close()) };
  }
  const json = { "content-type": "application/json" };

  it("takes a typed key from the computer's own page only: the token without it is not enough", async () => {
    const h = await harness();
    try {
      const elsewhere: Record<string, string>[] = [{ "sec-fetch-site": "none" }, { "sec-fetch-site": "same-site", origin: "http://127.0.0.1:3000" }];
      for (const headers of elsewhere) {
        for (const [method, url] of [["POST", "/api/payments/accounts"], ["PUT", "/api/payments/accounts/x/key"]] as const) {
          const refused = await h.send(method, url, { ...json, ...headers }, JSON.stringify({ provider: "openai", label: "x", key: KEY }));
          expect(refused.statusCode).toBeGreaterThanOrEqual(401);
          expect(refused.statusCode).toBeLessThanOrEqual(403);
        }
      }
      expect((await h.send("GET", "/api/payments/accounts", {})).body).not.toContain('"label":"x"');
    } finally {
      await h.close();
    }
  });

  it("adds, lists, changes, replaces and deletes — with the content type the page sends — and no answer or log line holds a key", async () => {
    const h = await harness();
    try {
      const added = await h.send("POST", "/api/payments/accounts", json, JSON.stringify({ provider: "openrouter", label: "Main", key: KEY, capPerDayUsd: "5", shared: true }));
      expect(added.statusCode).toBe(201);
      const id = added.json().account.id as string;
      expect(added.json().account).toMatchObject({ provider: "openrouter", fingerprint: fingerprintOf(KEY), shared: true, capPerDayUsd: 5 });
      expect(added.headers["cache-control"]).toBe("no-store");
      expect(await h.keys.get(id)).toBe(KEY);

      const listed = await h.send("GET", "/api/payments/accounts", {});
      expect(listed.json().accounts).toHaveLength(1);

      const patched = await h.send("PATCH", `/api/payments/accounts/${id}`, json, JSON.stringify({ label: "Renamed", shared: false, capPerDayUsd: null }));
      expect(patched.json().account).toMatchObject({ label: "Renamed", shared: false, capPerDayUsd: null });
      const refusedKey = await h.send("PATCH", `/api/payments/accounts/${id}`, json, JSON.stringify({ key: KEY2 }));
      expect(refusedKey.statusCode).toBe(400);
      expect(refusedKey.json().error).toBe("use_put_key");

      const replaced = await h.send("PUT", `/api/payments/accounts/${id}/key`, json, JSON.stringify({ key: KEY2 }));
      expect(replaced.json().account.fingerprint).toBe(fingerprintOf(KEY2));

      const gone = await h.send("DELETE", `/api/payments/accounts/${id}`, {});
      expect(gone.json()).toMatchObject({ id, removed: true });
      expect(h.keys.size).toBe(0);

      const everything = [added.body, listed.body, patched.body, refusedKey.body, replaced.body, gone.body, ...h.lines].join("\n");
      expect(everything).not.toContain("MADEUP");
      expect(everything).not.toContain(KEY.slice(0, 10));
    } finally {
      await h.close();
    }
  });

  it("takes the form encoding too", async () => {
    const h = await harness();
    try {
      const body = new URLSearchParams({ provider: "nous", label: "Nous", key: KEY, capPerDayUsd: "" }).toString();
      const res = await h.send("POST", "/api/payments/accounts", { "content-type": "application/x-www-form-urlencoded" }, body);
      expect(res.statusCode).toBe(201);
      expect(res.json().account).toMatchObject({ provider: "nous", capPerDayUsd: null });
      expect(h.lines.join("\n")).not.toContain("MADEUP");
    } finally {
      await h.close();
    }
  });

  it("refuses a body it cannot read in one fixed sentence: no quote of the body in the answer or the log", async () => {
    const h = await harness();
    try {
      const broken = await h.send("POST", "/api/payments/accounts", json, `{"provider":"openai","label":"x","key":"${KEY}", oops`);
      expect(broken.statusCode).toBe(400);
      expect(broken.json().error).toBe("bad_request");
      const wrongType = await h.send("POST", "/api/payments/accounts", { "content-type": "application/octet-stream" }, KEY);
      expect(wrongType.statusCode).toBe(415);
      const plain = await h.send("POST", "/api/payments/accounts", { "content-type": "text/plain" }, KEY);
      expect(plain.statusCode).toBe(400);
      const big = await h.send("POST", "/api/payments/accounts", json, JSON.stringify({ provider: "openai", label: "x", key: "K".repeat(5000) }));
      expect(big.statusCode).toBe(413);
      const array = await h.send("POST", "/api/payments/accounts", json, JSON.stringify([KEY]));
      expect(array.statusCode).toBe(400);
      expect(h.lines.length).toBeGreaterThan(0);
      expect([broken.body, wrongType.body, plain.body, big.body, array.body, ...h.lines].join("\n")).not.toContain("MADEUP");
      expect(h.keys.size).toBe(0);
    } finally {
      await h.close();
    }
  });

  it("answers changes to the owner in person only, and reading to the token", async () => {
    const h = await harness();
    try {
      const relayed = await h.send("POST", "/api/payments/accounts", { ...json, "x-forwarded-for": "100.84.65.35" }, JSON.stringify({ provider: "openai", label: "x", key: KEY }));
      expect(relayed.statusCode).toBe(403);
      // Nothing was stored, tried or listed: the refusal came before any work.
      expect(h.keys.calls).toEqual([]);
      expect(h.keys.size).toBe(0);
      expect(h.store.paygAccounts()).toHaveLength(0);
      const noToken = await h.app.inject({ method: "GET", url: "/api/payments/accounts" });
      expect(noToken.statusCode).toBe(401);
      const del = await h.send("DELETE", "/api/payments/accounts/openai-x", { "x-forwarded-for": "100.84.65.35" });
      expect(del.statusCode).toBe(403);
      expect(h.keys.calls).toEqual([]);
      const patch = await h.send("PATCH", "/api/payments/accounts/openai-x", { ...json, "x-forwarded-for": "100.84.65.35" }, JSON.stringify({ label: "x" }));
      expect(patch.statusCode).toBe(403);
      const put = await h.send("PUT", "/api/payments/accounts/openai-x/key", { ...json, "x-forwarded-for": "100.84.65.35" }, JSON.stringify({ key: KEY }));
      expect(put.statusCode).toBe(403);
      expect(h.keys.calls).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("lists subscriptions, and does not change the daemon's own .env keys", async () => {
    const h = await harness();
    try {
      const subs = await h.send("GET", "/api/payments/subscriptions", {});
      expect(subs.statusCode).toBe(200);
      expect(subs.json()).toEqual({ subscriptions: [] });
      for (const [method, url, payload] of [["PATCH", "/api/payments/accounts/env-gemini", JSON.stringify({ shared: true })], ["PUT", "/api/payments/accounts/env-nous/key", JSON.stringify({ key: KEY })], ["DELETE", "/api/payments/accounts/env-maps", undefined]] as const) {
        const res = await h.send(method, url, json, payload);
        expect(res.statusCode, `${method} ${url}`).toBe(409);
        expect(res.json().error).toBe("env_key");
      }
      expect(h.keys.calls).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("names a Keychain failure and keeps the row out", async () => {
    const h = await harness();
    try {
      h.keys.failWith = new KeyStoreError("prompt", "the Keychain waited for an answer to a prompt (storing); the daemon does not answer prompts, so the call was ended");
      const res = await h.send("POST", "/api/payments/accounts", json, JSON.stringify({ provider: "openai", label: "x", key: KEY }));
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe("keychain_prompt");
      expect(h.store.paygAccounts()).toHaveLength(0);
    } finally {
      await h.close();
    }
  });
});
