/**
 * Payments card P3 (plan d0fabefd; contract proposals/payments-profile.md §8.2): sealing the shared Keychain keys for
 * bloomwinnow's cloud. Fakes only: the Firestore client is an object in memory, the Keychain a `MemoryKeyStore`, every key a
 * made-up string. Where a key must not appear (events, the record, errors, the page's words) the captured output is searched
 * for it. The sealed box is opened here with the private half of a pair made in the test, which is the only place one exists.
 */
import { beforeAll, describe, expect, it } from "vitest";
import sodium from "libsodium-wrappers";
import { readFileSync } from "node:fs";
import { paymentsSchema } from "../src/config/schema.ts";
import { fingerprintOf, KeyStoreError, MemoryKeyStore } from "../src/payments/key-store.ts";
import { publicKeyOf, SEAL_CURRENT_EVERY_MS, SEAL_RETRY_MS, Sealer, sealBox, UNUSABLE_FOR_MS, type SealClient, type SealConfig } from "../src/payments/seal.ts";
import { REVOKE_SENTENCE, sealedWords } from "../src/ui/payments-view.js";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { Store } from "../src/store/index.ts";
import { absent } from "./docs-here.ts";

const OWNER = "ownerUID9";
const CURRENT = `users/${OWNER}/bridge/v1/seal/current`;
const sealedPath = (id: string) => `users/${OWNER}/bridge/v1/sealed/${id}`;
const NOW0 = Date.parse("2026-12-09T01:00:00.000Z");
const KEY_A = "MADEUP-p3key_A_EXAMPLE789.abcdef";
const KEY_B = "MADEUP-p3key_B_EXAMPLE210.fedcba";
const KEY_ENV = "MADEUP-p3key_ENV_gemini-xxxx";
const ALL_KEYS = [KEY_A, KEY_B, KEY_ENV];

beforeAll(async () => {
  await sodium.ready;
});

/** A Firestore client in memory, with the failures a test asks for. */
class FakeClient implements SealClient {
  readonly docs = new Map<string, Record<string, unknown>>();
  readonly calls: { op: "get" | "patch" | "delete"; path: string }[] = [];
  failPatch: unknown = null;
  failDelete: unknown = null;
  failGet: unknown = null;
  async get(path: string) {
    this.calls.push({ op: "get", path });
    if (this.failGet) throw this.failGet;
    const doc = this.docs.get(path);
    return doc ? { data: { ...doc } } : null;
  }
  async patch(path: string, data: Record<string, unknown>) {
    this.calls.push({ op: "patch", path });
    if (this.failPatch) throw this.failPatch;
    this.docs.set(path, { ...data });
    return {};
  }
  async delete(path: string) {
    this.calls.push({ op: "delete", path });
    if (this.failDelete) throw this.failDelete;
    return this.docs.delete(path);
  }
  count(op: "get" | "patch" | "delete", path?: string): number {
    return this.calls.filter((c) => c.op === op && (path === undefined || c.path === path)).length;
  }
}

function harness(config: SealConfig | null = { seal: true }) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const client = new FakeClient();
  const events: { level: string; type: string; msg: string }[] = [];
  const clock = { at: NOW0 };
  const settings = { value: config };
  const pair = sodium.crypto_box_keypair();
  const publish = (kid: string, publicKey: Uint8Array = pair.publicKey) => client.docs.set(CURRENT, { kid, publicKey: sodium.to_base64(publicKey, sodium.base64_variants.ORIGINAL) });
  publish("seal-20261209-8d4fb7");
  const sealer = new Sealer({ store, keys, config: () => settings.value, record: (event) => events.push(event), now: () => clock.at });
  const add = async (id: string, key: string, shared = true, provider = "openrouter") => {
    await keys.put(id, key);
    store.insertPaygAccount({ id, provider, label: `Label ${id}`, fingerprint: fingerprintOf(key), shared, capPerDayUsd: null, kind: "inference" }, new Date(clock.at));
  };
  const open = (id: string) => {
    const doc = client.docs.get(sealedPath(id));
    if (!doc) return null;
    const plain = sodium.crypto_box_seal_open(sodium.from_base64(String(doc["box"]), sodium.base64_variants.ORIGINAL), pair.publicKey, pair.privateKey);
    return JSON.parse(sodium.to_string(plain)) as { accountId: string; provider: string; key: string; sealedAt: string };
  };
  const run = () => sealer.pass(client, OWNER);
  /** Everything a test must not find a key in: the events, the record, the calls' paths, and every document but the sealed box's own bytes. */
  const captured = () =>
    JSON.stringify({ events, record: store.paygSealed(), calls: client.calls, docs: [...client.docs.entries()].map(([p, d]) => [p, { ...d, box: undefined }]), sealed: [...client.docs.keys()] });
  return { store, keys, client, events, clock, settings, pair, publish, sealer, add, open, run, captured };
}

