/**
 * The pay-per-use accounts (payments card P1): the table's rows and the Keychain's items kept together, and every
 * refusal in fixed words. The key's value passes through `create` and `replaceKey` and is not kept: it is hashed for
 * the fingerprint and handed to the `KeyStore`; nothing here puts it in a row, an event or a sentence.
 */
import { randomBytes } from "node:crypto";
import type { PaygAccountRow, Store } from "../store/index.ts";
import { checkKeyValue, fingerprintOf, KeyStoreError, KeyValueError, type KeyStore, type PaygProvider } from "./key-store.ts";
import { isProviderId, providerById, sameProvider, type ProviderKind } from "./providers.ts";

export const LABEL_MAX = 60;
export const CAP_MAX_USD = 100_000;

export class AccountError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AccountError";
    this.status = status;
    this.code = code;
  }
}

/** What a client sees of an account: never a value, never part of one. */
export interface PaygAccount {
  id: string;
  provider: PaygProvider;
  label: string;
  fingerprint: string;
  shared: boolean;
  capPerDayUsd: number | null;
  createdAt: string;
  updatedAt: string;
  verifiedAt: string | null;
  verifiedOk: boolean | null;
  /** Why the last check failed, as a short word. */
  verifiedCode: string | null;
  /** Dollars the provider says are left, where it says. */
  creditLeftUsd: number | null;
  /** What the key is for: a model (inference), a search API or media. */
  kind: "inference" | "search" | "media";
  /** Card P4: the account is held by another node's key: there is no key on this machine (its row's fingerprint is empty). */
  noKey?: boolean;
}

export interface AccountDeps {
  store: Store;
  keys: KeyStore;
  record?: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  now?: () => Date;
  newId?: (provider: PaygProvider) => string;
  /** A key was entered or replaced: a check is due now. Called after the row is written; not awaited. */
  onKey?: (id: string) => void;
  /** Card P4 (multi-node §14.3): the owner removed an account or turned its sharing off, here. `noKey`: this node had no key for it. */
  /** Card NK3: which copies came from where (key-copies.ts), told of every key typed here and every account removed here. */
  copies?: { entered(id: string, print: string): void; removedHere(id: string): void; alone<T>(id: string, work: () => Promise<T>): Promise<T> };
  onOwnerAct?: (act: { id: string; what: "removed" | "unshared" | "shared"; noKey: boolean }) => void;
  /** Card OS1: what `shared` is for a key added without saying (`payments.keys_shared_by_default`, read live). Absent, false. */
  sharedByDefault?: () => boolean;
}

const view = (row: PaygAccountRow): PaygAccount => ({ ...row, provider: row.provider as PaygProvider, ...(row.fingerprint === "" ? { noKey: true } : {}) });

function labelOf(value: unknown): string {
  if (typeof value !== "string") throw new AccountError(400, "bad_label", "the label must be text");
  const label = value.trim();
  if (label === "") throw new AccountError(400, "bad_label", "the label cannot be empty");
  if (label.length > LABEL_MAX) throw new AccountError(400, "bad_label", `the label is longer than ${LABEL_MAX} characters`);
  if (/[\x00-\x1f\x7f]/.test(label)) throw new AccountError(400, "bad_label", "the label has a control character in it");
  return label;
}

/** A cap in US dollars a day: a number, or null/empty for none. A form sends it as text. */
function capOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > CAP_MAX_USD) throw new AccountError(400, "bad_cap", `the daily cap must be a number of dollars from 0 to ${CAP_MAX_USD}, or empty for none`);
  return Math.round(n * 100) / 100;
}

/** A catalog provider's kind is the catalog's; a provider of the owner's own naming takes the kind the owner gives (a model API by default). */
function kindOf(provider: string, value: unknown): ProviderKind {
  const known = providerById(provider);
  if (known) return known.kind;
  if (value === undefined || value === null || value === "") return "inference";
  if (value === "inference" || value === "search" || value === "media") return value;
  throw new AccountError(400, "bad_kind", "the kind must be inference, search or media");
}

function sharedOf(value: unknown): boolean {
  if (value === true || value === "true" || value === "on" || value === "1") return true;
  if (value === false || value === "false" || value === "off" || value === "0") return false;
  throw new AccountError(400, "bad_shared", "shared must be true or false");
}

