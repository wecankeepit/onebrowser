/**
 * Card AB1a (contract proposals/ia-borrow.md; plan: AB1 design read of 22 December 2026): the figures and the stop seam of borrowing through
 * the owner's archive.org account, and the route's request check. The reader itself (the profile's loan, the pages, the return) is not here: no profile
 * is in the live config, and `ia_borrow` answers `not_enabled` until a later card builds it.
 *
 * The `iarchive` profile is a `subs` profile signed in to archive.org by the owner's own hand; its traffic is archive.org's, from the home address, so it
 * counts against the one `home-archive` budget (the owner's "one budget": an Archive stop stops borrowing too). A top-level navigation already clears the
 * `home-archive` base pacer (`Registry.leversFor`) and is blocked by its stop. What BookReader does without navigating (a page turn, an image, the
 * search call) is not a navigation, so each step of the reader goes through `IArchiveBudget.step`, which:
 *   1. refuses first, by name, while the `home-archive` stop is set (`IArchiveStopped`: the caller ends the request with the loan returned);
 *   2. takes a slot from the reader's own pacer and from the `home-archive` base in one decision (`acquireAll`, base last) and counts the use on
 *      both (`record`), so the Archive sees every page step in its figures;
 *   3. checks the stop again after the wait.
 *
 * Figures (the manager's first figures, contract A.5; none is loosened here): one loan at a time (the reader's, later), at least 60 s between
 * loans, at most 20 loans a day, pages at least 5 s apart. The pacers are the registry's identity pacers `iarchive:loan` and `iarchive:page`, so
 * their history survives a restart and rides in the hold document's `counts` as `engine:loan` and `engine:page` of the `iarchive` identity.
 */
import { acquireAll, type Lever, type Limits, type Pacer } from "../policy/pacing.ts";
import { HOME_ARCHIVE, type HomeArchive } from "../home-archive/index.ts";
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import type { IaBorrowContext, IaBorrowSuccess } from "./lifecycle.ts";

export const IARCHIVE = "iarchive";
export const LOAN_GAP_MS = 60_000;
export const LOANS_PER_DAY = 20;
export const PAGE_GAP_MS = 5_000;
/** The longest a step waits for its slot before it is told to ask again (the gap and a margin; a page's is the Archive budget's own 10 s). */
export const LOAN_WAIT_MS = 65_000;
export const PAGE_WAIT_MS = 12_000;

const NO_CAPS = 1_000_000_000;
const LIMITS = {
  loan: { min_interval_ms: LOAN_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: LOANS_PER_DAY } satisfies Limits,
  page: { min_interval_ms: PAGE_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: NO_CAPS } satisfies Limits,
};
const WAIT = { loan: LOAN_WAIT_MS, page: PAGE_WAIT_MS };

export type StepKind = "loan" | "page";

/** The home address's one Archive budget is stopped: the request ends, its loan is returned first. */
export class IArchiveStopped extends Error {
  readonly until: number;
  readonly reason: string;
  constructor(until: number, reason: string) {
    super(`home-archive is stopped until ${new Date(until).toISOString()}: ${reason}`);
    this.name = "IArchiveStopped";
    this.until = until;
    this.reason = reason;
  }
}

/** What the budget needs of the registry. */
export interface IArchiveHost {
  identityPacer(key: string, limits: Limits): Pacer;
  readonly homeArchive: HomeArchive;
}

export class IArchiveBudget {
  readonly #host: IArchiveHost;

  constructor(host: IArchiveHost) {
    this.#host = host;
  }

  pacer(kind: StepKind): Pacer {
    return this.#host.identityPacer(`${IARCHIVE}:${kind}`, LIMITS[kind]);
  }

  /** The levers a step of this kind clears: the reader's own, then the one Archive budget's base last (it orders the whole decision). */
  levers(kind: StepKind): Lever[] {
    return [
      { pacer: this.pacer(kind), label: `iarchive ${kind}` },
      { pacer: this.#host.homeArchive.base(), label: HOME_ARCHIVE },
    ];
  }

  #stopped(now: number): void {
    const archive = this.#host.homeArchive;
    const until = archive.pausedUntil(now);
    if (until > 0) throw new IArchiveStopped(until, archive.pauseReason(now) ?? "stopped");
  }

  /**
   * One step of the reader (a loan, or a page): refused while the Archive's stop is set, otherwise a slot from both pacers, waiting for it up to
   * the kind's own gap. Returns how long it waited. Throws `IArchiveStopped`, or `PacedError` when the slot is further off than the wait (the day's
   * 20 loans spent, say), or `HeldElsewhereError` where another node holds an identity.
   */
  async step(kind: StepKind, maxWaitMs: number = WAIT[kind], options: { ignoreStop?: boolean } = {}): Promise<number> {
    // Card AB1d (the manager's U5): a request's own return after a stop (its click, and the reload that confirms it) is the one thing that may go on past
    // the stop; it still waits for its slot, and it is counted like every other step. A sweep never passes `ignoreStop`.
    if (!options.ignoreStop) this.#stopped(Date.now());
    const levers = this.levers(kind);
    const waited = await acquireAll(levers, maxWaitMs, options.ignoreStop ? { ignoreNotBefore: true } : {});
    // `acquireAll` only reserves the slot; counting a use is `record` (the day's 20 loans, the hold document's counts and the Archive's one
    // budget all read the counted history). The slot is spent whether or not the stop landed during the wait.
    const at = Date.now();
    for (const lever of levers) lever.pacer.record(at);
    if (!options.ignoreStop) this.#stopped(at);
    return waited;
  }
}