describe("the sealed box", () => {
  it("opens with the private half to the four fields, and fails with another pair's", async () => {
    await sodium.ready;
    const pair = sodium.crypto_box_keypair();
    const box = await sealBox(pair.publicKey, { accountId: "openrouter-aaaa1111", provider: "openrouter", key: KEY_A, sealedAt: "2026-12-09T01:00:00.000Z" });
    const plain = sodium.crypto_box_seal_open(sodium.from_base64(box, sodium.base64_variants.ORIGINAL), pair.publicKey, pair.privateKey);
    expect(JSON.parse(sodium.to_string(plain))).toEqual({ accountId: "openrouter-aaaa1111", provider: "openrouter", key: KEY_A, sealedAt: "2026-12-09T01:00:00.000Z" });
    const other = sodium.crypto_box_keypair();
    expect(() => sodium.crypto_box_seal_open(sodium.from_base64(box, sodium.base64_variants.ORIGINAL), other.publicKey, other.privateKey)).toThrow();
    expect(box).not.toContain(KEY_A);
  });

  it("seals the same key differently each time (an ephemeral key per box)", async () => {
    await sodium.ready;
    const pair = sodium.crypto_box_keypair();
    const parts = { accountId: "a", provider: "openrouter", key: KEY_A, sealedAt: "2026-12-09T01:00:00.000Z" };
    expect(await sealBox(pair.publicKey, parts)).not.toBe(await sealBox(pair.publicKey, parts));
  });
});

describe("seal/current", () => {
  it("accepts a short kid and a public key of exactly 32 bytes", async () => {
    await sodium.ready;
    const pair = sodium.crypto_box_keypair();
    const answer = await publicKeyOf({ kid: "seal-20261209-8d4fb7", publicKey: sodium.to_base64(pair.publicKey, sodium.base64_variants.ORIGINAL) });
    expect(answer).toMatchObject({ ok: true, kid: "seal-20261209-8d4fb7" });
    expect(answer.ok && Array.from(answer.publicKey)).toEqual(Array.from(pair.publicKey));
  });

  it("refuses a missing document, a bad kid, text that is not base64 and a key of 31 or 33 bytes, each with a fixed word", async () => {
    await sodium.ready;
    const good = sodium.to_base64(sodium.crypto_box_keypair().publicKey, sodium.base64_variants.ORIGINAL);
    const b64 = (n: number) => sodium.to_base64(new Uint8Array(n).fill(7), sodium.base64_variants.ORIGINAL);
    const why = async (data: Record<string, unknown> | null) => {
      const answer = await publicKeyOf(data);
      return answer.ok ? "ok" : answer.why;
    };
    expect(await why(null)).toBe("no document");
    expect(await why({ publicKey: good })).toBe("no usable kid");
    expect(await why({ kid: 7, publicKey: good })).toBe("no usable kid");
    expect(await why({ kid: "x".repeat(65), publicKey: good })).toBe("no usable kid");
    expect(await why({ kid: "a b", publicKey: good })).toBe("no usable kid");
    expect(await why({ kid: "k" })).toBe("the public key is not base64");
    expect(await why({ kid: "k", publicKey: "not base64 !!" })).toBe("the public key is not base64");
    expect(await why({ kid: "k", publicKey: b64(31) })).toBe("the public key is not 32 bytes");
    expect(await why({ kid: "k", publicKey: b64(33) })).toBe("the public key is not 32 bytes");
    expect(await why({ kid: "k", publicKey: good })).toBe("ok");
  });
});

