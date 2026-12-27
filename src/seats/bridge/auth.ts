/**
 * The bloomwinnow bridge's identity (card t1, commit 1; plans b69d2f9 and 03558d3; contract b4ec0cc, 9e5cd30, 752fe95):
 * an anonymous Firebase Auth account in project bloomwinnow, signed up once and resumed after every restart from an
 * owner-only file, by Firebase Auth's own REST endpoints (plain HTTPS: the client package keeps its auth in memory in
 * Node, and firebase-admin cannot act as an end user under the project's rules).
 *
 *   sign up:  POST identitytoolkit …/accounts:signUp?key=…   {returnSecureToken: true} → {localId, idToken, refreshToken}
 *   resume:   POST securetoken …/token?key=…                  grant_type=refresh_token  → {user_id, id_token, refresh_token}
 *
 * The file (BRIDGE_AUTH_FILE) holds {uid, refreshToken, ownerUid, pairedAt}, mode 0600, and a looser one is refused.
 * The ID token lives in memory and is refreshed five minutes before it expires; a rotated refresh token is written
 * back. A refusal of the refresh token (TOKEN_EXPIRED, USER_DISABLED, USER_NOT_FOUND, INVALID_REFRESH_TOKEN) is
 * "uid lost, pair again": the file is kept as it was, renamed `.lost`, and the caller raises its row.
 *
 * The apiKey rides in request addresses, so no address is ever put in an error: errors name the service and the
 * status only (the manager's addition, plan 03558d3). Nothing here logs.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { parseJsonSafely } from "../../config/safe-parse.ts";
import { failureKind, type FailureKind } from "../../policy/reach.ts";
import { host } from "../../host/index.ts";

export const AUTH_ENDPOINTS = {
  identity: "https://identitytoolkit.googleapis.com/v1",
  token: "https://securetoken.googleapis.com/v1",
} as const;

/** What the file holds. */
export interface BridgeIdentity {
  uid: string;
  refreshToken: string;
  /** Set at pairing (commit 2); null before. */
  ownerUid: string | null;
  pairedAt: string | null;
}

/** A call to a service that did not answer as asked: the service and its status, never the address. */
/**
 * Card N4 (contract multi-node §10.11): a node other than the mini was not given a pairing code, because bloomwinnow's `bridgeHello` did not
 * say it understood the node (so pairing it would replace the mini's pairing). The words are the owner's to read; no code is in them.
 */
export const PAIR_REFUSED_MESSAGE = "the pairing service does not yet pair more than one computer; pairing this node now would replace the mini's pairing. Nothing was paired.";
export class PairRefused extends Error {
  constructor() {
    super(PAIR_REFUSED_MESSAGE);
    this.name = "PairRefused";
  }
}

export class BridgeError extends Error {
  readonly service: string;
  readonly status: number | "unreachable";
  readonly code: string | null;
  /** `kind`: how a call that got no answer failed, in `failureKind`'s fixed words, behind the words that stood here before. */
  constructor(service: string, status: number | "unreachable", code: string | null = null, kind: FailureKind | null = null) {
    super(`${service}: ${status}${code ? ` ${code}` : ""}${kind ? `, ${kind}` : ""}`);
    this.name = "BridgeError";
    this.service = service;
    this.status = status;
    this.code = code;
  }
}

/** The refresh token was refused: the uid is lost, and pairing again is the remedy. */
export class BridgeLost extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`the bridge's identity was refused (${code}): pair again`);
    this.name = "BridgeLost";
    this.code = code;
  }
}

/** The refusals of a refresh token that mean the account or its token is gone (Firebase Auth's REST error codes). */
export const LOST_CODES = new Set(["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"]);
/** How long before its expiry an ID token is refreshed. */
export const REFRESH_EARLY_MS = 5 * 60_000;

export interface BridgeAuthOptions {
  apiKey: string;
  /** BRIDGE_AUTH_FILE in the daemon; a scratch path in tests. */
  file: string;
  endpoints?: { identity: string; token: string };
  fetch?: typeof fetch;
  now?: () => number;
}

