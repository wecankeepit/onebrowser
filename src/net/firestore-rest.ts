/**
 * Google's Firestore library over HTTP/1.1, for everything but listening. By itself it uses gRPC, which is HTTP/2: on a clogged line, writes given up before they
 * were sent set Node 26 going without end there as in its own `fetch` (src/net/http1.ts; shown with gRPC alone on 26 December 2026).
 *
 * Only `onSnapshot` needs gRPC, and the library then keeps to it for everything asked of the same instance. So who listens does it on an app of its own
 * (`listeningFirestore`), which sends little more than the question, and reads and writes on this one (`restFirestore`).
 *
 * Over HTTP/1.1 the library (8.7.1, google-gax 5.0.8) gives a call no time limit, and repeats none that failed for the moment: it knows such failures by gRPC's
 * numbers and gets HTTP's, or a word such as ECONNRESET. The sign-in it is handed here makes the call, so that puts both back, and the library's own repeating
 * works as it does over gRPC. Its errors are new ones, without the request: gaxios's carry the document and the sign-in's header into a log.
 */
import { Readable } from "node:stream";
import type { App } from "firebase-admin/app";
import { getFirestore, initializeFirestore, type Firestore } from "firebase-admin/firestore";
import { GoogleAuth } from "google-auth-library";

/** As long as the library gives a commit over gRPC. */
export const STORE_CALL_MS = 60_000;

const NUMBERS: Readonly<Record<string, number>> = {
  CANCELLED: 1, UNKNOWN: 2, INVALID_ARGUMENT: 3, DEADLINE_EXCEEDED: 4, NOT_FOUND: 5, ALREADY_EXISTS: 6, PERMISSION_DENIED: 7, RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9, ABORTED: 10, OUT_OF_RANGE: 11, UNIMPLEMENTED: 12, INTERNAL: 13, UNAVAILABLE: 14, DATA_LOSS: 15, UNAUTHENTICATED: 16,
};
/** For an answer that doesn't say its word, as one from something in between. */
const BY_STATUS: Readonly<Record<number, string>> = {
  400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED", 404: "NOT_FOUND", 408: "DEADLINE_EXCEEDED", 409: "ABORTED", 429: "RESOURCE_EXHAUSTED",
  499: "CANCELLED", 500: "INTERNAL", 501: "UNIMPLEMENTED", 502: "UNAVAILABLE", 503: "UNAVAILABLE", 504: "DEADLINE_EXCEEDED",
};

/** An error as the library gives it over gRPC: the number in `code`, and "<number> <WORD>: <what was said>". */
function storeError(word: string, said: string): Error {
  const code = NUMBERS[word]!;
  return Object.assign(new Error(`${code} ${word}: ${said}`), { code, details: said });
}

/** The error a refusal stands for. Google's word goes before the HTTP number: 409 is ABORTED, to be repeated, and ALREADY_EXISTS, which isn't. */
export function refusalOf(status: number, body: string): Error {
  let error: { status?: unknown; message?: unknown } | undefined;
  try {
    // An answer that comes in pieces has its error in a list.
    const said = JSON.parse(body) as unknown;
    error = ((Array.isArray(said) ? said.find((one) => one?.error) : said) as { error?: typeof error } | null)?.error;
  } catch {
    // Not Google's.
  }
  const own = typeof error?.status === "string" && Object.hasOwn(NUMBERS, error.status) ? error.status : null;
  return storeError(own ?? BY_STATUS[status] ?? "UNKNOWN", typeof error?.message === "string" ? error.message : `the store answered ${status}`);
}

interface Answer {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer | Buffer>;
}
type Send = (url: string, init: Record<string, unknown>) => Promise<Answer>;

/** One call to its end, the answer's last byte included, within `limitMs`. What it gives back is what google-gax reads of a response. */
export async function callOnce(send: Send, url: string, init: Record<string, unknown> & { signal?: AbortSignal }, limitMs: number): Promise<Answer & { body: Readable }> {
  const limit = AbortSignal.timeout(limitMs);
  let answer: Answer;
  let body: Buffer;
  try {
    // Every answer is taken as one, or a refusal would come as gaxios's own error.
    answer = await send(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit, validateStatus: () => true });
    body = Buffer.from((await answer.arrayBuffer()) as ArrayBuffer);
  } catch (error) {
    if (init.signal?.aborted) throw storeError("CANCELLED", "the call was called off");
    if (limit.aborted) throw storeError("DEADLINE_EXCEEDED", `no answer in ${limitMs} ms`);
    const code = (error as { code?: unknown } | null)?.code;
    const word = typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : null;
    // The system's words (ECONNRESET, ENOTFOUND), and node-fetch's for an answer that broke off: a line that broke or was never there.
    if (word !== null && /^E(?!RR_)|^ERR_STREAM_PREMATURE_CLOSE$/.test(word)) throw storeError("UNAVAILABLE", `the connection failed (${word})`);
    throw storeError("UNKNOWN", `the call could not be made${word === null ? "" : ` (${word})`}`);
  }
  if (!answer.ok) throw refusalOf(answer.status, body.toString("utf8"));
  return { ok: true, status: answer.status, arrayBuffer: async () => body, body: Readable.from([body]) };
}

/** Google's own sign-in with a service account, whose calls go through `callOnce`. */
function signIn(credential: Record<string, unknown>, limitMs: number): GoogleAuth {
  const auth = new GoogleAuth({ credentials: { client_email: credential["client_email"] as string, private_key: credential["private_key"] as string } });
  const send = auth.fetch.bind(auth) as unknown as Send;
  return Object.assign(auth, {
    fetch: (url: string, init: Record<string, unknown> = {}) => callOnce(send, url, init, limitMs),
    // It stands in the library's settings, whose own text leaves out only the key it knows of.
    toJSON: () => "a sign-in",
  }) as unknown as GoogleAuth;
}

/** firebase-admin gives the same instance for the same app and database, and an instance takes settings once. */
const settled = new WeakSet<Firestore>();
function settle(db: Firestore, settings: () => Record<string, unknown>): Firestore {
  if (!settled.has(db)) {
    db.settings(settings());
    settled.add(db);
  }
  return db;
}

/** For reads and writes. `credential` is the service account the app was made with. */
export function restFirestore(app: App, credential: Record<string, unknown>, options: { database?: string | undefined; limitMs?: number } = {}): Firestore {
  const rest = { preferRest: true };
  const db = options.database ? initializeFirestore(app, rest, options.database) : initializeFirestore(app, rest);
  return settle(db, () => ({ auth: signIn(credential, options.limitMs ?? STORE_CALL_MS) }));
}

/** For `onSnapshot` alone, on an app nothing else uses. The pings are src/home/watch.ts's: a dead connection is found out before many a question has gathered on it. */
export function listeningFirestore(app: App, database?: string): Firestore {
  return settle(database ? getFirestore(app, database) : getFirestore(app), () => ({ "grpc.keepalive_time_ms": 120_000, "grpc.keepalive_timeout_ms": 20_000 }));
}