describe("what is sealed, and when it is written", () => {
  it("seals a shared Keychain key to the published kid: kid, box, sealedAt, fingerprint, and the plaintext's four fields", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    const doc = h.client.docs.get(sealedPath("openrouter-aaaa1111"))!;
    expect(Object.keys(doc).sort()).toEqual(["box", "fingerprint", "kid", "sealedAt"]);
    expect(doc["kid"]).toBe("seal-20261209-8d4fb7");
    expect(doc["fingerprint"]).toBe(fingerprintOf(KEY_A));
    expect(doc["sealedAt"]).toEqual(new Date(NOW0));
    expect(h.open("openrouter-aaaa1111")).toEqual({ accountId: "openrouter-aaaa1111", provider: "openrouter", key: KEY_A, sealedAt: new Date(NOW0).toISOString() });
    expect(h.store.paygSealed()).toEqual([{ accountId: "openrouter-aaaa1111", kid: "seal-20261209-8d4fb7", fingerprint: fingerprintOf(KEY_A), sealedAt: new Date(NOW0).toISOString(), deletedAt: null, deletedWhy: null, unusableSince: null }]);
    expect(h.events.filter((e) => e.type === "payments.sealed")).toEqual([{ level: "info", type: "payments.sealed", msg: "sealed openrouter-aaaa1111 (kid seal-20261209-8d4fb7)" }]);
  });

  it("writes nothing for a key that is not shared", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A, false);
    await h.run();
    expect(h.client.count("patch")).toBe(0);
    expect(h.keys.calls.filter((c) => c.op === "get")).toHaveLength(0);
    expect(h.store.paygSealed()).toEqual([]);
  });

  it("never seals an .env key: the pass lists the Keychain's accounts only, and the page says it stays here", async () => {
    const h = harness();
    await h.keys.put("env-gemini", KEY_ENV);
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    expect(h.keys.calls.filter((c) => c.accountId === "env-gemini")).toEqual([{ op: "put", accountId: "env-gemini" }]);
    expect([...h.client.docs.keys()].some((p) => p.includes("env-"))).toBe(false);
    expect(h.sealer.view({ id: "env-gemini", shared: false, fingerprint: fingerprintOf(KEY_ENV) }, "env")).toEqual({ state: "local", at: null, word: null });
  });

  it("is quiet when nothing changed: no Keychain read, no write, and seal/current is read at most every five minutes", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    const gets = h.keys.calls.filter((c) => c.op === "get").length;
    for (let i = 0; i < 5; i++) {
      h.clock.at += 30_000;
      await h.run();
    }
    expect(h.keys.calls.filter((c) => c.op === "get")).toHaveLength(gets);
    expect(h.client.count("patch")).toBe(1);
    expect(h.client.count("get", CURRENT)).toBe(1);
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    expect(h.client.count("get", CURRENT)).toBe(2);
    expect(h.client.count("patch")).toBe(1);
  });

  it("writes again when the fingerprint changed (PUT …/key), and not before", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    await h.keys.put("openrouter-aaaa1111", KEY_B);
    h.store.replacePaygFingerprint("openrouter-aaaa1111", fingerprintOf(KEY_B), new Date(h.clock.at));
    h.clock.at += 30_000;
    await h.run();
    expect(h.client.count("patch")).toBe(2);
    expect(h.open("openrouter-aaaa1111")!.key).toBe(KEY_B);
    expect(h.client.docs.get(sealedPath("openrouter-aaaa1111"))!["fingerprint"]).toBe(fingerprintOf(KEY_B));
  });

  it("reseals every copy within one pass when the kid changes (rotation)", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.add("openrouter-bbbb2222", KEY_B);
    await h.run();
    const next = sodium.crypto_box_keypair();
    h.publish("seal-20261210-77aa01", next.publicKey);
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    expect(h.client.docs.get(sealedPath("openrouter-aaaa1111"))!["kid"]).toBe("seal-20261210-77aa01");
    expect(h.client.docs.get(sealedPath("openrouter-bbbb2222"))!["kid"]).toBe("seal-20261210-77aa01");
    // Opens with the new private half, not the old one.
    const doc = h.client.docs.get(sealedPath("openrouter-bbbb2222"))!;
    const plain = sodium.crypto_box_seal_open(sodium.from_base64(String(doc["box"]), sodium.base64_variants.ORIGINAL), next.publicKey, next.privateKey);
    expect(JSON.parse(sodium.to_string(plain)).key).toBe(KEY_B);
    expect(() => sodium.crypto_box_seal_open(sodium.from_base64(String(doc["box"]), sodium.base64_variants.ORIGINAL), h.pair.publicKey, h.pair.privateKey)).toThrow();
    expect(h.store.paygSealed().map((r) => r.kid)).toEqual(["seal-20261210-77aa01", "seal-20261210-77aa01"]);
  });

  it("writes when shared turns on, and deletes when it turns off", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A, false);
    await h.run();
    expect(h.client.count("patch")).toBe(0);
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: true }, new Date(h.clock.at));
    h.clock.at += 30_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: false }, new Date(h.clock.at));
    h.clock.at += 30_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
    expect(h.client.count("delete", sealedPath("openrouter-aaaa1111"))).toBe(1);
    expect(h.store.paygSealed()[0]).toMatchObject({ deletedAt: new Date(h.clock.at).toISOString(), deletedWhy: "shared_off" });
    expect(h.events.map((e) => e.msg)).toContain("unsealed openrouter-aaaa1111 (shared turned off)");
    // A second pass deletes nothing more.
    h.clock.at += 30_000;
    await h.run();
    expect(h.client.count("delete")).toBe(1);
    // And turning it on again writes a fresh copy.
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: true }, new Date(h.clock.at));
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    expect(h.store.paygSealed()[0]).toMatchObject({ deletedAt: null, deletedWhy: null });
  });

  it("deletes the copy when the account is removed, and drops the record", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    h.store.deletePaygAccount("openrouter-aaaa1111");
    h.clock.at += 30_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
    expect(h.store.paygSealed()).toEqual([]);
    expect(h.events.map((e) => e.msg)).toContain("unsealed openrouter-aaaa1111 (the account was removed)");
  });

  it("deletes the copy when the key has been unusable for more than a day, from when a check first refused it", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    // A check says unauthorized: the clock starts at this pass.
    h.store.setPaygCheck("openrouter-aaaa1111", { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date(h.clock.at));
    h.clock.at += 60_000;
    await h.run();
    const since = h.store.paygSealed()[0]!.unusableSince;
    expect(since).toBe(new Date(h.clock.at).toISOString());
    h.clock.at += UNUSABLE_FOR_MS - 120_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    h.clock.at += 120_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
    expect(h.store.paygSealed()[0]).toMatchObject({ deletedWhy: "unusable" });
    expect(h.events.map((e) => e.msg)).toContain("unsealed openrouter-aaaa1111 (unusable for more than a day)");
    // Still refused: nothing is written back. Usable again: a fresh copy, and the clock is cleared.
    h.clock.at += 3_600_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain").state).toBe("withdrawn");
    h.store.setPaygCheck("openrouter-aaaa1111", { ok: true, code: null, creditLeftUsd: null }, new Date(h.clock.at));
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    expect(h.store.paygSealed()[0]).toMatchObject({ deletedAt: null, unusableSince: null });
  });

  it("does not count a failed network, a locked Keychain or an unproven provider as unusable", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    for (const code of ["network", "unavailable", "keychain", "unproven"]) {
      h.store.setPaygCheck("openrouter-aaaa1111", { ok: false, code, creditLeftUsd: null }, new Date(h.clock.at));
      h.clock.at += 2 * UNUSABLE_FOR_MS;
      await h.run();
    }
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    expect(h.store.paygSealed()[0]!.unusableSince).toBeNull();
  });

  it("clears the unusable clock when the key is usable again before the day is out", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    h.store.setPaygCheck("openrouter-aaaa1111", { ok: false, code: "no_credit", creditLeftUsd: 0 }, new Date(h.clock.at));
    h.clock.at += 60_000;
    await h.run();
    expect(h.store.paygSealed()[0]!.unusableSince).not.toBeNull();
    h.store.setPaygCheck("openrouter-aaaa1111", { ok: true, code: null, creditLeftUsd: 5 }, new Date(h.clock.at));
    h.clock.at += 20 * 3_600_000;
    await h.run();
    expect(h.store.paygSealed()[0]!.unusableSince).toBeNull();
    h.clock.at += 20 * 3_600_000;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
  });
});

