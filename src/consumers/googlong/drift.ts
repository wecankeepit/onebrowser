/**
 * The page an engine's parser could not read, kept so the next drift can be
 * looked at rather than guessed about.
 *
 * Added 3 October 2026. `ia_scholar` had answered `parse_failed` — decided by
 * the parser, on a 200, with no wall classified — on twenty-odd requests since
 * 13 September and its weekly probe since the 19th, and nobody could say what
 * the site had served: by the time anyone asked, the site was walling the
 * profile and the page was gone. A run can ask for `raw: true`, but only when
 * someone is already looking.
 *
 * **The rails, each one deliberate:**
 *
 * - Once per engine per day: the first unreadable page of the day is the
 *   evidence; the next fifty are the same page and only fill the disk.
 * - Kept seven days, then deleted when the next one is written.
 * - Under the data directory, mode 0700, files 0600, **never under the
 *   repository**: a page fetched through the owner's connection carries the
 *   owner (Google's footer prints their postal code), and a fixture is made
 *   from it only by the §7 scrub.
 * - The event names the path and nothing else; the page is never attached to an
 *   event, a log line or an envelope.
 * - Write-only. Nothing in the daemon reads these files back.
 * - Off unless the registry was given a directory, which only the daemon does,
 *   so a test that drives a broken page writes nothing to the owner's disk.
 */
import { chmodSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DRIFT_RETENTION_DAYS = 7;

/** `<engine>-<YYYY-MM-DD>.html`, the engine id reduced to what a file name may safely hold. */
const NAME = /^([a-z0-9_-]+)-(\d{4}-\d{2}-\d{2})\.html$/;

function fileFor(dir: string, engineId: string, day: string): string {
  const safe = engineId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 80) || "engine";
  return join(dir, `${safe}-${day}.html`);
}

/**
 * Save `html` as today's unreadable page for `engineId`, unless one is already
 * saved for today. Returns the path written, or null when today's was already
 * there. Prunes pages older than the retention on every write.
 */
export function saveDriftPage(dir: string, engineId: string, html: string, now = new Date()): string | null {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir's mode is filtered by the umask, and a directory made earlier keeps its own.
  chmodSync(dir, 0o700);
  pruneDrift(dir, now);
  const path = fileFor(dir, engineId, now.toISOString().slice(0, 10));
  try {
    // "wx": fails if the file exists, which is the once-a-day rule without a race.
    writeFileSync(path, html, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw error;
  }
  return path;
}

/** Delete this directory's drift pages dated more than the retention before `now`. Other files are left alone. */
export function pruneDrift(dir: string, now = new Date()): number {
  const cutoff = new Date(now.getTime() - DRIFT_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const match = NAME.exec(name);
    if (!match || match[2]! >= cutoff) continue;
    unlinkSync(join(dir, name));
    removed += 1;
  }
  return removed;
}
