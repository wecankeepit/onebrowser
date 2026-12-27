/**
 * Card N1 (contract proposals/multi-node.md §10.1 to §10.8): a node's name, and a lease on each request it takes, shared by the three
 * request queues (a program surface's, a web seat's, a video's).
 *
 *   take:      open → working as today, adding `worker: <node>` and `leaseUntil` (the take plus 90 s). A take the rules refuse for those
 *              fields is tried once more without them, and the turn runs as today with no lease; that is said once (`bridge.lease_unavailable`)
 *              and the fields are not tried again for ten minutes.
 *   renewal:   in the 10 s re-read each queue already makes: when 20 s have passed since the last renewal, `leaseUntil` is moved to now + 90 s
 *              on the read's update time as the precondition, so a cancel written meanwhile is never overwritten. A renewal that fails is
 *              tried again at the next read.
 *   loss:      the lease is lost when the request is read and is not `working` under our `worker`, or when `leaseUntil` (as of our last
 *              successful write, on our own clock) passes with no renewal. The turn is then stopped through the path a cancel takes and nothing
 *              is written (`bridge.lease_lost`, warn, ids only).
 *   answer:    no renewal is begun any more and one under way is waited for (card lw-own-renewal: ours landed between the read and the write, and a
 *              finished answer was thrown away). Then read: not `working` under our `worker` means nothing is written; else the answer is written on
 *              that read's update time. Found changed all the same, it is read and judged again, `ANSWER_LOOKS` times at the most. A read that fails
 *              is the queue's to try again, as a write that fails is, while the lease holds.
 *   node_lost: any node may answer `error {code: "node_lost"}` for a request `working` more than 60 s past its `leaseUntil`, on the update
 *              time as the precondition; never for one with no `leaseUntil` (taken before this was live, or without a lease).
 *
 * With no lease in force every queue behaves exactly as before: no extra read, no precondition, no `node` on an answer.
 * Nothing here logs a request's text, a reply or a path: ids only.
 */
import { isMini } from "../../holds/mini.ts";
import type { EventLevel } from "../../api/status.ts";
import { BridgeError } from "./auth.ts";
import type { BridgeFirestore, FirestoreDocument } from "./firestore.ts";
import { ERROR_QUIET_MS } from "./index.ts";

/** Contract §10.1: 1 to 24 of a–z, 0–9 and `-`. */
export const NODE_PATTERN = /^[a-z0-9-]{1,24}$/;
/** §10.3: the take plus this; renewed at least every 30 s (here after 20 s, at the 10 s re-read). */
export const LEASE_MS = 90_000;
export const RENEW_AFTER_MS = 20_000;
/** After a take refused for the lease fields, they are not tried again for this long. */
export const LEASE_REFUSAL_MEMORY_MS = 10 * 60_000;
/** §10.5: a request is `node_lost` after this long past its `leaseUntil`. */
export const NODE_LOST_AFTER_MS = 60_000;
export const SWEEP_EVERY_MS = 60_000;
const SWEEP_LOOK = 50;
/** Card lw-own-renewal: how often in a row an answer is read for and written where the request changed in between, still ours. */
export const ANSWER_LOOKS = 3;

/** Card lw-restart-turns: how long a stop waits for its own requests to be answered `node_lost`, all of them together. */
export const LAST_ANSWERS_MS = 3_000;

/** Card lw-own-renewal: the request could not be read before its answer. Said apart from the write's own failure, whose 400 means the answer itself is refused. */
export class AnswerUnread extends BridgeError {}

type Record_ = (event: { level: EventLevel; type: string; msg: string }) => void;

export interface LeasesDeps {
  /** This daemon's node name (config `node`, read at start). */
  node: string;
  record: Record_;
  /** Card G2: whether a group's rows are shared (`holds.groups_shared`); then a node other than the mini takes grouped requests too. Read at each request. */
  groupsShared?: () => boolean;
  /** Card NU2: this is the only computer (`only_computer`), so a group's rows are nowhere but here. */
  only?: () => boolean;
  now?: () => number;
}