describe("the config switches, read live", () => {
  it("writes nothing while payments.seal is off, and does not read seal/current", async () => {
    const h = harness({ seal: false });
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    expect(h.client.calls).toEqual([]);
    expect(h.keys.calls.filter((c) => c.op === "get")).toHaveLength(0);
    h.settings.value = { seal: true };
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
  });

  it("writes nothing with no payments block at all", async () => {
    const h = harness(null);
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    expect(h.client.calls).toEqual([]);
  });

  it("still deletes a copy whose key was turned off while sealing is off", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    h.settings.value = { seal: false };
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: false }, new Date(h.clock.at));
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
  });

  it("seals only the accounts in seal_only", async () => {
    const h = harness({ seal: true, seal_only: ["openrouter-bbbb2222"] });
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.add("openrouter-bbbb2222", KEY_B);
    await h.run();
    expect([...h.client.docs.keys()].filter((p) => p.includes("/sealed/"))).toEqual([sealedPath("openrouter-bbbb2222")]);
    expect(h.keys.calls.filter((c) => c.op === "get").map((c) => c.accountId)).toEqual(["openrouter-bbbb2222"]);
    h.settings.value = { seal: true };
    await h.run();
    expect([...h.client.docs.keys()].filter((p) => p.includes("/sealed/")).sort()).toEqual([sealedPath("openrouter-aaaa1111"), sealedPath("openrouter-bbbb2222")]);
  });

  it("takes seal and seal_only from the config block, defaulting to off", () => {
    expect(paymentsSchema.parse({}).seal).toBe(false);
    expect(paymentsSchema.parse({}).seal_only).toBeUndefined();
    expect(paymentsSchema.parse({ seal: true, seal_only: ["openrouter-aaaa1111"] })).toMatchObject({ seal: true, seal_only: ["openrouter-aaaa1111"] });
    expect(paymentsSchema.safeParse({ seal_only: ["Not An Id"] }).success).toBe(false);
  });
});