/**
 * What one `ia_borrow` run may take, for the owner's own local run: 60 minutes, so that the runner answers first (a request ends with `next` when its
 * bytes, or the loan's hour less five minutes, run out). A page step is 5 s apart, so a shorter budget (150 s was 30 steps) would abort a long read, return
 * the loan and lose every page already read.
 */
export const IA_BORROW_BUDGET_MS = 60 * 60_000;
/**
 * Card AB1g (contract proposals/ia-borrow.md, "A queued request's time"): a QUEUED request's budget, from its claim, is 20 minutes, matching the `deadlineAt`
 * googlong sets 20 minutes after `createdAt`. The runner answers first: a queued request reads for at most ten minutes and stops earlier still at its deadline
 * (less than the margin before it), and the claim is never before `createdAt`. It applies only where a queue's `routes` names `ia_borrow` (no config does).
 */
export const IA_BORROW_QUEUE_BUDGET_MS = 20 * 60_000;

/** The identity of a request's item: an Archive identifier (letters, digits, `_`, `-`, `.`; at most 100). */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export interface IaBorrowRequest {
  item: string;
  pages?: number[] | "all";
  search?: string;
  why: string;
}

/** The request's body, checked: a request that is not shaped as the contract says is `bad_request`, whatever the route can do. */
export function parseIaBorrowRequest(body: Record<string, unknown>): IaBorrowRequest | ErrorEnvelope {
  const bad = (message: string) => failure("bad_request", `ia_borrow: ${message}`);
  const item = body["item"];
  if (typeof item !== "string" || !IDENTIFIER.test(item)) return bad("`item` is an archive.org identifier");
  const why = body["why"];
  if (typeof why !== "string" || why.trim() === "" || why.length > 500) return bad("`why` is a short sentence");
  const pages = body["pages"];
  const search = body["search"];
  if (pages !== undefined && search !== undefined) return bad("ask for `pages` or for a `search`, not both");
  if (pages === undefined && search === undefined) return bad("ask for `pages` or for a `search`");
  if (search !== undefined && (typeof search !== "string" || search.trim() === "" || search.length > 200)) return bad("`search` is a phrase of at most 200 characters");
  if (pages !== undefined && pages !== "all") {
    if (!Array.isArray(pages) || pages.length === 0 || pages.length > 2_000 || !pages.every((n) => Number.isInteger(n) && n >= 0 && n < 100_000)) {
      return bad('`pages` is a list of page numbers, or "all"');
    }
  }
  return { item, why: why.trim(), ...(pages !== undefined ? { pages: pages as number[] | "all" } : {}), ...(search !== undefined ? { search: (search as string).trim() } : {}) };
}

/** The route as the googlong queue holds it. */
export interface IaBorrowRoute {
  handle(document: IaBorrowDocument, signal?: AbortSignal): Promise<IaBorrowSuccess | ErrorEnvelope>;
  /**
   * Card AB1g: a pending `ia_borrow` document has arrived on the queue's listener (it is not claimed yet). The runner may keep a held loan for it if it is the
   * continuation. Never throws and never claims anything.
   */
  arrived?(document: IaBorrowDocument): void;
  /** Card AB1g: the queue's listener failed; what it said of a waiting continuation can no longer be relied on. */
  listenerDown?(): void;
}

/** The fields of a request document the route reads: its body, and when it was written and must be answered (the queue's, never the owner's local run's). */
export interface IaBorrowDocument {
  id?: string;
  body: Record<string, unknown>;
  createdAt?: string;
  deadlineAt?: string | null;
  /** Set only by the daemon's own loopback run route: the owner's own local run, which is not bound by a queued request's ten minutes. */
  local?: true;
}

function millis(value: string | null | undefined): number | null {
  if (!value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** What the runner is told of a document beyond its body. A document with no `local` mark came from the queue. */
export function contextOf(document: IaBorrowDocument): IaBorrowContext {
  return { queued: document.local !== true, createdAt: millis(document.createdAt), deadlineAt: millis(document.deadlineAt) };
}

/** What the route needs of the lifecycle (`IaBorrowRunner`): a request in, an answer out. */
export interface IaBorrowRunnerLike {
  run(request: IaBorrowRequest, requestId: string, signal?: AbortSignal, context?: IaBorrowContext): Promise<IaBorrowSuccess | ErrorEnvelope>;
  noteWaiting?(request: IaBorrowRequest, info: { createdAt: number | null; deadlineAt: number | null }): void;
  listenerDown?(): void;
}

/**
 * Without a runner (the state of every daemon until the reader is wired in and the owner names the route) the route checks the request and answers
 * `not_enabled`. With one, a checked request is the runner's.
 */
export function makeIaBorrowRoute(options: { runner?: IaBorrowRunnerLike } = {}): IaBorrowRoute {
  return {
    async handle(document, signal) {
      const parsed = parseIaBorrowRequest(document.body);
      if ("ok" in parsed) return parsed;
      if (!options.runner) return failure("not_enabled", "ia_borrow: borrowing through the owner's archive.org account is not switched on at this daemon");
      return options.runner.run(parsed, document.id ?? "", signal, contextOf(document));
    },
    arrived(document) {
      try {
        if (document.local === true) return;
        const parsed = parseIaBorrowRequest(document.body);
        if ("ok" in parsed) return;
        const context = contextOf(document);
        options.runner?.noteWaiting?.(parsed, { createdAt: context.createdAt, deadlineAt: context.deadlineAt });
      } catch {
        // A notice that fails changes nothing: the loan is returned at its `heldUntil`.
      }
    },
    listenerDown() {
      try {
        options.runner?.listenerDown?.();
      } catch {
        // as above
      }
    },
  };
}