/** One request's lease, from a take that carried the fields until the answer (or the loss). */
export class Lease {
  readonly id: string;
  readonly path: string;
  readonly node: string;
  /** What the loss event says the turn did, by surface where it differs (hermes: its agent may finish in the gateway). */
  words = "the turn was stopped and its result discarded";
  #until: number;
  #renewedAt: number;
  #lost: string | null = null;
  /** The renewal under way, which an answer waits for; and whether an answer has begun, after which none is made. */
  #renewing: Promise<void> | null = null;
  #answering = false;
  /** The `finishedAt` of each answer sent off: a write whose own answer never came back may have landed all the same. */
  readonly #sent = new Set<number>();
  #endedNow: () => void = () => undefined;
  /** Settled once the request is answered, lost or closed by its sender. */
  readonly ended = new Promise<void>((done) => (this.#endedNow = done));
  readonly #deps: LeasesDeps;
  readonly #now: () => number;

  constructor(deps: LeasesDeps, path: string, takenAt: number) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.path = path;
    this.id = path.split("/").at(-1) ?? "";
    this.node = deps.node;
    this.#until = takenAt + LEASE_MS;
    this.#renewedAt = takenAt;
  }

  /** The reason the lease is lost, or null while it holds. The clock is looked at here, so any look finds a lapsed lease. */
  lost(): string | null {
    if (this.#lost === null && this.#now() >= this.#until) this.#lose("its lease ran out with no renewal");
    return this.#lost;
  }

  #lose(why: string): void {
    if (this.#lost !== null) return;
    this.#lost = why;
    this.#endedNow();
    this.#deps.record({ level: "warn", type: "bridge.lease_lost", msg: `request ${this.id.slice(0, 80)}: ${why}; ${this.words}` });
  }

  /**
   * The 10 s re-read's reading of the document (`undefined` where the read failed, which says nothing): lost if it is no longer ours, else
   * renewed when 20 s have passed. A cancelled or expired request is the queue's own closing, not a loss.
   */
  async onRead(store: BridgeFirestore, read: FirestoreDocument | null | undefined): Promise<void> {
    if (read === undefined || this.#lost !== null || this.#answering) return;
    const status = read?.data["status"];
    if (status === "cancelled" || status === "expired") return this.#endedNow();
    if (!read || status !== "working" || read.data["worker"] !== this.node) {
      this.#lose(`the request is no longer working under this node (${read ? String(status) : "gone"})`);
      return;
    }
    if (this.#now() - this.#renewedAt < RENEW_AFTER_MS) return;
    this.#renewing = this.#renew(store, read.updateTime);
    await this.#renewing;
  }

  async #renew(store: BridgeFirestore, updateTime: string): Promise<void> {
    const at = this.#now();
    try {
      const wrote = await store.patch(this.path, { leaseUntil: new Date(at + LEASE_MS), updatedAt: new Date(at) }, { mask: ["leaseUntil", "updatedAt"], updateTime });
      if (wrote) {
        this.#until = at + LEASE_MS;
        this.#renewedAt = at;
      }
    } catch {
      // A renewal that fails is tried again at the next read; the lease runs on to its own end meanwhile.
    } finally {
      this.#renewing = null;
    }
  }

  /**
   * The answer written, on the update time of a read that found the request still `working` under this node; or null, where nothing is to be written (the
   * loss or the sender's closing is said once). A failed read or write throws, and the queue tries again after its wait. A write that failed on the way and
   * landed all the same is written: the read then finds the request answered under this node with a `finishedAt` of ours.
   */
  async answer(store: BridgeFirestore, data: Record<string, unknown>): Promise<FirestoreDocument | null> {
    this.#answering = true;
    const wrote = await this.#answer(store, data);
    this.#endedNow();
    return wrote;
  }

  /**
   * Card lw-restart-turns: the daemon stops. A request whose turn still runs is answered `node_lost` now, as any machine would answer it 60 s past its lease; the turn
   * then counts as no longer asked for. One whose answer is being written is waited for instead.
   */
  async leave(store: BridgeFirestore): Promise<void> {
    if (this.#lost !== null || this.#now() > this.#until) return;
    if (this.#answering) return this.ended;
    this.#answering = true;
    const at = new Date(this.#now());
    const wrote = await this.#answer(store, nodeLost(at)).catch(() => null);
    this.#lost ??= "the daemon stopped";
    this.#endedNow();
    if (wrote) this.#deps.record({ level: "info", type: "bridge.node_lost_written", msg: `request ${this.id.slice(0, 80)} was answered node_lost: this daemon stops, and its turn with it` });
  }

  async #answer(store: BridgeFirestore, data: Record<string, unknown>): Promise<FirestoreDocument | null> {
    for (let looks = 1; ; looks++) {
      await this.#renewing;
      const read = await this.#ours(store);
      if (read === null || this.#landed(read)) return read;
      const finishedAt = data["finishedAt"];
      if (finishedAt instanceof Date) this.#sent.add(finishedAt.getTime());
      const wrote = await store.patch(this.path, data, { mask: Object.keys(data), updateTime: read.updateTime });
      if (wrote) return wrote;
      if (looks < ANSWER_LOOKS) continue;
      this.#lose("the request changed before its answer was written; the answer was not written");
      return null;
    }
  }

  #landed(read: FirestoreDocument | null): boolean {
    const at = read?.data["finishedAt"];
    return read?.data["worker"] === this.node && read.data["status"] !== "working" && typeof at === "string" && this.#sent.has(Date.parse(at));
  }

  /** The request read before an answer, while it is `working` under this node or answered by us already; else null. */
  async #ours(store: BridgeFirestore): Promise<FirestoreDocument | null> {
    // With an answer sent off, the read says more than the clock: it may have landed before the lease ran out.
    if (this.#sent.size === 0 && this.lost() !== null) return null;
    let read: FirestoreDocument | null;
    try {
      read = await store.get(this.path);
    } catch (error) {
      // An answer written on no precondition could overwrite a `node_lost`, so it waits for a read.
      throw error instanceof BridgeError ? new AnswerUnread(`${error.service}, the read before the answer`, error.status, error.code) : error;
    }
    if (this.#landed(read)) return read;
    if (this.lost() !== null) return null;
    const status = read?.data["status"];
    if (status === "cancelled" || status === "expired") {
      // bloomwinnow closed it after the last re-read: the queue's own closing, not a lost lease.
      this.#lost ??= `the request was ${String(status)}`;
      this.#deps.record({ level: "info", type: "bridge.request_closed", msg: `request ${this.id.slice(0, 80)} was ${String(status)} on the sender's side; the answer was not written` });
      return null;
    }
    if (!read || status !== "working" || read.data["worker"] !== this.node) {
      this.#lose(`the request is no longer working under this node (${read ? String(status) : "gone"}); the answer was not written`);
      return null;
    }
    return read;
  }
}

/** What a request is answered whose machine is gone. */
const nodeLost = (at: Date) => ({ status: "error", error: { code: "node_lost", message: "the node working on this request lost its lease" }, finishedAt: at, updatedAt: at });

/** Card G1: a body with a non-empty `group` and no long-run `check`. */
function isGrouped(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return typeof b["group"] === "string" && b["group"] !== "" && b["check"] === undefined;
}

/** All of `work`, or `limitMs`, whichever is first; never throws. */
export async function within(limitMs: number, work: Promise<unknown>[]): Promise<void> {
  if (work.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled(work), new Promise((done) => (timer = setTimeout(done, limitMs)))]);
  clearTimeout(timer);
}

/** One per daemon: the node's name, and the memory of whether the rules take the lease fields. */
export class Leases {
  readonly node: string;
  readonly #deps: LeasesDeps;
  readonly #now: () => number;
  #refusedUntil = 0;
  /** The requests taken here and not yet answered, with the store each is in. */
  readonly #open = new Map<Lease, BridgeFirestore>();
  #leaving = false;
  #saidGroup = false;

  constructor(deps: LeasesDeps) {
    this.#deps = deps;
    this.node = deps.node;
    this.#now = deps.now ?? Date.now;
  }

  /**
   * §10.6: a request that names another node is not ours to take. Card G1: nor, off the mini, one with no `node` whose body carries a `group` (a council
   * turn's seats go out together, and placement keeps a group's rows in each node's own store, so two nodes would never see each other's);
   * the mini takes it; one addressed to this node is taken here. A long-run check (`body.check`) is the exception: it is not placed. Left quietly, said once per process.
   */
  mine(data: Record<string, unknown>): boolean {
    const named = data["node"];
    if (typeof named === "string" && named !== "" && named !== this.node) return false;
    // A request that names this node is taken where it is addressed (§4.4): a silent timeout is worse than a placement checked only here.
    if (!isMini(this.node) && !this.#deps.only?.() && named !== this.node && isGrouped(data["body"]) && !this.#deps.groupsShared?.()) {
      if (!this.#saidGroup) {
        this.#saidGroup = true;
        this.#deps.record({ level: "info", type: "bridge.group_left", msg: `grouped requests stay with the mini: this node (${this.node}) leaves a request that carries a group untaken` });
      }
      return false;
    }
    return true;
  }

  /**
   * Card lw-restart-turns: the daemon stops: nothing more is taken, and every request still worked on here is answered `node_lost`, all at the same time and within
   * LAST_ANSWERS_MS. One that isn't by then is answered by the sweep of any machine, 60 s past its lease, as before.
   */
  async leave(limitMs = LAST_ANSWERS_MS): Promise<void> {
    this.#leaving = true;
    await within(limitMs, [...this.#open].map(([lease, store]) => lease.leave(store)));
  }

  #opened(lease: Lease, store: BridgeFirestore): Lease {
    this.#open.set(lease, store);
    void lease.ended.then(() => this.#open.delete(lease));
    // A take that was out as the stop began.
    if (this.#leaving) void lease.leave(store);
    return lease;
  }

  /**
   * Card lw-restart-turns: who else can take a request that is ours to take: `none` where this is the only computer, `not this` for one that names this
   * machine or is grouped with the groups not shared, else `any`.
   */
  others(data: Record<string, unknown>): "any" | "not this" | "none" {
    if (this.#deps.only?.()) return "none";
    return data["node"] === this.node || (isGrouped(data["body"]) && !this.#deps.groupsShared?.()) ? "not this" : "any";
  }

  /**
   * The take: open → working on the document's update time, with `worker` and `leaseUntil` unless the rules refused those fields not long
   * ago. Refused now (a 403), the same take is made without them; if that one lands, the lease is not in force and that is said once. Any
   * other failure is thrown as the plain take would have. `lease` is null where no lease is in force.
   */
  async take(store: BridgeFirestore, doc: FirestoreDocument): Promise<{ taken: FirestoreDocument | null; lease: Lease | null }> {
    if (this.#leaving) return { taken: null, lease: null };
    const startedAt = new Date(this.#now());
    const plain = () => store.patch(doc.path, { status: "working", startedAt, updatedAt: startedAt }, { mask: ["status", "startedAt", "updatedAt"], updateTime: doc.updateTime });
    if (this.#now() < this.#refusedUntil) return { taken: await plain(), lease: null };
    try {
      const taken = await store.patch(doc.path, { status: "working", startedAt, updatedAt: startedAt, worker: this.node, leaseUntil: new Date(startedAt.getTime() + LEASE_MS) }, { mask: ["status", "startedAt", "updatedAt", "worker", "leaseUntil"], updateTime: doc.updateTime });
      return { taken, lease: taken ? this.#opened(new Lease(this.#deps, doc.path, startedAt.getTime()), store) : null };
    } catch (error) {
      if (!(error instanceof BridgeError) || error.status !== 403) throw error;
      const taken = await plain();
      if (taken) {
        // Takes that ran together before the first refusal came back are one refusal, said once.
        const said = this.#now() < this.#refusedUntil;
        this.#refusedUntil = this.#now() + LEASE_REFUSAL_MEMORY_MS;
        if (!said) this.#deps.record({ level: "warn", type: "bridge.lease_unavailable", msg: `the rules refused the lease fields on a take (status 403); requests are taken without a lease, as before, and the fields are tried again in ${LEASE_REFUSAL_MEMORY_MS / 60_000} min` });
      }
      return { taken, lease: null };
    }
  }
}

export interface NodeLostDeps {
  session: () => { store: BridgeFirestore; owner: string } | null;
  /** seats.bridge.take_requests: with it off, nothing is answered. */
  taking: () => boolean;
  record: Record_;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
}

/**
 * §10.5: once a minute, the `working` requests that carry a `leaseUntil` more than 60 s past are answered `node_lost`, on the update time the
 * query returned as the precondition (first writer wins). A request with no `leaseUntil` is never touched, so one left `working` before this
 * was live stays as it is.
 */
export class NodeLostSweep {
  readonly #deps: NodeLostDeps;
  #started = false;
  readonly #saidAt = new Map<string, number>();

  constructor(deps: NodeLostDeps) {
    this.#deps = deps;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    const loop = async () => {
      await this.sweep();
      this.#schedule(() => void loop(), SWEEP_EVERY_MS);
    };
    this.#schedule(() => void loop(), SWEEP_EVERY_MS);
  }

  async sweep(): Promise<number> {
    if (!this.#deps.taking()) return 0;
    const session = this.#deps.session();
    if (!session) return 0;
    let working: FirestoreDocument[];
    try {
      working = await session.store.where(`users/${session.owner}/bridge/v1`, "requests", "status", "working", SWEEP_LOOK);
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "the working-request query failed");
      return 0;
    }
    let written = 0;
    for (const doc of working) {
      const until = doc.data["leaseUntil"];
      if (typeof until !== "string") continue;
      const at = Date.parse(until);
      if (!Number.isFinite(at) || this.#now() <= at + NODE_LOST_AFTER_MS) continue;
      const now = new Date(this.#now());
      const data = nodeLost(now);
      try {
        const wrote = await session.store.patch(doc.path, data, { mask: Object.keys(data), updateTime: doc.updateTime });
        if (wrote) {
          written++;
          this.#deps.record({ level: "info", type: "bridge.node_lost_written", msg: `request ${(doc.path.split("/").at(-1) ?? "").slice(0, 80)} was answered node_lost: ${Math.round((this.#now() - at) / 1000)} s past its lease` });
        }
      } catch (error) {
        this.#error(error instanceof BridgeError ? error.message : "a node_lost answer could not be written");
      }
    }
    return written;
  }

  #error(msg: string): void {
    const said = this.#saidAt.get(msg) ?? -Infinity;
    if (this.#now() - said < ERROR_QUIET_MS) return;
    this.#saidAt.set(msg, this.#now());
    this.#deps.record({ level: "warn", type: "bridge.error", msg });
  }

  #schedule(fn: () => void, ms: number): void {
    const timer = (this.#deps.setTimeout ?? setTimeout)(fn, ms);
    timer.unref?.();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}