describe("a seal/current that cannot be used", () => {
  it("writes nothing, and says so once per change of state, never with the document's body", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    h.client.docs.set(CURRENT, { kid: "seal-x", publicKey: "SECRETISH-body-text-that-is-not-base64!" });
    await h.run();
    for (let i = 0; i < 3; i++) {
      h.clock.at += SEAL_CURRENT_EVERY_MS;
      await h.run();
    }
    expect(h.client.count("patch")).toBe(0);
    expect(h.keys.calls.filter((c) => c.op === "get")).toHaveLength(0);
    const said = h.events.filter((e) => e.type === "payments.seal_key");
    expect(said).toEqual([{ level: "warn", type: "payments.seal_key", msg: "seal: no usable public key (the public key is not base64)" }]);
    expect(JSON.stringify(h.events)).not.toContain("SECRETISH");
    // A different fault is a new state, so a new line; then a good key writes the copy.
    h.client.docs.delete(CURRENT);
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    expect(h.events.filter((e) => e.type === "payments.seal_key").map((e) => e.msg)).toEqual(["seal: no usable public key (the public key is not base64)", "seal: no usable public key (no document)"]);
    h.publish("seal-20261209-8d4fb7");
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
  });

  it("treats a refused read of seal/current as a state, with its status", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    h.client.failGet = new BridgeError("firestore", 403, "PERMISSION_DENIED");
    await h.run();
    expect(h.events.filter((e) => e.type === "payments.seal_key").map((e) => e.msg)).toEqual(["seal: no usable public key (read refused (403))"]);
    expect(h.client.count("patch")).toBe(0);
  });

  it("does not stop the deletes that are due", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    h.client.docs.delete(CURRENT);
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: false }, new Date(h.clock.at));
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
  });
});