function providerOf(value: unknown): PaygProvider {
  if (isProviderId(value)) return value;
  throw new AccountError(400, "bad_provider", "the provider must be one of the catalog's ids, or other:<a name for it>");
}

/** A refusal of a value or of the Keychain, in fixed words. */
function keyFailure(error: unknown): never {
  if (error instanceof KeyValueError) throw new AccountError(400, "bad_key", error.message);
  if (error instanceof KeyStoreError) {
    const status = error.code === "failed" ? 502 : 503;
    throw new AccountError(status, `keychain_${error.code}`, error.message);
  }
  throw new AccountError(502, "keychain_failed", "the Keychain could not be used");
}

export class PaygAccounts {
  readonly #deps: AccountDeps;
  constructor(deps: AccountDeps) {
    this.#deps = deps;
  }

  list(): PaygAccount[] {
    return this.#deps.store.paygAccounts().map(view);
  }

  get(id: string): PaygAccount {
    const row = this.#deps.store.paygAccount(id);
    if (!row) throw new AccountError(404, "no_such_account", "there is no such account");
    return view(row);
  }

  /** What a provider check said, for the row. */
  recordCheck(id: string, result: { ok: boolean; code: string | null; creditLeftUsd: number | null }, at: Date): void {
    this.#deps.store.setPaygCheck(id, result, at);
  }

  /** Store a new key and its row. Answers with the account, whose fingerprint is all the key it shows. */
  async create(input: { provider?: unknown; label?: unknown; key?: unknown; capPerDayUsd?: unknown; shared?: unknown; kind?: unknown; separate?: unknown }): Promise<PaygAccount> {
    const provider = providerOf(input.provider);
    const label = labelOf(input.label);
    const kind = kindOf(provider, input.kind);
    const cap = capOf(input.capPerDayUsd);
    const shared = input.shared === undefined ? (this.#deps.sharedByDefault?.() ?? false) : sharedOf(input.shared);
    let value: string;
    try {
      value = checkKeyValue(input.key);
    } catch (error) {
      return keyFailure(error);
    }
    // Card P4: a key is never attached to an account by guesswork, and a second account is never made by mistake beside one that waits for its key.
    const waiting = this.#deps.store.paygAccounts().filter((a) => sameProvider(a.provider, provider) && a.fingerprint === "");
    if (waiting.length > 0 && input.separate !== true) {
      throw new AccountError(409, "no_key_here", `${waiting.map((a) => `"${a.label}" (${a.id})`).join(", ")} of this provider ${waiting.length === 1 ? "has" : "have"} no key on this machine: enter the key on the account it belongs to, or say it is a separate new account`);
    }
    const fingerprint = fingerprintOf(value);
    const twin = this.#deps.store.paygAccounts().find((a) => sameProvider(a.provider, provider) && a.fingerprint === fingerprint);
    if (twin) throw new AccountError(409, "duplicate_key", `this key is already stored, as "${twin.label}"; replace its key there instead`);
    const id = (this.#deps.newId ?? ((p) => `${p.startsWith("other") ? "other" : p}-${randomBytes(4).toString("hex")}`))(provider);
    try {
      await this.#deps.keys.put(id, value);
    } catch (error) {
      return keyFailure(error);
    }
    try {
      const row = this.#deps.store.insertPaygAccount({ id, provider, label, fingerprint, shared, capPerDayUsd: cap, kind }, this.#now());
      this.#deps.record?.({ level: "info", type: "payments.account_added", msg: `account ${id} added (${provider}), ${shared ? "shared" : "not shared"}` });
      this.#deps.copies?.entered(id, fingerprint);
      this.#deps.onKey?.(id);
      return view(row);
    } catch {
      // A row that could not be written must not leave an item nobody lists.
      await this.#deps.keys.delete(id).catch(() => undefined);
      throw new AccountError(500, "store_failed", "the account could not be recorded; the key was not kept");
    }
  }

  update(id: string, change: { label?: unknown; capPerDayUsd?: unknown; shared?: unknown }): PaygAccount {
    const next: { label?: string; capPerDayUsd?: number | null; shared?: boolean } = {};
    if (change.label !== undefined) next.label = labelOf(change.label);
    if (change.capPerDayUsd !== undefined) next.capPerDayUsd = capOf(change.capPerDayUsd);
    if (change.shared !== undefined) next.shared = sharedOf(change.shared);
    if (Object.keys(next).length === 0) throw new AccountError(400, "nothing_to_change", "send a label, a capPerDayUsd or shared");
    const row = this.#deps.store.updatePaygAccount(id, next, this.#now());
    if (!row) throw new AccountError(404, "no_such_account", "there is no such account");
    if (next.shared !== undefined) this.#deps.onOwnerAct?.({ id, what: next.shared ? "shared" : "unshared", noKey: row.fingerprint === "" });
    if (next.shared !== undefined) this.#deps.record?.({ level: "info", type: "payments.account_changed", msg: `account ${id} is now ${next.shared ? "shared" : "not shared"}` });
    return view(row);
  }

  replaceKey(id: string, key: unknown): Promise<PaygAccount> {
    return this.#alone(id, () => this.#replaceKey(id, key));
  }

  /** Card NK3: not while a key from another machine is being written for this account. */
  #alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.#deps.copies ? this.#deps.copies.alone(id, work) : work();
  }

  async #replaceKey(id: string, key: unknown): Promise<PaygAccount> {
    const existing = this.#deps.store.paygAccount(id);
    if (!existing) throw new AccountError(404, "no_such_account", "there is no such account");
    let value: string;
    try {
      value = checkKeyValue(key);
    } catch (error) {
      return keyFailure(error);
    }
    const fingerprint = fingerprintOf(value);
    if (fingerprint === existing.fingerprint) throw new AccountError(409, "same_key", "that is the key already stored for this account");
    const twin = this.#deps.store.paygAccounts().find((a) => a.id !== id && sameProvider(a.provider, existing.provider) && a.fingerprint === fingerprint);
    if (twin) throw new AccountError(409, "duplicate_key", `this key is already stored, as "${twin.label}"`);
    try {
      await this.#deps.keys.put(id, value);
    } catch (error) {
      return keyFailure(error);
    }
    // Card P4: entering the key on an account that had none here changes no field the nodes share, so the row is not made newer: an edit another
    // node made meanwhile (a tighter cap) still wins.
    const row = this.#deps.store.replacePaygFingerprint(id, fingerprint, existing.fingerprint === "" ? new Date(existing.updatedAt) : this.#now());
    if (!row) throw new AccountError(404, "no_such_account", "there is no such account");
    this.#deps.record?.({ level: "info", type: "payments.key_replaced", msg: `account ${id} has a new key` });
    this.#deps.copies?.entered(id, fingerprint);
    this.#deps.onKey?.(id);
    return view(row);
  }

