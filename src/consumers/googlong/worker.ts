/**
 * The googlong consumer, contract sections 1 and 3.
 *
 * googlong writes a request document; this holds an outbound listener, claims
 * one in a transaction, does the work, and writes the answer back. The
 * direction is inverted because onebrowser exposes nothing publicly and Cloud
 * Functions cannot reach a tailnet.
 *
 * Three rules run everything here, and all three are about not making things
 * worse:
 *
 *   - One Google navigation at a time (section 5). Work queues rather than
 *     overlapping, because the home IP is the whole advantage of this setup.
 *   - A budget measured from the claim (section 1.2). Work that overruns is
 *     abandoned and reported as `timeout`, because googlong is holding a
 *     function instance open and would rather have an error than a hang.
 *   - `rate_limited` is returned early, not waited out (section 3). An eight
 *     second client budget cannot absorb a thirty second pacing wait, so a slot
 *     more than three seconds away is refused at once with retryAfterSec.
 */
import type { Logger } from "../../logging.ts";
import { LAST_ANSWERS_MS, within } from "../../seats/bridge/lease.ts";
import { workerId } from "./worker-id.ts";
import { failure, type Envelope, type ErrorCode } from "./envelope.ts";
import {
  expireAtLooksWrong,
  isExpired,
  type RequestDocument,
  type RequestStore,
} from "./requests.ts";

/** Section 1.2, measured from the claim. */
/**
 * What this document's route is allowed, which for §4.8 depends on its body.
 *
 * `fetch` declares three budgets rather than one, because only the scroll pass
 * needs the long one — 10, 20 and 45 seconds for `load`, `idle` and `scroll`.
 * A single 45 s number would have made every `load` fetch hold the profile's
 * one in-flight slot for four and a half times what it needs.
 */
export function budgetForRoute(document: { route: string; body: Record<string, unknown> }): number | undefined {
  if (document.route !== "fetch") return ROUTE_BUDGET_MS[document.route];
  const settle = document.body["settle"];
  return SETTLE_BUDGET_MS[(settle === "load" || settle === "scroll" ? settle : "idle")];
}

export const ROUTE_BUDGET_MS: Readonly<Record<string, number>> = {
  health: 2_000,
  search: 6_000,
  videos: 6_000,
  /**
   * Longer than search, because `engine` is not one engine.
   *
   * A recipe may be slower than Google by design — ia_scholar waits twelve
   * seconds between requests because the archive is volunteer-funded — and the
   * first request after a profile launches pays for a cold browser. googlong's
   * first ia_scholar request of a session timed out at six seconds while every
   * later one answered in 652 to 759 ms.
   */
  engine: 10_000,
  /**
   * §4.9: the same as a search, and for the same reason — it is what googlong's
   * client will wait for. Three tokens spend four seconds on the site's two
   * second gap, so this is the budget the batch size was chosen against rather
   * than a number beside it. See resolve.ts.
   */
  resolve: 6_000,
  "tapesearch/search": 10_000,
  "tapesearch/episode": 15_000,
  captions: 15_000,
};

/** Section 3: a slot further away than this is refused rather than waited for. */
import { SETTLE_BUDGET_MS } from "./fetch-page.ts";

export const PACING_PATIENCE_MS = 3_000;

/**
 * How long a consumer is told to leave a walled site alone is the wall's ladder's since card L1 (25 November): an
 * hour, then six, then a day and the owner's look. See src/challenge/ladder.ts; the fixed 900 s it replaces is gone.
 */

/**
 * What to tell a consumer whose profile is mid-navigation. Short: the thing it
 * is waiting for is one page load, not a pacing window.
 */
export const RETRY_AFTER_BUSY_S = 3;

/**
 * Card t1: a queue document that reaches us more than this long after it was written is said at warn, else debug.
 * The contract's section 1 expects a claim within a second; vtour's first health document took about six.
 */
export const ARRIVAL_WARN_MS = 2_000;

/**
 * Card t1: how long after it was written (its own `createdAt`, the writer's clock) a document is, at `at` (ours), in
 * ms; null where the document carries no `createdAt` (documentFrom gives the epoch then). The writer's clock may be
 * off ours by a second or so, which this cannot tell apart.
 */
export function writtenLagMs(document: Pick<RequestDocument, "createdAt">, at: number): number | null {
  const created = Date.parse(document.createdAt);
  if (!Number.isFinite(created) || created <= 0) return null;
  return at - created;
}

