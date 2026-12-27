/** A log's size is limited by the program itself, on every computer alike (src/logging.ts, scripts/windows-start.mjs). */
import { renameSync, statSync } from "node:fs";

/**
 * How large a log grows before it is put aside as `<name>.old`, over the one put aside before: a log and its older part take about twice this, with nothing to
 * set up. Where newsyslog is set up (it turns the log over at 5 MB, looking now and then) it nearly always comes first.
 */
export const LOG_MAX = 20_000_000;

/** Puts a log aside that has grown too large. Never throws: where it can't be moved it stays, and the next look tries again. */
export function putAside(log: string, max = LOG_MAX): void {
  try {
    if (statSync(log).size > max) renameSync(log, `${log}.old`);
  } catch {
    /* there is none, or it stays as it is until the next look */
  }
}