describe("failures", () => {
  it("counts a refused write with its status and no body, and tries the account again after ten minutes", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    h.client.failPatch = new BridgeError("firestore", 403, "PERMISSION_DENIED");
    await h.run();
    const refused = () => h.events.filter((e) => e.type === "payments.seal_refused");
    expect(refused()).toHaveLength(1);
    expect(refused()[0]).toMatchObject({ level: "warn" });
    expect(refused()[0]!.msg).toBe("the write of openrouter-aaaa1111's sealed copy failed: refused (status 403); 1 in a row; next try in 10 min");
    expect(h.store.paygSealed()).toEqual([]);
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain")).toEqual({ state: "failed", at: null, word: "refused_403" });
    h.clock.at += 60_000;
    await h.run();
    expect(h.client.count("patch")).toBe(1);
    h.client.failPatch = null;
    h.clock.at += SEAL_RETRY_MS;
    await h.run();
    expect(h.client.count("patch")).toBe(2);
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain").state).toBe("sealed");
  });

  it("counts a refused delete, keeps the record, and deletes on the next try", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.run();
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: false }, new Date(h.clock.at));
    h.client.failDelete = new BridgeError("firestore", 500);
    await h.run();
    expect(h.events.find((e) => e.type === "payments.seal_refused")!.msg).toBe("the delete of openrouter-aaaa1111's sealed copy failed: refused (status 500); 1 in a row; next try in 10 min");
    expect(h.store.paygSealed()[0]!.deletedAt).toBeNull();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    h.client.failDelete = null;
    h.clock.at += SEAL_RETRY_MS;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(false);
    expect(h.store.paygSealed()[0]!.deletedAt).not.toBeNull();
  });

  it("names a locked or prompting Keychain, never answers it, and stops the pass", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.add("openrouter-bbbb2222", KEY_B);
    h.keys.failWith = new KeyStoreError("prompt", "the keychain asked for the owner's answer");
    await h.run();
    expect(h.client.count("patch")).toBe(0);
    // One account tried, then the pass stopped: the Keychain would not answer the second either.
    expect(h.keys.calls.filter((c) => c.op === "get")).toHaveLength(1);
    expect(h.events.filter((e) => e.type === "payments.seal_refused")).toHaveLength(1);
    expect(h.events.find((e) => e.type === "payments.seal_refused")!.msg).toContain("keychain_prompt");
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain")).toMatchObject({ state: "failed", word: "keychain_prompt" });
    h.keys.failWith = null;
    h.clock.at += SEAL_RETRY_MS;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    expect(h.client.docs.has(sealedPath("openrouter-bbbb2222"))).toBe(true);
  });

  it("does not seal a Keychain item that no longer matches the account's fingerprint", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.keys.put("openrouter-aaaa1111", KEY_B);
    await h.run();
    expect(h.client.count("patch")).toBe(0);
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain")).toMatchObject({ state: "failed", word: "changed" });
  });

  it("says no_item when the Keychain has none", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.keys.delete("openrouter-aaaa1111");
    await h.run();
    expect(h.sealer.view(h.store.paygAccount("openrouter-aaaa1111")!, "keychain")).toMatchObject({ state: "failed", word: "no_item" });
  });
});

