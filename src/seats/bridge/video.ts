import type { EventLevel } from "../../api/status.ts";
import type { RequestDocument } from "../../consumers/googlong/requests.ts";
import { refusedForHold, videoBudgetMs, VIDEO_DEFAULT_DEADLINE_MS, type VideoEnvelope, type VideoRoute } from "../../consumers/abcd/video.ts";
import { BridgeError } from "./auth.ts";
import type { BridgeFirestore, FirestoreDocument } from "./firestore.ts";
import { ERROR_QUIET_MS, POLL_HOT_FOR_MS, POLL_HOT_MS, POLL_IDLE_MS } from "./index.ts";
import type { Lease, Leases } from "./lease.ts";
import { ANSWER_WRITE_WAITS_MS, CANCEL_CHECK_MS, POLL_LOOK } from "./requests.ts";

/** The route a bridge request document names for a video job. */
export const VIDEO_ROUTE = "video";

export interface VideoRequestDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  /** The paired session; null when not paired. */
  session: () => { store: BridgeFirestore; owner: string } | null;
  /** seats.bridge.take_requests: false, no query at all (the owner's one switch for what the bridge answers). */
  taking: () => boolean;
  elsewhere?: () => boolean;
  route: Pick<VideoRoute, "handle">;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  /** The wait between an answer's write tries (a real wait by default; none in tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Card N1 (contract multi-node §10): this node's name and its leases; absent, the queue behaves as it did before nodes. */
  leases?: Leases;
}

export class VideoRequests {
  readonly #deps: VideoRequestDeps;
  #hotUntil = 0;
  #started = false;
  #running = false;
  readonly #saidAt = new Map<string, number>();

  constructor(deps: VideoRequestDeps) {
    this.#deps = deps;
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    const loop = async () => {
      await this.poll();
      this.#schedule(() => void loop(), this.#now() < this.#hotUntil ? POLL_HOT_MS : POLL_IDLE_MS);
    };
    this.#schedule(() => void loop(), POLL_IDLE_MS);
  }

