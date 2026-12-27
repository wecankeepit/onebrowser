/**
 * Card AB1d (contract proposals/ia-borrow.md, manager's rulings of 22 December 2026): the loan lifecycle of the `ia_borrow` route, against a `Reader`
 * (the profile's page; a fake in the tests). The route stays off: nothing here reaches a page until a reader is wired in and the route is named in googlong's
 * `routes`. This is the order of work, the counts, the return on every exit, the continuation, and the sweep for a loan left open.
 *
 * **Order.** parse (`parseIaBorrowRequest`) → anonymous metadata (`open_item` when the item is not restricted) → open the item (a page step) →
 * signed in or `not_signed_in` → the ledger row, written BEFORE the first click that could borrow → the loan step (`iarchive:loan`, 60 s apart, 20 a day) →
 * `borrowStep` (AB1b3: a bare Borrow is a loan-taking click, the page is polled and reloaded before "no loan" is said) → the timer (unreadable or over
 * 3,600 s: no work, returned at once, `no_copy` / `loan_not_an_hour`) → the pages (moved to by flips, each flip a page step; a leaf is read only from what
 * the reader holds, and a flip that does not move the place stops the request with `next`) or the search (a page step) → the return, in every exit:
 * AB1b3's `returnStep`, confirmed only after a reload. Every click is made only where the control is (AB1b4, the reader's own reach check).
 *
 * **Counts.** `loan` once per loan attempt, before the first borrow click (a click the reach check refused, an open loan that is not ours, and a
 * continuation spend none). `page` for each navigation or reload (the item, the reload that looks for a loan, a reload in the return rounds), each flip (two
 * leaves, no page load: probe 9 measured one) and each search call; DOM reads are not steps. Every step counts on the reader's own pacer and on `home-archive`. A request's own return after a stop is
 * the one step that goes past the stop (its click and the reload that confirms it: one round); it still waits for its slot. The sweep is never exempt.
 *
 * **A loan left open.** The ledger (`iarchive_loans`) holds one row for each loan this route may have taken: item, request, state, times, counts, and
 * never any page text. The sweep (at start and every five minutes) touches only rows of its own, never a loan the owner took by hand, wakes the profile and
 * runs the same reload-confirmed return: at most three wakes a row, five minutes apart, one loud event a row, then it waits for the hour to end the loan
 * (`lapsed`). A row it finds nothing on is `not_taken` (the row is written before the click, so this is a clean end, not a failure).
 *
 * **A continuation.** An answer with `next` because the bytes ran out keeps the loan 10 minutes (`held`; `heldUntil` in the answer). A request continues
 * it only if it names the same item, arrives within the 10 minutes, and its `pages` is a list whose first leaf is `next`, and the timer still reads with
 * room left. Anything else returns the held loan first and takes a new one, counted.
 *
 * **Nothing is kept.** Page text, a snippet and the search phrase are in memory for the request and in the answer; never in an event, a log line, the
 * ledger or a file. An error from the reader is mapped to a named code and its words are never copied.
 */
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import { HeldElsewhereError, PacedError } from "../policy/pacing.ts";
import { IArchiveStopped, type IaBorrowRequest } from "./index.ts";
import { borrowStep, type Control, MAX_LOAN_SECONDS, pickBorrow, returnStep, safeToReturn, timerSeconds, type LoanDriver, type LoanRecord } from "./loan.ts";
import { parseSearchInside, type SignedIn } from "./reader.ts";

export const HOUR_MS = 3_600_000;
/** A loan kept for a continuation is returned after this. */
export const HELD_MS = 10 * 60_000;
/** A request's work ends this long before the loan's hour does. */
export const MARGIN_MS = 5 * 60_000;
/**
 * Card AB1g (contract repository, proposals/ia-borrow.md on main at 25efafd, "A queued request's time"): a QUEUED request reads for at most this long, counted from the start of its
 * reading, then ends with `next` and holds the loan as the byte limit does. The owner's own local run is not bound by it (it keeps the 60-minute budget).
 */
export const QUEUED_READ_MS = 10 * 60_000;
/**
 * Card AB1g: how long before a request's `deadlineAt` the reading stops with `next`, so that the answer is written in time and the pages already read
 * are not lost to `timeout`. Made of the steps that can still follow the last time the reader looked at the clock:
 *   - the last leaf in hand: one flip's wait for its slot (`PAGE_WAIT_MS` 12 s), the flip and its settling (about 3 s) and the leaf's text-layer wait
 *     (the reader's `LEAF_FILL_MS` 6 s): 21 s;
 *   - the return, when the loan cannot be held (the hour is near): a page step's wait (12 s), the click (about 2 s), the reload and its wait for the page
 *     (the reader's `PAGE_READY_MS` 12 s): 26 s;
 *   - the answer's write to the queue and the listener's round trip: 10 s.
 * The clock is the daemon's, `deadlineAt` the writer's (a skew of seconds is inside the margin's own rounding; the contract's 20 minutes are not close).
 */
export const LAST_LEAF_MS = 21_000;
export const RETURN_MS = 26_000;
export const ANSWER_WRITE_MS = 10_000;
export const DEADLINE_MARGIN_MS = LAST_LEAF_MS + RETURN_MS + ANSWER_WRITE_MS;
/**
 * A new request that has less than the margin plus this before its `deadlineAt` (about three minutes: the contract's "under about 3 minutes", 177 s) takes no
 * loan and answers `timeout`, detail `deadline`, as that section says (a loan counted for a book that cannot be read): the 60 s
 * gap between loans waited for (up to 65 s), the page opened (up to 12 s) and the timer read, rounded to two minutes.
 */
export const START_BEFORE_DEADLINE_MS = 2 * 60_000;
export const SWEEP_EVERY_MS = 5 * 60_000;
export const SWEEP_WAKES = 3;
/** A loan whose timer ends later than its row's expiry by more than this is not the one the row took. */
export const NOT_OURS_MS = 3 * 60_000;
/** A row the Archive's own hour has ended is `lapsed` this long after its expiry. */
export const LAPSE_GRACE_MS = 5 * 60_000;
/** No request flips more than this far: a whole 330-leaf book is about 165 flips; this is a stop against a loop, not a figure. */
export const MAX_FLIPS = 1_000;
/**
 * The answer's bound, measured with `Buffer.byteLength` on the JSON of the whole answer (not the raw text). Ours is under the contract's ceiling for a whole
 * response (900,000: onebrowser-contract.md section 1.2) by choice: it is the fetch route's default, so a client sees one figure. One leaf that alone
 * exceeds the bound is cut and flagged `truncated`, so `next` always advances.
 */
