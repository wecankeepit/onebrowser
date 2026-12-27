/**
 * The Firestore side of the googlong transport, contract section 1.
 *
 * This is the only file that knows Firestore exists. Everything interesting —
 * the claim race, the deadline, the budget, what gets written when work fails —
 * lives behind the RequestStore interface and is tested against an in-memory
 * fake, because a test that needs a Google project is a test nobody runs.
 *
 * The credential is read here and nowhere else. It is a `file:` secret and gets
 * the same treatment as .env: the daemon opens it, nothing logs it, and the
 * daemon refuses to start if anyone else can read it. If you are reading this
 * because you were about to print it to check something — don't.
 */
import { cert, initializeApp, type App } from "firebase-admin/app";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import type { Logger } from "../../logging.ts";
import { listeningFirestore, restFirestore } from "../../net/firestore-rest.ts";
import type { Envelope } from "./envelope.ts";
import {
  isOurs,
  type ClaimedRequest,
  type LapsedClaim,
  type RequestDocument,
  type RequestStore,
  type ScopeProbe,
  type SubmittedRequest,
} from "./requests.ts";

/** Card v2: the document the scope check asks for in `(default)`; it need not exist, and nothing is ever written there. */
export const SCOPE_PROBE_PATH = "onebrowser-scope-check/probe";

/** gRPC's PERMISSION_DENIED, as the admin client reports it (over HTTP/1.1 too, see src/net/firestore-rest.ts): code 7, or the word in its message. */
export function permissionDenied(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown };
  return e?.code === 7 || e?.code === "permission-denied" || (typeof e?.message === "string" && /PERMISSION_DENIED/.test(e.message));
}

/** An error's code word for an inconclusive check: its gRPC code or name, never its message (which may quote a path). */
function codeWord(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" || typeof code === "string" ? String(code) : "unknown";
}

/** Firestore hands back Timestamps, strings, or nothing. All become ISO or null. */
function asIso(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  const timestamp = value as { toDate?: () => Date };
  if (typeof timestamp.toDate === "function") return timestamp.toDate().toISOString();
  return null;
}

export function documentFrom(id: string, data: Record<string, unknown>): RequestDocument {
  return {
    id,
    route: String(data["route"] ?? ""),
    body: (data["body"] as Record<string, unknown>) ?? {},
    status: (data["status"] as RequestDocument["status"]) ?? "pending",
    createdAt: asIso(data["createdAt"]) ?? new Date(0).toISOString(),
    deadlineAt: asIso(data["deadlineAt"]),
    expireAt: data["expireAt"],
    ...(asIso(data["claimedAt"]) ? { claimedAt: asIso(data["claimedAt"])! } : {}),
    ...(typeof data["worker"] === "string" ? { worker: data["worker"] } : {}),
    ...(asIso(data["leaseUntil"]) ? { leaseUntil: asIso(data["leaseUntil"])! } : {}),
  };
}

/** First retry after a dead listener; doubles from here. */
export const LISTEN_RETRY_MS = 5_000;
export const LISTEN_RETRY_MAX_MS = 60_000;
/** Card CL1: as many claims under way as one sweep looks at; far more than ever run at once. */
const LAPSED_LOOK = 50;

export interface FirestoreOptions {
  /** The consumer's config key (card v1): who this queue is, in the app's name and the log. */
  name?: string;
  projectId: string;
  /** Card v1: a named Firestore database holding the collection; absent, the project's default. */
  database?: string;
  /** The parsed service account key. Read by the daemon; never logged. */
  credential: Record<string, unknown>;
  /** `onebrowser/v1/requests` unless a test points somewhere harmless. */
  collection: string;
  logger: Logger;
  /**
   * Called when the listener dies. The daemon records an event, because a log
   * line is not somewhere anyone looks to find out why nothing is answering.
   */
  onError?: (error: Error) => void;
  /** Card v1: a snapshot arrived, so the listener is live (health says which consumer is listening). */
  onListening?: () => void;
}

/**
 * Keep a subscription alive across the errors that end it.
 *
 * onSnapshot does not come back on its own from an error surfaced to its
 * handler: retryable network trouble is dealt with inside the stream, so
 * anything reaching here has already ended the listener for good. Without a
 * retry the daemon goes on reporting a started consumer while answering
 * nothing, which is the one failure this consumer must not have.
 *
 * The case that made this necessary was not hypothetical. The first request
 * after the owner enabled the consumer arrived while the composite index the
 * query needs was still building; Firestore returned FAILED_PRECONDITION, the
 * listener died, and the index finished a few minutes later with the daemon
 * still deaf until someone restarted it.
 *
 * Separate from the class because what needs testing is this reaction, not
 * Firestore's client.
 */