describe("no key is anywhere it must not be", () => {
  it("is in no event, record, call path, error sentence or page word, through writes, a rotation, refusals and deletes", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.add("openrouter-bbbb2222", KEY_B);
    await h.keys.put("env-gemini", KEY_ENV);
    h.client.failPatch = new Error(`boom with ${KEY_A} and ${KEY_B}`);
    await h.run();
    h.client.failPatch = null;
    h.clock.at += SEAL_RETRY_MS;
    await h.run();
    // Opened now, before the rotation below, with the pair the copies were sealed to.
    expect(h.open("openrouter-aaaa1111")!.key).toBe(KEY_A);
    expect(h.open("openrouter-bbbb2222")!.key).toBe(KEY_B);
    h.publish("seal-20261210-77aa01", sodium.crypto_box_keypair().publicKey);
    h.clock.at += SEAL_CURRENT_EVERY_MS;
    await h.run();
    h.client.failDelete = new Error(`nope ${KEY_B}`);
    h.store.updatePaygAccount("openrouter-bbbb2222", { shared: false }, new Date(h.clock.at));
    await h.run();
    h.client.failDelete = null;
    h.clock.at += SEAL_RETRY_MS;
    await h.run();
    expect(h.client.docs.has(sealedPath("openrouter-aaaa1111"))).toBe(true);
    const words = ["openrouter-aaaa1111", "openrouter-bbbb2222"].map((id) => JSON.stringify(h.sealer.view(h.store.paygAccount(id)!, "keychain"))).join(sealedWords({ state: "failed", at: null, word: "refused_403" }));
    for (const key of ALL_KEYS) {
      expect(h.captured()).not.toContain(key);
      expect(words).not.toContain(key);
      expect(JSON.stringify([...h.client.docs.values()])).not.toContain(key);
      expect(h.store.paygSealed().map((r) => JSON.stringify(r)).join("")).not.toContain(key);
    }
    expect(h.events.some((e) => e.type === "payments.seal_refused")).toBe(true);
  });

  it("keeps no key, box or public key in the table the migration makes", () => {
    const store = new Store(":memory:");
    store.setPaygSealed("a", "k", "ab12cd34", "2026-12-09T01:00:00.000Z");
    expect(Object.keys(store.paygSealed()[0]!).sort()).toEqual(["accountId", "deletedAt", "deletedWhy", "fingerprint", "kid", "sealedAt", "unusableSince"].sort());
  });
});

describe("the record (migration 064)", () => {
  it("is in the lock file as an addition, and keeps a row marked rather than losing it", () => {
    expect(readFileSync(new URL("./migrations.lock", import.meta.url), "utf8")).toContain("064-payg-sealed");
    const store = new Store(":memory:");
    store.setPaygSealed("a", "kid1", "ab12cd34", "2026-12-09T01:00:00.000Z");
    store.setPaygUnusableSince("a", "2026-12-09T02:00:00.000Z");
    store.markPaygUnsealed("a", "2026-12-10T03:00:00.000Z", "unusable");
    expect(store.paygSealed()[0]).toMatchObject({ deletedAt: "2026-12-10T03:00:00.000Z", deletedWhy: "unusable", unusableSince: "2026-12-09T02:00:00.000Z" });
    store.setPaygSealed("a", "kid2", "ef56ab78", "2026-12-10T04:00:00.000Z");
    expect(store.paygSealed()[0]).toEqual({ accountId: "a", kid: "kid2", fingerprint: "ef56ab78", sealedAt: "2026-12-10T04:00:00.000Z", deletedAt: null, deletedWhy: null, unusableSince: null });
    store.forgetPaygSealed("a");
    expect(store.paygSealed()).toEqual([]);
  });

  it("survives deleting the account: its row stays until the cloud copy is deleted", () => {
    const store = new Store(":memory:");
    store.insertPaygAccount({ id: "openrouter-aaaa1111", provider: "openrouter", label: "L", fingerprint: "ab12cd34", shared: true, capPerDayUsd: null, kind: "inference" });
    store.setPaygSealed("openrouter-aaaa1111", "kid1", "ab12cd34", "2026-12-09T01:00:00.000Z");
    store.deletePaygAccount("openrouter-aaaa1111");
    expect(store.paygSealed()).toHaveLength(1);
  });
});