export const MAX_ANSWER_BYTES = 512_000;
/** A request's own return after the Archive's stop may pass it at most this often: the reload that confirms it, with one spare. The click is not a step. */
export const MAX_STOP_PASSES = 2;

/** What the profile's page can do. A fake implements it in the tests; the daemon's CDP tab implements it when the route is switched on. */
export interface Reader {
  /** Close the page this reader holds (a request that keeps its loan for a continuation keeps it open). */
  close?(): Promise<void> | void;
  /** Load the item's page (one navigation) and say whether the profile shows the owner signed in. */
  open(item: string): Promise<{ signedIn: SignedIn }>;
  controls(): Promise<Control[]>;
  /** One click at a control's point. `false`: nothing was clicked because the control is not reachable there. */
  click(point: { x: number; y: number; label: string }): Promise<boolean | void>;
  timer(): Promise<unknown>;
  reload(): Promise<void>;
  /**
   * Where the reader is (probe 9: `n9`, containers 7..12): the leaf index the reader shows, and the leaf indices it holds containers for. Read from the
   * page, never moved by this call. `index` null: the reader was not found.
   */
  place(): Promise<{ index: number | null; held: number[] }>;
  /**
   * One flip of the reader's own control (two leaves; no page load). `false`: the control could not be reached and nothing was clicked. The reader moves
   * only this way: opening a leaf by its address did not move it in probe 9.
   */
  flip(direction: "next" | "prev"): Promise<boolean>;
  /** The text of one leaf the reader holds (from `place().held`), as it stands. Null: the reader holds no container for it. Never moves the reader. */
  read(leaf: number): Promise<{ text: string; via: "layer" | "ocr" } | null>;
  /** The reader's own search-inside call, the status and the body as the Archive answered. */
  search(item: string, phrase: string): Promise<{ status: number; body: string }>;
}

export interface IaPage {
  n: number;
  text: string;
  via: "layer" | "ocr";
  lent: true;
  /** No text was found on this leaf. It says nothing about the leaf being blank: it may be a picture, or a page the Archive did not recognise. Always present on an empty leaf. */
  empty?: true;
  /** The leaf alone was larger than the answer's bound and was cut: a fact about this answer, never about the page. */
  truncated?: true;
}

export interface IaBorrowSuccess {
  ok: true;
  item: string;
  lent: true;
  loan: { taken: string; returned: string | false; kind: "1h"; heldUntil?: string };
  pages: IaPage[];
  hits: Array<{ page: number | null; snippet: string }>;
  why: string;
  next?: number;
}

export interface LoanLedger {
  add(item: string, request: string, createdAt: number, expiresAt: number): number;
  update(id: number, patch: Partial<{ state: string; expiresAt: number; heldUntil: number; nextLeaf: number; wakes: number; lastWake: number; loud: boolean; endedAt: number }>): void;
  rows(states: readonly string[]): LedgerRow[];
}
export interface LedgerRow {
  id: number;
  item: string;
  request: string;
  state: string;
  createdAt: number;
  expiresAt: number;
  heldUntil: number;
  nextLeaf: number;
  wakes: number;
  lastWake: number;
  loud: boolean;
  endedAt: number;
}

export interface BudgetLike {
  step(kind: "loan" | "page", maxWaitMs?: number, options?: { ignoreStop?: boolean }): Promise<number>;
}

export type MetadataVerdict = "restricted" | "open" | "missing" | "unreadable";

/** What the anonymous metadata read says: the verdict, and the item's `imagecount` (its leaf count) where it is a positive integer, else null. */
export interface MetadataRead {
  verdict: MetadataVerdict;
  imagecount: number | null;
}

/** Why the `iarchive` identity may not be used now, other than the `home-archive` stop: an open challenge, an open breaker, or a hold this node does not have. */
export type IdentityRefusal = "challenge" | "breaker" | "held";