export function watchWithRetry(
  subscribe: (onError: (error: Error) => void) => () => void,
  onError: (error: Error) => void,
  firstDelayMs = LISTEN_RETRY_MS,
  maxDelayMs = LISTEN_RETRY_MAX_MS,
): () => void {
  let live: (() => void) | null = null;
  let retry: NodeJS.Timeout | null = null;
  let delay = firstDelayMs;
  let stopped = false;

  const open = () => {
    if (stopped) return;
    live = subscribe((error) => {
      onError(error);
      live = null;
      if (stopped) return;
      retry = setTimeout(open, delay);
      retry.unref?.();
      delay = Math.min(delay * 2, maxDelayMs);
    });
  };

  open();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    live?.();
  };
}

export class FirestoreRequests implements RequestStore {
  /** Reads and writes, over HTTP/1.1; the listener has an instance of its own (src/net/firestore-rest.ts). */
  #db: Firestore;
  #listening: Firestore;
  #collection: string;
  #logger: Logger;
  #app: App;
  #credential: Record<string, unknown>;
  #onError: ((error: Error) => void) | undefined;
  #onListening: (() => void) | undefined;
  #name: string;

  constructor(options: FirestoreOptions) {
    const app = { projectId: options.projectId, credential: cert(options.credential as never) };
    // Named, so this never collides with any other app in the process: one a consumer (card v1).
    const name = `${options.name ?? "googlong"}-${options.projectId}-${Date.now()}`;
    this.#app = initializeApp(app, name);
    const listening = initializeApp(app, `${name}-listening`);
    // Card v1: firebase-admin opens a named database by its id; absent, the default one.
    this.#db = restFirestore(this.#app, options.credential, { database: options.database });
    this.#listening = listeningFirestore(listening, options.database);
    this.#credential = options.credential;
    this.#name = options.name ?? "googlong";
    this.#onListening = options.onListening;
    this.#collection = options.collection;
    this.#logger = options.logger;
    this.#onError = options.onError;
  }

  /** Card v1: the database this queue is read from, `(default)` or the consumer's named one. */
  get database(): string {
    return this.#db.databaseId;
  }

  /**
   * Card v2: one get in the project's `(default)` database, to prove this key cannot read it. Only for a queue kept in a
   * named database (else `(default)` is the queue itself). What a get returns is reduced to whether a document was
   * there; its fields are never read, logged or returned.
   */
  async probeDefault(): Promise<ScopeProbe> {
    try {
      const snapshot = await restFirestore(this.#app, this.#credential).doc(SCOPE_PROBE_PATH).get();
      return { result: "readable", found: snapshot.exists };
    } catch (error) {
      if (permissionDenied(error)) return { result: "refused" };
      return { result: "inconclusive", code: codeWord(error) };
    }
  }

  /**
   * Section 1: one query, status == "pending", ordered by createdAt. The
   * listener is outbound because onebrowser exposes nothing publicly and Cloud
   * Functions cannot reach a tailnet.
   */
  watchPending(onDocument: (document: RequestDocument) => void): () => void {
    return watchWithRetry(
      (onError) =>
        this.#listening
          .collection(this.#collection)
          .where("status", "==", "pending")
          .orderBy("createdAt")
          .onSnapshot((snapshot) => {
            this.#onListening?.();
            for (const change of snapshot.docChanges()) {
              if (change.type === "removed") continue;
              onDocument(documentFrom(change.doc.id, change.doc.data()));
            }
          }, onError),
      (error) => {
        this.#logger.warn(
          { err: error, consumer: this.#name, collection: this.#collection },
          `the ${this.#name} request listener failed; retrying`,
        );
        this.#onError?.(error);
      },
    );
  }

  /**
   * Section 1.1: take it in a transaction, or return null because someone else
   * did. Returning null is the transaction working, not a failure.
   *
   * A claim whose answer was lost on the way is tried again by the library, and
   * then finds the request taken: by us, a moment ago. That one is ours, or
   * nobody would work on it.
   */
  async claim(id: string, worker: string, at: Date, leaseUntil?: Date): Promise<ClaimedRequest | null> {
    const reference = this.#db.collection(this.#collection).doc(id);
    let wrote = false;
    return this.#db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists) return null;

      const data = snapshot.data() as Record<string, unknown>;
      const taken = () => ({ ...documentFrom(id, data), status: "working" as const, claimedAt: at.toISOString(), worker, ...(leaseUntil ? { leaseUntil: leaseUntil.toISOString() } : {}) });
      if (wrote && data["status"] === "working" && data["worker"] === worker && asIso(data["claimedAt"]) === at.toISOString()) return taken();
      if (data["status"] !== "pending") return null;

      transaction.update(reference, {
        status: "working",
        claimedAt: Timestamp.fromDate(at),
        worker,
        ...(leaseUntil ? { leaseUntil: Timestamp.fromDate(leaseUntil) } : {}),
      });
      wrote = true;
      return taken();
    });
  }

