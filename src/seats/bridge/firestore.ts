/**
 * Firestore and the callables of project bloomwinnow, by plain HTTPS as the bridge's own user (card t1, commit 2;
 * contract 752fe95, 1f4df0b): the documents API with the bridge's ID token, so the project's rules apply to every read
 * and write as for any client; the callables as POSTs with that token. No address is put in an error, the event or a
 * log line: BridgeError names the service and the status (the manager's addition, plan 03558d3).
 *
 * Every time written is a Firestore timestamp value, not a string (bloomwinnow's request, contract 1f4df0b): a Date in
 * the data is written as a timestampValue, and read back as an ISO string.
 */
import { failureKind } from "../../policy/reach.ts";
import { BridgeError } from "./auth.ts";

export const FIRESTORE_ENDPOINT = "https://firestore.googleapis.com/v1";

export type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

/** A JSON-shaped value as Firestore's typed value; a Date is a timestamp. */
export function encode(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (typeof value === "object") return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } };
  throw new Error(`a ${typeof value} cannot be written to Firestore`);
}

export function encodeFields(data: Record<string, unknown>): Record<string, FirestoreValue> {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined).map(([k, v]) => [k, encode(v)]));
}

/** Firestore's typed value as JSON; a timestamp as its ISO string. */
export function decode(value: FirestoreValue): unknown {
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("stringValue" in value) return value.stringValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(decode);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields ?? {});
  return null;
}

export function decodeFields(fields: Record<string, FirestoreValue>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)]));
}

export interface FirestoreDocument {
  /** The document's path under the database's documents. */
  path: string;
  data: Record<string, unknown>;
  /** For a write that must not cross another (the request's take). */
  updateTime: string;
}

export interface BridgeEndpoints {
  firestore: string;
  /** The callables' base, `https://<region>-<project>.cloudfunctions.net` by default. */
  functions?: string;
}

export interface FirestoreOptions {
  projectId: string;
  region: string;
  /** A good ID token for the bridge's user. */
  idToken: () => Promise<string>;
  endpoints?: BridgeEndpoints;
  fetch?: typeof fetch;
  /** Card LC6: a call that had no answer, with its error as `fetch` threw it (never the address or the token): what says whether our own line was down. */
  failed?: (error: unknown) => void;
}

/** One call's time limit, where the caller names none. */
export const CALL_TIMEOUT_MS = 20_000;

export class BridgeFirestore {
  readonly #options: FirestoreOptions;

  constructor(options: FirestoreOptions) {
    this.#options = options;
  }

  /** A document, or null when it does not exist. `timeoutMs`: a shorter time limit than the usual 20 s (card HR1: the holds'). */
  async get(path: string, options: { timeoutMs?: number } = {}): Promise<FirestoreDocument | null> {
    const answer = await this.#call("firestore", "GET", `${this.#documents()}/${path}`, undefined, [404], undefined, options.timeoutMs);
    if (answer === null) return null;
    return documentOf(answer);
  }

