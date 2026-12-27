/**
 * A run asked for from the twin, M40 (plans 289b728 and d4ec37c, 25 October
 * 2026). The twin is a page on Firebase Hosting and cannot reach the daemon,
 * so it writes a request to Firestore `bmoretgifRequests/{id}`: `{friday,
 * sources, fresh, pictures, at, by}`, which firestore.rules let only an
 * owner create (allowlist/operators) and nobody change. The daemon listens
 * (outbound, as googlong's consumer does), starts the run as the page's POST
 * would, and writes the request's status back with the Admin SDK:
 * queued, running (with the run's id), done or failed, or refused with why.
 *
 * A request the daemon reads more than REQUEST_FRESH_MS after it was made is
 * refused as expired: a request left while the daemon was away never starts
 * a run unattended. One request is handled at a time; a request while a run
 * is going is refused, not queued behind it.
 *
 * `RunRequests` is the daemon's side, tested against an in-memory store;
 * `FirestoreRunRequests` is the only part that knows Firestore exists.
 */
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import type { Registry } from "../registry/index.ts";
import { watchWithRetry } from "../consumers/googlong/firestore.ts";
import { runOptionsFrom, type BmoretgifRunner } from "./runner.ts";
import { checkSourcesSave } from "./source-settings.ts";
import { listeningFirestore, restFirestore } from "../net/firestore-rest.ts";

export const REQUESTS_COLLECTION = "bmoretgifRequests";
/** How old a request may be when the daemon reads it and still start a run. */
export const REQUEST_FRESH_MS = 15 * 60_000;
/** How far back the listener looks when it starts: older requests were answered or expired long ago. */
export const REQUEST_LOOKBACK_MS = 24 * 60 * 60_000;
/** Card V5: how often a request left for want of the job's hold is looked at again. */
export const LEFT_RETRY_MS = 10_000;

/** A request as the twin wrote it, read loosely: the rules shaped it, the daemon checks it again. */
export interface RunRequest {
  id: string;
  friday: unknown;
  sources: unknown;
  fresh: unknown;
  pictures: unknown;
  /** When it was made (the server's clock), ISO; null when it carries none. */
  at: string | null;
  by: string | null;
  /** Null until the daemon answers it. */
  status: string | null;
}

export type RequestStatus = "queued" | "running" | "done" | "failed" | "refused";

export interface RequestAnswer {
  status: RequestStatus;
  runId?: number | null;
  message?: string | null;
}

export interface RunRequestStore {
  /** Every request made since `since`, as it is added or changed; the unsubscribe. */
  watch(since: Date, onRequest: (request: RunRequest) => void, onError: (error: Error) => void): () => void;
  /** Its status written back, merged beside the twin's fields with the time. */
  answer(id: string, answer: RequestAnswer): Promise<void>;
}

export interface RunRequestsDeps {
  store: RunRequestStore;
  runner: Pick<BmoretgifRunner, "run" | "status" | "weekend" | "sources" | "resting" | "budget">;
  registry: Pick<Registry, "record" | "store">;
  now?: () => Date;
  /** Card J1a: why this node does not take twin requests now (another node holds `job-bmoretgif`), or null; absent, never blocked. */
  jobBlocked?: () => string | null;
}

export class RunRequests {
  readonly #deps: RunRequestsDeps;
  readonly #seen = new Set<string>();
  /** Card V5: requests left unanswered because the job was not this node's; offered again once it is. */
  readonly #left = new Map<string, RunRequest>();
  #retry: ReturnType<typeof setInterval> | null = null;
  #chain: Promise<void> = Promise.resolve();
  #stop: (() => void) | null = null;

