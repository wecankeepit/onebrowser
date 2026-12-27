/**
 * What a profile's cookie file holds, by name: host, name, whether it outlives the browser, and when it was made, last
 * written and expires. **Never a value.**
 *
 * Why it exists (6 December 2026): the owner's hand-offs on washingtonpost and theatlantic ended with the keep-alive
 * probe saying `login_required`, and nobody could say whether the owner had not signed in or had signed in and lost it at the quit.
 * The daemon's own reader (`Registry.readCookieShape`) needs a live debugging port, which a hand-off's Chrome does not have,
 * and keeps counts only. The file is what Chrome leaves at the quit: it holds session cookies as rows (with `is_persistent`
 * 0) until the next start drops them, so a read between the quit and the restart is the one moment they can be seen.
 *
 * Chrome holds the file open, so it is copied (with its journal) into a folder of its own, opened read-only there, and the
 * copy is deleted. The query names its columns: `value` and `encrypted_value` are not among them, and a test holds that.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onOwnDomain } from "./sleep.ts";

export interface CookieRow {
  host: string;
  name: string;
  /** False means it goes when Chrome does. */
  persistent: boolean;
  /** ISO times; `expires` is null for a session cookie. */
  created: string;
  updated: string;
  expires: string | null;
}

/** Chrome keeps microseconds since 1601; SQLite does the arithmetic so no integer passes 2^53. */
const SQL =
  "SELECT host_key AS host, name, is_persistent AS persistent, has_expires AS has_expires, " +
  "(creation_utc / 1000000) - 11644473600 AS created, " +
  "(last_update_utc / 1000000) - 11644473600 AS updated, " +
  "(expires_utc / 1000000) - 11644473600 AS expires " +
  "FROM cookies ORDER BY last_update_utc DESC";

const iso = (seconds: unknown): string => new Date(Number(seconds) * 1000).toISOString();

/** Null when the file is not there or cannot be read: a reading, never a reason to fail. */
export function readCookieFile(userDataDir: string, domains: readonly string[]): CookieRow[] | null {
  const source = join(userDataDir, "Default", "Cookies");
  if (!existsSync(source)) return null;
  let copy: string | null = null;
  try {
    copy = mkdtempSync(join(tmpdir(), "onebrowser-cookies-"));
    const file = join(copy, "Cookies");
    copyFileSync(source, file);
    for (const suffix of ["-journal", "-wal", "-shm"]) if (existsSync(source + suffix)) copyFileSync(source + suffix, file + suffix);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const rows = db.prepare(SQL).all() as Array<Record<string, unknown>>;
      return rows
        .filter((row) => onOwnDomain(String(row["host"]), domains))
        .map((row) => ({
          host: String(row["host"]),
          name: String(row["name"]),
          persistent: Number(row["persistent"]) === 1,
          created: iso(row["created"]),
          updated: iso(row["updated"]),
          expires: Number(row["persistent"]) === 1 && Number(row["has_expires"]) === 1 ? iso(row["expires"]) : null,
        }));
    } finally {
      db.close();
    }
  } catch {
    return null;
  } finally {
    if (copy) rmSync(copy, { recursive: true, force: true });
  }
}

export interface CookieSummary {
  total: number;
  session: number;
  /** Written at or after `since`, newest first, capped. */
  written: Array<{ host: string; name: string; persistent: boolean; at: string }>;
  /** How many were written in all, when the list is capped. */
  written_total: number;
}

export function summarizeCookies(rows: readonly CookieRow[], since: string, cap = 40): CookieSummary {
  const written = rows.filter((row) => row.updated >= since).map((row) => ({ host: row.host, name: row.name, persistent: row.persistent, at: row.updated }));
  return {
    total: rows.length,
    session: rows.filter((row) => !row.persistent).length,
    written: written.slice(0, cap),
    written_total: written.length,
  };
}

/** One line for the event: counts, then each cookie written since the hand-off began as `host name (session|persistent)`. */
export function describeCookies(summary: CookieSummary): string {
  const list = summary.written.map((c) => `${c.host.replace(/^\./, "")} ${c.name} (${c.persistent ? "persistent" : "session"})`).join("; ");
  return (
    `cookie file at the quit: ${summary.total} on its own sites, ${summary.session} session; ${summary.written_total} written since the hand-off began` +
    (summary.written_total ? `: ${list}${summary.written_total > summary.written.length ? "; …" : ""}` : "")
  );
}
