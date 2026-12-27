/**
 * Card H2 (contract proposals/home-fetch.md section 10): the home address's requests to a listed primary host.
 *
 * googlong's worker child may fetch a document straight from the host that published it (the FDA's own hosts, first), beside the Archive's copy. The
 * child asks on file descriptor 3 before every such request (`{"ask":"primary","host":…,"kind":"robots"|"fetch"}`) and says what came back
 * (`{"told":"primary",…}`); this is the daemon's side of it. It governs the same identity as the Archive (`home-archive`, so only its holder sends
 * any such request, and the counts and stops ride in the same hold document) but is independent of the Archive's stop, and of every other host's.
 *
 * Figures (the owner's, 2026-12-22; none is raised here), per host:
 *   - one request start at least 10 s after the last, robots.txt included, and one in flight;
 *   - at most 1,000 requests in a day (robots counted);
 *   - robots.txt answered first (kept in the store, good for 24 h), and honoured by the child;
 *   - a 403, a 429 or a challenge stops the host for 24 hours (a robots.txt 401 too); a refused or dropped connection, or three 5xx in a row, for an hour.
 *
 * The pacer for a host is keyed `home-archive@<host>` (so the existing gate sees its identity and the registry does not prune it); the hold document
 * carries its count as `primary:<host>` and the stop as `pauses["host:<host>"]`. The stop is also a row of its own in the store (migration 079).
 */
import { Pacer, PacedError, acquireAll, type Limits } from "../policy/pacing.ts";
import type { AskReply } from "./index.ts";

export const HOME_ARCHIVE_IDENTITY = "home-archive";
export const PRIMARY_GAP_MS = 10_000;
export const PRIMARY_PER_DAY = 1_000;
/** A primary ask may wait this long for the gap (a little over it); the child waits at least 30 s. */
export const PRIMARY_ASK_WAIT_MS = 12_000;
export const PRIMARY_STOP_HARD_MS = 24 * 3_600_000;
export const PRIMARY_STOP_SOFT_MS = 3_600_000;
/** How long an answered robots.txt lets fetches go. */
export const ROBOTS_VALID_MS = 24 * 3_600_000;
/** A fetch whose `told` never comes frees its slot after this. */
export const PRIMARY_SLOT_MS = 120_000;
const FIVE_XX_IN_A_ROW = 3;
const NO_CAPS = 1_000_000_000;

export type PrimaryKind = "robots" | "fetch";
/** What a primary request came back as: its HTTP status, no answer, or the child's word that the reply was a challenge page. */
export type PrimaryAnswer = number | "refused" | "dropped" | "challenge";

/** One claim's primary slots: the hosts a request is in flight to, and since when. */
export interface PrimarySession {
  open: Map<string, number>;
}

export interface PrimaryHost {
  pacer(key: string, limits: Limits): Pacer;
  readPauses(): Array<{ host: string; until: number; reason: string }>;
  writeHostPause(host: string, until: number, reason: string, at: number): void;
  readRobots(): Array<{ host: string; readAt: number; status: number }>;
  writeRobots(host: string, at: number, status: number): void;
  record(event: { level: "info" | "warn"; type: string; msg: string }): void;
  /** The hold manager's "write now", where there is one. */
  urgent(): void;
  now?: () => number;
}

/** The pacer key and the hold document's keys for one host. */
export const primaryPacerKey = (host: string): string => `${HOME_ARCHIVE_IDENTITY}@${host}`;
export const PRIMARY_PAUSE_PREFIX = "host:";
export const primaryPauseKey = (host: string): string => `${PRIMARY_PAUSE_PREFIX}${host}`;

const LIMITS: Limits = { min_interval_ms: PRIMARY_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: PRIMARY_PER_DAY };

/** A host name as the child sends it: lower case, letters, digits, dots and hyphens, no scheme, port or path. */
export function cleanHost(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && !host.includes("..") ? host : null;
}

