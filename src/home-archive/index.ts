/**
 * Card H1 (contract proposals/home-fetch.md §§3 and 8): the home address's one budget for archive.org.
 *
 * The Internet Archive limits per address and the mini and linuxbox share one, so every request to `archive.org` or any subdomain of it (the
 * `ia_scholar` engine, an anonymous `fetch` or `resolve` of such a URL, googlong's worker child) counts against ONE hold identity, `home-archive`
 * (multi-node §11). Only its holder sends any such request; the counts and the stop ride in the hold document.
 *
 * Figures (agreed with the owner on 26 December 2026, after the Archive had taken this address for "abusive bot traffic"; before, one a second and no day's limit):
 *   - one request start at least 10 s after the last, whatever its kind and whoever sent it (the base pacer, key `home-archive`);
 *   - at most 1,000 requests a day, all kinds and both nodes together; of CDX no more than that (`home-archive:replay`, `home-archive:cdx`);
 *   - at most 120 CDX in one claim (a listing needing more gives the claim back and goes on from its checkpoint);
 *   - a 429, a refused or dropped connection, three 5xx in a row or ten in the last 20 CDX answers: stop for an hour, on both nodes; but the first
 *     request after a stop has ended, if it is answered 429, refused or dropped again, stops it for a day (card H3: "once a day" is how often the
 *     block is tested), and an answer of any other kind after a stop puts the next stop back to the hour;
 *   - `home_archive.archive_not_before` (config, read live): the Archive counts as stopped until that time, on every path that asks its budget;
 *   - `ia_scholar`'s own 20 an hour stays (its engine pacer), as every route's existing figure does.
 *
 * The pacers are the registry's (`Registry.identityPacer`), so their history survives a restart and the hold document's `counts` carry them:
 * count keys `profile` (the base), `engine:replay` and `engine:cdx`. The stop is `pauses["domain:archive.org"]` and a row of its own in the store.
 */
import { Pacer, PacedError, acquireAll, type Lever, type Limits } from "../policy/pacing.ts";
import { PrimaryHosts, type PrimaryHost } from "./primary.ts";

export const HOME_ARCHIVE = "home-archive";
/** The key of the stop in a hold document's `pauses`. */
export const ARCHIVE_PAUSE_KEY = "domain:archive.org";
export const ARCHIVE_PAUSE_MS = 3_600_000;
export const ARCHIVE_REPEAT_PAUSE_MS = 24 * 3_600_000;
export const LINE_CLOSE_MS = 60_000;
/** Card H3: the stored stop's reason once a request of another kind has been answered after it ended: nothing is owed, the next stop is an hour. */
export const ARCHIVE_RECOVERED = "recovered";
/** Card AB1a: the longest a `Retry-After` is taken at its word (a day); the stop is never shorter than the hour. */
export const RETRY_AFTER_CAP_MS = 24 * 3_600_000;
/** How the reason of a stop set by hand in the config begins. */
const BY_HAND = "archive_not_before ";
export const ARCHIVE_GAP_MS = 10_000;
export const ARCHIVE_PER_DAY = 1_000;
export const REPLAY_GAP_MS = ARCHIVE_GAP_MS;
export const CDX_GAP_MS = ARCHIVE_GAP_MS;
export const CDX_PER_DAY = 1_000;
export const CDX_PER_CLAIM = 120;
/** The longest a request waits for its slot before it is told to ask again (the largest gap, and a margin). */
export const ASK_WAIT_MS = 12_000;
const FIVE_XX_IN_A_ROW = 3;
const CDX_WINDOW = 20;
const CDX_5XX_IN_WINDOW = 10;

export type ArchiveKind = "replay" | "cdx";
/** What an Archive request came back as: its HTTP status, or no answer at all. */
export type ArchiveAnswer = number | "refused" | "dropped";

/**
 * Card AB1a: a `Retry-After` header's value in ms from now: delta-seconds or an HTTP date; null for anything else (a negative, an unreadable date, a
 * value past the year it could mean). The Archive's developer guide asks automated clients to honour it with a 429.
 */
export function retryAfterMs(value: string | undefined | null, now: number): number | null {
  const text = (value ?? "").trim();
  if (text === "") return null;
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  return Number.isFinite(date) && date > now ? date - now : null;
}

/** Whether a host is archive.org or one of its subdomains. */
export function isArchiveHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  return name === "archive.org" || name.endsWith(".archive.org");
}