  /** Card CL1: one write in a transaction, only where the document as read then allows it. */
  async #writeIf(id: string, allows: (data: Record<string, unknown> | undefined) => boolean, fields: Record<string, unknown>): Promise<boolean> {
    const reference = this.#db.collection(this.#collection).doc(id);
    return this.#db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!allows(snapshot.data() as Record<string, unknown> | undefined)) return false;
      transaction.update(reference, fields);
      return true;
    });
  }

  renew(id: string, worker: string, leaseUntil: Date): Promise<boolean> {
    return this.#writeIf(id, (data) => isOurs(data, worker), { leaseUntil: Timestamp.fromDate(leaseUntil) });
  }

  finishIfOurs(id: string, worker: string, envelope: Envelope, at: Date): Promise<boolean> {
    return this.#writeIf(id, (data) => isOurs(data, worker), { status: "ok" in envelope && envelope.ok ? "done" : "error", finishedAt: Timestamp.fromDate(at), response: envelope });
  }

  /** One field's own index serves it (no composite one to build); the lease is compared here. */
  async lapsed(before: Date): Promise<LapsedClaim[]> {
    const found = await this.#db.collection(this.#collection).where("status", "in", ["working", "running"]).limit(LAPSED_LOOK).get();
    return found.docs.flatMap((doc) => {
      const { id, route, leaseUntil } = documentFrom(doc.id, doc.data() as Record<string, unknown>);
      return leaseUntil && Date.parse(leaseUntil) < before.getTime() ? [{ id, route, leaseUntil }] : [];
    });
  }

  closeLapsed(claim: LapsedClaim, envelope: Envelope, at: Date): Promise<boolean> {
    const stands = (data: Record<string, unknown> | undefined) => (data?.["status"] === "working" || data?.["status"] === "running") && asIso(data["leaseUntil"]) === claim.leaseUntil;
    return this.#writeIf(claim.id, stands, { status: "error", finishedAt: Timestamp.fromDate(at), response: envelope });
  }

  /**
   * Section 1.2: merge status, finishedAt and the response. Merge rather than
   * set, because the document is googlong's and only these fields are ours.
   * Nothing is ever deleted — googlong writes expireAt and Firestore's TTL
   * policy does the removing.
   */
  async finish(id: string, envelope: Envelope, at: Date): Promise<void> {
    await this.#db
      .collection(this.#collection)
      .doc(id)
      .set(
        {
          status: "ok" in envelope && envelope.ok ? "done" : "error",
          finishedAt: Timestamp.fromDate(at),
          response: envelope,
        },
        { merge: true },
      );
  }

  /** Card R1i: whether the document is still pending: a get of that one document, null when it could not be read. */
  async isPending(id: string): Promise<boolean | null> {
    try {
      const snapshot = await this.#db.collection(this.#collection).doc(id).get();
      return snapshot.exists && (snapshot.data() as Record<string, unknown>)["status"] === "pending";
    } catch {
      return null;
    }
  }

  /** Card H1: whether the document carries `cancel: true`, as a `home_job`'s client sets it; null when it could not be read. */
  async isCancelled(id: string): Promise<boolean | null> {
    try {
      const snapshot = await this.#db.collection(this.#collection).doc(id).get();
      return snapshot.exists && (snapshot.data() as Record<string, unknown>)["cancel"] === true;
    } catch {
      return null;
    }
  }

  /** Contract §5.12: a seat's turn has taken the runner. Its answer follows minutes later by `finish`. Card CL1: only from `working`, so a closed document is never opened again. */
  async markRunning(id: string, at: Date): Promise<void> {
    await this.#writeIf(id, (data) => data?.["status"] === "working", { status: "running", startedAt: Timestamp.fromDate(at) });
  }

  /**
   * Stand in for googlong: one pending document, shaped exactly like section
   * 1.1's. `set` rather than `add` so the id is ours and says what it is.
   */
  async submit(input: SubmittedRequest): Promise<string> {
    const now = new Date();
    await this.#db
      .collection(this.#collection)
      .doc(input.id)
      .set({
        route: input.route,
        body: input.body,
        requestId: input.id,
        status: "pending",
        createdAt: Timestamp.fromDate(now),
        deadlineAt: Timestamp.fromDate(new Date(now.getTime() + input.deadlineMs)),
        expireAt: Timestamp.fromDate(new Date(now.getTime() + input.expireMs)),
      });
    return input.id;
  }
}
