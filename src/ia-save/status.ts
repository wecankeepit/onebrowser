/**
 * Card SP1a (contract proposals/ia-save.md): what the Archive's answers mean to `ia_save`.
 *
 * The status of a capture comes back as `{status: "pending"|"success"|"error", status_ext, message, …}` (the Save Page Now 2 public API docs, updated
 * 22 July 2026); an HTTP failure of web.archive.org itself comes back as a status and headers. The two are different things, and the difference is
 * the point of this file: an `error:too-many-requests` is the TARGET site's 429 (it pauses that host, never the home-archive budget), where an HTTP
 * 429 from web.archive.org is the Archive's own and stops the one budget.
 */
import type { ErrorCode } from "../consumers/googlong/envelope.ts";

/** What the caller does about an answer, besides telling the client. */
export type Effect =
  | { kind: "none" }
  /** The target host rate-limited the Archive: pause captures to that host for `ms`. */
  | { kind: "host_pause"; ms: number }
  /** The Archive told us this host blocks capture: remember it (the caller keeps it a week) and refuse it by name. */
  | { kind: "remember_blocked" }
  /** Nothing more for this route until local midnight (the account's day of bandwidth is spent). */
  | { kind: "stop_until_midnight" }
  /** The account's concurrent sessions are full: wait and ask again, never work round it. */
  | { kind: "wait"; seconds: number }
  /** This URL has had its captures for today. */
  | { kind: "url_done_today" }
  /** The Archive's own system failed (counts toward the home-archive "three server errors in a row" stop). */
  | { kind: "archive_error" };

export interface Mapped {
  code: ErrorCode;
  effect: Effect;
  /** The retry-after to tell the client, where there is one. */
  retryAfterSec?: number;
}

const ARCHIVE_SIDE = new Set([
  "error:internal-server-error",
  "error:job-failed",
  "error:capture-location-error",
  "error:celery",
  "error:no-browsers-available",
  "error:cannot-fetch",
  "error:proxy-error",
]);

/** The `status_ext` of an `error` status, in the contract's words. An unknown one is `upstream` with no effect: it is shown, never guessed at. */
export function mapStatusExt(statusExt: string | undefined | null): Mapped {
  const ext = (statusExt ?? "").trim().toLowerCase();
  if (ext === "error:too-many-requests") return { code: "upstream", effect: { kind: "host_pause", ms: 20_000 } };
  if (ext === "error:blocked-url" || ext === "error:blocked") return { code: "blocked_host", effect: { kind: "remember_blocked" } };
  if (ext === "error:max-daily-bandwidth") return { code: "rate_limited", effect: { kind: "stop_until_midnight" } };
  if (ext === "error:user-session-limit") return { code: "rate_limited", effect: { kind: "wait", seconds: 30 }, retryAfterSec: 30 };
  if (ext === "error:too-many-daily-captures") return { code: "rate_limited", effect: { kind: "url_done_today" } };
  if (ARCHIVE_SIDE.has(ext)) return { code: "upstream", effect: { kind: "archive_error" } };
  return { code: "upstream", effect: { kind: "none" } };
}

/** An HTTP answer from web.archive.org itself, for the capture, status or user-status call. */
export type HttpKind = "ok" | "key_rejected" | "rate_limited" | "archive_error" | "other";

export function classifyHttp(status: number): HttpKind {
  if (status >= 200 && status < 300) return "ok";
  if (status === 401 || status === 403) return "key_rejected";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "archive_error";
  return "other";
}