export class BridgeAuth {
  readonly #options: BridgeAuthOptions;
  #identity: BridgeIdentity | null = null;
  #idToken: { value: string; expiresAt: number } | null = null;
  #refreshing: Promise<void> | null = null;

  constructor(options: BridgeAuthOptions) {
    this.#options = options;
  }

  get identity(): BridgeIdentity | null {
    return this.#identity ? { ...this.#identity } : null;
  }

  /** The file's identity resumed (one refresh), or, with no file, a new anonymous account written to it. */
  async signIn(): Promise<BridgeIdentity> {
    const stored = readIdentity(this.#options.file);
    if (stored) {
      this.#identity = stored;
      await this.#refresh();
      return this.identity!;
    }
    const answer = await this.#post("identitytoolkit", `${this.#endpoints().identity}/accounts:signUp`, JSON.stringify({ returnSecureToken: true }), "application/json");
    const uid = stringOf(answer, "localId");
    const refreshToken = stringOf(answer, "refreshToken");
    const idToken = stringOf(answer, "idToken");
    if (!uid || !refreshToken || !idToken) throw new BridgeError("identitytoolkit", 200, "an answer without an account");
    this.#identity = { uid, refreshToken, ownerUid: null, pairedAt: null };
    this.#idToken = { value: idToken, expiresAt: this.#now() + seconds(answer, "expiresIn") * 1000 };
    writeIdentity(this.#options.file, this.#identity);
    return this.identity!;
  }

  /** An ID token good for at least REFRESH_EARLY_MS: the one held, or a refreshed one. */
  async idToken(): Promise<string> {
    if (!this.#identity) throw new Error("the bridge has not signed in");
    if (!this.#idToken || this.#idToken.expiresAt - this.#now() < REFRESH_EARLY_MS) {
      // Card ST1: one refresh for all who ask meanwhile (a stop releases every hold at the same time).
      this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = null));
      await this.#refreshing;
    }
    return this.#idToken!.value;
  }

  /** A refresh now, whatever the token's age: after pairing, so the bridge claim is in it (contract 9e5cd30, note 2). */
  async refreshNow(): Promise<void> {
    await this.#refresh();
  }

  /**
   * The identity given up: the pairing is gone on bloomwinnow's side (bridges/{uid} not found after a refused write,
   * card t1 commit 4). The file is kept as `.lost`, as after a refused refresh, and the caller raises its row.
   */
  forget(code: string): BridgeLost {
    loseIdentity(this.#options.file);
    this.#identity = null;
    this.#idToken = null;
    return new BridgeLost(code);
  }

  /** Card OS1: the identity given up without a fault (a claim nobody said yes to). The file is kept as `.lost`. */
  discard(): void {
    loseIdentity(this.#options.file);
    this.#identity = null;
    this.#idToken = null;
  }

  /**
   * "Disconnect": the account itself is ended (Firebase Auth's `accounts:delete`, which an account may ask for itself), so that nothing that was kept of it anywhere can still
   * speak for this computer, and the file goes. Whether the service was told; the file goes either way.
   */
  async end(): Promise<boolean> {
    let told = false;
    try {
      if (!this.#identity) this.#identity = readIdentity(this.#options.file);
      if (this.#identity) {
        await this.#post("identitytoolkit", `${this.#endpoints().identity}/accounts:delete`, JSON.stringify({ idToken: await this.idToken() }), "application/json");
        told = true;
      }
    } catch (error) {
      // An account that is gone already needs no telling.
      told = error instanceof BridgeLost || (error instanceof BridgeError && error.code === "USER_NOT_FOUND");
    }
    for (const file of [this.#options.file, `${this.#options.file}.lost`]) rmSync(file, { force: true });
    this.#identity = null;
    this.#idToken = null;
    return told;
  }

  /** The pairing, written to the file beside the identity. */
  setOwner(ownerUid: string, pairedAt: string): void {
    if (!this.#identity) throw new Error("the bridge has not signed in");
    this.#identity = { ...this.#identity, ownerUid, pairedAt };
    writeIdentity(this.#options.file, this.#identity);
  }

  async #refresh(): Promise<void> {
    const identity = this.#identity!;
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: identity.refreshToken }).toString();
    let answer: Record<string, unknown>;
    try {
      answer = await this.#post("securetoken", `${this.#endpoints().token}/token`, body, "application/x-www-form-urlencoded");
    } catch (error) {
      if (error instanceof BridgeError && error.code && LOST_CODES.has(error.code)) {
        loseIdentity(this.#options.file);
        this.#identity = null;
        this.#idToken = null;
        throw new BridgeLost(error.code);
      }
      throw error;
    }
    const uid = stringOf(answer, "user_id");
    const idToken = stringOf(answer, "id_token");
    const refreshToken = stringOf(answer, "refresh_token");
    if (!idToken || !refreshToken) throw new BridgeError("securetoken", 200, "an answer without a token");
    if (uid && uid !== identity.uid) throw new BridgeError("securetoken", 200, "an answer for another account");
    this.#idToken = { value: idToken, expiresAt: this.#now() + seconds(answer, "expires_in") * 1000 };
    if (refreshToken !== identity.refreshToken) {
      this.#identity = { ...identity, refreshToken };
      writeIdentity(this.#options.file, this.#identity);
    }
  }

  /** A POST whose address carries the apiKey; any failure names the service and status only. */
  async #post(service: string, address: string, body: string, contentType: string): Promise<Record<string, unknown>> {
    const url = `${address}?key=${encodeURIComponent(this.#options.apiKey)}`;
    let response: Response;
    try {
      response = await (this.#options.fetch ?? fetch)(url, { method: "POST", headers: { "content-type": contentType }, body, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new BridgeError(service, "unreachable", null, failureKind(error));
    }
    let answer: Record<string, unknown> = {};
    try {
      answer = (await response.json()) as Record<string, unknown>;
    } catch {
      // A body that is not JSON: the status says enough.
    }
    if (!response.ok) {
      const message = (answer["error"] as { message?: unknown } | undefined)?.message;
      // Firebase Auth's code is its message's first word ("TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN : …"); nothing else is kept.
      const code = typeof message === "string" ? (/^[A-Z_]+/.exec(message)?.[0] ?? null) : null;
      throw new BridgeError(service, response.status, code);
    }
    return answer;
  }

  #endpoints() {
    return this.#options.endpoints ?? AUTH_ENDPOINTS;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}

/** The file's identity; null when there is none. A file anyone but the owner may read is refused. */
export function readIdentity(file: string): BridgeIdentity | null {
  if (!existsSync(file)) return null;
  const open = host.openToOthers(file);
  if (open !== null) throw new Error(`${file} may be read by others (${open.how}). Run: ${open.fix}`);
  // Card YM1: the file holds the refresh token, so a damaged one is said by its name and never by the characters V8 quotes around the error.
  const value = parseJsonSafely(readFileSync(file, "utf8"), file) as Partial<BridgeIdentity>;
  if (typeof value.uid !== "string" || typeof value.refreshToken !== "string") throw new Error(`${file} does not hold a bridge identity`);
  return { uid: value.uid, refreshToken: value.refreshToken, ownerUid: value.ownerUid ?? null, pairedAt: value.pairedAt ?? null };
}

/** Written whole, owner-only from its first byte, then moved into place. */
export function writeIdentity(file: string, identity: BridgeIdentity): void {
  const draft = `${file}.writing`;
  writeFileSync(draft, JSON.stringify(identity, null, 2) + "\n", { mode: 0o600 });
  chmodSync(draft, 0o600);
  renameSync(draft, file);
}

/** A refused identity kept as it was, beside where it was, for whoever looks into why. */
function loseIdentity(file: string): void {
  if (existsSync(file)) renameSync(file, `${file}.lost`);
}

function stringOf(answer: Record<string, unknown>, key: string): string | null {
  return typeof answer[key] === "string" && answer[key] ? (answer[key] as string) : null;
}

function seconds(answer: Record<string, unknown>, key: string): number {
  const value = Number(answer[key]);
  return Number.isFinite(value) && value > 0 ? value : 3600;
}
