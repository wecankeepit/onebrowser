/**
 * Card TF1 (24 December 2026): one parent folder of the temporary folder per test run. The suites' `mkdtemp` folders go inside it (vitest's global setup points `TMPDIR` at it before any worker
 * starts), and it is removed whole at the end of the run, a failed or interrupted one included; what a killed run (`kill -9`, a power cut) left is removed at the next start once it is a day
 * old. Why: by 24 December the mini's temporary folder held 410,636 folders our tests had made and nothing had removed (3.3 GB of them `prog-folder-`), with 11 GB free on the system disk.
 *
 * The name is short on purpose: a Unix socket path is limited to 104 characters on the Mac and 108 on Linux, the Mac's temporary folder alone takes about 49, and test/hyprland-p7.test.ts
 * puts two sockets six levels down. `obt-` and six characters is ten, with its slash eleven.
 */
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RUN_PREFIX = "obt-";
/** A leftover of a killed run is removed once it is this old. */
export const LEFTOVER_MS = 24 * 3600_000;
/** The exact shape of a run's parent folder: the prefix and what `mkdtemp` adds. */
export const RUN_SHAPE = /^obt-[A-Za-z0-9]{6}$/;

export const removeWhole = (path: string): void => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

/** Removes the run parents under `base` that are a day old, are folders (not links), and are ours. Returns what it removed. */
export function sweepLeftovers(base: string, now: number = Date.now(), uid: number | undefined = process.getuid?.()): string[] {
  const removed: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(base);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!RUN_SHAPE.test(name)) continue;
    const path = join(base, name);
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      if (now - st.mtimeMs < LEFTOVER_MS) continue;
      removeWhole(path);
      removed.push(name);
    } catch {
      // Gone already, or not ours to read: left alone.
    }
  }
  return removed;
}

/** Makes this run's parent under `base` (the system's own temporary folder, links resolved). */
export function newParent(base: string = realpathSync(tmpdir())): string {
  return mkdtempSync(join(base, RUN_PREFIX));
}