describe("the page's words", () => {
  it("says sealed with a time, waiting, off, not shared, a failure's word, and nothing for an .env key", () => {
    const now = Date.parse("2026-12-09T01:10:00.000Z");
    expect(sealedWords({ state: "sealed", at: "2026-12-09T01:05:00.000Z", word: null }, now)).toBe("sealed for the paired service 5 min ago");
    expect(sealedWords({ state: "waiting", at: null, word: null }, now)).toBe("waiting to be sealed");
    expect(sealedWords({ state: "off", at: null, word: null }, now)).toBe("sealing is off");
    expect(sealedWords({ state: "not_shared", at: null, word: null }, now)).toBe("not shared");
    expect(sealedWords({ state: "failed", at: null, word: "keychain_locked" }, now)).toBe("not sealed (keychain locked)");
    expect(sealedWords({ state: "withdrawn", at: null, word: null }, now)).toMatch(/unusable for a day/);
    expect(sealedWords({ state: "local", at: null, word: null }, now)).toBe("");
    expect(sealedWords(undefined, now)).toBe("");
  });

  it("carries the honest sentence of §8.2 beside the switch", () => {
    expect(REVOKE_SENTENCE).toMatch(/has been in the cloud/);
    expect(REVOKE_SENTENCE).toMatch(/revoke the key at the provider/);
    expect(readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8")).toContain("REVOKE_SENTENCE");
  });

  it("shows each state from the pass's own view", async () => {
    const h = harness();
    await h.add("openrouter-aaaa1111", KEY_A);
    await h.add("openrouter-bbbb2222", KEY_B, false);
    const view = (id: string) => h.sealer.view(h.store.paygAccount(id)!, "keychain");
    expect(view("openrouter-aaaa1111").state).toBe("waiting");
    expect(view("openrouter-bbbb2222").state).toBe("not_shared");
    await h.run();
    expect(view("openrouter-aaaa1111")).toEqual({ state: "sealed", at: new Date(NOW0).toISOString(), word: null });
    h.settings.value = { seal: false };
    h.store.updatePaygAccount("openrouter-bbbb2222", { shared: true }, new Date(h.clock.at));
    expect(view("openrouter-bbbb2222").state).toBe("off");
    h.store.updatePaygAccount("openrouter-aaaa1111", { shared: false }, new Date(h.clock.at));
    expect(view("openrouter-aaaa1111").state).toBe("removing");
  });
});

describe("the Firestore client's delete", () => {
  const client = (answer: { status: number; body?: unknown }, seen: { method: string; url: string }[] = []) =>
    new BridgeFirestore({
      projectId: "bloomwinnow",
      region: "us-central1",
      idToken: async () => "tok",
      endpoints: { firestore: "http://fs.test/v1" },
      fetch: (async (url: string, init: { method: string }) => {
        seen.push({ method: init.method, url });
        return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body ?? {} };
      }) as unknown as typeof fetch,
    });

  it("sends DELETE to the document and says it was there", async () => {
    const seen: { method: string; url: string }[] = [];
    expect(await client({ status: 200 }, seen).delete(`users/${OWNER}/bridge/v1/sealed/openrouter-aaaa1111`)).toBe(true);
    expect(seen).toEqual([{ method: "DELETE", url: `http://fs.test/v1/projects/bloomwinnow/databases/(default)/documents/users/${OWNER}/bridge/v1/sealed/openrouter-aaaa1111` }]);
  });

  it("reads a missing document as already gone, and a refusal as a BridgeError with the status", async () => {
    expect(await client({ status: 404, body: { error: { status: "NOT_FOUND" } } }).delete("users/u/bridge/v1/sealed/x")).toBe(false);
    await expect(client({ status: 403, body: { error: { status: "PERMISSION_DENIED" } } }).delete("users/u/bridge/v1/sealed/x")).rejects.toMatchObject({ status: 403 });
  });

  it("counts an answer with no JSON body as a success", async () => {
    const c = new BridgeFirestore({
      projectId: "p",
      region: "r",
      idToken: async () => "t",
      endpoints: { firestore: "http://fs.test/v1" },
      fetch: (async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError("Unexpected end of JSON input")) })) as unknown as typeof fetch,
    });
    expect(await c.delete("users/u/bridge/v1/sealed/x")).toBe(true);
  });
});

describe("the documents", () => {
  it.skipIf(absent("docs/api.md"))("names the sealing in the API reference: the paths, the state words, the events, the switches", () => {
    const docs = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");
    for (const word of ["payments.seal", "seal_only", "payg_sealed", "sealed/{accountId}", "seal/current", "crypto_box_seal", "`sealed`", "`unsealed`", "`seal_refused`", "`seal_key`"]) expect(docs, word).toContain(word);
  });
});