  /** Remove the item and the row; the sentence says whether the provider's key still needs revoking. */
  remove(id: string): Promise<{ id: string; removed: true; message: string }> {
    return this.#alone(id, () => this.#remove(id));
  }

  async #remove(id: string): Promise<{ id: string; removed: true; message: string }> {
    const existing = this.#deps.store.paygAccount(id);
    if (!existing) throw new AccountError(404, "no_such_account", "there is no such account");
    try {
      await this.#deps.keys.delete(id);
    } catch (error) {
      return keyFailure(error);
    }
    this.#deps.store.deletePaygAccount(id);
    this.#deps.copies?.removedHere(id);
    this.#deps.onOwnerAct?.({ id, what: "removed", noKey: existing.fingerprint === "" });
    this.#deps.record?.({ level: "info", type: "payments.account_removed", msg: `account ${id} removed (${existing.provider})` });
    const message = existing.shared
      ? "removed on every machine: from this one's key store and from the list, and a copy sent to another machine goes once that machine has heard of it. This key was shared with the cloud: any sealed copy there is deleted at the next heartbeat, but a key once sealed has been in the cloud, so revoke it at the provider as well."
      : "removed on every machine: from this one's key store and from the list, and a copy sent to another machine goes once that machine has heard of it. If the key is no longer wanted anywhere, revoke it at the provider too.";
    return { id, removed: true, message };
  }

  #now(): Date {
    return this.#deps.now ? this.#deps.now() : new Date();
  }
}
