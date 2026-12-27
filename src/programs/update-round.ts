/**
 * Card PU3 (24 December 2026; design in docs/programs-current.md section 5): one round of keeping one program current, for claude-code and antigravity. Pure orchestration over
 * injected steps (the vendor's updater, the version read, the copy, the check, the gate, the notice), so it is tested with none of them real; main wires the real ones.
 *
 * The order: the gates (quiet window, a start's ten minutes, one program an hour, room, a `binary` of the owner's in the config) -> **the seed** where there is no link yet: the version
 * that works today is copied into a folder of ours, checked and switched to, and that is the whole round (the vendor's updater has not run: whatever it does to the owner's program, the way back
 * exists from this round on) -> a version found on the owner's program that is not the one we run (the owner updated by hand, or the owner's system did) is taken as it is found, and not told as our updater's
 * work -> otherwise the vendor's updater on the owner's program (agy: at most weekly), and the version it left. A version that is new is copied into a folder of ours -> the check on OUR copy ->
 * only then, with no turn running, restart-safety safe and outside the quiet window (looked at again right before), `current` is switched -> keep two. A check that fails leaves our link
 * where it was and does not turn the owner's program back; the notice names the version the owner's is on; the surface goes on running what it ran (our link, or, before any link, the owner's own program at its
 * own path), so no failure here takes a surface out. A check a limit refused ("unchecked") is not a failure: tried again at the next round.
 */
import { existsSync } from "node:fs";
import { compareVersion } from "./lines.ts";
import { join } from "node:path";
import { BY_HAND, currentVersion, versionNumbers, failedAt, failedWhy, installVersion, markFailed, noticeHandSwitch, PROGRAM_ENTRY, pruneVersions, removeVersion, RETRY_FAILED_MS, switchCurrent, versionsOf } from "./current.ts";

/** The evening's page runs and hand-over: no round from 22:30Z to 23:45Z. */
export const QUIET_FROM_MINUTE = 22 * 60 + 30;
export const QUIET_TO_MINUTE = 23 * 60 + 45;
export const START_GRACE_MS = 10 * 60_000;
export const ROUND_GAP_MS = 60 * 60_000;
/** At least this much free on APFS1TB before a round, otherwise no round and one notice. */
export const ROOM_BYTES = 15 * 1024 ** 3;
/** agy has no readable newest version and no check mode: its updater runs at most once a week. */
export const UPDATER_WEEK_MS = 7 * 24 * 60 * 60_000;
export const ROUND_SURFACES = ["claude-code", "antigravity"] as const;
export type RoundSurface = (typeof ROUND_SURFACES)[number];

export type SkipWhy = "quiet_window" | "recent_start" | "hour" | "room" | "config_binary" | "busy" | "not_safe";

/** How the version that was taken came to be on the owner's program: seeded (the first folder), found there already, or put there by the updater we ran. */
export type Taken = "seed" | "found" | "updater";

export type RoundOutcome =
  | { did: "skipped"; why: SkipWhy; detail: string }
  | { did: "unchanged"; version: string }
  | { did: "adopted" | "updated"; version: string; from: string | null; by: Taken }
  | { did: "failed"; step: "updater" | "version" | "copy" | "check"; detail: string; operatorVersion: string | null; linkStays: string | null }
  | { did: "unchecked"; version: string; detail: string }
  /** The version failed its check (or was set aside by hand) and the vendor has nothing newer: not tried again yet. */
  | { did: "held"; version: string; failedAt: number; byHand: boolean };

export interface CheckResult {
  ok: boolean;
  /** A limit refused the question, or the program was signed out: not a failure of the program. */
  unchecked?: boolean;
  /** Which part of the check said no (starts, version, sign-in, models, question). */
  stage?: string;
  detail?: string;
}

