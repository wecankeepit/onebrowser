/**
 * The request documents googlong writes and this daemon answers, contract
 * section 1.
 *
 * Firestore is behind an interface for one reason: the interesting behaviour is
 * the claim race, the deadline, and what gets written on failure, and none of
 * that should need a network or a Google project to test. The fake in the tests
 * implements this; the Firestore version implements it too, and neither knows
 * about the other.
 *
 * The lifecycle is section 1.1's: pending -> working -> done | error. A document
 * still pending at its deadlineAt is abandoned by googlong, so this daemon must
 * not start one, and marks it error/timeout if it finds one. Nothing is ever
 * deleted — googlong writes an expireAt and Firestore's TTL policy does the
 * removing.
 */
import type { Envelope } from "./envelope.ts";

export interface RequestDocument {
  id: string;
  route: string;
  body: Record<string, unknown>;
  /** `running` is a seat's only (contract §5.12): its turn has taken the runner, and it finishes minutes later. */
  status: "pending" | "working" | "running" | "done" | "error";
  createdAt: string;
  deadlineAt: string | null;
  /** Written by googlong; a string here rather than a Timestamp defeats TTL. */
  expireAt?: unknown;
  claimedAt?: string;
  worker?: string;
  /** Card CL1: until when the claim stands without a further word from its worker (ISO); absent on a claim made before the card. */
  leaseUntil?: string;
  /**
   * Why this request exists, when it is not ordinary work.
   *
   * **Set only by the daemon's own local run route**, which is loopback and
   * operator-token only. `documentFrom` builds a request field by field and
   * never copies this one, so a consuming project cannot set it however it
   * shapes its document — which matters, because it must not become a way to
   * silence a wall that a consumer hit.
   */
  purpose?: "investigation";
  /**
   * Card SP1d: set only by the daemon's own loopback, operator-token run route (`POST /api/consumers/:name/run`), never by `documentFrom`, so a document
   * from the queue cannot carry it. It lets googlong's `ia_save` be run once by hand before any queue's `routes` names it.
   */
  local?: true;
}

export interface ClaimedRequest extends RequestDocument {
  status: "working";
}

export interface RequestStore {
  /**
   * Watch for pending work. The listener is outbound, because onebrowser
   * exposes nothing publicly and Cloud Functions cannot reach a tailnet.
   */
  watchPending(onDocument: (document: RequestDocument) => void): () => void;

  /**
   * Take a document, in a transaction, or return null if someone else did.
   * Section 1.1: sets status working, claimedAt and worker, and (card CL1) `leaseUntil` where one is given.
   */
  claim(id: string, worker: string, at: Date, leaseUntil?: Date): Promise<ClaimedRequest | null>;

  /**
   * Card CL1: move the lease on, in a transaction, while the document is still `working` or `running` under this worker. False: it is not (closed by
   * another machine, or gone), and nothing was written. Throws where it could not be asked. A store without it gives no lease.
   */
  renew?(id: string, worker: string, leaseUntil: Date): Promise<boolean>;

  /** Card CL1: `finish`, in a transaction, only while the document is still this worker's (as `renew`). False: nothing was written. */
  finishIfOurs?(id: string, worker: string, envelope: Envelope, at: Date): Promise<boolean>;

  /** Card CL1: the documents `working` or `running` whose `leaseUntil` is before `before`; never one with no lease. */
  lapsed?(before: Date): Promise<LapsedClaim[]>;

  /** Card CL1: close one of those, in a transaction, if its lease is still the one that was read. False: it moved on meanwhile. */
  closeLapsed?(claim: LapsedClaim, envelope: Envelope, at: Date): Promise<boolean>;

  /** Section 1.2: merge status, finishedAt and the response envelope. */
  finish(id: string, envelope: Envelope, at: Date): Promise<void>;

  /** Contract §5.12: a seat's turn has taken the runner; merge status `running` and startedAt. */
  markRunning?(id: string, at: Date): Promise<void>;

  /**
   * Card R1i: whether the document is still `pending` (true), has moved on or is gone (false), or could not be told (null). One document get; asked
   * only of a request this node left and keeps, to drop it once another node has claimed it.
   */
  isPending?(id: string): Promise<boolean | null>;

  /**
   * Card H1: whether the client has set `cancel` on this document (a `home_job`'s way to say stop); null where it could not be read. One get.
   */
  isCancelled?(id: string): Promise<boolean | null>;

  /**
   * Write a pending document, as googlong would, and return its id.
   *
   * Nothing in the normal path uses this — googlong writes its own requests.
   * It exists so the daemon can put one health request into the real collection
   * and watch its own listener pick it up, which is the only way to find out
   * whether the transport works without a second reader of the credential.
   */
  submit(input: SubmittedRequest): Promise<string>;

  /**
   * Card v2: one document get in the project's `(default)` database, for a queue kept in a named one, to prove its key
   * is limited to that database. Only the outcome comes back, never what was read.
   */
  probeDefault?(): Promise<ScopeProbe>;
}

/** Card CL1: a claim whose machine has said nothing for too long. */
export interface LapsedClaim {
  id: string;
  route: string;
  leaseUntil: string;
}

/** Card CL1: whether a document as read is still this worker's to answer. */
export function isOurs(data: { status?: unknown; worker?: unknown } | undefined, worker: string): boolean {
  return data !== undefined && (data.status === "working" || data.status === "running") && data.worker === worker;
}

/**
 * Card v2: what one read of the project's `(default)` database did. `refused` (PERMISSION_DENIED) is the pass;
 * `readable` (a document, or none at a path the key could look in) is the fail; `inconclusive` is neither, with the
 * error's code word only.
 */
export type ScopeProbe = { result: "refused" } | { result: "readable"; found: boolean } | { result: "inconclusive"; code: string };

/** What the daemon fills in when it is standing in for the consumer. */
export interface SubmittedRequest {
  id: string;
  route: string;
  body: Record<string, unknown>;
  /** How long googlong would wait; the worker refuses anything already past. */
  deadlineMs: number;
  /** Section 1: 24h, and a Timestamp rather than a string, or TTL ignores it. */
  expireMs: number;
}

/** Has googlong's deadline already passed? Section 1.1 says do not start it. */
export function isExpired(document: RequestDocument, now = Date.now()): boolean {
  if (!document.deadlineAt) return false;
  const deadline = new Date(document.deadlineAt).getTime();
  return Number.isFinite(deadline) && deadline <= now;
}

/**
 * Section 1: `expireAt` drives Firestore's TTL policy, and a TTL policy ignores
 * a field that is a string rather than a Timestamp. The document would then
 * live forever, quietly, which is the kind of thing nobody notices for a year.
 * Worth one warning; not worth refusing the work.
 */
export function expireAtLooksWrong(document: RequestDocument): boolean {
  const value = document.expireAt;
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return true;
  // A Firestore Timestamp has toDate(); a Date is a Date. Anything else is odd.
  return !(value instanceof Date) && typeof (value as { toDate?: unknown }).toDate !== "function";
}
