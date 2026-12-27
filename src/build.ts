/**
 * What this daemon is running, so a page can tell whether it is out of date.
 *
 * A dashboard tab left open on a phone keeps polling and keeps looking healthy.
 * On 6 September 2026 the owner answered a rehearsal on one that had been
 * loaded before two restarts: it showed them a page, it took a tap, and none of
 * it reached the daemon. The page had no way to know, and no way to say so.
 *
 * The git hash catches new code. The daemon's start time, which the status
 * document already carries, catches a restart on the same code. A page compares
 * both, because either one means the thing it is talking to is not the thing it
 * was served by.
 */
import { guardedExecFileSync as execFileSync } from "./spawn-guard.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutAt, gitBinary } from "./git-binary.ts";

/** The directory this code runs from: the repository, or a snapshot of it. */
export const SOURCE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * A short git hash, or "dev" where git cannot say — never a thrown error.
 *
 * A snapshot (scripts/snapshot.sh, 4 October 2026) has no `.git`; it carries
 * the commit it was exported from in `BUILD`, and that is the better answer
 * anyway: it is what is running, where the repository's HEAD is only what is
 * checked out.
 */
export function buildId(dir = SOURCE_DIR): string {
  try {
    const recorded = readFileSync(join(dir, "BUILD"), "utf8").trim();
    if (/^[0-9a-f]{7,40}$/.test(recorded)) return recorded.slice(0, 7);
  } catch {
    // Not a snapshot; ask git.
  }
  const REPO = dir;
  if (!checkoutAt(REPO)) return "dev";
  try {
    const hash = execFileSync(gitBinary(), ["rev-parse", "--short", "HEAD"], {
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{7,40}$/.test(hash) ? hash : "dev";
  } catch {
    return "dev";
  }
}
