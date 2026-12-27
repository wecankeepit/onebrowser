/**
 * Sealing the shared keys for bloomwinnow's cloud (payments card P3; contract proposals/payments-profile.md §8.2).
 *
 * bloomwinnow publishes `users/{owner}/bridge/v1/seal/current` = `{kid, publicKey}` (an X25519 public key, base64). For each
 * Keychain account with `shared` on, this writes `users/{owner}/bridge/v1/sealed/{accountId}` = `{kid, box, sealedAt,
 * fingerprint}`, where `box` is a libsodium sealed box (`crypto_box_seal`) of the JSON `{accountId, provider, key, sealedAt}`.
 * The bridge's user may create, update and delete under `sealed/` and may not read it, so **the daemon decides from its own
 * record** (`payg_sealed`, migration 064): a copy is written when none is recorded, the fingerprint changed (PUT …/key), the kid
 * changed (rotation: every copy is resealed within one pass) or `shared` came back on; and deleted when `shared` went off, the
 * account was removed, or the key has been unusable for a day.
 *
 * **Only daemon code handles a value, and only inside `sealOne`.** The key is read from the Keychain when a write is due, sealed,
 * and dropped: it is in memory between the read and the seal, and nowhere else. It is never in a file, the store, an event, a
 * log line, an error sentence or an answer; neither is the box or the public key. Every sentence here is fixed text plus an
 * account id, a kid (bloomwinnow's short label) or an HTTP status.
 *
 * `.env` keys are never sealed: they are not Keychain accounts (`PaygAccounts` lists only the Keychain's), so the pass cannot see
 * them. The pass runs on the bridge's heartbeat and is cheap when nothing changed: the record is compared with the accounts, the
 * Keychain is read only for a write that is due, and `seal/current` is read at most once every five minutes.
 */
import sodium from "libsodium-wrappers";
import type { PaygAccountRow, PaygSealedRow, Store } from "../store/index.ts";
import { fingerprintOf, KeyStoreError, type KeyStore } from "./key-store.ts";

/** `seal/current` is read at most this often. */
export const SEAL_CURRENT_EVERY_MS = 5 * 60_000;
/** After a refused or failed write or delete, the same account waits this long. */
export const SEAL_RETRY_MS = 10 * 60_000;
/** A key unusable this long has its copy deleted. */
export const UNUSABLE_FOR_MS = 24 * 3_600_000;

/** What the pass needs of the Firestore client: the documents API as the bridge's user. */
export interface SealClient {
  get(path: string): Promise<{ data: Record<string, unknown> } | null>;
  patch(path: string, data: Record<string, unknown>): Promise<unknown>;
  delete(path: string): Promise<boolean>;
}

export interface SealConfig {
  seal: boolean;
  seal_only?: string[] | undefined;
}

export type SealStore = Pick<Store, "paygAccounts" | "paygSealed" | "setPaygSealed" | "markPaygUnsealed" | "setPaygUnusableSince" | "forgetPaygSealed">;

export interface SealDeps {
  store: SealStore;
  keys: KeyStore;
  config: () => SealConfig | null;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  now?: () => number;
  /** Card P4 (multi-node §14.3): why this node writes nothing to `sealed/` now (not `job-payments`' holder); absent, it does. */
  blocked?: () => string | null;
  /**
   * Card P4: payments moves between nodes, so a copy is deleted for an unusable key only where this node has that key: a "refused" another
   * node reported of a key this one lacks takes nothing down. Removing an account or turning `shared` off here still deletes.
   */
  shared?: () => boolean;
}

/** The state a key's card shows, in the words the page gives them. */
export type SealState =
  /** Sealed for bloomwinnow, and current. */
  | "sealed"
  /** Shared and in scope, with a copy due (not yet written, or out of date). */
  | "waiting"
  /** A write was tried and failed; `word` says why. */
  | "failed"
  /** Shared, but sealing is off (or the account is not in `seal_only`). */
  | "off"
  /** Not shared, and no copy is in the cloud. */
  | "not_shared"
  /** Not shared, and a copy is still to be deleted. */
  | "removing"
  /** The copy was deleted because the key had been unusable for a day. */
  | "withdrawn"
  /** A `.env` key: never sealed. */
  | "local"
  /** Card P4: no key on this machine: a copy another node wrote is neither written over nor deleted from here. */
  | "no_key";