export interface LifecycleDeps {
  /** A fresh page of the `iarchive` profile for one request or one wake. */
  reader: () => Promise<Reader> | Reader;
  budget: BudgetLike;
  ledger: LoanLedger;
  /** The anonymous read of `/metadata/<item>`, for `access-restricted-item`. */
  metadata: (item: string) => Promise<MetadataRead>;
  /**
   * Whether the `iarchive` identity is usable now, apart from the `home-archive` stop (which a request's own return may pass, once): null when it is,
   * else why not. An open challenge or a refusal on archive.org, the profile's breaker, and a hold this node does not have all refuse everything,
   * the return of a loan included; that return then goes to the ledger as unconfirmed with its loud event. The daemon's wiring (AB1f) reads these from
   * the registry. Required, with no default: a wire that was forgotten must fail the type check, not open the gate.
   */
  identityRefusal: () => IdentityRefusal | null;
  /**
   * Card AB1f1 (the manager's ruling of 22 December 2026): seconds a NEW request should wait because the owner's live view is open on the `iarchive` profile with
   * recent input (the same account: a loan appearing or vanishing under the owner's hands is what to avoid), 0 when it is not. Asked before anything is opened or
   * counted, for a new request only; a continuation, and a loan already held, carry on and return. Required, like `identityRefusal`.
   */
  viewBusySeconds: () => number;
  /** The `home-archive` stop's end in epoch ms, or 0 when there is none. */
  stoppedUntil: () => number;
  /** A 429 on archive.org: stop `home-archive` (the longer of an hour and the Retry-After). */
  onRateLimited: () => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /**
   * Card SI1: the reader's page showed the profile signed in, for a visit that began at `since` (epoch ms). The daemon closes this profile's `login` cards raised before it,
   * as a good keep-alive does: the profile has none, and a card left by a sign-in the owner made by hand would otherwise be abandoned a day later and say "signed out".
   * Optional: a wire without it does as before.
   */
  signedInSeen?: (since: number) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Run `fn` once after `ms`; returns a cancel. Tests drive it by hand. */
  schedule?: (fn: () => void, ms: number) => () => void;
  maxAnswerBytes?: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const retryAfter = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

/** A request in flight: its reader, its row, and what the loan's record says. */
interface Session {
  reader: Reader;
  rowId: number;
  item: string;
  record: LoanRecord;
  takenAt: number;
  /** The loan's end, from its timer. */
  endsAt: number;
  /** Set when the Archive's stop or a spent figure refused a step of this session's return: the sweep does not count such a wake against its row. */
  waitedOut?: boolean;
  /** How many rounds of its return have begun while the Archive's stop was in force. */
  stoppedRounds: number;
  /** How many steps this session has taken past the Archive's stop (a request's own return only; never more than MAX_STOP_PASSES). */
  passes: number;
  /** How many leaves the item has, from its page, where it said. */
  leaves: number | null;
}

interface ReadResult {
  pages: IaPage[];
  hits: Array<{ page: number | null; snippet: string }>;
  next?: number;
  /** Why a `stuck` ended: a flip that moved nothing, or a leaf the reader did not hold. */
  reason?: "flip_stuck" | "leaf_not_held";
  /**
   * `time`: the hour less five minutes (no hold: the loan's own end). `queue_time` (a queued request's ten minutes) and `deadline` (the request's
   * `deadlineAt` less the margin) end with `next` and hold the loan as `bytes` does. `stuck`: a flip did not move the reader (or could not be clicked),
   * so it stops with `next` and does not loop.
   */
  endedBy: "done" | "bytes" | "time" | "queue_time" | "deadline" | "stuck";
}

interface Held extends Session {
  /** The `heldUntil` the answer told: the continuation's `createdAt` is measured against it, and it is never later than the loan's hour less the margin. */
  heldUntil: number;
  nextLeaf: number;
  cancel: () => void;
  /** Card AB1g: a continuation created before `heldUntil` is waiting in the queue: the loan is kept until this (0: none waiting). */
  waitingUntil: number;
}

/**
 * Card AB1g: what the runner is told of a request beyond its body, by the route: whether it came from the queue, when it was written (the writer's
 * clock, ms) and its deadline. A request run with none of it (the owner's own local run, a test) is not queued and has no deadline.
 */
export interface IaBorrowContext {
  queued: boolean;
  createdAt: number | null;
  deadlineAt: number | null;
}
const LOCAL_CONTEXT: IaBorrowContext = { queued: false, createdAt: null, deadlineAt: null };

class Abort extends Error {}

export class IaBorrowRunner {
  readonly #deps: LifecycleDeps;
  #busy = false;
  #held: Held | null = null;
  /** A held loan whose ten minutes ended while the page was busy: returned when it is free. */
  #due: Held | null = null;
  #sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: LifecycleDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#busy;
  }

  get holding(): boolean {
    return this.#held !== null;
  }

  /* ---------- a request ---------- */

  async run(request: IaBorrowRequest, requestId: string, signal?: AbortSignal, context: IaBorrowContext = LOCAL_CONTEXT): Promise<IaBorrowSuccess | ErrorEnvelope> {
    if (this.#busy) return failure("no_copy", "ia_borrow: another request is running; ask again shortly", 30, "busy");
    this.#busy = true;
    const began = this.#deps.now();
    let outcome = "error";
    try {
      const answer = await this.#run(request, requestId, signal, context);
      outcome = answer.ok ? "ok" : answer.error.code;
      return answer;
    } catch (error) {
      return this.#mapped(error);
    } finally {
      this.#busy = false;
      this.#drain();
      // Counts and names only: no page text, no phrase, no snippet. `why` is googlong's own sentence and is logged, as the contract says.
      this.#deps.record({ level: "info", type: "ia_borrow.finished", msg: `ia_borrow of ${request.item}: ${outcome} in ${this.#deps.now() - began} ms (why: ${request.why.slice(0, 200)})` });
    }
  }

  async #run(request: IaBorrowRequest, requestId: string, signal: AbortSignal | undefined, context: IaBorrowContext): Promise<IaBorrowSuccess | ErrorEnvelope> {
    const { now } = this.#deps;
    const resumed = await this.#continuation(request, context);
    const continued = resumed !== null;
    let session: Session;
    if (resumed) session = resumed;
    else {
      // Card AB1g: a request that cannot be read before its deadline takes no loan (a loan counted, and returned, for nothing).
      if (context.deadlineAt !== null && context.deadlineAt - now() < DEADLINE_MARGIN_MS + START_BEFORE_DEADLINE_MS) return failure("timeout", "ia_borrow: too little time is left before the request's deadline to take a loan", undefined, "deadline");
      // The owner's live view with recent input: a new request waits, before the metadata read, a page step or a tab (a continuation never reaches here).
      const viewBusy = this.#deps.viewBusySeconds();
      if (viewBusy > 0) return failure("no_copy", "ia_borrow: the owner's live view is open on this profile; ask again shortly", viewBusy, "busy");
      const { verdict, imagecount } = await this.#deps.metadata(request.item);
      if (verdict === "open") return failure("open_item", "ia_borrow: the item is not restricted; its text is public, take it from the cloud");
      if (verdict === "missing") return failure("bad_request", "ia_borrow: the Archive has no such item");
      if (verdict === "unreadable") return failure("upstream", "ia_borrow: the item's metadata could not be read", undefined, "metadata");
      // `pages: "all"` needs the leaf count from the metadata's `imagecount`, and it is checked before any loan: a book that cannot be counted is never borrowed.
      if (request.pages === "all" && !(typeof imagecount === "number" && Number.isInteger(imagecount) && imagecount > 0)) return failure("upstream", "ia_borrow: the item's leaf count (imagecount) is not in its metadata", undefined, "leaf_count_unknown");
      const refused = this.#refused();
      if (refused) return refused;
      const taken = await this.#borrow(request.item, requestId, imagecount);
      if ("ok" in taken) return taken;
      session = taken;
    }
    let hold = false;
    let failed: unknown = null;
    let result: ReadResult | null = null;
    let heldUntil = 0;
    try {
      if (!continued) {
        const seconds = timerSeconds(await session.reader.timer().catch(() => null));
        // AB1b3: a loan that is not the hour asked for (no timer to read, or more than an hour on it) gets no work, and is returned at once.
        if (seconds === null || seconds > MAX_LOAN_SECONDS) {
          await this.#giveBack(session);
          return failure("no_copy", "ia_borrow: the loan's timer was unreadable or not an hour; the loan was returned at once", undefined, "loan_not_an_hour");
        }
        session.endsAt = now() + seconds * 1000;
        // The loan's real end, for the sweep to tell a loan of ours from one the owner took by hand.
        this.#deps.ledger.update(session.rowId, { expiresAt: session.endsAt });
      }
      result = await this.#read(session, request, signal, context);
      // `bytes`, a queued request's ten minutes and the deadline hold the loan for a continuation, when there is something to continue from and the loan has
      // the time to be held (its `heldUntil` is never later than the hour less the margin).
      const readSome = result.pages.length > 0 || result.hits.length > 0;
      hold = (result.endedBy === "bytes" || ((result.endedBy === "queue_time" || result.endedBy === "deadline") && readSome)) && result.next !== undefined;
      heldUntil = Math.min(now() + HELD_MS, session.endsAt - MARGIN_MS);
      if (hold && heldUntil <= now()) hold = false;
      // Nothing read and no progress possible (or a time limit ran out before the first leaf): not an ok answer with an empty list and a `next` that is the
      // leaf asked for. An error, as it has been, and the loan is returned.
      if (!hold && !readSome && (result.endedBy === "time" || result.endedBy === "queue_time" || result.endedBy === "deadline" || result.endedBy === "stuck")) {
        failed = result.endedBy === "stuck" ? new ReaderFailure(result.reason ?? "flip_stuck") : new ReaderFailure("too_far", "timeout");
      }
    } catch (error) {
      failed = error;
    }
    if (hold && result && !failed) return this.#keep(session, request, result, heldUntil);
    const returned = await this.#giveBack(session);
    if (failed) return this.#mapped(failed);
    return { ok: true, item: request.item, lent: true, loan: { taken: iso(session.takenAt), returned: returned ?? false, kind: "1h" }, pages: result!.pages, hits: result!.hits, why: request.why, ...(result!.next !== undefined ? { next: result!.next } : {}) };
  }