  /** One look for an open video request, and the job if there is one. One at a time: the route's own queue is behind this. */
  async poll(): Promise<void> {
    if (this.#running || !this.#deps.taking() || this.#deps.elsewhere?.()) return;
    const session = this.#deps.session();
    if (!session) return;
    let open: FirestoreDocument[];
    try {
      open = (await session.store.where(`users/${session.owner}/bridge/v1`, "requests", "status", "open", POLL_LOOK)).filter((d) => d.data["route"] === VIDEO_ROUTE && (this.#deps.leases?.mine(d.data) ?? true));
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "the video request query failed");
      return;
    }
    // Asked again after the query: the hold may have gone while it was out.
    if (!open.length || this.#deps.elsewhere?.()) return;
    this.#running = true;
    const ended = this.#deps.underWay?.("video request");
    try {
      await this.#run(session.store, open[0]!);
    } catch (error) {
      this.#error(error instanceof Error ? `a video request failed: ${error.name}` : "a video request failed");
    } finally {
      ended?.();
      this.#running = false;
    }
  }

  async #run(store: BridgeFirestore, doc: FirestoreDocument): Promise<void> {
    const id = doc.path.split("/").at(-1) ?? "";
    const startedAt = new Date(this.#now());
    let taken: FirestoreDocument | null;
    let lease: Lease | null = null;
    try {
      if (this.#deps.leases) ({ taken, lease } = await this.#deps.leases.take(store, doc));
      else taken = await store.patch(doc.path, { status: "working", startedAt, updatedAt: startedAt }, { mask: ["status", "startedAt", "updatedAt"], updateTime: doc.updateTime });
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "a request could not be taken");
      return;
    }
    if (!taken) {
      this.#deps.record({ level: "info", type: "bridge.request_skipped", msg: "an open request changed before it was taken; it is left" });
      return;
    }
    this.#hotUntil = this.#now() + POLL_HOT_FOR_MS;
    const body = doc.data["body"];
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      this.#deps.record({ level: "warn", type: "bridge.request_invalid", msg: "a video request was answered invalid: its body is not an object" });
      await this.#finish(store, doc.path, "error", { error: { code: "invalid", message: "a video request's body must be an object" } }, lease);
      return;
    }
    this.#deps.record({ level: "info", type: "bridge.request_taken", msg: `a video request was taken (${id.slice(0, 80)})` });

    const document: RequestDocument = {
      id,
      route: VIDEO_ROUTE,
      body: body as Record<string, unknown>,
      status: "working",
      createdAt: typeof doc.data["createdAt"] === "string" ? doc.data["createdAt"] : startedAt.toISOString(),
      deadlineAt: typeof doc.data["deadlineAt"] === "string" ? doc.data["deadlineAt"] : new Date(startedAt.getTime() + VIDEO_DEFAULT_DEADLINE_MS).toISOString(),
    };
    const abort = new AbortController();
    let closed: string | null = null;
    let watching = true;
    let holdLost = false;
    const watch = async () => {
      if (!watching) return;
      let read: FirestoreDocument | null | undefined;
      try {
        read = await store.get(doc.path);
        const status = read?.data["status"];
        if ((status === "cancelled" || status === "expired") && !closed) {
          closed = status;
          abort.abort();
        }
      } catch {
        // A failed read says nothing; the next one may.
        read = undefined;
      }
      // Card N1: the same read renews the lease, or finds it lost, which stops the job as a cancel does.
      if (lease && !closed) {
        await lease.onRead(store, read);
        if (lease.lost()) abort.abort();
      }
      if (watching && !closed && !lease?.lost() && this.#deps.elsewhere?.()) {
        holdLost = true;
        abort.abort();
      }
      if (watching && !closed && !holdLost && !lease?.lost()) this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    };
    this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    const budget = this.#schedule(() => abort.abort(), videoBudgetMs(document, this.#now()));
    let envelope: VideoEnvelope;
    try {
      envelope = await this.#deps.route.handle(document, abort.signal);
    } finally {
      watching = false;
      budget.cancel?.();
    }
    // Card N1: a lost lease writes nothing (said already as bridge.lease_lost), whatever the job came to.
    if (lease?.lost() && !closed) return;
    if (closed) {
      this.#deps.record({ level: "info", type: "bridge.request_closed", msg: `a video request was ${closed} on the sender's side; the job stopped and nothing more was written` });
      return;
    }
    // Card V3: a hold gone before anything started is answered as the route says (`unavailable`, `retryAfterSec`), below. One lost while the
    // download ran is not this node's to answer; a job that finished before the look that would have stopped it is answered as usual.
    if (holdLost && !envelope.ok && !refusedForHold(envelope)) {
      this.#deps.record({ level: "warn", type: "bridge.request_left", msg: `a video request was left unanswered: this node lost the abcd-video hold while it ran; the sender is told node_lost when the lease has run out, and asks again (${id.slice(0, 80)})` });
      return;
    }
    if (envelope.ok) {
      const wrote = await this.#finish(store, doc.path, "done", { response: { video: envelope.video } }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "info", type: "bridge.request_done", msg: `a video request was answered (${envelope.video.bytes} bytes)${wrote.tries > 1 ? `; written on try ${wrote.tries}` : ""}` });
      else this.#unwritten("done", wrote);
    } else {
      const wrote = await this.#finish(store, doc.path, "error", { error: envelope.error }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "warn", type: "bridge.request_failed", msg: `a video request ended ${envelope.error.code}${envelope.error.detail?.kind ? ` (${envelope.error.detail.kind})` : ""}${wrote.tries > 1 ? `; written on try ${wrote.tries}` : ""}` });
      else this.#unwritten("error", wrote);
    }
  }

  /** working → done or error, naming only the fields a seat's answer names; tried again after each wait on a failure. */
  async #finish(store: BridgeFirestore, path: string, status: "done" | "error", fields: { response?: unknown; error?: unknown }, lease: Lease | null = null): Promise<{ written: boolean; tries: number; last: string | null; lost?: true }> {
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    let last: string | null = null;
    for (let tries = 1; ; tries++) {
      const at = new Date(this.#now());
      const data = { status, ...fields, finishedAt: at, updatedAt: at };
      try {
        // Card N1: with a lease in force the request is read first, and the answer is written on that read's update time.
        if (!lease) await store.patch(path, data, { mask: Object.keys(data) });
        else if ((await lease.answer(store, data)) === null) return { written: false, tries, last, lost: true };
        return { written: true, tries, last };
      } catch (error) {
        last = error instanceof BridgeError ? error.message : "unknown";
      }
      if (tries > ANSWER_WRITE_WAITS_MS.length) return { written: false, tries, last };
      await sleep(ANSWER_WRITE_WAITS_MS[tries - 1]!);
    }
  }

  #unwritten(status: string, wrote: { tries: number; last: string | null }): void {
    this.#deps.record({ level: "warn", type: "bridge.request_unwritten", msg: `a video request's ${status} answer could not be written after ${wrote.tries} tries (${wrote.last ?? "unknown"}); its caller has not got it` });
  }

  #error(msg: string): void {
    const said = this.#saidAt.get(msg) ?? -Infinity;
    if (this.#now() - said < ERROR_QUIET_MS) return;
    this.#saidAt.set(msg, this.#now());
    this.#deps.record({ level: "warn", type: "bridge.error", msg });
  }

  #schedule(fn: () => void, ms: number): { cancel?: () => void } {
    const timer = (this.#deps.setTimeout ?? setTimeout)(fn, ms) as { unref?: () => void } & object;
    timer.unref?.();
    return { cancel: () => clearTimeout(timer as unknown as NodeJS.Timeout) };
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}