export interface RoundDeps {
  now: () => number;
  /** When this daemon started (epoch ms). */
  startedAt: number;
  programsDir: string;
  configBinary: (surface: RoundSurface) => string | undefined;
  /** Free bytes on the disk the folders are on. */
  freeBytes: () => number;
  /** When the last round of any surface began, and the last time this surface's updater ran (epoch ms), or null. */
  lastRoundAt: () => number | null;
  lastUpdaterAt: (surface: RoundSurface) => number | null;
  /** The gate for the switch itself. */
  restartSafe: () => boolean;
  /** Turns of the surface running now, of every kind that starts its program: program turns, and for claude-code the browse and seat calls. */
  turnsRunning: (surface: RoundSurface) => number;
  /** Whether a gateway of the program lives (Hermes: a program that loads parts of its folder later). Absent: none does. */
  gatewayLives?: (surface: RoundSurface) => boolean;
  operator: {
    /** The owner's own program's file (the one the vendor's updater changes). */
    path: (surface: RoundSurface) => string;
    updater: (surface: RoundSurface) => Promise<{ ok: boolean; detail: string }>;
    version: (file: string) => Promise<string | null>;
  };
  /** Check the program at `file` the way the daemon checks any: starts, says `version`, sign-in look, model list, one short question. */
  check: (surface: RoundSurface, file: string, version: string) => Promise<CheckResult>;
  /** Copy a program's file to `to` (the default is `copyFileSync`; the copy is compared by size and sha256 with its source before the folder is made). */
  copy?: (from: string, to: string) => void;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  /** One notice through the existing notifier; `key` is the reason, so the caller tells each once. */
  notify: (key: string, text: string) => void;
}

export function inQuietWindow(at: number): boolean {
  const d = new Date(at);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  return minute >= QUIET_FROM_MINUTE && minute < QUIET_TO_MINUTE;
}

/** Whether the vendor's updater may run now: claude every round, agy at most once a week (no readable newest version to ask). */
export function updaterDue(surface: RoundSurface, lastAt: number | null, now: number): boolean {
  return surface !== "antigravity" || lastAt === null || now - lastAt >= UPDATER_WEEK_MS;
}

const WORDS: Record<Taken, string> = { seed: "the first checked folder, from the version that works today", found: "found on the owner's own program, not put there by our updater", updater: "put on the owner's own program by its updater" };