export interface RouteResult {
  envelope: Envelope;
}

/** What the worker needs from the rest of the daemon, kept small on purpose. */
export interface WorkerDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  store: RequestStore;
  logger: Logger;
  /** Answer one request. Throws only for genuinely unexpected failures. */
  handle(document: RequestDocument, signal: AbortSignal): Promise<Envelope>;
  /** Called for each finished request, so the daemon can record an event. */
  onFinished?(document: RequestDocument, envelope: Envelope, tookMs: number, claimedLagMs?: number | null): void;
  /** Card t1: the queue's name (the consumer's config key), for the arrival line. */
  name?: string;
  now?: () => number;
  worker?: string;
  /**
   * What this document gets, when the route's default is not the answer.
   * Contract §1.2: the engine budget is per recipe.
   */
  budgetFor?(document: RequestDocument): number | undefined;
  /**
   * The profile this document will navigate in, or undefined when it will not
   * navigate at all — `health`, or anything already in the cache. Only work
   * that opens a page is held to one at a time.
   */
  needsProfile?(document: RequestDocument): string | undefined;
  /**
   * Card R1 (contract multi-node §11.4): whether this node takes the document at all. False leaves it pending, untouched, for the node that
   * publishes the route and holds every identity it may use. Not asked of a document past its deadline (anyone may close that one), and absent,
   * as on a node without `holds.enabled`, every document is taken as before.
   */
  claimable?(document: RequestDocument): boolean;
  /**
   * Card AB1g: told of each document the listener delivers, before it is claimed or refused, and nothing else (it claims nothing, answers nothing and a
   * throw is swallowed). The `ia_borrow` runner learns from it that a continuation is waiting for a held loan.
   */
  onArrived?(document: RequestDocument): void;
  /**
   * Overridable so a test can prove the budget without waiting six real
   * seconds. The pre-commit hook runs the unit suite on every commit, and a
   * check nobody wants to wait for is a check people start skipping.
   */
  budgetMs?: number;
  /**
   * Profiles with a navigation in flight (section 5), shared by every consumer's worker (card v1): one queue's request
   * on a profile refuses another queue's on the same one, as two on one queue always did. Absent, this worker's own.
   */
  busy?: Set<string>;
  /**
   * Card CL1: `closed`: this node answered `node_lost` for a claim whose machine said nothing for too long. `lost`: this node's own request was closed by
   * another machine meanwhile, so its work was stopped and its answer was not written.
   */
  onLost?(what: "closed" | "lost", request: { id: string; route: string }): void;
  /** Card R1i: how often a node that has left requests offers them again, whatever else happens (ms; default 30 s). A test shortens it. */
  sweepMs?: number;
}

/** Card R1i: a node that left a request offers it again this often while it keeps any. */
export const REOFFER_EVERY_MS = 30_000;

/** Card CL1 (contract §1.1): how long a claim stands without a word from its machine, and how often a machine at work says one. */
export const CLAIM_LEASE_MS = 90_000;
export const CLAIM_RENEW_MS = 30_000;
/** Card CL1: a claim is closed `node_lost` this long after its lease ran out, looked for this often. */
export const CLAIM_LOST_AFTER_MS = 60_000;
export const CLAIM_SWEEP_MS = 60_000;

/** Card CL1: the routes whose lost run may have sent a turn, made a capture or taken a loan. */
const MAY_HAVE_ACTED: ReadonlySet<string> = new Set(["seat", "ia_save", "ia_borrow"]);
/** Card CL1: what a client may show its operator: plain words, under 240 characters, no machine named. */
export const nodeLostWords = (route: string): string =>
  MAY_HAVE_ACTED.has(route)
    ? "The machine doing this stopped before it answered. It may already have been carried out, so look before asking again."
    : "The machine doing this stopped before it answered. Ask again if you still want it.";

