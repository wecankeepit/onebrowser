import type { VideoEnvelope } from "../abcd/video.ts";
import type { HomeJobEnvelope } from "../../home-archive/job.ts";
import type { IaSaveSuccess } from "../../ia-save/index.ts";
import type { IaBorrowSuccess } from "../../iarchive/lifecycle.ts";
import type { SeatCatalogEnvelope, SeatErrorEnvelope, SeatSuccessEnvelope } from "./seat.ts";

/**
 * The shapes googlong reads, from docs/contracts/googlong-v1.md sections 2 and 3.
 *
 * These are a contract with another project. The rule that matters most is
 * section 2's: a blocked, gated or unparsable page must NOT come back as an
 * empty success. googlong falls back to a paid search API on an error and
 * quietly serves nothing on an empty success, so the difference between
 * "Google returned nothing" and "we could not read the page" is the difference
 * between a correct answer and a silent hole in someone's results.
 */

/**
 * Section 2 named four engines; section 4.7 made every registered recipe id a
 * valid one. So this is a string, not a union — a closed set here would have to
 * be edited every time a recipe is added, which is exactly the coupling section
 * 4.7 exists to remove. The four below are the ones the contract names.
 */
export type Engine = "google" | "google_videos" | "tapesearch" | "youtube_captions" | (string & {});

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_found"
  | "parse_failed"
  | "rate_limited"
  | "challenge"
  | "consent"
  | "auth_required"
  | "upstream"
  | "timeout"
  /** §4.8: settled, and a marker the caller required is still absent. */
  | "incomplete"
  /** §4.8: this profile is not one a consumer may name. A refusal, not a try. */
  | "blocked_by_policy"
  /** Card AB1a: a route this daemon has but has not switched on (`ia_borrow` until the `iarchive` profile and its reader exist). */
  | "not_enabled"
  /** Card SP1a (`ia_save`): refusals by name, a URL is never altered and retried (contract proposals/ia-save.md). */
  | "private_host"
  | "archive_host"
  | "signed_in_site"
  | "blocked_host"
  | "url_looks_private"
  /** Card AB1d (`ia_borrow`, contract proposals/ia-borrow.md): refusals by name. */
  | "open_item"
  | "no_copy"
  | "not_signed_in"
  | "home_archive_stopped"
  /** Card CL1 (§1.1, §3): the machine that claimed the request stopped before it answered. Written by another machine's sweep; the request is never run again by us. */
  | "node_lost";

/**
 * What an HTTP status ≥ 400 on the main document means, in §3's codes.
 *
 * One mapping, because two would disagree. §4.8 `fetch` reads the status and
 * says `upstream`; the engine path did not read it at all, so on 12 September
 * 2026 a 503 from scholar.archive.org came back as `parse_failed` — "the
 * results container was not where it should be", which is the one thing that
 * was certainly not true. The container was missing because the page was an
 * error page, and googlong alerts on `parse_failed` as markup drift.
 *
 * A page that never parsed because it was never the page is not a parser
 * problem. `parse_failed` should mean what the consumer thinks it means.
 *
 * Null for anything under 400, so the caller carries on reading the page.
 */
export function statusFailure(status: number | null, where: string): ErrorEnvelope | null {
  if (status === null || status < 400) return null;
  // 410 is Gone, which is 404 with more conviction.
  if (status === 404 || status === 410) return failure("not_found", `${where} answered ${status}`);
  return failure("upstream", `${where} answered ${status}`);
}

export interface SuccessEnvelope {
  ok: true;
  engine: Engine;
  query?: string;
  page?: number;
  fetchedAt: string;
  cached: boolean;
  results: unknown[];
  warnings: string[];
  raw?: string;
}

export interface ErrorEnvelope {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
    retryAfterSec?: number;
    /** Card SP1b (`ia_save`, contract proposals/ia-save.md): a `timeout` carries the Archive's job, which the client may ask for again with `{job_id}`. */
    job_id?: string;
    /** Card AB1d (`ia_borrow`): one word for logs, never to branch on (`already_open`, `loan_not_an_hour`, `busy`, `not_reachable`). */
    detail?: string;
  };
}

/**
 * Section 4.1: health does not use the section 2 envelope. It is its own shape,
 * and the profile vocabulary is external — the consumer never sees an internal
 * profile state.
 */
export interface HealthEnvelope {
  ok: true;
  version: string;
  profiles: Record<string, "ready" | "authenticated" | "expired" | "missing">;
  /**
   * M29: which of those profiles are asleep right now, by their external names.
   *
   * **Sleep is not a state in `profiles`, deliberately.** A sleeping profile
   * answers the next request — M21 stops the browser, keeps the session, and
   * starts it again on demand — so its entry above is its real auth state and a
   * consumer has no reason to decline a row for it. Making sleep a fifth word
   * would invite exactly that reading, and every consumer would have to learn
   * it before any consumer could use it.
   *
   * It is listed separately because it is still worth knowing: the first
   * request to a sleeping profile pays for the wake, and a caller pacing itself
   * may want to say so rather than look slow for no visible reason. Always
   * present; empty when every registered profile is up.
   */
  asleep: string[];
  cadence: {
    googleMinGapSec: number;
    googleJitterSec: number;
    googlePerHour: number;
    googlePerDay: number;
    inFlight: number;
  };
  breaker: Record<string, "closed" | "open">;
}

/** Contract §5.12 (card g1): `seat` and `seat_catalog` answer with their own shapes. */
export type Envelope =
  | SuccessEnvelope
  | ErrorEnvelope
  | HealthEnvelope
  | SeatSuccessEnvelope
  | SeatErrorEnvelope
  | SeatCatalogEnvelope
  | VideoEnvelope
  /** Card H1: the `home_job` route (contract proposals/home-fetch.md §9) answers with its own shape. */
  | HomeJobEnvelope
  /** Card SP1b: the `ia_save` route's answer (a finished capture). */
  | IaSaveSuccess
  /** Card AB1d: the `ia_borrow` route's answer (lent pages or hits). */
  | IaBorrowSuccess;

/** Section 1.2: raw HTML is capped so a document stays under Firestore's 1 MiB. */
export const RAW_LIMIT = 800_000;

export function success(
  engine: Engine,
  fields: {
    query?: string;
    page?: number;
    fetchedAt?: string;
    cached?: boolean;
    results?: unknown[];
    warnings?: string[];
    raw?: string;
  },
): SuccessEnvelope {
  const warnings = [...(fields.warnings ?? [])];
  let raw = fields.raw;
  if (typeof raw === "string" && raw.length > RAW_LIMIT) {
    raw = raw.slice(0, RAW_LIMIT);
    warnings.push(`raw truncated at ${RAW_LIMIT} characters`);
  }

  // ok and engine first: these files are read by people deciding what the
  // contract means, and a body that starts with its own verdict reads better.
  return {
    ok: true,
    engine,
    ...fields,
    fetchedAt: fields.fetchedAt ?? new Date().toISOString(),
    cached: fields.cached ?? false,
    results: fields.results ?? [],
    warnings,
    ...(raw === undefined ? {} : { raw }),
  };
}

export function failure(code: ErrorCode, message: string, retryAfterSec?: number, detail?: string): ErrorEnvelope {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(retryAfterSec === undefined ? {} : { retryAfterSec: Math.max(1, Math.round(retryAfterSec)) }),
      ...(detail === undefined ? {} : { detail }),
    },
  };
}