  constructor(deps: RunRequestsDeps) {
    this.#deps = deps;
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  /** Listen from a day back. A request is handled once, in the order read. */
  start(): void {
    this.#stop = this.#deps.store.watch(
      new Date(this.#now().getTime() - REQUEST_LOOKBACK_MS),
      (request) => void this.handle(request),
      (error) => this.#deps.registry.record({ level: "warn", type: "bmoretgif.request_failed", msg: `the run request listener failed, retrying: ${error.message}` }),
    );
  }

  stop(): void {
    this.#stop?.();
    this.#stop = null;
    this.#forget();
  }

  #forget(): void {
    if (this.#retry) clearInterval(this.#retry);
    this.#retry = null;
    this.#left.clear();
  }

  /**
   * Card V5: the requests left, offered again where the job is now this node's. The watch tells a request once, so one that came while no node
   * could use the job (a restart, a takeover's wait) would otherwise never be answered. One answered meanwhile is dropped by `handle`, and one
   * grown too old while the job is still elsewhere is let go.
   */
  reoffer(): void {
    const blocked = this.#deps.jobBlocked?.() != null;
    for (const [id, request] of this.#left) {
      if (blocked) {
        if (this.#now().getTime() - Date.parse(request.at ?? "") > REQUEST_FRESH_MS) this.#left.delete(id);
        continue;
      }
      this.#left.delete(id);
      void this.handle(request);
    }
    if (this.#left.size === 0) this.#forget();
  }

  /**
   * One request: decided after any before it (started or refused), so a
   * second while a run goes is refused, never queued behind it. Resolves when
   * its run has ended and its status says so, or it was refused.
   */
  handle(request: RunRequest): Promise<void> {
    if (request.status !== null) this.#left.delete(request.id);
    if (request.status !== null || this.#seen.has(request.id)) return Promise.resolve();
    // Card J1a: a request is the holder's alone. A standby leaves it untouched and unanswered (not even seen), so the holder answers it.
    if (this.#deps.jobBlocked?.()) {
      // Card V5: kept, in case the holder turns out to be this node.
      this.#left.set(request.id, request);
      this.#retry ??= setInterval(() => this.reoffer(), LEFT_RETRY_MS);
      this.#retry.unref?.();
      return Promise.resolve();
    }
    this.#seen.add(request.id);
    let ended: Promise<void> = Promise.resolve();
    const decided = this.#chain.then(async () => {
      ({ ended } = await this.#decide(request));
    });
    this.#chain = decided.catch(() => undefined);
    return decided.then(() => ended).catch(() => undefined);
  }

  async #answer(id: string, answer: RequestAnswer): Promise<void> {
    try {
      await this.#deps.store.answer(id, answer);
    } catch (error) {
      this.#deps.registry.record({ level: "warn", type: "bmoretgif.request_failed", msg: `request ${id}: its status (${answer.status}) was not written: ${(error as Error).message}` });
    }
  }

  async #refuse(request: RunRequest, why: string): Promise<void> {
    this.#deps.registry.record({ level: "info", type: "bmoretgif.requested", msg: `request ${request.id}: refused: ${why}` });
    await this.#answer(request.id, { status: "refused", message: why });
  }

  /** Refuse it, or start its run: what is left to await is the run's end and its last status. */
  async #decide(request: RunRequest): Promise<{ ended: Promise<void> }> {
    // Wrapped: an awaited promise of a promise would wait for the run itself.
    const done = { ended: Promise.resolve() };
    const { runner, registry } = this.#deps;
    const at = request.at ? Date.parse(request.at) : NaN;
    if (Number.isNaN(at) || this.#now().getTime() - at > REQUEST_FRESH_MS) {
      await this.#refuse(request, `expired: asked ${request.at ?? "at no time"}, more than ${REQUEST_FRESH_MS / 60_000} min before the daemon read it`);
      return done;
    }
    const coming = runner.weekend();
    if (!coming) return this.#refuse(request, "there is no bmoretgif block in the config").then(() => done);
    const checked = runOptionsFrom(request, { coming, sources: runner.sources() });
    if ("error" in checked) return this.#refuse(request, checked.error).then(() => done);
    if (runner.status.running) return this.#refuse(request, `an assembly of ${runner.status.friday} is already running`).then(() => done);
    const resting = runner.resting(checked.options.sources ?? null);
    if (resting) return this.#refuse(request, resting).then(() => done);
    const budget = runner.budget(checked.options.sources ?? null);
    if (budget) return this.#refuse(request, budget.message).then(() => done);

    await this.#answer(request.id, { status: "queued" });
    const running = runner.run("twin", { ...checked.options, startedBy: "operator:twin" });
    const runId = runner.status.runId ?? null;
    if (runId === null) {
      // run() refused before it began (a resting profile, or a run that started meanwhile).
      const result = await running;
      await this.#refuse(request, result.resting ?? result.budget ?? `an assembly of ${result.friday} is already running`);
      return done;
    }
    registry.record({ level: "info", type: "bmoretgif.requested", msg: `request ${request.id}: started as run ${runId} (${checked.options.friday}${checked.options.sources ? `, ${checked.options.sources.join(", ")}` : ""})` });
    await this.#answer(request.id, { status: "running", runId });
    const ended = running.then(async () => {
      const run = registry.store.bmoretgifRunsOn(checked.options.friday!).find((r) => r.id === runId);
      if (!run || run.state === "failed" || run.state === "abandoned" || run.state === "running") {
        await this.#answer(request.id, { status: "failed", runId, message: run?.reason ?? "the run ended without a result" });
      } else {
        await this.#answer(request.id, { status: "done", runId, message: run.state });
      }
    });
    return { ended };
  }
}

