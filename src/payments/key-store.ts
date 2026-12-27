/**
 * Where a pay-per-use key's value lives (payments card P1, plan 3b3a8e2): one interface, the macOS Keychain behind it in
 * `keychain.ts`, and a fake in memory for tests.
 *
 * **Only daemon code handles a value.** It arrives on the entry form's request, is hashed and handed to the store, and
 * is not kept: not in the table, not in an event, not in a log line, not in an error sentence. Every sentence here is
 * fixed text; none is built from a value or from a tool's own error output.
 */
import { createHash } from "node:crypto";

/** A catalog id (`providers.ts`), `other:<name>`, or a bare `other`. */
export type PaygProvider = string;

/** The Keychain service every account's item is filed under; the account name is the account's id. */
export const PAYG_SERVICE = "onebrowser.payg";

export type KeyStoreErrorCode =
  /** The keychain is locked, or the session cannot show a prompt: `security` was told no interaction is allowed. On Linux (card L2) also a Secret Service call that timed out: a locked collection is waiting for a password. */
  | "locked"
  /** The keychain asked for the owner's answer (a prompt) and nobody gave it; the call was ended, not answered. */
  | "prompt"
  /** The keychain refused this program the item. */
  | "denied"
  /** The `security` tool is missing or could not be run. On Linux (card L2): `secret-tool` is missing, or no Secret Service answers on the session bus. */
  | "unavailable"
  /** Any other refusal; the exit code is in the sentence, the tool's own words are not. */
  | "failed";

export class KeyStoreError extends Error {
  readonly code: KeyStoreErrorCode;
  constructor(code: KeyStoreErrorCode, message: string) {
    super(message);
    this.name = "KeyStoreError";
    this.code = code;
  }
}

/** Why a value is refused before it goes anywhere; a fixed sentence per case, none quoting the value. */
export class KeyValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyValueError";
  }
}

export interface KeyStore {
  /** Store or replace the value for an account. */
  put(accountId: string, value: string): Promise<void>;
  /** The value, or null when no item exists. Kept in memory by the caller only. */
  get(accountId: string): Promise<string | null>;
  /** Remove the item; whether one existed. */
  delete(accountId: string): Promise<boolean>;
}

export const ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const KEY_MIN = 8;
const KEY_MAX = 512;

/**
 * The characters a key may carry. Every provider's keys are printable ASCII without spaces or quotes (`sk-or-v1-…`,
 * `sk-ant-…`, `AIza…`); the Keychain entry is typed to `security -i`, whose parser reads quotes and backslashes, so the
 * few characters that need escaping are refused rather than escaped. A refusal says so, and the key can be entered in
 * another form by the provider.
 */
const KEY_CHARS = /^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]+$/;

/** Refuse a value the store cannot carry safely; returns the value unchanged when it is fine. */
export function checkKeyValue(value: unknown): string {
  if (typeof value !== "string") throw new KeyValueError("the key must be text");
  if (/[\x00-\x1f\x7f]/.test(value)) throw new KeyValueError("the key has a line break or control character in it; paste only the key");
  if (value !== value.trim()) throw new KeyValueError("the key has a space at its start or end; paste only the key");
  if (value.length < KEY_MIN) throw new KeyValueError(`the key is shorter than ${KEY_MIN} characters`);
  if (value.length > KEY_MAX) throw new KeyValueError(`the key is longer than ${KEY_MAX} characters`);
  if (!KEY_CHARS.test(value)) throw new KeyValueError("the key has a space, quote, backslash or non-ASCII character in it, which the Keychain entry cannot carry safely");
  return value;
}

/** The first 8 hex characters of the value's SHA-256: enough to tell two keys apart, not to find one. */
export function fingerprintOf(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 8);
}

/** A Keychain in memory, for tests and for a daemon with payments switched off. */
export class MemoryKeyStore implements KeyStore {
  readonly #items = new Map<string, string>();
  /** Set to make the next call fail as the Keychain would. */
  failWith: KeyStoreError | null = null;
  readonly calls: { op: "put" | "get" | "delete"; accountId: string }[] = [];

  async put(accountId: string, value: string): Promise<void> {
    this.calls.push({ op: "put", accountId });
    this.#check(accountId);
    this.#items.set(accountId, value);
  }
  async get(accountId: string): Promise<string | null> {
    this.calls.push({ op: "get", accountId });
    this.#check(accountId);
    return this.#items.get(accountId) ?? null;
  }
  async delete(accountId: string): Promise<boolean> {
    this.calls.push({ op: "delete", accountId });
    this.#check(accountId);
    return this.#items.delete(accountId);
  }
  has(accountId: string): boolean {
    return this.#items.has(accountId);
  }
  get size(): number {
    return this.#items.size;
  }
  #check(accountId: string): void {
    if (!ACCOUNT_ID.test(accountId)) throw new KeyStoreError("failed", "the account id is not one the Keychain entry accepts");
    if (this.failWith) throw this.failWith;
  }
}