/** Card CL1: one claim's lease, moved on while the request is worked on. */
class ClaimLease {
  readonly #store: RequestStore;
  readonly #id: string;
  readonly #worker: string;
  readonly #now: () => number;
  readonly #lost = new AbortController();
  #timer: ReturnType<typeof setInterval> | null;
  #asking = false;
  /** Card lw-restart-turns: its answer is being written, or it was answered as the daemon stopped. */
  state: "working" | "answering" | "left" = "working";
  #endedNow: () => void = () => undefined;
  readonly ended = new Promise<void>((done) => (this.#endedNow = done));

  constructor(store: RequestStore, id: string, worker: string, now: () => number) {
    this.#store = store;
    this.#id = id;
    this.#worker = worker;
    this.#now = now;
    this.#timer = setInterval(() => void this.#renew(), CLAIM_RENEW_MS);
    this.#timer.unref?.();
  }

  /** Aborted when another machine has closed the request. */
  get lost(): AbortSignal {
    return this.#lost.signal;
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** The request is done with here: answered, or lost. */
  end(): void {
    this.stop();
    this.#endedNow();
  }

  /** The daemon stops: what the request's work still does is wanted by nobody. */
  leave(): void {
    this.state = "left";
    this.stop();
    this.#lost.abort();
  }

  async #renew(): Promise<void> {
    if (this.#asking) return;
    this.#asking = true;
    try {
      const ours = await this.#store.renew!(this.#id, this.#worker, new Date(this.#now() + CLAIM_LEASE_MS));
      // Stopped meanwhile: it was our own answer that ended the claim.
      if (!ours && this.#timer) {
        this.stop();
        this.#lost.abort();
      }
    } catch {
      // Not asked (our line, or Firestore): tried again at the next turn of the timer; the work goes on.
    } finally {
      this.#asking = false;
    }
  }
}

/** A request claimed here and not yet answered. */
interface Claim {
  lease: ClaimLease;
  route: string;
  worker: string;
}

/** A route as a line may name it: the client wrote the word. */
const routeWord = (route: string): string => (/^[a-z][a-z_/-]{0,31}$/.test(route) ? route : "of another kind");

export class GooglongWorker {
  #deps: WorkerDeps;
  /** Card CL1: the requests being worked on here, which this node's own sweep leaves alone. */
  readonly #claims = new Map<string, Claim>();
  #lapsedSweep: ReturnType<typeof setInterval> | null = null;
  #sweepSaidAt = -Infinity;
  #stop: (() => void) | null = null;
  /**
   * Work in progress, so `idle()` can wait for it. Not a queue: documents are
   * claimed as they arrive, and what is serialised is navigation on one
   * profile rather than everything.
   */
  #running = new Set<Promise<void>>();
  /** Profiles with a navigation in flight. Section 5 is per profile, not per daemon; shared across queues (card v1). */
  #busy: Set<string>;
  #warnedAboutExpireAt = false;
  /**
   * Card R1i: the documents this node left (the claim gate said "not mine now"), by id. A document is seen once by the listener, so one skipped
   * for a hold this node did not have yet (a hand-over's gap: the other node released, this one's take not usable for 80 s) was never offered
   * again and sat pending with no claim. They are offered again when a hold becomes usable here (`reoffer`) and on a sweep every 30 s while any is
   * kept; one claimed elsewhere or no longer pending is dropped, and one past its deadline takes the ordinary path, answered `timeout`.
   */
  #kept = new Map<string, RequestDocument>();
  #sweep: ReturnType<typeof setInterval> | null = null;
  #offering = false;

  constructor(deps: WorkerDeps) {
    this.#deps = deps;
    this.#busy = deps.busy ?? new Set<string>();
  }

  start(): void {
    if (this.#stop) return;
    this.#stop = this.#deps.store.watchPending((document) => {
      /**
       * Claimed as it arrives, not queued behind whatever else is running.
       *
       * This used to chain every document onto one promise, so a slow
       * navigation on one profile held up every other request on every other
       * profile — including the ones that needed no browser at all. googlong
       * measured it: three requests written together, the third claimed 8.6 s
       * later and only then refused `rate_limited`, by which time its client
       * budget was gone. Section 3's early refusal is only early if the
       * decision happens when the request arrives.
       */
      try {
        this.#deps.onArrived?.(document);
      } catch {
        // A notice that fails never stops the claim.
      }
      const work = this.#take(document).catch(() => undefined);
      this.#running.add(work);
      void work.finally(() => this.#running.delete(work));
    });
    if (this.#deps.store.lapsed && this.#deps.store.closeLapsed) {
      this.#lapsedSweep = setInterval(() => void this.closeLapsed(), CLAIM_SWEEP_MS);
      this.#lapsedSweep.unref?.();
    }
  }

  /**
   * Card CL1: answer `node_lost` for the claims whose machine has said nothing for CLAIM_LOST_AFTER_MS past their lease, whichever machine it was (this one
   * before a restart too). The request is never run here instead: the lost run may have acted.
   */
  async closeLapsed(): Promise<number> {
    const { store } = this.#deps;
    if (!store.lapsed || !store.closeLapsed) return 0;
    const now = (this.#deps.now ?? Date.now)();
    let closed = 0;
    try {
      for (const claim of await store.lapsed(new Date(now - CLAIM_LOST_AFTER_MS))) {
        if (this.#claims.has(claim.id)) continue;
        if (!(await store.closeLapsed(claim, failure("node_lost", nodeLostWords(claim.route)), new Date(now)))) continue;
        closed += 1;
        this.#deps.onLost?.("closed", { id: claim.id, route: claim.route });
      }
    } catch (error) {
      // Said once an hour: the next minute asks again.
      if (now - this.#sweepSaidAt >= 3_600_000) {
        this.#sweepSaidAt = now;
        this.#deps.logger.warn({ consumer: this.#deps.name ?? "googlong", err: error }, "the claims past their lease could not be read or closed");
      }
    }
    return closed;
  }

  #leaving = false;

  /**
   * Card lw-restart-turns: the daemon stops: nothing more is claimed, and every claim still worked on is answered `node_lost`, all at the same time and within
   * `limitMs`. One whose answer is being written is waited for; one not answered by then is closed by any machine's sweep, as before.
   */
  async leave(limitMs = LAST_ANSWERS_MS): Promise<void> {
    this.#leaving = true;
    await within(limitMs, [...this.#claims].map(([id, claim]) => this.#left(id, claim)));
  }

  async #left(id: string, { lease, route, worker }: Claim): Promise<void> {
    if (lease.state !== "working") return lease.ended;
    lease.leave();
    const at = new Date((this.#deps.now ?? Date.now)());
    const wrote = await this.#deps.store.finishIfOurs?.(id, worker, failure("node_lost", nodeLostWords(route)), at).catch(() => false);
    if (wrote) this.#deps.onLost?.("closed", { id, route });
  }

  stop(): void {
    this.#stop?.();
    this.#stop = null;
    if (this.#sweep) clearInterval(this.#sweep);
    this.#sweep = null;
    if (this.#lapsedSweep) clearInterval(this.#lapsedSweep);
    this.#lapsedSweep = null;
    this.#kept.clear();
  }

  /** For the status and the tests: how many left documents are being kept. */
  kept(): number {
    return this.#kept.size;
  }

  /**
   * Card R1i: offer every kept document again (a hold became usable here, or the sweep). A document no longer pending is dropped without a read of
   * its own work; the others go through `#take` as when they first arrived, which keeps them again if the gate still says no.
   */
  async reoffer(): Promise<void> {
    if (this.#offering || this.#kept.size === 0) return;
    this.#offering = true;
    try {
      for (const [id, document] of [...this.#kept]) {
        this.#kept.delete(id);
        const isPending = this.#deps.store.isPending;
        if (isPending && !isExpired(document, (this.#deps.now ?? Date.now)())) {
          const pending = await isPending.call(this.#deps.store, id).catch(() => null);
          if (pending === false) continue;
        }
        const work = this.#take(document, true).catch(() => undefined);
        this.#running.add(work);
        void work.finally(() => this.#running.delete(work));
      }
    } finally {
      this.#offering = false;
    }
  }

  #keep(document: RequestDocument): void {
    this.#kept.set(document.id, document);
    if (this.#sweep) return;
    this.#sweep = setInterval(() => {
      if (this.#kept.size === 0 && this.#sweep) {
        clearInterval(this.#sweep);
        this.#sweep = null;
        return;
      }
      void this.reoffer();
    }, this.#deps.sweepMs ?? REOFFER_EVERY_MS);
    this.#sweep.unref?.();
  }

  /** For tests: wait for everything in progress, however many at once. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.allSettled([...this.#running]);
    }
  }

  async #take(document: RequestDocument, again = false): Promise<void> {
    const now = this.#deps.now ?? Date.now;
    const worker = this.#deps.worker ?? workerId();

    /**
     * Card t1: when a document reached us against when it was written, one line, nothing of its body; warn past
     * ARRIVAL_WARN_MS, so a slow stream is seen without asking the writer.
     */
    const arrivedAt = now();
    const arrivalLag = writtenLagMs(document, arrivedAt);
    if (!again) {
      this.#deps.logger[arrivalLag !== null && arrivalLag > ARRIVAL_WARN_MS ? "warn" : "debug"](
        { consumer: this.#deps.name ?? "googlong", request: document.id, createdAt: document.createdAt, arrivedAt: new Date(arrivedAt).toISOString(), lagMs: arrivalLag },
        "queue document arrived",
      );
    }

    /**
     * Section 1: expireAt drives Firestore's TTL policy, and a policy ignores a
     * field that is a string rather than a Timestamp — the document would then
     * live forever, quietly. Worth saying once; not worth refusing the work.
     */
    if (!this.#warnedAboutExpireAt && expireAtLooksWrong(document)) {
      this.#warnedAboutExpireAt = true;
      this.#deps.logger.warn(
        { request: document.id },
        "expireAt is not a Timestamp, so Firestore's TTL policy will ignore it",
      );
    }

    // Section 1.1: a document past its deadline was abandoned by googlong.
    // Claim it anyway, so it does not sit pending forever, and say what it was.
    if (isExpired(document, now())) {
      const claimed = await this.#deps.store.claim(document.id, worker, new Date(now()));
      if (!claimed) return;
      await this.#answer(
        document,
        failure("timeout", "the request passed its deadline before it was claimed"),
        0,
        writtenLagMs(document, now()),
      );
      return;
    }

    // Card R1: not this node's to take (another holds an identity it needs, or it does not publish the route): left as it is, nothing written.
    if (this.#deps.claimable && !this.#deps.claimable(document)) {
      this.#keep(document);
      return;
    }

    if (this.#leaving) return;
    const claimedAt = now();
    const leased = this.#deps.store.renew !== undefined;
    const claimed = await this.#deps.store.claim(document.id, worker, new Date(claimedAt), leased ? new Date(claimedAt + CLAIM_LEASE_MS) : undefined);
    // Someone else took it. That is the transaction working, not a failure.
    if (!claimed) return;
    const lease = leased ? new ClaimLease(this.#deps.store, document.id, worker, now) : null;
    if (lease) this.#claims.set(document.id, { lease, route: document.route, worker });
    const ended = this.#deps.underWay?.(`queue request ${routeWord(document.route)}`);
    try {
      // A claim that was out as the stop began.
      if (this.#leaving && lease) await this.#left(document.id, { lease, route: document.route, worker });
      else await this.#work(document, claimed, lease, worker);
    } finally {
      ended?.();
      lease?.end();
      this.#claims.delete(document.id);
    }
  }

  /** The claimed request, from the profile's turn to its answer. */
  async #work(document: RequestDocument, claimed: RequestDocument, lease: ClaimLease | null, worker: string): Promise<void> {
    const now = this.#deps.now ?? Date.now;
    // Card t1: the claim's own lag behind the write, for the answered event.
    const claimedLag = writtenLagMs(document, now());

    /**
     * Section 5, per profile rather than per daemon: one navigation in flight
     * on `anonymous` does not hold up one on `tapesearch`.
     *
     * `needsProfile` answers only for work that will actually open a page —
     * `health` touches no browser, and a cache hit is a lookup — so neither
     * waits on anything and neither is refused for being concurrent.
     */
    const profile = this.#deps.needsProfile?.(claimed);
    if (profile && this.#busy.has(profile)) {
      await this.#answer(
        claimed,
        failure(
          "rate_limited",
          `the ${profile} profile is already fetching something`,
          RETRY_AFTER_BUSY_S,
        ),
        0,
        claimedLag,
      );
      return;
    }
    if (profile) this.#busy.add(profile);

    const startedAt = now();
    const envelope = await this.#processAfterBusy(claimed, profile, lease?.lost);
    lease?.stop();
    const tookMs = now() - startedAt;
    if (lease?.state === "left") return;
    if (lease?.lost.aborted) {
      this.#deps.onLost?.("lost", { id: document.id, route: document.route });
      return;
    }
    // Card CL1: written only if no other machine has closed the request; asked every time, since a write held up on a bad line can land late.
    if (lease) lease.state = "answering";
    await this.#answer(document, envelope, tookMs, claimedLag, lease ? worker : null);
  }

  /**
   * Everything between claiming a request and answering it: the budget, its
   * abort, and the handler. Shared so `runLocally` cannot drift from the queue
   * path it is meant to stand in for.
   */
  async #processAfterBusy(document: RequestDocument, profile: string | undefined, lost?: AbortSignal): Promise<Envelope> {
    const budget =
      this.#deps.budgetMs ??
      this.#deps.budgetFor?.(document) ??
      budgetForRoute(document) ??
      ROUTE_BUDGET_MS["search"]!;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget);
    if (typeof timer === "object" && "unref" in timer) timer.unref?.();

    let envelope: Envelope;
    try {
      envelope = await Promise.race([
        this.#deps.handle(document, controller.signal),
        new Promise<Envelope>((resolve) =>
          setTimeout(
            () => resolve(failure("timeout", `the ${document.route} route ran past its ${budget / 1000}s budget`)),
            budget,
          ).unref?.(),
        ),
        // Card CL1: closed by another machine: the work is stopped as at the end of its budget, and what it answers is not written.
        ...(lost ? [new Promise<Envelope>((resolve) => lost.addEventListener("abort", () => resolve(failure("node_lost", "the request was closed by another machine")), { once: true }))] : []),
      ]);
    } catch (error) {
      envelope = failure("upstream", (error as Error).message);
    } finally {
      clearTimeout(timer);
      controller.abort();
      /**
       * Released when the answer is decided, not when the late work finishes.
       * A navigation that ran past its budget keeps going and still caches —
       * that is deliberate, see makeHandler — but holding the profile for it
       * would make one slow page block the next request for as long again.
       */
      if (profile) this.#busy.delete(profile);
    }

    return envelope;
  }

  /**
   * Run one request here, without the queue.
   *
   * The same path a claimed document takes — the profile-busy check, the budget
   * and its abort, the handler with its cache and pacing, and the same
   * `onFinished` event — minus the Firestore claim and write, because there is
   * no document in Firestore to claim or write back to.
   *
   * It exists because engine changes could not be verified end to end from
   * here: the smoke route writes a `health` request and nothing else, so the
   * only ways to exercise a real engine were a new route or waiting for
   * googlong to send one. Verifying a fix by reasoning about the code that
   * contains the fix is not verification.
   */
  async runLocally(document: RequestDocument): Promise<{ envelope: Envelope; tookMs: number }> {
    const now = this.#deps.now ?? Date.now;
    const startedAt = now();
    /**
     * The profile-busy check too, so a local run cannot barge past a request
     * googlong is already being served — the daemon has one browser per profile
     * and this is not a way around that.
     */
    const profile = this.#deps.needsProfile?.(document);
    if (profile && this.#busy.has(profile)) {
      const envelope = failure(
        "rate_limited",
        `the ${profile} profile is already fetching something`,
        RETRY_AFTER_BUSY_S,
      );
      this.#deps.onFinished?.(document, envelope, 0);
      return { envelope, tookMs: 0 };
    }
    if (profile) this.#busy.add(profile);

    const envelope = await this.#processAfterBusy(document, profile);
    const tookMs = now() - startedAt;
    this.#deps.onFinished?.(document, envelope, tookMs);
    return { envelope, tookMs };
  }

  async #answer(document: RequestDocument, envelope: Envelope, tookMs: number, claimedLagMs: number | null, onlyAs: string | null = null): Promise<void> {
    const now = this.#deps.now ?? Date.now;
    try {
      if (onlyAs !== null && this.#deps.store.finishIfOurs) {
        if (!(await this.#deps.store.finishIfOurs(document.id, onlyAs, envelope, new Date(now())))) {
          this.#deps.onLost?.("lost", { id: document.id, route: document.route });
          return;
        }
      } else await this.#deps.store.finish(document.id, envelope, new Date(now()));
    } catch (error) {
      // Nothing more can be done for this request; googlong's deadline handles
      // it. Say so rather than throwing into the queue.
      this.#deps.logger.warn(
        { request: document.id, err: error },
        "could not write the answer back",
      );
      return;
    }
    this.#deps.onFinished?.(document, envelope, tookMs, claimedLagMs);
  }
}

/**
 * Section 3's mapping, from what this daemon knows internally to what googlong
 * reads. The one that matters: an interstitial is `challenge`, not `upstream`,
 * because googlong pauses the source for retryAfterSec rather than retrying
 * into the same wall.
 */
export function codeForInternal(
  reason:
    | "paced"
    | "breaker_open"
    | "interstitial"
    | "consent"
    | "not_running"
    | "budget"
    | "parse"
    | "unknown",
): ErrorCode {
  switch (reason) {
    case "paced":
      return "rate_limited";
    case "breaker_open":
    case "interstitial":
      return "challenge";
    case "consent":
      return "consent";
    case "not_running":
      return "upstream";
    case "budget":
      return "timeout";
    case "parse":
      return "parse_failed";
    default:
      return "upstream";
  }
}