/** Firestore hands back Timestamps, strings, or nothing: ISO or null. */
function isoOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  const timestamp = value as { toDate?: () => Date } | null | undefined;
  return typeof timestamp?.toDate === "function" ? timestamp.toDate().toISOString() : null;
}

/** The twin's store twice: for reads and writes over HTTP/1.1, and for listening (src/net/firestore-rest.ts). */
function twinStores(options: { projectId: string; credential: Record<string, unknown> }): [Firestore, Firestore] {
  const app = (name: string) => getApps().find((a) => a.name === name) ?? initializeApp({ credential: cert(options.credential as never), projectId: options.projectId }, name);
  const name = `bmoretgif-requests-${options.projectId}`;
  return [restFirestore(app(name), options.credential), listeningFirestore(app(`${name}-listening`))];
}

/** The twin's requests in Firestore, on the mirror's service account. */
export class FirestoreRunRequests implements RunRequestStore {
  readonly #db: Firestore;
  readonly #listening: Firestore;

  constructor(options: { projectId: string; credential: Record<string, unknown> }) {
    [this.#db, this.#listening] = twinStores(options);
  }

  watch(since: Date, onRequest: (request: RunRequest) => void, onError: (error: Error) => void): () => void {
    return watchWithRetry(
      (failed) =>
        this.#listening
          .collection(REQUESTS_COLLECTION)
          .where("at", ">=", Timestamp.fromDate(since))
          .onSnapshot((snapshot) => {
            for (const change of snapshot.docChanges()) {
              if (change.type === "removed") continue;
              const data = change.doc.data();
              onRequest({
                id: change.doc.id,
                friday: data.friday,
                sources: data.sources,
                fresh: data.fresh,
                pictures: data.pictures,
                at: isoOf(data.at),
                by: typeof data.by === "string" ? data.by : null,
                status: typeof data.status === "string" ? data.status : null,
              });
            }
          }, failed),
      onError,
    );
  }

  async answer(id: string, answer: RequestAnswer): Promise<void> {
    await this.#db
      .collection(REQUESTS_COLLECTION)
      .doc(id)
      .set({ status: answer.status, runId: answer.runId ?? null, message: answer.message ?? null, updatedAt: Timestamp.now() }, { merge: true });
  }
}

/**
 * The twin's Make tab saves (29 October 2026): its curator order and default ticks, as one Firestore document
 * `bmoretgif/sourcesRequest` `{order, enabled, starred, at, by}` that only an owner may write, every save overwriting
 * the last. The daemon applies it as `PUT /api/bmoretgif/sources/order` would, checked the same way, and writes
 * back `status` (applied or refused) and `message`. A save is no run, so an old one is not expired; but one older
 * than the last save, from the page or the twin, is refused as superseded, so a restart never re-applies it over
 * a newer one.
 */
export const SOURCES_REQUEST_DOC = "bmoretgif/sourcesRequest";

export interface SourcesRequest {
  order: unknown;
  enabled: unknown;
  starred: unknown;
  /** When it was made (the server's clock), ISO; null when it carries none. */
  at: string | null;
  /** The asker's uid. */
  by: string | null;
  /** Null until the daemon answers it. */
  status: string | null;
}

export interface SourcesRequestStore {
  /** The document as it is now and each time it changes; the unsubscribe. */
  watch(onRequest: (request: SourcesRequest) => void, onError: (error: Error) => void): () => void;
  /** Its status written back, only onto the save made at `at`: a newer one written meanwhile is left unanswered. */
  answer(at: string | null, answer: { status: "applied" | "refused"; message: string | null }): Promise<void>;
}

export interface SourcesRequestsDeps {
  store: SourcesRequestStore;
  registry: Pick<Registry, "record" | "store">;
  /** The block's source ids, in order. */
  sources: () => readonly string[];
  /** After a save applied: the mirror's meta, so the twin shows it. */
  applied?: () => void;
  /** Card J1a: as RunRequestsDeps.jobBlocked. */
  jobBlocked?: () => string | null;
}

export class SourcesRequests {
  readonly #deps: SourcesRequestsDeps;
  #stop: (() => void) | null = null;
  #chain: Promise<void> = Promise.resolve();
  /** Card V5: as RunRequests': the save left for want of the job's hold. There is one document, so the last is the only one. */
  #left: SourcesRequest | null = null;
  #retry: ReturnType<typeof setInterval> | null = null;

