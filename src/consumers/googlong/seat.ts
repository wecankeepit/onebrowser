import { shownReadAt } from "../../seats/carried.ts";
import { seatRequestFrom } from "../../api/seats.ts";
import { SEAT_SITES, withLimits, type LimitsTable, type PublishRules, type SeatSite } from "../../seats/catalog.ts";
import { drivable, notDrivable } from "../../seats/read.ts";
import type { StoredSeatCatalog } from "../../store/index.ts";
import { doesOf, type SeatAnswer, type SeatStatus, type SeatTurnRequest } from "../../seats/turn.ts";
import type { RequestDocument } from "./requests.ts";

/** googlong's deadline (contract §5.12): 20 minutes from the document's createdAt, the wait for the runner inside it. */
export const GOOGLONG_SEAT_DEADLINE_MS = 20 * 60_000;
/** googlong's ceiling by default (§5.12): seat turns a day, beside the day's budget for every caller. */
export const GOOGLONG_SEAT_CEILING = 30;
/** What the worker's own budget allows past the turn's deadline, so the runner answers before the worker gives up. */
export const SEAT_BUDGET_SLACK_MS = 120_000;
/** Every request id googlong's turns carry in the record, so its ceiling counts its own. */
export const GOOGLONG_REQUEST_PREFIX = "googlong:";

/** A turn as googlong's queue asks for it: the seat request, waiting its turn, with googlong's ceiling at its start. */
export type GooglongSeatTurn = SeatTurnRequest & {
  /** Wait for a busy runner in arrival order up to the deadline (card b1's wait), apart from the bridge's hold. */
  waits: true;
  /** Checked where the turn would start, beside the day's budget: a refusal's words, or null to go on. */
  admit: () => string | null;
};

/** One site's catalog as `seat_catalog` gives it: §5.4's, without the reading's check, dropped counts or refused reading. */
export interface SeatCatalogSite {
  site: SeatSite;
  readAt: string | null;
  drivable: boolean;
  reason: string | null;
  byMode: { mode: string; drivable: boolean; reason: string | null }[];
  catalog: unknown;
}

/** The runner's state for `health.seats`, every caller's (§5.10): the googlong switch and ceiling are added here. */
export interface SeatsState {
  /** The owner's Chrome running and the driving agent able to run. */
  ready: boolean;
  busy: boolean;
  driver: { ok: boolean; why?: string; until?: string } | null;
  budget: { used: number; limit: number } | null;
}

/** What the daemon gives googlong's queue of the seats. */
export interface GooglongSeats {
  turn(request: GooglongSeatTurn): Promise<SeatAnswer>;
  catalog(): Promise<SeatCatalogSite[]>;
  state(): Promise<SeatsState>;
  /** Seat turns started today (the day's budget's day) whose request id starts with GOOGLONG_REQUEST_PREFIX. */
  googlongToday(): number;
  /** `consumers.googlong.seats.take`: off, every seat request is refused before anything opens. */
  taking(): boolean;
  /** `consumers.googlong.seats.daily_turns`, GOOGLONG_SEAT_CEILING by default. */
  ceiling(): number;
}

export interface SeatSuccessEnvelope {
  ok: true;
  response: Omit<Extract<SeatAnswer, { ok: true; response: unknown }>["response"], "artifacts"> & { artifacts: unknown[] };
  input: Extract<SeatAnswer, { ok: true; response: unknown }>["input"];
  trace: { status: SeatStatus; at: string }[];
}

export interface SeatErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
    detail: { kind?: string; sent: boolean; retryAfter?: number; n?: number };
    retry?: true;
    /** §3's word for the same wait, mirroring `detail.retryAfter` on `busy`. */
    retryAfterSec?: number;
  };
}

export interface SeatCatalogEnvelope {
  ok: true;
  sites: SeatCatalogSite[];
}

/**
 * The refusal's words where googlong's ceiling is reached, matched by the runner's `ceiling` kind. The day turns where
 * the day's budget turns: midnight in the owner's time zone (§5.9, §5.12).
 */
export function ceilingReached(limit: number): string {
  return `the search client's ${limit} seat turns for today are used; the count starts again at midnight in the owner's time zone`;
}

