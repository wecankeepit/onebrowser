/**
 * Card PU3 (24 December 2026; design in docs/programs-current.md section 3): one folder of our own per version of a program, and a link `current` that says which one runs.
 *
 *   <data>/programs/<surface>/<version>/<entry>      the program as checked (written by the round, never by hand except the first copy)
 *   <data>/programs/<surface>/<version>/.onebrowser  the mark that the folder is ours to remove
 *   <data>/programs/<surface>/current                a symlink to one version's folder, switched by renaming a new link over it (atomic, like run/current)
 *
 * A turn starts a fresh process from whatever `current` names at that moment; a switch between two turns touches no turn that runs. A `binary` in the live config still wins
 * (ProgramService.binary). Nothing here reads a program's sign-in, settings or data; nothing outside `<data>/programs/<surface>/` is touched.
 */
import { chmodSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { compareVersion } from "./lines.ts";

/** The file that runs, inside a version's folder, for each surface that has folders of ours. Hermes' layout is the installer's (card PU4) and is set there. */
export const PROGRAM_ENTRY: Readonly<Record<string, string>> = {
  "claude-code": "claude",
  antigravity: "agy",
  opencode: "opencode-cli",
  // Card PU4: the installer's own layout inside a folder of ours (`<folder>/.hermes/bin/hermes`).
  hermes: ".hermes/bin/hermes",
};

/** What a version folder may be called: the program's own version word, nothing that can climb out of the folder. */
export const VERSION_NAME = /^[0-9][0-9A-Za-z._-]{0,40}$/;
export const OURS_MARK = ".onebrowser";
/** The mark of a version whose check failed: when and why (a few words). Such a version never counts as the way back, has no program file left, and is not tried again for a day. */
export const FAILED_MARK = ".failed";
/** A failed version is tried again, with the vendor's same version, only after this long; a newer version is tried at once. */
export const RETRY_FAILED_MS = 24 * 60 * 60_000;
/** Leftovers of a copy that was cut off, and of a link made beside `current`, go after this long. */
export const LEFTOVER_MS = 24 * 60 * 60_000;
const TMP_FOLDER = /^\.[0-9][0-9A-Za-z._-]{0,40}\.tmp\.\d+$/;
const TMP_LINK = /^\.current\.\d+\.tmp$/;
/** The versions kept of each program: the one running and the one before (the manager's ruling, 24 December). */
export const VERSIONS_KEPT = 2;

const surfaceDir = (root: string, surface: string): string => join(root, surface);
const linkPath = (root: string, surface: string): string => join(surfaceDir(root, surface), "current");

/** The numbers of a version word, for ordering (`2.1.314` -> [2, 1, 314]); a word with none sorts first. */
export function versionNumbers(name: string): number[] {
  return (name.match(/\d+/g) ?? []).map(Number);
}

/** The version folder `current` names, or null (no link, a link to something that is not one of ours, or a dangling one). */
export function currentVersion(root: string, surface: string): string | null {
  try {
    // The link is made relative and plain (`current -> 2.1.314`); anything else was not made by us.
    const name = readlinkSync(linkPath(root, surface));
    if (!VERSION_NAME.test(name)) return null;
    return existsSync(join(surfaceDir(root, surface), name)) ? name : null;
  } catch {
    return null;
  }
}

/**
 * The path of the program through the link (`<root>/<surface>/current/<entry>`), or null where there is no link, or the entry is not a file. The path goes through the link, not
 * the version folder, so the next turn after a switch starts the new one with no other change.
 */
export function linkedBinary(root: string, surface: string, entry: string | undefined = PROGRAM_ENTRY[surface]): string | null {
  if (!entry || currentVersion(root, surface) === null) return null;
  const path = join(linkPath(root, surface), entry);
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

/** The version folders of a surface that are ours (named like one, marked), oldest first. */
export function versionsOf(root: string, surface: string): string[] {
  let names: string[];
  try {
    names = readdirSync(surfaceDir(root, surface));
  } catch {
    return [];
  }
  return names
    .filter((n) => VERSION_NAME.test(n) && existsSync(join(surfaceDir(root, surface), n, OURS_MARK)))
    .sort((a, b) => compareVersion(versionNumbers(a), versionNumbers(b)) || (a < b ? -1 : a > b ? 1 : 0));
}

/** When a version's check failed (epoch ms), or null where it did not. */
export function failedAt(root: string, surface: string, version: string): number | null {
  try {
    const at = Number(readFileSync(join(surfaceDir(root, surface), version, FAILED_MARK), "utf8").split(" ")[0]);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** The versions that may be run or gone back to: ours, not failed, with their program in them. */
export function goodVersions(root: string, surface: string, entry: string | undefined = PROGRAM_ENTRY[surface]): string[] {
  return versionsOf(root, surface).filter((v) => failedAt(root, surface, v) === null && entry !== undefined && existsSync(join(surfaceDir(root, surface), v, entry)));
}

/** The words of a mark made because a person moved `current` back by hand: such a version is held until the vendor has a newer one, never retried by the day. */
export const BY_HAND = "by hand: ";

/** Why a version failed (the words after the time), or null where it did not. */
export function failedWhy(root: string, surface: string, version: string): string | null {
  try {
    return readFileSync(join(surfaceDir(root, surface), version, FAILED_MARK), "utf8").trim().split(" ").slice(1).join(" ");
  } catch {
    return null;
  }
}

/**
 * Mark a version as failed: its program file is removed (the space, and it can never be switched to), the mark says when and why. The folder stays as the memory that this version was tried,
 * so the next round does not try it again at once. `current` is never marked or emptied: refused where it names this version.
 */
export function markFailed(root: string, surface: string, version: string, why: string, at: number, entry: string | undefined = PROGRAM_ENTRY[surface]): void {
  if (!VERSION_NAME.test(version) || !versionsOf(root, surface).includes(version)) throw new Error(`${surface} ${version} is not a folder of ours`);
  if (currentVersion(root, surface) === version) throw new Error(`${surface} ${version} is the one running; it is not marked failed`);
  const folder = join(surfaceDir(root, surface), version);
  if (entry) rmSync(join(folder, entry), { force: true });
  writeFileSync(join(folder, FAILED_MARK), `${at} ${why.replace(/\s+/g, " ").slice(0, 200)}\n`, { mode: 0o600 });
}

const ROUND_LINK = ".round-link";

/** The version the round itself last switched to (the file `.round-link`), or null. */
export function lastSwitched(root: string, surface: string): string | null {
  try {
    const v = readFileSync(join(surfaceDir(root, surface), ROUND_LINK), "utf8").trim();
    return VERSION_NAME.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function noticeHandSwitch(root: string, surface: string, now: number): string | null {
  const running = currentVersion(root, surface);
  const ours = lastSwitched(root, surface);
  if (running === null || ours === null || running === ours) return null;
  let marked: string | null = null;
  if (compareVersion(versionNumbers(running), versionNumbers(ours)) < 0 && versionsOf(root, surface).includes(ours) && failedAt(root, surface, ours) === null) {
    markFailed(root, surface, ours, `${BY_HAND}current was moved back to ${running}`, now);
    marked = ours;
  }
  writeFileSync(join(surfaceDir(root, surface), ROUND_LINK), `${running}\n`, { mode: 0o600 });
  return marked;
}

const sha256 = (file: string): Promise<string> =>
  new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", fail).on("end", () => done(hash.digest("hex")));
  });

/**
 * Put a program in a folder of ours, so that a folder with our mark is always a whole one: the file is copied into `.<version>.tmp.<pid>`, its size and sha256 compared with the
 * source's, the mark written last, and only then is the folder renamed to its name. A copy cut off (power, a full disk) leaves a `.tmp.` folder that goes after a day
 * (`pruneVersions`), never a marked half. Throws where the version's folder exists already, or the copy does not match; the temporary folder is removed on any throw.
 */
export async function installVersion(root: string, surface: string, version: string, source: string, entry: string | undefined = PROGRAM_ENTRY[surface], copy: (from: string, to: string) => void = copyFileSync): Promise<string> {
  if (!VERSION_NAME.test(version)) throw new Error(`"${version}" is not a version name`);
  if (!entry) throw new Error(`${surface} has no entry file`);
  const dir = surfaceDir(root, surface);
  const folder = join(dir, version);
  if (existsSync(folder)) throw new Error(`${surface} ${version} exists already`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${version}.tmp.${process.pid}`);
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp, { mode: 0o700 });
  try {
    const to = join(temp, entry);
    copy(source, to);
    chmodSync(to, 0o755);
    if (statSync(to).size !== statSync(source).size) throw new Error(`the copy of ${version} is not the size of its source`);
    if ((await sha256(to)) !== (await sha256(source))) throw new Error(`the copy of ${version} does not match its source`);
    writeFileSync(join(temp, OURS_MARK), `${surface} ${version}\n`, { mode: 0o600 });
    renameSync(temp, folder);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  return folder;
}

/**
 * Point `current` at a version: a new link made beside it and renamed over it, so there is never a moment with no link. Returns the version it was on (null: none), so the caller can
 * put it back. Refuses a version whose folder is not ours or has no entry file (a link to nothing is never made).
 */
export function switchCurrent(root: string, surface: string, version: string, entry: string | undefined = PROGRAM_ENTRY[surface]): string | null {
  if (!VERSION_NAME.test(version)) throw new Error(`"${version}" is not a version name`);
  const folder = join(surfaceDir(root, surface), version);
  if (!existsSync(join(folder, OURS_MARK))) throw new Error(`${surface} ${version} is not a folder of ours`);
  if (existsSync(join(folder, FAILED_MARK))) throw new Error(`${surface} ${version} failed its check`);
  if (!entry || !statSync(join(folder, entry), { throwIfNoEntry: false })?.isFile()) throw new Error(`${surface} ${version} has no ${entry ?? "entry"} to run`);
  const was = currentVersion(root, surface);
  const next = join(surfaceDir(root, surface), `.current.${process.pid}.tmp`);
  try {
    unlinkSync(next);
  } catch {
    // none left over
  }
  symlinkSync(version, next);
  renameSync(next, linkPath(root, surface));
  writeFileSync(join(surfaceDir(root, surface), ROUND_LINK), `${version}\n`, { mode: 0o600 });
  return was;
}

/** Remove one version's folder by its exact name: only where it is ours, not the one `current` names, and not a link. True where it was removed. */
export function removeVersion(root: string, surface: string, version: string): boolean {
  if (!VERSION_NAME.test(version) || !versionsOf(root, surface).includes(version) || currentVersion(root, surface) === version) return false;
  const path = join(surfaceDir(root, surface), version);
  if (lstatSync(path).isSymbolicLink()) return false;
  rmSync(path, { recursive: true, force: true });
  return true;
}

/**
 * Keep two versions of a surface: the one `current` names and the newest other that is **good** (a failed one is never the way back). Every other version folder is removed, by its
 * exact name, only where marked ours and not a link; a failed folder goes once it is older than the newest good one and a week old, and before any good one is counted. Leftovers
 * (`.<version>.tmp.<pid>`, `.current.<pid>.tmp`) over a day old go too. Nothing but `<root>/<surface>/<name>` is ever removed. The caller prunes only while no turn of the surface
 * runs, and for Hermes not while its gateway lives. Returns the names removed.
 */
export function pruneVersions(root: string, surface: string, keep: number = VERSIONS_KEPT, now: number = Date.now()): string[] {
  const dir = surfaceDir(root, surface);
  const running = currentVersion(root, surface);
  const good = goodVersions(root, surface);
  const kept = new Set<string>();
  if (running) kept.add(running);
  for (const name of [...good].reverse()) if (kept.size < keep) kept.add(name);
  const removed: string[] = [];
  const remove = (name: string) => {
    const path = join(dir, name);
    if (lstatSync(path).isSymbolicLink()) return;
    rmSync(path, { recursive: true, force: true });
    removed.push(name);
  };
  for (const name of versionsOf(root, surface)) {
    if (kept.has(name)) continue;
    const failed = failedAt(root, surface, name);
    // A failed folder is the memory of a try, so it stays a week; a good one outside the kept two goes now.
    if (failed !== null && now - failed < 7 * 24 * 60 * 60_000) continue;
    remove(name);
  }
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    // none
  }
  for (const name of names) {
    if (!TMP_FOLDER.test(name) && !TMP_LINK.test(name)) continue;
    try {
      if (now - statSync(join(dir, name)).mtimeMs >= LEFTOVER_MS) remove(name);
    } catch {
      // gone
    }
  }
  return removed;
}

/** The version a `program.version` event's words end on: `claude-code 2.1.314 -> 2.1.355` and `claude-code 2.1.314 (first read)` give the last version word; anything else, null. */
export function versionOfEvent(msg: string): string | null {
  const m = /^[a-z-]+ (?:\S+ -> )?(\d[0-9A-Za-z._-]*)(?: \(first read\))?$/.exec(msg.trim());
  return m?.[1] ?? null;
}

/**
 * Card PU4: a version-shaped folder with no mark of ours that is a day old is a leftover of a round that stopped (Hermes' folders are built in place under their final name and marked
 * last, so they cannot be moved). Removed by exact name, only a real folder inside `<root>/<surface>/`, never the one `current` names. Returns the names removed.
 */
export function sweepUnmarked(root: string, surface: string, now: number = Date.now()): string[] {
  const dir = surfaceDir(root, surface);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const running = currentVersion(root, surface);
  const removed: string[] = [];
  for (const name of names) {
    if (!VERSION_NAME.test(name) || name === running) continue;
    const path = join(dir, name);
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink() || existsSync(join(path, OURS_MARK)) || now - st.mtimeMs < LEFTOVER_MS) continue;
      rmSync(path, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // gone, or not readable: left alone
    }
  }
  return removed;
}