  constructor(deps: SourcesRequestsDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#stop = this.#deps.store.watch(
      (request) => void this.handle(request),
      (error) => this.#deps.registry.record({ level: "warn", type: "bmoretgif.request_failed", msg: `the sources request listener failed, retrying: ${error.message}` }),
    );
  }

  stop(): void {
    this.#stop?.();
    this.#stop = null;
    this.#forget();
  }

  #forget(): void {
    if (this.#retry) clearInterval(this.#retry);
    this.#retry = null;
    this.#left = null;
  }

  /** Card V5: the save left, offered again once the job is this node's. */
  reoffer(): void {
    const left = this.#left;
    if (left && this.#deps.jobBlocked?.()) return;
    this.#forget();
    if (left) void this.handle(left);
  }

  /** One save, after any before it. Resolves when it is applied or refused and answered. */
  handle(request: SourcesRequest): Promise<void> {
    // Card V5: a newer word on the document replaces what was left, answered or not.
    this.#forget();
    if (request.status !== null) return Promise.resolve();
    // Card J1a: as RunRequests.handle: a save is the holder's alone.
    if (this.#deps.jobBlocked?.()) {
      this.#left = request;
      this.#retry = setInterval(() => this.reoffer(), LEFT_RETRY_MS);
      this.#retry.unref?.();
      return Promise.resolve();
    }
    const decided = this.#chain.then(() => this.#decide(request));
    this.#chain = decided.catch(() => undefined);
    return decided.catch(() => undefined);
  }

  async #answer(request: SourcesRequest, status: "applied" | "refused", message: string | null): Promise<void> {
    this.#deps.registry.record({ level: "info", type: "bmoretgif.requested", msg: `the twin's sources save: ${status}${message ? `: ${message}` : ""}` });
    try {
      await this.#deps.store.answer(request.at, { status, message });
    } catch (error) {
      this.#deps.registry.record({ level: "warn", type: "bmoretgif.request_failed", msg: `the sources save: its status (${status}) was not written: ${(error as Error).message}` });
    }
  }

  async #decide(request: SourcesRequest): Promise<void> {
    const at = request.at ? new Date(request.at) : null;
    if (!at || Number.isNaN(at.getTime())) return this.#answer(request, "refused", "it carries no time it was made");
    if (!request.by) return this.#answer(request, "refused", "it carries no asker");
    const saved = this.#deps.registry.store.bmoretgifSourcesSaved();
    if (saved && saved.at >= at.toISOString()) return this.#answer(request, "refused", `superseded: saved at ${saved.at} by ${saved.by}, not before this one`);
    // The tab's whole state, each field: a save from the twin is never a partial one.
    if (request.order === undefined || request.enabled === undefined || request.starred === undefined) {
      return this.#answer(request, "refused", "a save from the twin carries order, enabled and starred");
    }
    const checked = checkSourcesSave({ order: request.order, enabled: request.enabled, starred: request.starred }, this.#deps.sources());
    if ("error" in checked) return this.#answer(request, "refused", checked.error);
    this.#deps.registry.store.saveBmoretgifSources(checked, `twin:${request.by}`, at);
    this.#deps.applied?.();
    return this.#answer(request, "applied", null);
  }
}

/** The twin's sources save in Firestore, on the mirror's service account. */
export class FirestoreSourcesRequests implements SourcesRequestStore {
  readonly #db: Firestore;
  readonly #listening: Firestore;

  constructor(options: { projectId: string; credential: Record<string, unknown> }) {
    [this.#db, this.#listening] = twinStores(options);
  }

  watch(onRequest: (request: SourcesRequest) => void, onError: (error: Error) => void): () => void {
    return watchWithRetry(
      (failed) =>
        this.#listening.doc(SOURCES_REQUEST_DOC).onSnapshot((snapshot) => {
          const data = snapshot.data();
          if (!data) return;
          onRequest({
            order: data.order,
            enabled: data.enabled,
            starred: data.starred,
            at: isoOf(data.at),
            by: typeof data.by === "string" ? data.by : null,
            status: typeof data.status === "string" ? data.status : null,
          });
        }, failed),
      onError,
    );
  }

  async answer(at: string | null, answer: { status: "applied" | "refused"; message: string | null }): Promise<void> {
    const doc = this.#db.doc(SOURCES_REQUEST_DOC);
    await this.#db.runTransaction(async (transaction) => {
      const now = await transaction.get(doc);
      if (isoOf(now.data()?.at) !== at) return;
      transaction.set(doc, { status: answer.status, message: answer.message, updatedAt: Timestamp.now() }, { merge: true });
    });
  }
}