  /**
   * A document written: whole, or only the fields in `mask`; with `updateTime`, only if it has not changed since; with
   * `exists: false`, only if it is new. Null when a precondition failed (another writer got there first).
   */
  async patch(path: string, data: Record<string, unknown>, options: { mask?: readonly string[]; updateTime?: string; exists?: boolean } = {}): Promise<FirestoreDocument | null> {
    const query = new URLSearchParams();
    for (const field of options.mask ?? []) query.append("updateMask.fieldPaths", field);
    if (options.updateTime) query.set("currentDocument.updateTime", options.updateTime);
    if (options.exists !== undefined) query.set("currentDocument.exists", String(options.exists));
    const suffix = query.size ? `?${query.toString()}` : "";
    const answer = await this.#call("firestore", "PATCH", `${this.#documents()}/${path}${suffix}`, { fields: encodeFields(data) }, [400, 409], (status, body) =>
      status === 409 || (status === 400 && /FAILED_PRECONDITION/.test(JSON.stringify(body))) ? null : undefined,
    );
    return answer === null ? null : documentOf(answer);
  }

  /**
   * A document written through `:commit`, the one route that can set a field to the server's own time (`serverTimestamps`: each named field
   * becomes the request's time, which is what a rule's `request.time` is). Whole, or only the fields in `mask`; `updateTime` and `exists` are
   * the same preconditions as `patch`, so a read-decide-write is one compare-and-set (card R1: the holds). Null when a precondition failed.
   * The answer carries the write's own update time, for the next precondition.
   */
  async commit(
    path: string,
    data: Record<string, unknown>,
    options: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[]; timeoutMs?: number } = {},
  ): Promise<{ updateTime: string } | null> {
    const name = `projects/${this.#options.projectId}/databases/(default)/documents/${path}`;
    const write: Record<string, unknown> = { update: { name, fields: encodeFields(data) } };
    if (options.mask) write["updateMask"] = { fieldPaths: [...options.mask] };
    if (options.updateTime) write["currentDocument"] = { updateTime: options.updateTime };
    else if (options.exists !== undefined) write["currentDocument"] = { exists: options.exists };
    if (options.serverTimestamps?.length) write["updateTransforms"] = options.serverTimestamps.map((fieldPath) => ({ fieldPath, setToServerValue: "REQUEST_TIME" }));
    const judge = (status: number, body: unknown) => (status === 409 || (status === 400 && /FAILED_PRECONDITION/.test(JSON.stringify(body))) ? null : undefined);
    const answer = await this.#call("firestore", "POST", `${this.#documents()}:commit`, { writes: [write] }, [400, 409], judge, options.timeoutMs);
    if (answer === null) return null;
    const results = (answer["writeResults"] ?? []) as { updateTime?: unknown }[];
    return { updateTime: String(results[0]?.updateTime ?? "") };
  }

  /** A document deleted; whether it was there (a missing document is not an error: the end state is the one wanted). */
  async delete(path: string): Promise<boolean> {
    return (await this.#call("firestore", "DELETE", `${this.#documents()}/${path}`, undefined, [404])) !== null;
  }

  /** Documents of a collection under `parent` whose `field` equals `value`, at most `limit`. */
  async where(parent: string, collection: string, field: string, value: unknown, limit: number): Promise<FirestoreDocument[]> {
    const answer = (await this.#call("firestore", "POST", `${this.#documents()}/${parent}:runQuery`, {
      structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: encode(value) } }, limit },
    })) as unknown as { document?: unknown }[];
    return (Array.isArray(answer) ? answer : []).filter((row) => row.document).map((row) => documentOf(row.document as Record<string, unknown>));
  }

  /**
   * Documents of a collection under `parent` whose time `field` is at or after `from`, oldest first, at most `limit` (card P4:
   * the spend reports, read from where the last read got to). A field that is not a timestamp is never matched.
   */
  async since(parent: string, collection: string, field: string, from: Date, limit: number): Promise<FirestoreDocument[]> {
    const answer = (await this.#call("firestore", "POST", `${this.#documents()}/${parent}:runQuery`, {
      structuredQuery: {
        from: [{ collectionId: collection }],
        where: { fieldFilter: { field: { fieldPath: field }, op: "GREATER_THAN_OR_EQUAL", value: encode(from) } },
        orderBy: [{ field: { fieldPath: field }, direction: "ASCENDING" }],
        limit,
      },
    })) as unknown as { document?: unknown }[];
    return (Array.isArray(answer) ? answer : []).filter((row) => row.document).map((row) => documentOf(row.document as Record<string, unknown>));
  }

  /** The one document of a collection under `parent` whose time `field` is the earliest, or null. One read, however many there are. */
  async oldest(parent: string, collection: string, field: string): Promise<FirestoreDocument | null> {
    const answer = (await this.#call("firestore", "POST", `${this.#documents()}/${parent}:runQuery`, {
      structuredQuery: { from: [{ collectionId: collection }], orderBy: [{ field: { fieldPath: field }, direction: "ASCENDING" }], limit: 1 },
    })) as unknown as { document?: unknown }[];
    const row = (Array.isArray(answer) ? answer : []).find((one) => one.document);
    return row ? documentOf(row.document as Record<string, unknown>) : null;
  }

  /** A callable of the project, as the bridge's user: its `result`. */
  async callable(name: string, data: Record<string, unknown> = {}): Promise<unknown> {
    const base = this.#options.endpoints?.functions ?? `https://${this.#options.region}-${this.#options.projectId}.cloudfunctions.net`;
    const answer = await this.#call(name, "POST", `${base}/${name}`, { data });
    return (answer as { result?: unknown } | null)?.result ?? null;
  }

  #documents(): string {
    return `${this.#options.endpoints?.firestore ?? FIRESTORE_ENDPOINT}/projects/${this.#options.projectId}/databases/(default)/documents`;
  }

  /**
   * One request with the bridge's ID token. `quiet` statuses answer null instead of failing (a missing document, a
   * failed precondition); `judge` may turn a quiet status back into a failure (undefined) or keep it null.
   */
  async #call(service: string, method: string, url: string, body?: unknown, quiet: readonly number[] = [], judge?: (status: number, body: unknown) => null | undefined, timeoutMs = CALL_TIMEOUT_MS): Promise<Record<string, unknown> | null> {
    const token = await this.#options.idToken();
    let response: Response;
    try {
      response = await (this.#options.fetch ?? fetch)(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.#options.failed?.(error);
      throw new BridgeError(service, "unreachable", null, failureKind(error));
    }
    let answer: unknown = null;
    try {
      answer = await response.json();
    } catch (error) {
      // Card HR1: the answer broke off (the line went, or the time ran out in the middle of it). Not "no such document", nor "another write got there first".
      if (!(error instanceof SyntaxError)) throw new BridgeError(service, "unreachable", null, failureKind(error));
      // No JSON body: the status says enough.
    }
    // A delete answers `{}`; an answer that did not parse is still a success, and must not read as "there was none".
    if (response.ok) return (method === "DELETE" ? (answer ?? {}) : answer) as Record<string, unknown>;
    if (quiet.includes(response.status) && (judge ? judge(response.status, answer) === null : true)) return null;
    const status = (answer as { error?: { status?: unknown } } | null)?.error?.status;
    throw new BridgeError(service, response.status, typeof status === "string" && /^[A-Z_]+$/.test(status) ? status : null);
  }
}

function documentOf(raw: Record<string, unknown>): FirestoreDocument {
  const name = String(raw["name"] ?? "");
  const at = name.indexOf("/documents/");
  return { path: at >= 0 ? name.slice(at + "/documents/".length) : name, data: decodeFields((raw["fields"] ?? {}) as Record<string, FirestoreValue>), updateTime: String(raw["updateTime"] ?? "") };
}