/**
 * Card P4: the kid of a record that says only "the owner removed this account, or turned its sharing off, on this node, which never had its key":
 * the copy another node wrote is deleted by the usual path. No other record of an account without a key is acted on.
 */
export const DELETE_HERE_KID = "delete-here";

export interface SealView {
  state: SealState;
  /** When the copy now in the cloud was sealed. */
  at: string | null;
  /** For `failed`: the short word. */
  word: string | null;
}

/** A key a check has refused or found out of credit: not a network failure, a locked Keychain or an unproven provider. */
export function unusableNow(account: Pick<PaygAccountRow, "verifiedOk" | "verifiedCode">): boolean {
  return account.verifiedOk === false && (account.verifiedCode === "unauthorized" || account.verifiedCode === "no_credit");
}

export type PublicKeyAnswer = { ok: true; kid: string; publicKey: Uint8Array } | { ok: false; why: string };

/** `seal/current`'s document as a usable public key, or a fixed word for why not. Nothing of the document's content is in the word. */
export async function publicKeyOf(data: Record<string, unknown> | null): Promise<PublicKeyAnswer> {
  if (!data) return { ok: false, why: "no document" };
  const { kid, publicKey } = data;
  if (typeof kid !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(kid)) return { ok: false, why: "no usable kid" };
  if (typeof publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey)) return { ok: false, why: "the public key is not base64" };
  await sodium.ready;
  let bytes: Uint8Array;
  try {
    bytes = sodium.from_base64(publicKey, sodium.base64_variants.ORIGINAL);
  } catch {
    return { ok: false, why: "the public key is not base64" };
  }
  if (bytes.length !== sodium.crypto_box_PUBLICKEYBYTES) return { ok: false, why: "the public key is not 32 bytes" };
  return { ok: true, kid, publicKey: bytes };
}

/** The sealed box (base64) of `{accountId, provider, key, sealedAt}` for a public key. The plaintext bytes are wiped after. */
export async function sealBox(publicKey: Uint8Array, parts: { accountId: string; provider: string; key: string; sealedAt: string }): Promise<string> {
  await sodium.ready;
  const plain = sodium.from_string(JSON.stringify({ accountId: parts.accountId, provider: parts.provider, key: parts.key, sealedAt: parts.sealedAt }));
  try {
    return sodium.to_base64(sodium.crypto_box_seal(plain, publicKey), sodium.base64_variants.ORIGINAL);
  } finally {
    sodium.memzero(plain);
  }
}

interface Failure {
  word: string;
  count: number;
  retryAt: number;
}

export class Sealer {
  readonly #deps: SealDeps;
  #current: { at: number; answer: PublicKeyAnswer } | null = null;
  /** The last state said about `seal/current`, so a state is one event, not one per beat. */
  #keySaid: string | null = null;
  readonly #failed = new Map<string, Failure>();
  #running = false;

  constructor(deps: SealDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now ? this.#deps.now() : Date.now();
  }

  /** The kid copies are sealed to now, while `seal/current` has been read and is usable; else null. */
  currentKid(): string | null {
    return this.#current?.answer.ok ? this.#current.answer.kid : null;
  }

  /** What a key's card shows. `source` `env` is a key that is never sealed. */
  view(account: Pick<PaygAccountRow, "id" | "shared" | "fingerprint">, source: "keychain" | "env"): SealView {
    if (source === "env") return { state: "local", at: null, word: null };
    const row = this.#deps.store.paygSealed().find((r) => r.accountId === account.id) ?? null;
    const live = row && !row.deletedAt ? row : null;
    if (account.fingerprint === "" && live?.kid !== DELETE_HERE_KID) return { state: "no_key", at: null, word: null };
    if (!account.shared) return { state: live ? "removing" : "not_shared", at: null, word: null };
    const config = this.#deps.config();
    if (!config?.seal || (config.seal_only && !config.seal_only.includes(account.id))) return live ? this.#viewOf(live, account) : { state: "off", at: null, word: null };
    if (row?.deletedAt && row.deletedWhy === "unusable") return { state: "withdrawn", at: null, word: null };
    const failure = this.#failed.get(account.id);
    if (failure) return { state: "failed", at: live?.sealedAt ?? null, word: failure.word };
    if (!live) return { state: "waiting", at: null, word: null };
    return this.#viewOf(live, account);
  }

