/**
 * Card R1g: how a stopping daemon tells a restart from a real stop. `scripts/safe-restart.sh` writes `<data dir>/restarting` just before it
 * asks launchd (or systemd) to restart the daemon; the daemon, at its clean stop, finds it, reads it once and removes it, and writes its releases
 * as a restart's (`holdUntil` = now + 30 s) instead of a stop's (now). A mark older than two minutes is not believed (a restart that did not
 * happen), and a daemon removes any it finds at its own start. A stop by launchctl, an uninstall or a shutdown writes no mark, so it releases at once.
 */
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";

export const RESTART_MARK_NAME = "restarting";
/** A mark older than this is stale. */
export const RESTART_MARK_FRESH_MS = 120_000;

export const restartMarkFile = (dataDir: string): string => join(dataDir, RESTART_MARK_NAME);

/** Whether a fresh mark is there; the mark is removed either way. */
export function takeRestartMark(file: string, now: number = Date.now()): boolean {
  let marked = false;
  try {
    marked = now - statSync(file).mtimeMs <= RESTART_MARK_FRESH_MS;
  } catch {
    return false;
  }
  rmSync(file, { force: true });
  return marked;
}

/** At a start: a mark left by a restart that has now happened (or a stale one) is not for the next stop. */
export function clearRestartMark(file: string): void {
  rmSync(file, { force: true });
}