export async function runRound(surface: RoundSurface, deps: RoundDeps): Promise<RoundOutcome> {
  const skip = (why: SkipWhy, detail: string, notice = false): RoundOutcome => {
    if (notice) deps.notify(`${surface}:${why}`, `${surface}: no update round (${detail})`);
    return { did: "skipped", why, detail };
  };
  const now = deps.now();
  const entry = PROGRAM_ENTRY[surface]!;
  if (deps.configBinary(surface)) return skip("config_binary", "the live config names a `binary` for it, which wins; no round switches it", true);
  if (inQuietWindow(now)) return skip("quiet_window", "22:30 to 23:45Z is the evening's");
  if (now - deps.startedAt < START_GRACE_MS) return skip("recent_start", "the daemon started less than ten minutes ago");
  const last = deps.lastRoundAt();
  if (last !== null && now - last < ROUND_GAP_MS) return skip("hour", "another program's round began less than an hour ago");
  const free = deps.freeBytes();
  if (free < ROOM_BYTES) return skip("room", `${(free / 1024 ** 3).toFixed(1)} GB free, ${(ROOM_BYTES / 1024 ** 3).toFixed(0)} GB needed`, true);

  const opFile = deps.operator.path(surface);
  // A person who moved `current` back by hand has said no to what the round switched to: that version is held, and the round does not switch forward again over it.
  const aside = noticeHandSwitch(deps.programsDir, surface, now);
  if (aside) deps.record({ level: "warn", type: "program.update_held", msg: `${surface} ${aside}: set aside by hand (current was moved back); held until the vendor has a newer version` });
  const had = currentVersion(deps.programsDir, surface);
  const found = await deps.operator.version(opFile).catch(() => null);

  // The seed: no link yet. The version that works today is copied, checked and switched to before the vendor's updater has touched anything.
  if (had === null) {
    if (!found) return failed("version", "the version of the owner's own program could not be read, so there is nothing to seed from", null);
    return take(found, "seed");
  }
  // The owner (or the owner's system) updated between two rounds: the version found is taken as found, and the updater does not run in this round.
  if (found && found !== had) return take(found, "found");

  let updaterNote = "the updater did not run (agy's once-a-week rule)";
  if (updaterDue(surface, deps.lastUpdaterAt(surface), now)) {
    const stepped = await deps.operator.updater(surface);
    updaterNote = stepped.detail;
    if (!stepped.ok) return failed("updater", stepped.detail, await deps.operator.version(opFile).catch(() => null));
  }
  const after = await deps.operator.version(opFile).catch(() => null);
  if (!after) return failed("version", `${updaterNote}; the version of the owner's own program could not be read`, null);
  if (after === had) {
    tidy();
    return { did: "unchanged", version: after };
  }
  return take(after, "updater");

  /** Install a version into a folder of ours, check it, and switch to it where it is safe; the shared part of the seed, a find and the updater's. */
  async function take(version: string, how: Taken): Promise<RoundOutcome> {
    const folder = join(deps.programsDir, surface, version);
    const file = join(folder, entry);
    // A version that failed its check is not tried again at once: a newer one is, and the same one after a day (its memory is removed first, then it is installed afresh); one set aside by hand waits for a newer one only.
    const failedBefore = failedAt(deps.programsDir, surface, version);
    if (failedBefore !== null) {
      const byHand = (failedWhy(deps.programsDir, surface, version) ?? "").startsWith(BY_HAND);
      if (byHand || now - failedBefore < RETRY_FAILED_MS) return { did: "held", version, failedAt: failedBefore, byHand };
      removeVersion(deps.programsDir, surface, version);
    }
    // A version we already have a good folder of (a check a limit refused before) is used in place; any other is copied, compared with its source, marked last, and only then named.
    try {
      if (!versionsOf(deps.programsDir, surface).includes(version)) await installVersion(deps.programsDir, surface, version, opFile, entry, deps.copy);
    } catch (error) {
      return failed("copy", error instanceof Error ? error.message : String(error), version);
    }
    if (!existsSync(file)) return failed("copy", `the folder of ${version} has no ${entry}`, version);

    const result = await deps.check(surface, file, version);
    if (result.unchecked) {
      deps.record({ level: "warn", type: "program.update_unchecked", msg: `${surface} ${version}: not checked (${result.detail ?? "a limit refused the question"}); not switched to, tried again at the next round` });
      return { did: "unchecked", version, detail: result.detail ?? "" };
    }
    if (!result.ok) {
      // Marked failed: its file goes, it never counts as the way back, and it is not tried again for a day.
      try {
        markFailed(deps.programsDir, surface, version, `${result.stage ?? "check"}: ${result.detail ?? "failed"}`, now, entry);
      } catch {
        // the mark could not be written: the failure is still told
      }
      return failed("check", `${result.stage ?? "check"}: ${result.detail ?? "failed"}`, version);
    }

    // The conditions are looked at again here, after the copy and the check, which may have taken a long time: the quiet window may have begun since the round did.
    if (inQuietWindow(deps.now())) return skip("quiet_window", "the quiet window began while the version was copied and checked; it is switched to at a later round");
    if (!deps.restartSafe()) return skip("not_safe", "restart-safety is not safe, so nothing is switched; the checked folder stays for the next round");
    if (deps.turnsRunning(surface) > 0) return skip("busy", "a turn of the surface is running; the checked folder stays for the next round");
    const from = switchCurrent(deps.programsDir, surface, version);
    const removed = tidy();
    const tail = removed.length ? `; removed ${removed.join(", ")}` : "";
    const back = from !== null && compareVersion(versionNumbers(version), versionNumbers(from)) < 0;
    deps.record({
      level: "info",
      type: "program.updated",
      msg: from ? `${surface} ${from} -> ${version} (${back ? "went back to an older version: " : ""}${WORDS[how]}; checked, switched${tail})` : `${surface} ${version} (${WORDS[how]}; checked, switched to${tail})`,
    });
    return { did: from === null ? "adopted" : "updated", version, from, by: how };
  }

  /** Prune only while no turn of the surface runs and, where the program has a gateway, none lives: a program that loads parts of its folder later would lose them. */
  function tidy(): string[] {
    if (deps.turnsRunning(surface) > 0 || deps.gatewayLives?.(surface)) return [];
    return pruneVersions(deps.programsDir, surface, undefined, deps.now());
  }

  function failed(step: "updater" | "version" | "copy" | "check", detail: string, operatorVersion: string | null): RoundOutcome {
    const stays = currentVersion(deps.programsDir, surface);
    // Nothing is taken out by this: with a link the surface goes on running it, before a link it runs the owner's own program at its own path, as before the card.
    const running = stays ? `The daemon goes on running ${stays}.` : "The daemon goes on running the owner's own program at its own path, as before.";
    deps.record({ level: "error", type: "program.update_failed", msg: `${surface} ${step}: ${detail}; ${stays ? `our link stays on ${stays}` : "no checked folder yet"}; the owner's own program is on ${operatorVersion ?? "a version that could not be read"}` });
    deps.notify(`${surface}:failed:${operatorVersion ?? "?"}`, `${surface}: the update failed at ${step} (${detail}). ${running} Your own copy is on ${operatorVersion ?? "a version that could not be read"}; it was not turned back.`);
    return { did: "failed", step, detail, operatorVersion, linkStays: stays };
  }
}