const invalid = (message: string, sent = false): SeatErrorEnvelope => ({ ok: false, error: { code: "invalid", message, detail: { sent } } });

/** The deadline googlong's turn runs to (§5.12): the body's, else the document's, else createdAt + 20 min; capped there. */
export function seatDeadline(document: Pick<RequestDocument, "body" | "createdAt" | "deadlineAt">, now = Date.now()): number {
  const created = Date.parse(document.createdAt);
  const cap = (Number.isFinite(created) ? created : now) + GOOGLONG_SEAT_DEADLINE_MS;
  const given = document.body["deadline_ms"];
  const fromDocument = document.deadlineAt ? Date.parse(document.deadlineAt) : NaN;
  const asked = Number.isInteger(given) ? (given as number) : Number.isFinite(fromDocument) ? fromDocument : cap;
  return Math.min(asked, cap);
}

/** What the worker allows a seat document, past its deadline by the slack; never below the slack. */
export function seatBudgetMs(document: Pick<RequestDocument, "body" | "createdAt" | "deadlineAt">, now = Date.now()): number {
  return Math.max(seatDeadline(document, now) - now, 0) + SEAT_BUDGET_SLACK_MS;
}

/**
 * The turn googlong's document asks for, or the refusal. seatRequestFrom checks the body as the route does (its 15-minute
 * cap is the other callers', so the deadline is set here afterwards); then googlong's own narrowing.
 */
export function seatTurnOf(
  document: RequestDocument,
  seats: Pick<GooglongSeats, "googlongToday" | "ceiling">,
  now = Date.now(),
): GooglongSeatTurn | SeatErrorEnvelope {
  // googlong's own narrowing first, so its refusal names the reason rather than a field's shape.
  if (document.body["acting"] === true) return invalid("a search client's request never carries acting (contract §5.12)");
  // Start-and-check: googlong's route has no check, so it never starts a long run.
  if (document.body["long"] !== undefined || document.body["check"] !== undefined) return invalid("a search client's request never starts or checks a long run (contract §5.12)");
  if (Array.isArray(document.body["files"]) ? document.body["files"].length > 0 : document.body["files"] !== undefined) return invalid("a search client's request carries no files: this transport has no place for their bytes (contract §5.12)");
  const parsed = seatRequestFrom(document.body, now, { local: false });
  if (typeof parsed === "string") return invalid(parsed);
  if (parsed.tools?.length) {
    if (!(SEAT_SITES as readonly string[]).includes(parsed.site)) return invalid(`"site" must be one of ${SEAT_SITES.join(", ")}`);
    const other = parsed.tools.find((label) => doesOf(parsed.site as SeatSite, { label }) !== "search");
    if (other !== undefined) return invalid(`the tool "${other}" is not a search tool; a search client's request names no other (contract §5.12)`);
  }
  const deadline = seatDeadline(document, now);
  if (deadline <= now) return { ok: false, error: { code: "timeout", message: "the request's deadline passed before its turn could start", detail: { kind: "deadline", sent: false } } };
  const limit = seats.ceiling();
  return {
    ...parsed,
    deadlineMs: deadline,
    requestId: `${GOOGLONG_REQUEST_PREFIX}${document.id}`,
    // googlong's use is the sources (contract §5.12): its turns always read the reply's links.
    links: true,
    // Card f3: googlong's envelope carries no bytes, so its turns take nothing; the counts and `notTaken` still say.
    takesNothing: true,
    waits: true,
    admit: () => (seats.googlongToday() >= limit ? ceilingReached(limit) : null),
  };
}

