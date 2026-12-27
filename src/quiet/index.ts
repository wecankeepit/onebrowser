/**
 * Quiet mode, plan section 8.
 *
 * The owner's Mac mini is a machine they use. The daemon's browsers are
 * headed, they take focus when they open a tab, and a refresh that fires while
 * someone is working puts a window in front of them — which is untidy, and on
 * 6 September 2026 was how a keystroke ended up in a password field.
 *
 * So the owner can ask for the machine back for a while. Scheduled work
 * waits until quiet ends.
 *
 * With one exception, and the exception is the point. An entitlement that
 * expires does not care that someone is working: deferring a refresh past the
 * moment its access lapses would turn a small courtesy into a lost
 * subscription. A run that would be pushed past its deadline goes anyway, and
 * says that it did.
 *
 * What quiet does NOT touch: sessions a consumer asks for, searches, and the
 * breaker. Those are things somebody is doing on purpose, and quiet is about
 * work the daemon starts on its own.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { QUIET_FILE } from "../paths.ts";

/** How long past a fallback due time a run may be pushed before it goes anyway. */
export const FALLBACK_GRACE_MS = 6 * 3_600_000;

/**
 * Write the timestamp where anything that might open a browser can see it —
 * the test suite included. Best effort: the store is the record, and a daemon
 * that refused to go quiet because it could not write a file would be refusing
 * for the wrong reason.
 */
export function writeQuietFile(until: string | null, file = QUIET_FILE): void {
  try {
    if (until === null) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${until}\n`, { mode: 0o644 });
  } catch {
    /* the store already knows */
  }
}

export interface DeadlineFacts {
  /** When the site said the access runs out, if it said. */
  expiresAt: string | null;
  /** How long before that the run is meant to happen. */
  marginMs: number;
  /** When this run was already due. */
  dueAt: string | null;
}

/**
 * May a scheduled refresh be pushed to the end of quiet, or must it go now?
 *
 * With a reported expiry, the deadline is that expiry minus the margin: the
 * moment the owner's own configuration says the run should already have
 * happened. Without one, a run has no cliff to fall off, so it may be pushed up
 * to six hours past when it was due and no further — long enough to cover an
 * evening, short enough that a daily entitlement is not quietly abandoned.
 */
export function mustRunDuringQuiet(quietUntil: string, facts: DeadlineFacts): boolean {
  const resumesAt = new Date(quietUntil).getTime();
  if (!Number.isFinite(resumesAt)) return false;

  if (facts.expiresAt) {
    const deadline = new Date(facts.expiresAt).getTime() - facts.marginMs;
    return Number.isFinite(deadline) && resumesAt > deadline;
  }

  if (facts.dueAt) {
    const deadline = new Date(facts.dueAt).getTime() + FALLBACK_GRACE_MS;
    return Number.isFinite(deadline) && resumesAt > deadline;
  }

  // Nothing to be late for.
  return false;
}
