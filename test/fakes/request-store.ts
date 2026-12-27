/**
 * An in-memory stand-in for the Firestore collection googlong writes to.
 *
 * The interesting behaviour in this consumer is the claim race, the deadline,
 * and what gets written when work fails — none of which should need a network,
 * a Google project, or a service account key to test. This implements the same
 * interface the real one does and knows nothing about it.
 */
import {
  isOurs,
  type ClaimedRequest,
  type LapsedClaim,
  type RequestDocument,
  type RequestStore,
  type SubmittedRequest,
} from "../../src/consumers/googlong/requests.ts";
import type { Envelope } from "../../src/consumers/googlong/envelope.ts";

export interface Finished {
  id: string;
  envelope: Envelope;
  at: string;
}

export class FakeRequestStore implements RequestStore {
  readonly documents = new Map<string, RequestDocument>();
  readonly finished: Finished[] = [];
  /** Set to make claim() lose the race, as another worker would. */
  claimStolenBy: string | null = null;

  #listeners = new Set<(document: RequestDocument) => void>();

  watchPending(onDocument: (document: RequestDocument) => void): () => void {
    this.#listeners.add(onDocument);
    for (const document of this.documents.values()) {
      if (document.status === "pending") onDocument({ ...document });
    }
    return () => this.#listeners.delete(onDocument);
  }

  /** Put a request in, as googlong would, and tell whoever is listening. */
  add(document: Partial<RequestDocument> & Pick<RequestDocument, "id" | "route">): RequestDocument {
    const full: RequestDocument = {
      body: {},
      status: "pending",
      createdAt: new Date().toISOString(),
      deadlineAt: new Date(Date.now() + 10_000).toISOString(),
      ...document,
    };
    this.documents.set(full.id, full);
    for (const listener of this.#listeners) listener({ ...full });
    return full;
  }

  /** The interface's version of add(), for the smoke path. */
  async submit(input: SubmittedRequest): Promise<string> {
    this.add({
      id: input.id,
      route: input.route,
      body: input.body,
      deadlineAt: new Date(Date.now() + input.deadlineMs).toISOString(),
      expireAt: new Date(Date.now() + input.expireMs),
    });
    return input.id;
  }

  /** Card H1: ids a client has set `cancel` on. */
  readonly cancelled = new Set<string>();

  async isCancelled(id: string): Promise<boolean | null> {
    return this.cancelled.has(id);
  }

  async isPending(id: string): Promise<boolean | null> {
    return this.documents.get(id)?.status === "pending";
  }

  /** Card CL1: this machine's line is down: nothing it asks about a lease is answered. Each lease write, by id. */
  cut = false;
  readonly renewals: string[] = [];

  async renew(id: string, worker: string, leaseUntil: Date): Promise<boolean> {
    if (this.cut) throw new Error("unreachable");
    const document = this.documents.get(id);
    if (!isOurs(document, worker)) return false;
    document!.leaseUntil = leaseUntil.toISOString();
    this.renewals.push(id);
    return true;
  }

  async finishIfOurs(id: string, worker: string, envelope: Envelope, at: Date): Promise<boolean> {
    if (!isOurs(this.documents.get(id), worker)) return false;
    await this.finish(id, envelope, at);
    return true;
  }

  async lapsed(before: Date): Promise<LapsedClaim[]> {
    return [...this.documents.values()].flatMap((d) =>
      (d.status === "working" || d.status === "running") && d.leaseUntil && Date.parse(d.leaseUntil) < before.getTime() ? [{ id: d.id, route: d.route, leaseUntil: d.leaseUntil }] : [],
    );
  }

  async closeLapsed(claim: LapsedClaim, envelope: Envelope, at: Date): Promise<boolean> {
    const document = this.documents.get(claim.id);
    if (!document || (document.status !== "working" && document.status !== "running") || document.leaseUntil !== claim.leaseUntil) return false;
    await this.finish(claim.id, envelope, at);
    return true;
  }

  async claim(id: string, worker: string, at: Date, leaseUntil?: Date): Promise<ClaimedRequest | null> {
    const document = this.documents.get(id);
    if (!document) return null;

    // A transaction that lost: someone else moved it out of pending first.
    if (this.claimStolenBy) {
      document.status = "working";
      document.worker = this.claimStolenBy;
      return null;
    }
    if (document.status !== "pending") return null;

    document.status = "working";
    document.claimedAt = at.toISOString();
    document.worker = worker;
    if (leaseUntil) document.leaseUntil = leaseUntil.toISOString();
    return { ...document, status: "working" };
  }

  async finish(id: string, envelope: Envelope, at: Date): Promise<void> {
    const document = this.documents.get(id);
    if (document) document.status = "ok" in envelope && envelope.ok ? "done" : "error";
    this.finished.push({ id, envelope, at: at.toISOString() });
  }

  /** What was written for a request, for a test to assert on. */
  answerFor(id: string): Envelope | undefined {
    return this.finished.find((f) => f.id === id)?.envelope;
  }
}