export function isArchiveUrl(url: string): boolean {
  try {
    return isArchiveHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * A failed top-level request's `errorText` (Chrome's `net::ERR_…`) as the Archive's refusal or drop of the connection, else null: a name that does
 * not resolve, a block by our own policy and a cancelled navigation say nothing about the Archive.
 */
export function archiveFailure(errorText: string): "refused" | "dropped" | null {
  if (/ERR_CONNECTION_REFUSED/.test(errorText)) return "refused";
  if (/ERR_CONNECTION_(RESET|CLOSED|TIMED_OUT|FAILED)|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT|ERR_SSL_PROTOCOL_ERROR/.test(errorText)) return "dropped";
  return null;
}

const NO_CAPS = 1_000_000_000;
const BASE_LIMITS: Limits = { min_interval_ms: ARCHIVE_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: ARCHIVE_PER_DAY };
const KIND_LIMITS: Record<ArchiveKind, Limits> = {
  replay: { min_interval_ms: REPLAY_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: NO_CAPS },
  cdx: { min_interval_ms: CDX_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: CDX_PER_DAY },
};

/** What `HomeArchive` needs of the daemon: the Archive's stop, and what the primary hosts need (card H2). */
export interface HomeArchiveHost extends PrimaryHost {
  readPause(): { until: number; reason: string } | null;
  writePause(until: number, reason: string, at: number): void;
  /** The other node's stop set by hand, kept apart from the Archive's own; `until` 0 once it is over. */
  readHandStop(): { until: number; reason: string } | null;
  writeHandStop(until: number, reason: string, at: number): void;
  /** Card H3: `home_archive.archive_not_before` as epoch ms, read live; 0 or absent: none. */
  notBefore?(): number;
  /** Card LC6: whether this machine's own line was certainly down at some moment between the two (`OwnLine.downBetween`). Absent: never known to be. */
  lineDown?(from: number, to: number): boolean;
}

/** One claim's own state: how many CDX it has made. */
export interface ClaimSession {
  cdx: number;
}

export type AskReply = { go: true } | { go: false; until: string; why: string };

interface Stop {
  until: number;
  reason: string;
}

export class HomeArchive {
  readonly #host: HomeArchiveHost;
  #pause: Stop | null | undefined;
  #hand: Stop | null = null;
  #fiveXx = 0;
  #cdxRecent: boolean[] = [];

  /** Card H2: the listed primary hosts' pacing and stops (contract section 10), independent of the Archive's stop. */
  readonly primary: PrimaryHosts;

  constructor(host: HomeArchiveHost) {
    this.#host = host;
    this.primary = new PrimaryHosts(host);
  }

  #now(): number {
    return (this.#host.now ?? Date.now)();
  }

  #made(key: string, limits: Limits): Pacer {
    const pacer = this.#host.pacer(key, limits);
    // Set every time, not once: the same pacer comes back from the registry, and a stop must ride on all of them.
    pacer.setNotBefore((now) => this.pausedUntil(now));
    return pacer;
  }

  /** Every request's shared gap, and the identity's base count. Always the last lever: it orders the whole decision. */
  base(): Pacer {
    const pacer = this.#made(HOME_ARCHIVE, BASE_LIMITS);
    // Nor within the gap of the last request there was, whoever made it: a pacer made anew after a restart, or one given the other node's counts, has no slot reserved.
    pacer.setNotBefore((now) => {
      const last = pacer.timestamps.at(-1) ?? 0;
      return Math.max(this.pausedUntil(now), last > 0 && last <= now ? last + ARCHIVE_GAP_MS : 0);
    });
    return pacer;
  }

  kind(kind: ArchiveKind): Pacer {
    return this.#made(`${HOME_ARCHIVE}:${kind}`, KIND_LIMITS[kind]);
  }

  /** The levers a request of this kind clears; the base is last. */
  levers(kind?: ArchiveKind): Lever[] {
    return [...(kind ? [{ pacer: this.kind(kind), label: `home-archive ${kind}` }] : []), { pacer: this.base(), label: HOME_ARCHIVE }];
  }

  /* ---------- the stop ---------- */

  /** The Archive's own stop as stored (from its own answers, here or on the other node), open or over. */
  #loaded(): Stop | null {
    if (this.#pause === undefined) {
      this.#pause = this.#host.readPause();
      this.#hand = this.#host.readHandStop();
      const now = this.#now();
      // An older build kept a stop set by hand on the other node in the Archive's own place: it is read as what it is, and the row left as it was.
      if (this.#pause && this.#pause.reason.startsWith(BY_HAND) && this.#pause.until > now) {
        // Later than what is kept, one lifted here (0) included: lifting writes over this row, so an older build put back has taken in a new one since.
        if (this.#hand === null || this.#hand.until < this.#pause.until) this.#keepHand(this.#pause, now);
        this.#pause = null;
      }
    }
    return this.#pause;
  }

  #keepHand(stop: Stop, now: number): void {
    this.#hand = stop;
    this.#host.writeHandStop(stop.until, stop.reason, now);
  }

  /** Card H3: `archive_not_before` while it is in the future, else 0. */
  #notBefore(now: number): number {
    const at = this.#host.notBefore?.() ?? 0;
    return Number.isFinite(at) && at > now ? at : 0;
  }

  /** When this node's own `archive_not_before` names a time that has passed: that time. It is how a stop set by hand is lifted, on each node for itself. */
  #liftedAt(now: number): number {
    const at = this.#host.notBefore?.() ?? 0;
    return Number.isFinite(at) && at > 0 && at <= now ? at : 0;
  }

  /**
   * The kept copy of a stop set by hand on the other node, while it is open. Its time come, or lifted here ({@link #liftedAt}), it is over for good, and
   * remembered as any ended stop is: the first request after it, if it is refused, stops for a day. The Archive's own stop beside it is not touched.
   */
  #handStop(now: number): Stop | null {
    const own = this.#loaded();
    const hand = this.#hand ?? null;
    if (hand === null || hand.until <= 0) return null;
    const lifted = this.#liftedAt(now);
    if (hand.until > now && lifted === 0) return hand;
    const ended = hand.until <= now ? hand : { until: lifted, reason: "a stop set by hand, lifted by hand" };
    if (own === null || own.until < ended.until) {
      this.#pause = ended;
      this.#host.writePause(ended.until, ended.reason, now);
    }
    this.#keepHand({ until: 0, reason: ended.reason }, now);
    return null;
  }

  /** The end of the Archive's own stop, while it is in the future. */
  #ownUntil(now: number): number {
    const own = this.#loaded();
    return own && own.until > now ? own.until : 0;
  }

  /** The epoch ms the stop ends, or 0 when there is none now: the latest of the Archive's own, the other node's set by hand, and `archive_not_before`. */
  pausedUntil(now: number = this.#now()): number {
    return Math.max(this.#handStop(now)?.until ?? 0, this.#ownUntil(now), this.#notBefore(now));
  }

  pauseReason(now: number = this.#now()): string | null {
    const until = this.pausedUntil(now);
    if (until <= 0) return null;
    if (this.#ownUntil(now) === until) return this.#loaded()!.reason;
    const hand = this.#handStop(now);
    return hand?.until === until ? hand.reason : `${BY_HAND}${new Date(until).toISOString()}`;
  }

  /**
   * Card H3: a stop that has ended and been followed by no answer of another kind. The stored row is the memory (it survives a restart and rides
   * in the hold as the pause that was open): its end is in the past and not 0 (the end of the stop an answer of another kind {@link ARCHIVE_RECOVERED}).
   */
  #afterStop(now: number): boolean {
    this.#handStop(now);
    const pause = this.#loaded();
    return pause !== null && pause.until > 0 && pause.until <= now;
  }

  /**
   * Card P1c: what the hold carries of a stop that is over: the row as stored when its end is past (or 0, the stop answered by another kind,
   * {@link ARCHIVE_RECOVERED}), so a node that takes the hold after it still knows the first request after the stop stops it for a day.
   */
  memory(now: number = this.#now()): { until: number; reason: string } | null {
    const pause = this.#loaded();
    return pause !== null && pause.until <= now ? { until: pause.until, reason: pause.reason } : null;
  }

  /**
   * Card P1c: the previous holder's ended stop, taken at a takeover. A later end replaces an earlier one; the recovered mark (0) ends only a stop
   * that is over here; an open stop here is never touched (that is {@link adoptPause}'s).
   */
  adoptMemory(until: number, reason: string): void {
    const now = this.#now();
    if (!Number.isFinite(until) || until < 0 || until > now) return;
    const have = this.#loaded();
    if (until === 0) {
      if (have !== null && have.until > 0 && have.until <= now) this.#recovered();
      return;
    }
    if (have !== null && have.until >= until) return;
    this.#pause = { until, reason };
    this.#host.writePause(until, reason, now);
  }

  /** Stop for `ms` (an hour): kept, said once, and written to the hold document at once. Never shortens an open stop. */
  pause(reason: string, ms: number = ARCHIVE_PAUSE_MS): number {
    const now = this.#now();
    const until = Math.max(now + ms, this.#ownUntil(now));
    if (until <= this.#ownUntil(now)) return until;
    this.#pause = { until, reason };
    this.#host.writePause(until, reason, now);
    this.#host.record({ level: "warn", type: "home_archive.paused", msg: `home-archive: stopped until ${new Date(until).toISOString()}: ${reason}` });
    this.#host.urgent();
    return until;
  }

  /** The end a stop of the Archive's own had before the owner ended it here ({@link resume}): another node's copy of that stop doesn't bring it back. Not kept over a restart, after which it may. */
  #endedEarly = 0;

  resume(): { ended: true; was: number } | { ended: false; why: string } {
    const now = this.#now();
    if (Math.max(this.#notBefore(now), this.#handStop(now)?.until ?? 0) > 0) return { ended: false, why: "a stop set by hand stands (archive_not_before): it is lifted first" };
    const was = this.#ownUntil(now);
    if (was === 0) return { ended: false, why: "the Archive isn't stopped" };
    const reason = this.#loaded()!.reason;
    if (/retry.?after/i.test(reason)) return { ended: false, why: "the Archive itself said how long to wait" };
    this.#endedEarly = was;
    this.#pause = { until: now, reason: `${reason}; ended early on the owner's word` };
    this.#host.writePause(now, this.#pause.reason, now);
    this.#host.urgent();
    return { ended: true, was };
  }

  /** The other node's stop (a takeover's seed, or a standby's published one): only ever the later end. */
  adoptPause(until: number, reason: string): void {
    const now = this.#now();
    if (!Number.isFinite(until) || until <= now) return;
    if (reason.startsWith(BY_HAND)) {
      // Kept in a place of its own: beside it, a stop of the Archive's own is still there when this one is lifted.
      if (this.#liftedAt(now) > 0 || until <= (this.#handStop(now)?.until ?? 0)) return;
      this.#keepHand({ until, reason }, now);
    } else {
      if (until <= Math.max(this.#ownUntil(now), this.#endedEarly)) return;
      this.#pause = { until, reason };
      this.#host.writePause(until, reason, now);
    }
    this.#host.record({ level: "warn", type: "home_archive.pause_adopted", msg: `home-archive: stopped until ${new Date(until).toISOString()} on the other node, and here too: ${reason}` });
  }

  /**
   * What an Archive request came back as. A 429, a refused or a dropped connection stops the identity for an hour; so do three 5xx in a row and ten
   * 5xx among the last 20 CDX answers (§3). Returns the reason when this answer stopped it.
   */
  told(answer: ArchiveAnswer, kind?: ArchiveKind, retryAfterMs?: number | null): string | null {
    const label = typeof answer === "number" ? String(answer) : answer;
    const failed = answer === 429 || answer === "refused" || answer === "dropped";
    // Card H3: the first request after a stop that comes back refused again stops it for a day; an answer of any other kind ends that memory.
    const owed = failed && this.#afterStop(this.#now());
    // Card LC6: unless our own line was down while it was out. The hour's stop then keeps the memory: the next first request is judged by the same rule.
    const ourLine = owed && answer === "dropped" && this.#lineWasDown(this.#now());
    const again = owed && !ourLine;
    if (!failed && this.#afterStop(this.#now())) this.#recovered();
    const base = again ? ARCHIVE_REPEAT_PAUSE_MS : ARCHIVE_PAUSE_MS;
    const sayAgain = again ? " (the first request after a stop; stopped for a day)" : ourLine ? " (the first request after a stop, but our own line was down meanwhile; stopped for an hour)" : "";
    if (answer === 429) {
      // Card AB1a: the Archive's own Retry-After is honoured where it asks for longer than the hour; a shorter one never shortens the stop.
      const asked = retryAfterMs && retryAfterMs > 0 ? Math.min(retryAfterMs, RETRY_AFTER_CAP_MS) : 0;
      return this.#stop(`${label}${kind ? ` on a ${kind}` : ""}${asked > 0 ? ` (Retry-After ${Math.round(asked / 1000)} s)` : ""}${sayAgain}`, Math.max(base, asked));
    }
    if (answer === "refused" || answer === "dropped") return this.#stop(`${label}${kind ? ` on a ${kind}` : ""}${sayAgain}`, base);
    const bad = typeof answer === "number" && answer >= 500;
    this.#fiveXx = bad ? this.#fiveXx + 1 : 0;
    if (kind === "cdx") {
      this.#cdxRecent.push(bad);
      if (this.#cdxRecent.length > CDX_WINDOW) this.#cdxRecent.shift();
    }
    if (this.#fiveXx >= FIVE_XX_IN_A_ROW) return this.#stop(`${FIVE_XX_IN_A_ROW} server errors in a row`);
    if (this.#cdxRecent.filter(Boolean).length >= CDX_5XX_IN_WINDOW) return this.#stop(`${CDX_5XX_IN_WINDOW} of the last ${CDX_WINDOW} CDX answers were server errors`);
    return null;
  }

  /** Card LC6: from the start of the last Archive request (its slot in the base pacer), and no more than a minute back, to now. No start known: no proof. */
  #lineWasDown(now: number): boolean {
    const started = this.base().timestamps.at(-1);
    return started !== undefined && this.#host.lineDown?.(Math.max(started, now - LINE_CLOSE_MS), now) === true;
  }

  /** Card H3: written as a stop that ended at once, with its reason; the row is kept, never deleted. */
  #recovered(): void {
    const now = this.#now();
    this.#pause = { until: 0, reason: ARCHIVE_RECOVERED };
    this.#host.writePause(0, ARCHIVE_RECOVERED, now);
  }

  #stop(reason: string, ms: number = ARCHIVE_PAUSE_MS): string {
    this.pause(reason, ms);
    this.#fiveXx = 0;
    this.#cdxRecent = [];
    return reason;
  }

  /* ---------- the child's question ---------- */

  /**
   * "May I send this request?" from the googlong worker child. On `go: true` the slot is taken and counted (the base, and the kind's pacer): the
   * child sends at once and reports what came back with `told`. On `go: false` the child ends its claim cleanly and gives the job back as waiting
   * until `until`.
   */
  async ask(kind: ArchiveKind, session: ClaimSession): Promise<AskReply> {
    const now = this.#now();
    const stopped = this.pausedUntil(now);
    if (stopped > 0) return { go: false, until: new Date(stopped).toISOString(), why: `paused: ${this.pauseReason(now) ?? "stopped"}` };
    if (kind === "cdx" && session.cdx >= CDX_PER_CLAIM) return { go: false, until: new Date(now).toISOString(), why: "cdx_per_claim" };
    const levers = this.levers(kind);
    try {
      await acquireAll(levers, ASK_WAIT_MS);
    } catch (error) {
      if (error instanceof PacedError) {
        const spent = error.name !== "HeldElsewhereError" && error.waitMs > ASK_WAIT_MS;
        const why =
          error.name === "HeldElsewhereError" ? "held_elsewhere"
          : spent && this.base().navigationsToday >= ARCHIVE_PER_DAY ? "day_cap"
          : spent && error.lever === "home-archive cdx" && this.kind("cdx").navigationsToday >= CDX_PER_DAY ? "cdx_day_cap"
          : "gap";
        return { go: false, until: error.nextAllowedAt, why };
      }
      throw error;
    }
    const at = this.#now();
    for (const lever of levers) lever.pacer.record(at);
    if (kind === "cdx") session.cdx += 1;
    return { go: true };
  }

  /** Whether any request of this kind could go now: for status text. */
  status(): { pausedUntil: string | null; reason: string | null; cdxToday: number } {
    const until = this.pausedUntil();
    return { pausedUntil: until > 0 ? new Date(until).toISOString() : null, reason: this.pauseReason(), cdxToday: this.kind("cdx").navigationsToday };
  }
}

export function quietUntil(window: string | null | undefined, now: number): number {
  const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec((window ?? "").trim());
  if (!match) return 0;
  const from = Number(match[1]) * 60 + Number(match[2]);
  const to = Number(match[3]) * 60 + Number(match[4]);
  if (from === to || from > 24 * 60 || to > 24 * 60) return 0;
  const date = new Date(now);
  const minute = date.getHours() * 60 + date.getMinutes();
  const inside = from < to ? minute >= from && minute < to : minute >= from || minute < to;
  if (!inside) return 0;
  const end = new Date(now);
  end.setHours(Math.floor(to / 60) % 24, to % 60, 0, 0);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}
