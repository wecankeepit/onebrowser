/**
 * Chrome's code-sign clones, cleared at daemon start (the Cowork disk hand-off, 30 October 2026).
 *
 * Chrome on macOS clones its own bundle into `<DARWIN_USER_TEMP_DIR>/../X/com.google.Chrome.code_sign_clone/
 * code_sign_clone.<id>/` at each launch, so an update cannot break a running process's signature. While a clone
 * matches the installed Chrome it is nearly free (APFS shares the blocks); after an update it pins the old version's,
 * and 465 of them came to about 5 GB on 14 October.
 *
 * Measured on the mini on 30 October 2026: 48 clones, and every one of the 11 running Chromes (the owner's and 10
 * of the daemon's) mapped its executable from a single one, the owner's Chrome's; a daemon profile woken and slept
 * through the normal path made one clone and removed it at its clean close (48 → 49 → 48), while the ten from each
 * daemon restart outlived their Chromes' clean closes. So a clone nothing maps is a leftover, whatever made it.
 *
 * Removed only when no process holds a file in it (lsof) or names it (ps), and only when older than
 * CLONE_MIN_AGE_MS, so a Chrome launching at this moment — the owner's included — keeps the one it is making. When
 * lsof cannot be asked, nothing is removed.
 *
 * Swept again after crashes (the manager's card, 2 November 2026): a Chrome that dies is not closed cleanly, so its
 * clone outlives it, and the relaunch makes another. On 3 November one 17:24Z crash of all 11 daemon Chromes took the
 * count from 12 to 24, which only the next daemon start would have cleared.
 */
import { runWithin } from "../run-within.ts";
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const CLONE_PARENT = "com.google.Chrome.code_sign_clone";
const CLONE_NAME = /^code_sign_clone\.[A-Za-z0-9]+$/;
/** A clone younger than this may belong to a Chrome that is starting now: left alone. */
export const CLONE_MIN_AGE_MS = 10 * 60_000;

/** Where this user's clones are: the `X` folder beside `getconf DARWIN_USER_TEMP_DIR`'s `T`. Null off macOS. */
export async function cloneRoot(platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== "darwin") return null;
  try {
    const { stdout } = await run("getconf", ["DARWIN_USER_TEMP_DIR"]);
    const temp = stdout.trim().replace(/\/+$/, "");
    return temp ? join(dirname(temp), "X", CLONE_PARENT) : null;
  } catch {
    return null;
  }
}

/** The clone names some process holds a file in or names on its command line; null when lsof could not be asked. */
export async function heldClones(root: string): Promise<Set<string> | null> {
  const held = new Set<string>();
  const collect = (text: string) => {
    for (const match of text.matchAll(/code_sign_clone\.[A-Za-z0-9]+/g)) held.add(match[0]);
  };
  try {
    // lsof exits 1 when part of the tree held nothing; its output is still the answer. Only a failure to run is not.
    const { stdout } = await runWithin("lsof", ["-Fn", "+D", root], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }).catch((error: { code?: unknown; stdout?: string }) => {
      if (typeof error.code === "number" && typeof error.stdout === "string") return { stdout: error.stdout };
      throw error;
    });
    collect(stdout);
    const ps = await runWithin("ps", ["-axo", "command"], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    collect(ps.stdout);
  } catch {
    return null;
  }
  return held;
}

export interface CloneSweep {
  root: string | null;
  removed: string[];
  kept: string[];
  young: string[];
  /** Why nothing was looked at, when nothing was. */
  skipped?: string;
}

/** Remove every clone under the root that nothing holds and that is older than the minimum age. */
export async function removeLeftoverClones(
  options: { root?: string | null; held?: (root: string) => Promise<Set<string> | null>; now?: number; minAgeMs?: number; madeAt?: (path: string) => Promise<number | null> } = {},
): Promise<CloneSweep> {
  const root = options.root === undefined ? await cloneRoot() : options.root;
  const sweep: CloneSweep = { root, removed: [], kept: [], young: [] };
  if (!root) return { ...sweep, skipped: "no clone folder on this platform" };
  let names: string[];
  try {
    names = (await readdir(root)).filter((name) => CLONE_NAME.test(name));
  } catch {
    return { ...sweep, skipped: "no clone folder" };
  }
  if (names.length === 0) return sweep;
  const held = await (options.held ?? heldClones)(root);
  if (!held) return { ...sweep, skipped: "lsof could not be asked which clones are in use" };
  const now = options.now ?? Date.now();
  const minAge = options.minAgeMs ?? CLONE_MIN_AGE_MS;
  for (const name of names.sort()) {
    if (held.has(name)) {
      sweep.kept.push(name);
      continue;
    }
    const path = join(root, name);
    const made = await (options.madeAt ?? ((p: string) => stat(p).then((s) => s.birthtimeMs || s.mtimeMs).catch(() => null)))(path);
    if (made === null || now - made < minAge) {
      sweep.young.push(name);
      continue;
    }
    await rm(path, { recursive: true, force: true }).then(
      () => sweep.removed.push(name),
      () => sweep.kept.push(name),
    );
  }
  return sweep;
}

/** How long after the last crash the sweep waits: past CLONE_MIN_AGE_MS, so every crashed Chrome's clone is old enough. */
export const CRASH_SWEEP_DELAY_MS = CLONE_MIN_AGE_MS + 60_000;

/**
 * One sweep after a run of crashes: each crash puts it off to CRASH_SWEEP_DELAY_MS after itself, so eleven Chromes
 * going at once are swept once, and the relaunches' own clones, which their Chromes hold, are kept. A crash loop is
 * capped by the supervisor's limit, so the wait is too.
 */
export function sweepAfterCrashes(sweep: () => Promise<unknown>, delayMs = CRASH_SWEEP_DELAY_MS): { crashed(): void; stop(): void } {
  let timer: NodeJS.Timeout | null = null;
  return {
    crashed() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void sweep().catch(() => {});
      }, delayMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