/** The runner's answer as googlong's document carries it (§5.12): no bytes, §3's envelope around §5.3's object. */
export function seatEnvelope(answer: SeatAnswer): SeatSuccessEnvelope | SeatErrorEnvelope {
  // googlong never starts a long run (refused before it opens), so it never meets a running answer.
  if (answer.ok && "status" in answer) return { ok: false, error: { code: "failed", message: "a long run's answer has no place on the search client's route", detail: { sent: true } } };
  if (answer.ok) {
    const { artifacts, ...response } = answer.response;
    return { ok: true, response: { ...response, artifacts: artifacts.map(({ kind, mime, bytes, sha256, name }) => ({ kind, mime, bytes, sha256, name })) }, input: answer.input, trace: answer.trace };
  }
  const retryAfter = answer.retryAfter;
  return {
    ok: false,
    error: {
      code: answer.error,
      message: answer.message,
      detail: { ...(answer.kind ? { kind: answer.kind } : {}), sent: answer.sent ?? true, ...(retryAfter !== undefined ? { retryAfter } : {}), ...(answer.n !== undefined ? { n: answer.n } : {}) },
      ...(answer.retry ? { retry: true as const } : {}),
      ...(retryAfter !== undefined ? { retryAfterSec: Math.max(1, Math.round(retryAfter)) } : {}),
    },
  };
}

/**
 * Run one `seat` document: refused before anything opens when the owner's switch is off or the request is outside
 * §5.12; otherwise one turn, `running` written (awaited before the answer, so it can never land after `done`) when the
 * turn's first status arrives.
 */
export async function runSeat(
  document: RequestDocument,
  seats: GooglongSeats,
  markRunning: ((at: Date) => Promise<void>) | null,
  now = Date.now(),
): Promise<SeatSuccessEnvelope | SeatErrorEnvelope> {
  if (!seats.taking()) {
    return { ok: false, error: { code: "unavailable", message: "the search client's seat turns are switched off on this computer. Trying again will not help until the owner turns them on.", detail: { kind: "not_configured", sent: false } } };
  }
  const turn = seatTurnOf(document, seats, now);
  if ("ok" in turn) return turn;
  let running: Promise<void> | null = null;
  const answer = await seats.turn({
    ...turn,
    onStatus: (_status, at) => {
      if (running || !markRunning) return;
      running = markRunning(new Date(at)).catch(() => undefined);
    },
  });
  if (running) await running;
  return seatEnvelope(answer);
}

/**
 * The three sites' catalogs as `seat_catalog` gives them (§5.4, §5.12): as `GET /api/seats/catalog` builds each, Chrome's
 * state included, without the reading's check, its dropped counts or a refused reading.
 */
export function catalogSites(stored: readonly StoredSeatCatalog[], chromeOpen: boolean, limits: LimitsTable | null | undefined, rules?: PublishRules, elsewhere?: (site: SeatSite) => boolean): SeatCatalogSite[] {
  const closed = "the owner's Chrome is not running";
  return SEAT_SITES.map((site) => {
    const entry = stored.find((s) => s.site === site) ?? null;
    // Card P1c (contract §14.2): a site another node holds is said as held elsewhere, never listed drivable here.
    if (elsewhere?.(site)) return { site, readAt: entry ? shownReadAt(entry) : null, drivable: false, reason: "held elsewhere", byMode: [], catalog: null };
    if (!entry) return { site, readAt: null, drivable: false, reason: notDrivable(null), byMode: [], catalog: null };
    const can = (mode?: string) => chromeOpen && drivable(entry, mode);
    const why = (mode?: string) => notDrivable(entry, mode) ?? (chromeOpen ? null : closed);
    return {
      site,
      readAt: shownReadAt(entry),
      drivable: can(),
      reason: why(),
      byMode: entry.catalog.modes.filter((m) => !m.long).map((m) => ({ mode: m.id, drivable: can(m.id), reason: why(m.id) })),
      catalog: withLimits(entry.catalog, limits, rules),
    };
  });
}

/** `seat_catalog` (§5.12): the three sites' catalogs as §5.4, pulled. */
export async function seatCatalog(seats: GooglongSeats): Promise<SeatCatalogEnvelope> {
  return { ok: true, sites: await seats.catalog() };
}

/** `health.seats` (§5.12): `taking` adds googlong's switch to the runner's own readiness, and googlong's ceiling beside the day's budget. */
export async function seatsHealth(seats: GooglongSeats): Promise<{ taking: boolean; busy: boolean; driver: SeatsState["driver"]; budget: SeatsState["budget"]; googlong: { used: number; limit: number } }> {
  const state = await seats.state();
  return { taking: seats.taking() && state.ready, busy: state.busy, driver: state.driver, budget: state.budget, googlong: { used: seats.googlongToday(), limit: seats.ceiling() } };
}