export class PrimaryHosts {
  readonly #host: PrimaryHost;
  #pauses: Map<string, { until: number; reason: string }> | null = null;
  #robots: Map<string, { readAt: number; status: number }> | null = null;
  readonly #fiveXx = new Map<string, number>();
  readonly #known = new Set<string>();

  constructor(host: PrimaryHost) {
    this.#host = host;
  }

  #now(): number {
    return (this.#host.now ?? Date.now)();
  }

  #pausesMap(): Map<string, { until: number; reason: string }> {
    if (!this.#pauses) this.#pauses = new Map(this.#host.readPauses().map((row) => [row.host, { until: row.until, reason: row.reason }]));
    return this.#pauses;
  }

  #robotsMap(): Map<string, { readAt: number; status: number }> {
    if (!this.#robots) this.#robots = new Map(this.#host.readRobots().map((row) => [row.host, { readAt: row.readAt, status: row.status }]));
    return this.#robots;
  }

  /** The pacer for a host; a stop is its "not before", so it rides on every use of it. */
  pacer(host: string): Pacer {
    this.#known.add(host);
    const pacer = this.#host.pacer(primaryPacerKey(host), LIMITS);
    pacer.setNotBefore((now) => this.pausedUntil(host, now));
    return pacer;
  }

  /** The hosts this node has a count, a stop or a robots answer for: their pacers are made at a snapshot so a restart still reads their history. */
  knownHosts(): string[] {
    return [...new Set([...this.#known, ...this.#pausesMap().keys(), ...this.#robotsMap().keys()])].sort();
  }

  /** The epoch ms a host's stop ends, or 0 when there is none now. */
  pausedUntil(host: string, now: number = this.#now()): number {
    const stop = this.#pausesMap().get(host);
    return stop && stop.until > now ? stop.until : 0;
  }

  pauseReason(host: string, now: number = this.#now()): string | null {
    return this.pausedUntil(host, now) > 0 ? (this.#pausesMap().get(host)?.reason ?? null) : null;
  }

  /** Every stop that is on now, for the hold document, the API and the supervisor. */
  stops(now: number = this.#now()): Array<{ host: string; until: number; reason: string }> {
    return [...this.#pausesMap().entries()].filter(([, stop]) => stop.until > now).map(([host, stop]) => ({ host, until: stop.until, reason: stop.reason })).sort((a, b) => a.host.localeCompare(b.host));
  }

  /** Whether any of these hosts is not stopped now: a child is worth starting while the Archive is stopped only if so. */
  anyOpen(hosts: readonly string[], now: number = this.#now()): boolean {
    return hosts.some((host) => this.pausedUntil(host, now) === 0);
  }

  /** The earliest end among these hosts' stops; 0 when none of them is stopped. */
  earliestEnd(hosts: readonly string[], now: number = this.#now()): number {
    const ends = hosts.map((host) => this.pausedUntil(host, now)).filter((until) => until > 0);
    return ends.length ? Math.min(...ends) : 0;
  }

  /** Stop a host: kept, said once, written to the hold document at once. Never shortens an open stop. */
  stop(host: string, reason: string, ms: number): number {
    const now = this.#now();
    const open = this.pausedUntil(host, now);
    const until = Math.max(now + ms, open);
    if (until <= open) return until;
    this.#pausesMap().set(host, { until, reason });
    this.#host.writeHostPause(host, until, reason, now);
    this.#host.record({ level: "warn", type: "home_archive.host_paused", msg: `${host}: stopped until ${new Date(until).toISOString()}: ${reason}` });
    this.#host.urgent();
    return until;
  }

  /** The other node's stop on a host (a takeover's seed, or a standby's published one): only ever the later end. */
  adopt(host: string, until: number, reason: string): void {
    const now = this.#now();
    if (!Number.isFinite(until) || until <= now || until <= this.pausedUntil(host, now)) return;
    this.#pausesMap().set(host, { until, reason });
    this.#host.writeHostPause(host, until, reason, now);
    this.#host.record({ level: "warn", type: "home_archive.host_pause_adopted", msg: `${host}: stopped until ${new Date(until).toISOString()} on the other node, and here too: ${reason}` });
  }

  /** When a host's robots.txt was last answered, or 0. */
  robotsReadAt(host: string): number {
    return this.#robotsMap().get(host)?.readAt ?? 0;
  }

  /**
   * "May I send this request to this host?" On `go: true` the slot is taken and counted: the child sends at once and reports what came back with
   * `told`. On `go: false` the child sends nothing to that host now (it is not asked to give its claim back, as for the Archive) and `until` says
   * when to ask again.
   */
  async ask(host: string, kind: PrimaryKind, allowed: readonly string[], session: PrimarySession): Promise<AskReply> {
    const now = this.#now();
    const no = (until: number, why: string): AskReply => ({ go: false, until: new Date(until).toISOString(), why });
    if (!allowed.includes(host)) return no(now, "host_not_allowed");
    const stopped = this.pausedUntil(host, now);
    if (stopped > 0) return no(stopped, `host_stopped: ${this.pauseReason(host, now) ?? "stopped"}`);
    if (kind === "fetch" && now - this.robotsReadAt(host) >= ROBOTS_VALID_MS) return no(now, "robots_first");
    const since = session.open.get(host);
    if (since !== undefined && now - since < PRIMARY_SLOT_MS) return no(now + 2_000, "gap");
    const pacer = this.pacer(host);
    try {
      await acquireAll([{ pacer, label: `home-archive ${host}` }], PRIMARY_ASK_WAIT_MS);
    } catch (error) {
      if (error instanceof PacedError) {
        const why = error.name === "HeldElsewhereError" ? "held_elsewhere" : error.waitMs > PRIMARY_ASK_WAIT_MS && pacer.navigationsToday >= PRIMARY_PER_DAY ? "host_day_cap" : "gap";
        return { go: false, until: error.nextAllowedAt, why };
      }
      throw error;
    }
    const at = this.#now();
    pacer.record(at);
    session.open.set(host, at);
    return { go: true };
  }

  /**
   * What a primary request came back as. A 403, a 429 or a challenge stops the host for 24 hours (a robots.txt 401 too); a refused or dropped
   * connection, or three 5xx in a row, for an hour. An answered robots.txt is kept. Returns the reason when this answer stopped the host.
   */
  told(host: string, kind: PrimaryKind | undefined, answer: PrimaryAnswer, session: PrimarySession): string | null {
    session.open.delete(host);
    const label = `${typeof answer === "number" ? String(answer) : answer}${kind ? ` on a ${kind}` : ""}`;
    if (answer === 403 || answer === 429 || answer === "challenge" || (kind === "robots" && answer === 401)) {
      this.#fiveXx.delete(host);
      this.stop(host, label, PRIMARY_STOP_HARD_MS);
      return label;
    }
    if (answer === "refused" || answer === "dropped") {
      this.#fiveXx.delete(host);
      this.stop(host, label, PRIMARY_STOP_SOFT_MS);
      return label;
    }
    const bad = typeof answer === "number" && answer >= 500;
    const run = bad ? (this.#fiveXx.get(host) ?? 0) + 1 : 0;
    this.#fiveXx.set(host, run);
    if (run >= FIVE_XX_IN_A_ROW) {
      this.#fiveXx.delete(host);
      const reason = `${FIVE_XX_IN_A_ROW} server errors in a row`;
      this.stop(host, reason, PRIMARY_STOP_SOFT_MS);
      return reason;
    }
    if (kind === "robots" && typeof answer === "number" && answer < 500) {
      const at = this.#now();
      this.#robotsMap().set(host, { readAt: at, status: answer });
      this.#host.writeRobots(host, at, answer);
    }
    return null;
  }

  /** A claim's end: no slot it held stays held. */
  release(session: PrimarySession): void {
    session.open.clear();
  }
}