  #viewOf(row: PaygSealedRow, account: Pick<PaygAccountRow, "fingerprint">): SealView {
    const kid = this.currentKid();
    const current = row.fingerprint === account.fingerprint && (kid === null || row.kid === kid);
    return { state: current ? "sealed" : "waiting", at: row.sealedAt, word: null };
  }

  /**
   * One pass: deletes that are due, then writes that are due. Never throws; a refusal is a counted event and the account waits
   * ten minutes. Two passes never overlap. Deletes run whatever `payments.seal` says: a copy the owner turned off is taken
   * down even while sealing is switched off.
   */
  async pass(client: SealClient, owner: string): Promise<void> {
    if (this.#running || this.#deps.blocked?.()) return;
    this.#running = true;
    try {
      await this.#pass(client, owner);
    } catch {
      // A failure outside the per-account steps (the store) is looked at again on the next beat.
    } finally {
      this.#running = false;
    }
  }

  async #pass(client: SealClient, owner: string): Promise<void> {
    const config = this.#deps.config();
    const now = this.#now();
    const accounts = new Map(this.#deps.store.paygAccounts().map((a) => [a.id, a]));
    let records = this.#deps.store.paygSealed();

    // How long each live copy's key has been unusable (the check results are the account's own: a refusal or no credit).
    for (const r of records) {
      const account = accounts.get(r.accountId);
      if (!account || r.deletedAt) continue;
      if (unusableNow(account) && !r.unusableSince) this.#deps.store.setPaygUnusableSince(r.accountId, new Date(now).toISOString());
      else if (!unusableNow(account) && r.unusableSince) this.#deps.store.setPaygUnusableSince(r.accountId, null);
    }
    records = this.#deps.store.paygSealed();

    for (const r of records) {
      if (r.deletedAt) continue;
      const account = accounts.get(r.accountId);
      const why = !account ? "removed" : !account.shared ? "shared off" : r.unusableSince && now - Date.parse(r.unusableSince) >= UNUSABLE_FOR_MS ? "unusable" : null;
      // An account with no key here: only the owner's own act on this node takes its copy down.
      if (account?.fingerprint === "" && r.kid !== DELETE_HERE_KID) continue;
      if (why === "unusable" && this.#deps.shared?.() && !(await this.#hasKey(r.accountId))) continue;
      if (why) await this.#unseal(client, owner, r.accountId, why, now);
    }

    if (!config?.seal) return;
    const wanted = [...accounts.values()].filter((a) => a.fingerprint !== "" && a.shared && (!config.seal_only || config.seal_only.includes(a.id)));
    if (wanted.length === 0) return;

    const key = await this.#publicKey(client, owner, now);
    if (!key.ok) return;

    records = this.#deps.store.paygSealed();
    for (const account of wanted) {
      const row = records.find((r) => r.accountId === account.id) ?? null;
      const live = row && !row.deletedAt ? row : null;
      if (unusableNow(account) && !live) continue;
      if (live && live.fingerprint === account.fingerprint && live.kid === key.kid) continue;
      if (this.#waiting(account.id, now)) continue;
      const stop = await this.#seal(client, owner, account, key, now);
      if (stop) break;
    }
  }

  /** Whether this node's key store has the account's key; a store that does not answer says no. The value is dropped at once. */
  async #hasKey(id: string): Promise<boolean> {
    try {
      return (await this.#deps.keys.get(id)) !== null;
    } catch {
      return false;
    }
  }

  #waiting(id: string, now: number): boolean {
    const failure = this.#failed.get(id);
    return !!failure && now < failure.retryAt;
  }

  /** `seal/current`, read at most once every five minutes; a state that cannot be used is one warn event per change of state. */
  async #publicKey(client: SealClient, owner: string, now: number): Promise<PublicKeyAnswer> {
    if (this.#current && now - this.#current.at < SEAL_CURRENT_EVERY_MS) return this.#current.answer;
    let answer: PublicKeyAnswer;
    try {
      answer = await publicKeyOf((await client.get(`users/${owner}/bridge/v1/seal/current`))?.data ?? null);
    } catch (error) {
      answer = { ok: false, why: `read refused (${statusWord(error)})` };
    }
    this.#current = { at: now, answer };
    if (answer.ok) this.#keySaid = null;
    else if (this.#keySaid !== answer.why) {
      this.#keySaid = answer.why;
      this.#deps.record({ level: "warn", type: "payments.seal_key", msg: `seal: no usable public key (${answer.why})` });
    }
    return answer;
  }

  /** Seal and write one account's copy. Whether the pass should stop (the Keychain would not answer). */
  async #seal(client: SealClient, owner: string, account: PaygAccountRow, key: { kid: string; publicKey: Uint8Array }, now: number): Promise<boolean> {
    let box: string;
    let fingerprint: string;
    const sealedAt = new Date(now);
    try {
      let value: string | null;
      try {
        value = await this.#deps.keys.get(account.id);
      } catch (error) {
        const word = error instanceof KeyStoreError ? `keychain_${error.code}` : "keychain_failed";
        this.#fail(account.id, word, now, "write");
        return error instanceof KeyStoreError && (error.code === "locked" || error.code === "prompt" || error.code === "denied");
      }
      if (value === null) {
        this.#fail(account.id, "no_item", now, "write");
        return false;
      }
      fingerprint = fingerprintOf(value);
      if (fingerprint !== account.fingerprint) {
        // The Keychain item and the row disagree for the moment (a key being replaced): nothing is sealed from a half-made change.
        this.#fail(account.id, "changed", now, "write");
        return false;
      }
      box = await sealBox(key.publicKey, { accountId: account.id, provider: account.provider, key: value, sealedAt: sealedAt.toISOString() });
      value = null;
    } catch {
      this.#fail(account.id, "seal_failed", now, "write");
      return false;
    }
    // The hold may have gone while the key was read.
    if (this.#deps.blocked?.()) return true;
    try {
      await client.patch(`users/${owner}/bridge/v1/sealed/${account.id}`, { kid: key.kid, box, sealedAt, fingerprint });
    } catch (error) {
      this.#fail(account.id, `refused_${statusWord(error)}`, now, "write", statusWord(error));
      return false;
    }
    this.#failed.delete(account.id);
    this.#deps.store.setPaygSealed(account.id, key.kid, fingerprint, sealedAt.toISOString());
    this.#deps.record({ level: "info", type: "payments.sealed", msg: `sealed ${account.id} (kid ${key.kid})` });
    return false;
  }

  async #unseal(client: SealClient, owner: string, accountId: string, why: "removed" | "shared off" | "unusable", now: number): Promise<void> {
    if (this.#waiting(accountId, now) || this.#deps.blocked?.()) return;
    try {
      await client.delete(`users/${owner}/bridge/v1/sealed/${accountId}`);
    } catch (error) {
      this.#fail(accountId, `refused_${statusWord(error)}`, now, "delete", statusWord(error));
      return;
    }
    this.#failed.delete(accountId);
    if (why === "removed") this.#deps.store.forgetPaygSealed(accountId);
    else this.#deps.store.markPaygUnsealed(accountId, new Date(now).toISOString(), why === "unusable" ? "unusable" : "shared_off");
    this.#deps.record({ level: "info", type: "payments.unsealed", msg: `unsealed ${accountId} (${why === "unusable" ? "unusable for more than a day" : why === "removed" ? "the account was removed" : "shared turned off"})` });
  }

  /** A failed write or delete: a counted event with the status or word and no body, and ten minutes before the account is tried again. */
  #fail(accountId: string, word: string, now: number, op: "write" | "delete", status?: string): void {
    const count = (this.#failed.get(accountId)?.count ?? 0) + 1;
    this.#failed.set(accountId, { word, count, retryAt: now + SEAL_RETRY_MS });
    const what = status !== undefined ? `refused (status ${status})` : word;
    this.#deps.record({ level: "warn", type: "payments.seal_refused", msg: `the ${op} of ${accountId}'s sealed copy failed: ${what}; ${count} in a row; next try in ${SEAL_RETRY_MS / 60_000} min` });
  }
}

/** The status of a refused request, or a fixed word; never the error's own text. */
function statusWord(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" || (typeof status === "string" && /^[A-Za-z0-9_]{1,20}$/.test(status)) ? String(status) : "unknown";
}