  /**
   * A held loan this request continues, or null. The held loan is claimed (and its ten-minute return cancelled) before anything is awaited, so that the
   * timer firing during a read cannot return it under a request that goes on using it; one that does not fit is given back here.
   */
  async #continuation(request: IaBorrowRequest, context: IaBorrowContext): Promise<Held | null> {
    const held = this.#held;
    if (!held) return null;
    held.cancel();
    this.#held = null;
    const first = Array.isArray(request.pages) ? request.pages[0] : undefined;
    // Card AB1g (the contract): a continuation arrives at its document's `createdAt`, not when it is claimed; one written before `heldUntil` keeps the loan
    // while it waits in the queue. Without a `createdAt` (a local run, a test) it arrives when it is asked.
    const arrived = context.createdAt ?? this.#deps.now();
    const fits = held.item === request.item && arrived < held.heldUntil && first !== undefined && first === held.nextLeaf;
    if (fits) {
      const seconds = timerSeconds(await held.reader.timer().catch(() => null));
      // A continuation claimed with under about seven minutes on the loan is a new request (the contract: "The same holds for one that is claimed with under about 7 minutes left on the loan").
      if (seconds !== null && seconds * 1000 > MARGIN_MS + 60_000) {
        held.endsAt = this.#deps.now() + seconds * 1000;
        this.#deps.ledger.update(held.rowId, { state: "open", heldUntil: 0, expiresAt: held.endsAt });
        this.#deps.record({ level: "info", type: "ia_borrow.continued", msg: `ia_borrow of ${request.item}: continued from leaf ${first}` });
        return held;
      }
    }
    await this.#release(held, "a request that does not continue it");
    return null;
  }

  /** The identity's refusal as an answer, or null. A challenge, a breaker or a foreign hold ends the request; none of them is the Archive's stop. */
  #refused(): ErrorEnvelope | null {
    const why = this.#deps.identityRefusal();
    return why === null ? null : this.#refusedAnswer(why);
  }

  #refusedAnswer(why: IdentityRefusal): ErrorEnvelope {
    if (why === "challenge") return failure("challenge", "ia_borrow: archive.org put up a challenge; the iarchive profile is stopped", undefined, "challenge");
    if (why === "breaker") return failure("upstream", "ia_borrow: the iarchive profile's breaker is open", undefined, "breaker");
    return failure("upstream", "ia_borrow: the iarchive identity is held by another node", undefined, "held_elsewhere");
  }

  /** The new loan: the row first, then the loan step, then the borrow. An error envelope, or the session. */
  async #borrow(item: string, requestId: string, leaves: number | null): Promise<Session | ErrorEnvelope> {
    const reader = await this.#deps.reader();
    let made: Session | ErrorEnvelope | null = null;
    try {
      made = await this.#borrowWith(reader, item, requestId, leaves);
      return made;
    } finally {
      // A page that did not become a session (a refusal, or a throw before one) is closed here; closing twice is harmless.
      if (!made || "ok" in made) await closeQuietly(reader);
    }
  }

  async #borrowWith(reader: Reader, item: string, requestId: string, leaves: number | null): Promise<Session | ErrorEnvelope> {
    const { budget, ledger, now } = this.#deps;
    await budget.step("page");
    const visitStart = this.#deps.now();
    const opened = await reader.open(item);
    if (opened.signedIn === "signed_in") this.#deps.signedInSeen?.(visitStart);
    if (opened.signedIn !== "signed_in") {
      this.#deps.record({ level: "warn", type: "ia_borrow.not_signed_in", msg: "ia_borrow: the iarchive profile does not show the owner signed in to archive.org; they are asked, in the live view" });
      await closeQuietly(reader);
      return failure("not_signed_in", "ia_borrow: the profile is not signed in to archive.org");
    }
    // Before anything is clicked: an open loan that is not ours is left alone, and no loan step is spent where nothing can be borrowed.
    const before = await reader.controls();
    if (before.some((c) => c.where !== "other" && safeToReturn(c.label))) {
      await closeQuietly(reader);
      return failure("no_copy", "ia_borrow: a loan of this item is open that onebrowser did not take; it is left alone", undefined, "already_open");
    }
    if (pickBorrow(before, false).action === "none") {
      await closeQuietly(reader);
      return failure("no_copy", "ia_borrow: no 1-hour loan is offered for this item now");
    }
    await budget.step("loan");
    const rowId = ledger.add(item, requestId, now(), now() + HOUR_MS);
    const record: LoanRecord = { outcome: "not_borrowed", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: false, returned: { needed: false } };
    const session: Session = { reader, rowId, item, record, takenAt: now(), endsAt: now() + HOUR_MS, passes: 0, stoppedRounds: 0, leaves };
    try {
      await borrowStep(this.#driver(session, false), record);
    } catch (error) {
      await this.#settle(session);
      throw error;
    }
    if (record.outcome === "borrowed") {
      session.takenAt = now();
      return session;
    }
    // Nothing was borrowed. If no click could have taken a loan the row is a clean end; otherwise the return step looks (and confirms) first.
    await this.#settle(session);
    if (record.outcome === "skipped") return failure("home_archive_stopped", "ia_borrow: the Archive's budget is stopped", retryAfter(Math.max(60_000, this.#deps.stoppedUntil() - now())));
    if (record.outcome === "already_loaned") return failure("no_copy", "ia_borrow: a loan of this item is open that onebrowser did not take; it is left alone", undefined, "already_open");
    if (record.outcome === "not_reachable") return failure("upstream", "ia_borrow: the page's control could not be clicked", undefined, "not_reachable");
    return failure("no_copy", "ia_borrow: no loan could be had now");
  }

  /** The ends of a borrow that did not borrow: no click that could take a loan → `not_taken`; else look for one and return it. */
  async #settle(session: Session): Promise<void> {
    if (!session.record.mayHaveLoan) {
      this.#deps.ledger.update(session.rowId, { state: "not_taken", endedAt: this.#deps.now() });
      await closeQuietly(session.reader);
      return;
    }
    await this.#giveBack(session);
  }

  /** The pages or the hits, within the bytes and the loan's hour less five minutes. */
  async #read(session: Session, request: IaBorrowRequest, signal: AbortSignal | undefined, context: IaBorrowContext): Promise<ReadResult> {
    const { budget, now } = this.#deps;
    const max = this.#deps.maxAnswerBytes ?? MAX_ANSWER_BYTES;
    // The reading ends at the earliest of: the loan's hour less the margin (`time`: no hold), a queued request's ten minutes from here (`queue_time`) and
    // its deadline less `DEADLINE_MARGIN_MS` (`deadline`). On a tie the loan's own end wins, since there is nothing to hold then.
    const limits: Array<{ at: number; by: "time" | "queue_time" | "deadline" }> = [{ at: session.endsAt - MARGIN_MS, by: "time" }];
    if (context.queued) limits.push({ at: now() + QUEUED_READ_MS, by: "queue_time" });
    if (context.deadlineAt !== null) limits.push({ at: context.deadlineAt - DEADLINE_MARGIN_MS, by: "deadline" });
    const stop = limits.reduce((a, b) => (b.at < a.at ? b : a));
    const stopAt = stop.at;
    const aborted = () => {
      if (signal?.aborted) throw new Abort();
    };
    // The whole answer's size: this skeleton (every field the answer carries, `next` and `heldUntil` at their longest) plus each page or hit and its comma.
    const skeleton = Buffer.byteLength(JSON.stringify({ ok: true, item: request.item, lent: true, loan: { taken: iso(0), returned: iso(0), kind: "1h", heldUntil: iso(0) }, pages: [], hits: [], why: request.why, next: 9_999_999 }));
    if (request.search !== undefined) {
      aborted();
      this.#assertUsable();
      await budget.step("page");
      const answer = await session.reader.search(request.item, request.search);
      const parsed = parseSearchInside(answer.status, answer.body);
      if (parsed.kind === "rate_limited") {
        this.#deps.onRateLimited();
        throw new IArchiveStopped(Math.max(this.#deps.stoppedUntil(), now() + HOUR_MS), "a 429 on a search-inside call");
      }
      if (parsed.kind !== "ok") throw new ReaderFailure("search_failed");
      const hits: Array<{ page: number | null; snippet: string }> = [];
      let used = skeleton;
      for (const match of parsed.matches) {
        const bytes = Buffer.byteLength(JSON.stringify({ page: match.page, snippet: match.snippet })) + 1;
        if (hits.length > 0 && used + bytes > max) break;
        hits.push({ page: match.page, snippet: match.snippet });
        used += bytes;
      }
      return { pages: [], hits, endedBy: "done" };
    }
    let wanted: number[];
    if (request.pages === "all") {
      // Checked before the loan (`#run`), so it is a positive integer here.
      const leaves = session.leaves;
      if (leaves === null) throw new ReaderFailure("leaf_count_unknown");
      wanted = Array.from({ length: leaves }, (_, i) => i);
    } else wanted = request.pages ?? [];
    const pages: IaPage[] = [];
    let used = skeleton;
    for (const leaf of wanted) {
      aborted();
      if (now() >= stopAt) return { pages, hits: [], next: leaf, endedBy: stop.by };
      // Move by flips only, each one a page step at the 5 s gap (a flip is two leaves and no page load); a leaf is read only from what the reader holds.
      const reached = await this.#bring(session, leaf, stopAt, signal);
      if (reached !== "held") return { pages, hits: [], next: leaf, endedBy: reached === "time" ? stop.by : reached };
      const got = await session.reader.read(leaf);
      // A leaf the reader did not hold is not an empty leaf: it stops here, with `next`.
      if (got === null) return { pages, hits: [], next: leaf, endedBy: "stuck", reason: "leaf_not_held" };
      const text = got.text;
      let page: IaPage = { n: leaf, text, via: got.via, lent: true, ...(text.trim() === "" ? { empty: true as const } : {}) };
      let bytes = Buffer.byteLength(JSON.stringify(page)) + 1;
      if (pages.length > 0 && used + bytes > max) return { pages, hits: [], next: leaf, endedBy: "bytes" };
      if (pages.length === 0 && used + bytes > max) {
        // One leaf that alone exceeds the bound: cut and flagged, so that `next` always advances.
        page = fitLeaf(page, max - used - 1);
        bytes = Buffer.byteLength(JSON.stringify(page)) + 1;
      }
      pages.push(page);
      used += bytes;
    }
    return { pages, hits: [], endedBy: "done" };
  }

  /** Refuse to go on while the identity is refused (a challenge, a breaker, a foreign hold): the body stops, and its loan is returned or left to the ledger. */
  #assertUsable(): void {
    const why = this.#deps.identityRefusal();
    if (why !== null) throw new IdentityRefused(why);
  }

  /** Flip until the reader holds `leaf`: toward it, one flip a page step; stops when the place does not change, or at the hour's end. */
  async #bring(session: Session, leaf: number, stopAt: number, signal: AbortSignal | undefined): Promise<"held" | "time" | "stuck"> {
    const { budget, now } = this.#deps;
    let place = await session.reader.place();
    for (let flips = 0; flips < MAX_FLIPS; flips += 1) {
      if (place.held.includes(leaf)) return "held";
      if (place.held.length === 0) return "stuck";
      if (signal?.aborted) throw new Abort();
      this.#assertUsable();
      if (now() >= stopAt) return "time";
      const direction = leaf > Math.max(...place.held) ? "next" : "prev";
      await budget.step("page");
      const clicked = await session.reader.flip(direction);
      const after = await session.reader.place();
      const moved = after.index !== place.index || after.held.join(",") !== place.held.join(",");
      if (clicked === false || !moved) return "stuck";
      place = after;
    }
    return "stuck";
  }

  /** The loan stays for a continuation: the row `held`, the timer that returns it, an answer that says so. */
  #keep(session: Session, request: IaBorrowRequest, result: { pages: IaPage[]; hits: Array<{ page: number | null; snippet: string }>; next?: number }, heldUntil: number): IaBorrowSuccess {
    const { now } = this.#deps;
    // `heldUntil` counts from now, when the answer is made, and is never later than the loan's hour less the margin (the caller has taken it so).
    const held: Held = { ...session, heldUntil, nextLeaf: result.next!, cancel: () => undefined, waitingUntil: 0 };
    held.cancel = (this.#deps.schedule ?? defaultSchedule)(() => this.#heldFellDue(held), Math.max(0, heldUntil - now()));
    this.#held = held;
    this.#deps.ledger.update(session.rowId, { state: "held", heldUntil, nextLeaf: result.next! });
    this.#deps.record({ level: "info", type: "ia_borrow.held", msg: `ia_borrow of ${request.item}: the loan is kept until ${iso(heldUntil)} for a continuation from leaf ${result.next}` });
    return { ok: true, item: request.item, lent: true, loan: { taken: iso(session.takenAt), returned: false, kind: "1h", heldUntil: iso(heldUntil) }, pages: result.pages, hits: result.hits, why: request.why, next: result.next! };
  }

  /** The ten minutes ended. One page at a time: while a request or a sweep has the page, this waits its turn (`#drain`). */
  #heldFellDue(held: Held): void {
    if (this.#held !== held) return;
    // Card AB1g: a continuation written before `heldUntil` is waiting in the queue: the loan stays for it, until the end of its own wait (its deadline, and
    // never past the loan's hour less the margin). Whatever the queue's listener does after this, that end comes: nothing here depends on it.
    const wait = held.waitingUntil - this.#deps.now();
    if (wait > 0) {
      held.cancel = (this.#deps.schedule ?? defaultSchedule)(() => this.#heldFellDue(held), wait);
      this.#deps.ledger.update(held.rowId, { heldUntil: held.waitingUntil });
      this.#deps.record({ level: "info", type: "ia_borrow.held_waiting", msg: `ia_borrow of ${held.item}: a continuation written before heldUntil is waiting in the queue; the loan is kept until ${iso(held.waitingUntil)}` });
      return;
    }
    if (this.#busy) {
      this.#due = held;
      return;
    }
    void this.#exclusively(() => this.#returnHeld("held for ten minutes"));
  }

  /**
   * Card AB1g: the route's word that a pending `ia_borrow` document has arrived on the queue's listener (it is not claimed yet). If it is a continuation of the
   * held loan (the same item, `pages` from the leaf just answered) and was written before `heldUntil`, the held-loan timer does not return the loan until
   * that document's own deadline, at most the loan's hour less the margin. The runner learns this only from the listener: if the listener is down, or the
   * document arrives after the timer fired, nothing is noted and the loan is returned at `heldUntil` as before (the safe way to fail).
   */
  noteWaiting(request: IaBorrowRequest, info: { createdAt: number | null; deadlineAt: number | null }): void {
    const held = this.#held;
    if (!held || info.createdAt === null) return;
    if (held.item !== request.item || !Array.isArray(request.pages) || request.pages[0] !== held.nextLeaf) return;
    if (!(info.createdAt < held.heldUntil)) return;
    const cap = held.endsAt - MARGIN_MS;
    const until = Math.min(cap, info.deadlineAt ?? cap);
    if (until > held.waitingUntil) held.waitingUntil = until;
  }

  /**
   * Card AB1g: the queue's listener failed. What it told of a waiting continuation can no longer be relied on (nothing will claim that document while it
   * is down), so the wait is forgotten and the loan is returned at once if its `heldUntil` has passed, else at it, as if nothing had been waiting.
   */
  listenerDown(): void {
    const held = this.#held;
    if (!held || held.waitingUntil === 0) return;
    held.waitingUntil = 0;
    if (this.#deps.now() >= held.heldUntil) this.#heldFellDue(held);
  }

  #drain(): void {
    const due = this.#due;
    this.#due = null;
    // Through `#heldFellDue`, which keeps the loan for a continuation that arrived while the page was busy (card AB1g) and otherwise returns it.
    if (due && this.#held === due && !this.#busy) this.#heldFellDue(due);
  }

  async #exclusively(work: () => Promise<void>): Promise<void> {
    this.#busy = true;
    try {
      await work();
    } catch {
      // the ledger and the sweep have the loan; there is no request to answer
    } finally {
      this.#busy = false;
      this.#drain();
    }
  }

  async #returnHeld(why: string): Promise<void> {
    const held = this.#held;
    if (!held) return;
    held.cancel();
    this.#held = null;
    await this.#release(held, why);
  }

  /** Give a claimed held loan back. After the ten minutes it is the daemon's own return, with no request to answer: a stop is waited out, never passed. */
  async #release(held: Held, why: string): Promise<void> {
    const returned = await this.#giveBack(held, { afterRequest: false });
    this.#deps.record({ level: returned === null ? "warn" : "info", type: "ia_borrow.held_returned", msg: `ia_borrow of ${held.item}: the held loan was ${returned === null ? "not confirmed returned" : "returned"} (${why})` });
  }

  /**
   * Return the loan of a session and say when it was confirmed (an ISO time), or null when it could not be: the row is then `unconfirmed` and the sweep
   * goes on looking. A request's own return after a stop is one round, allowed past the stop; every other return is three, and waits a stop out.
   */
  async #giveBack(session: Session, options: { afterRequest?: boolean } = {}): Promise<string | null> {
    const { ledger, now } = this.#deps;
    if (!session.record.mayHaveLoan) {
      ledger.update(session.rowId, { state: "not_taken", endedAt: now() });
      await closeQuietly(session.reader);
      return iso(now());
    }
    // An open challenge, an open breaker or a hold this node does not have refuses the return as it refuses everything: nothing is clicked, the row is
    // unconfirmed and the loud event is said (the sweep goes on looking). Only the Archive's own stop is one a request's return may pass.
    if (this.#deps.identityRefusal() !== null) {
      await closeQuietly(session.reader);
      ledger.update(session.rowId, { state: "unconfirmed" });
      this.#loud(session.rowId, session.item);
      return null;
    }
    const own = options.afterRequest !== false;
    // Not a request's own return and the Archive is stopped: nothing is pressed. The row stays for the sweep, which waits the stop out (not loud: a stop is not a fault).
    if (!own && this.#deps.stoppedUntil() > now()) {
      await closeQuietly(session.reader);
      ledger.update(session.rowId, { state: "unconfirmed" });
      return null;
    }
    // The ten-minute return and the sweep wait while the owner's view has recent input (a request's own return does not): nothing is pressed, the row stays for the
    // sweep, which looks again (not loud: waiting is not a fault; the hour's lapse is the bound).
    if (!own && this.#deps.viewBusySeconds() > 0) {
      await closeQuietly(session.reader);
      ledger.update(session.rowId, { state: "unconfirmed" });
      return null;
    }
    const record = session.record;
    await returnStep(this.#driver(session, own), record, 3);
    await closeQuietly(session.reader);
    if (record.returned.confirmed === true) {
      ledger.update(session.rowId, { state: "returned", endedAt: now() });
      return iso(now());
    }
    ledger.update(session.rowId, { state: "unconfirmed" });
    this.#loud(session.rowId, session.item);
    return null;
  }

  /** One loud event for each row, however many tries. */
  #loud(rowId: number, item: string): void {
    const row = this.#deps.ledger.rows(["open", "held", "unconfirmed"]).find((r) => r.id === rowId);
    if (row?.loud) return;
    this.#deps.ledger.update(rowId, { loud: true });
    this.#deps.record({ level: "warn", type: "ia_borrow.loan_unreturned", msg: `LOAN NOT CONFIRMED RETURNED: ${item}. The sweep keeps looking; return it by hand in the live view if it matters.` });
  }

  /** The loan driver the borrow and return steps work through: the reader, and the budget for every reload. */
  #driver(session: Session, ignoreStop: boolean, sweptRow?: LedgerRow): LoanDriver {
    const { budget, now } = this.#deps;
    // One page step, asked for before the thing it pays for. Past the Archive's stop only for a request's own return, only while a stop is actually in
    // force, and only MAX_STOP_PASSES times; every other step goes to the budget plain and is refused by the stop like any other.
    const step = async () => {
      const pass = ignoreStop && this.#deps.stoppedUntil() > now() && session.passes < MAX_STOP_PASSES;
      if (pass) session.passes += 1;
      try {
        await budget.step("page", undefined, pass ? { ignoreStop: true } : {});
      } catch (error) {
        // `returnStep` catches what a step throws and calls the return unconfirmed; this says why, for a sweep that must not spend a wake on a stop.
        if (error instanceof IArchiveStopped || error instanceof PacedError || error instanceof HeldElsewhereError) session.waitedOut = true;
        throw error;
      }
    };
    return {
      item: session.item,
      controls: () => session.reader.controls(),
      click: async (point) => {
        // A return is a click on the Archive's page: it is asked of the budget first, so that no click goes out unasked.
        if (safeToReturn(point.label)) await step();
        return session.reader.click(point);
      },
      sleep: this.#deps.sleep,
      mayGo: () => this.#deps.stoppedUntil() <= now(),
      timer: () => session.reader.timer(),
      reload: async () => {
        await step();
        await session.reader.reload();
      },
      warn: () => undefined,
      // At most one round may begin while the stop is in force (whenever it began), and only a request's own return may begin it.
      beginRound: () => {
        if (this.#deps.stoppedUntil() <= now()) return true;
        session.stoppedRounds += 1;
        const allowed = ignoreStop && session.stoppedRounds <= 1;
        if (!allowed) session.waitedOut = true;
        return allowed;
      },
      ...(sweptRow
        ? {
            mayReturn: async () => {
              const seconds = timerSeconds(await session.reader.timer().catch(() => null));
              if (seconds === null) return "timer_unreadable" as const;
              // The loan's end by its timer against the row's own: later by more than three minutes, and it is a loan the owner took by hand.
              return now() + seconds * 1000 > sweptRow.expiresAt + NOT_OURS_MS ? ("not_ours" as const) : ("ours" as const);
            },
          }
        : {}),
    };
  }

  /* ---------- the sweep ---------- */

  /**
   * Look for loans this route left open (a crash, a restart, a return that was not confirmed) and return them. Only rows of the route's own table; never a
   * loan the owner took by hand. Waits out a stop and a spent figure; never takes a loan; at most three wakes a row, five minutes apart.
   */
  async sweep(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      const { ledger, now } = this.#deps;
      for (const row of ledger.rows(["open", "held", "unconfirmed"])) {
        if (this.#held?.rowId === row.id) continue;
        if (now() > row.expiresAt + LAPSE_GRACE_MS) {
          ledger.update(row.id, { state: "lapsed", endedAt: now() });
          this.#deps.record({ level: "warn", type: "ia_borrow.loan_lapsed", msg: `ia_borrow of ${row.item}: the loan's hour ended without a confirmed return; the Archive ends it itself` });
          continue;
        }
        if (row.wakes >= SWEEP_WAKES) continue;
        if (row.lastWake > 0 && now() - row.lastWake < SWEEP_EVERY_MS) continue;
        if (this.#deps.stoppedUntil() > now()) continue;
        // The owner's live view is in use on the profile: the wake waits, spending nothing and saying nothing; the hour's lapse above is the bound.
        if (this.#deps.viewBusySeconds() > 0) continue;
        await this.#wake(row);
      }
    } finally {
      this.#busy = false;
      this.#drain();
    }
  }

  async #wake(row: LedgerRow): Promise<void> {
    const { ledger, now, budget } = this.#deps;
    let confirmed = false;
    let clicked = 0;
    let left: "not_ours" | "timer_unreadable" | null = null;
    let counted = true;
    let reader: Reader | null = null;
    if (this.#deps.identityRefusal() !== null) {
      // Refused like everything else, and nothing is opened. No wake is spent and the row is left as it is: a challenge the owner clears within the hour
      // must still find the loan looked at (three wakes would be gone in fifteen minutes). The loud event is said once; the hour's lapse ends the row otherwise.
      this.#loud(row.id, row.item);
      return;
    }
    try {
      reader = await this.#deps.reader();
      await budget.step("page");
      const visitStart = this.#deps.now();
      const opened = await reader.open(row.item);
      if (opened.signedIn === "signed_in") {
        this.#deps.signedInSeen?.(visitStart);
        const record: LoanRecord = { outcome: "return_only", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: true, returned: { needed: true } };
        const session: Session = { reader, rowId: row.id, item: row.item, record, takenAt: row.createdAt, endsAt: row.expiresAt, passes: 0, stoppedRounds: 0, leaves: null };
        await returnStep(this.#driver(session, false, row), record, 3);
        confirmed = record.returned.confirmed === true;
        clicked = record.returned.clicked?.length ?? 0;
        left = record.returned.left ?? null;
        // A stop or a spent figure that began during the wake is waited out, not counted against the row (`returnStep` caught it inside).
        if (session.waitedOut && !confirmed) counted = false;
      }
    } catch (error) {
      // A stop or a spent figure is waited out, not counted against the row; anything else is a wake that did not return it.
      counted = !(error instanceof IArchiveStopped || error instanceof PacedError || error instanceof HeldElsewhereError);
    }
    if (reader) await closeQuietly(reader);
    if (!counted) return;
    if (left === "not_ours") {
      // A loan on this item that the row did not take (the owner borrowed it by hand): nothing was pressed, and the row ends cleanly.
      ledger.update(row.id, { state: "not_taken", endedAt: now(), wakes: row.wakes + 1, lastWake: now() });
      this.#deps.record({ level: "info", type: "ia_borrow.swept", msg: `ia_borrow of ${row.item}: the loan on the page is not the one the row took; left alone` });
      return;
    }
    if (confirmed) {
      ledger.update(row.id, { state: clicked === 0 && row.state === "open" ? "not_taken" : "returned", endedAt: now(), wakes: row.wakes + 1, lastWake: now() });
      this.#deps.record({ level: "info", type: "ia_borrow.swept", msg: `ia_borrow of ${row.item}: the sweep ${clicked === 0 ? "found nothing open" : "returned the loan"}` });
      return;
    }
    ledger.update(row.id, { state: "unconfirmed", wakes: row.wakes + 1, lastWake: now() });
    this.#loud(row.id, row.item);
  }

  start(everyMs: number = SWEEP_EVERY_MS): void {
    void this.sweep().catch(() => undefined);
    this.#sweepTimer ??= setInterval(() => void this.sweep().catch(() => undefined), everyMs);
    this.#sweepTimer.unref?.();
  }

  stop(): void {
    if (this.#sweepTimer) clearInterval(this.#sweepTimer);
    this.#sweepTimer = null;
    this.#held?.cancel();
  }

  /* ---------- errors ---------- */

  /** A thrown error as a named answer. Its words are never copied: they can hold a page's. */
  #mapped(error: unknown): ErrorEnvelope {
    if (error instanceof IArchiveStopped) return failure("home_archive_stopped", "ia_borrow: the Archive's budget is stopped", retryAfter(Math.max(60_000, error.until - this.#deps.now())));
    if (error instanceof HeldElsewhereError) return failure("upstream", "ia_borrow: the Archive budget is held by another node", retryAfter(error.waitMs), "held_elsewhere");
    if (error instanceof PacedError) return failure("no_copy", "ia_borrow: the next loan or page is not allowed yet", retryAfter(error.waitMs), error.waitMs <= 2 * HELD_MS ? "busy" : undefined);
    if (error instanceof IdentityRefused) return this.#refusedAnswer(error.why);
    if (error instanceof Abort) return failure("timeout", "ia_borrow: the request was cancelled or ran out of time");
    if (error instanceof ReaderFailure) return failure(error.code, `ia_borrow: the read failed (${error.reason})`, undefined, error.reason);
    return failure("upstream", "ia_borrow: the read failed", undefined, "reader");
  }
}

class IdentityRefused extends Error {
  readonly why: IdentityRefusal;
  constructor(why: IdentityRefusal) {
    super(why);
    this.why = why;
  }
}

/** A leaf cut to fit `room` bytes of JSON (its own fields included), on a character boundary, and flagged `truncated`. */
function fitLeaf(page: IaPage, room: number): IaPage {
  const make = (length: number): IaPage => ({ ...page, text: page.text.slice(0, length), truncated: true });
  const fits = (candidate: IaPage) => Buffer.byteLength(JSON.stringify(candidate)) <= room;
  let low = 0;
  let high = page.text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(make(middle))) low = middle;
    else high = middle - 1;
  }
  let cut = make(low);
  // Never end on half a surrogate pair.
  if (/[\ud800-\udbff]$/.test(cut.text)) cut = { ...cut, text: cut.text.slice(0, -1) };
  return cut;
}

/** A step the reader could not do, named (`detail`): exported so the real reader can say `page_not_ready` and the like in the runner's own words. */
export class ReaderFailure extends Error {
  readonly reason: string;
  readonly code: "upstream" | "timeout";
  constructor(reason: string, code: "upstream" | "timeout" = "upstream") {
    super(reason);
    this.reason = reason;
    this.code = code;
  }
}

function defaultSchedule(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

const closedReaders = new WeakSet<Reader>();

/** Close a reader's page once, however many exits ask. */
async function closeQuietly(reader: Reader): Promise<void> {
  if (closedReaders.has(reader)) return;
  closedReaders.add(reader);
  try {
    await reader.close?.();
  } catch {
    // A page that will not close is the browser's to tidy; the loan's return does not depend on it.
  }
}
