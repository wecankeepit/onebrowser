/**
 * Card PU5, small form (ruled 24 December 2026): OpenCode keeps no round of ours. It migrates its own database forward-only by itself at any start (public issues 61106 and 60394), the app and
 * the daemon share that database, and the daemon runs the `opencode-cli` inside `/Applications/OpenCode.app`, which the owner's app updates. So nothing is copied, downloaded or switched here.
 * What is left is a look: when the version of that file changes, once and soon, the ordinary check runs on it (it starts, says the version, one short question is answered, the model list is read
 * again), and one event says old and new. A notice goes out only if the check fails.
 *
 * The version it compares with is the one last **checked** (the newest `program.checked` event), not the one last said: the catalog's first build says `opencode A -> B` at its own read, before
 * the first look, and a change made during a stop would then look like no change. With no `program.checked` yet, the first look takes the version it finds as the baseline and says so, once.
 */
import { statSync } from "node:fs";
import { inQuietWindow, START_GRACE_MS } from "./update-round.ts";

export const WATCH_TICK_MS = 5 * 60_000;
/** A settled file that says no version this many looks in a row is said not to start (one look every `WATCH_TICK_MS`). */
export const NO_VERSION_LOOKS = 3;
/** Said by `update-runtime` where `programs.update_rounds` names opencode. */
export const OPENCODE_NO_ROUND =
  "programs.update_rounds names opencode, and it has no round by decision: OpenCode migrates its own shared database forward-only at any start (issues 61106, 60394), so the daemon keeps no copy of it; it runs the app's own opencode-cli and checks it once when that file's version changes";

export interface WatchDeps {
  /** The file the daemon runs for opencode (the opencode program: the app's own `opencode-cli`, or the system package's start script, unless a config names another). */
  file: () => string;
  /** The file's own record, as one word (size and mtime of what it resolves to); null where it cannot be read. A change of it is a file replaced. */
  stamp: (file: string) => string | null;
  version: (file: string) => Promise<string | null>;
  /** The version the newest `program.checked` event of opencode names (a check, a failed check, or a first look's baseline), null if none. */
  lastVersionChecked: () => string | null;
  turnsRunning: () => number;
  check: (file: string, version: string) => Promise<{ ok: boolean; unchecked?: boolean; stage?: string; detail?: string }>;
  /** The version is read again at the next catalog build, and so is the model list. */
  forget: () => void;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  notify: (key: string, text: string) => void;
  now: () => number;
  /** When the daemon started (ms): nothing is started in the first ten minutes after it, as for the rounds. */
  startedAt: number;
}

export const fileStamp = (file: string): string | null => {
  try {
    const st = statSync(file);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
};

/** After a check a limit or a missing sign-in refused ("unchecked"): the next try after an hour, then after six, then once a day, until it is checked or the file changes. */
export const UNCHECKED_RETRY_MS = [3600_000, 6 * 3600_000, 24 * 3600_000] as const;

/** The version a `program.checked` event of opencode names: `opencode 2.4.3 -> 2.4.4: …` and `opencode 2.4.3: …` give the last version word before the colon. */
export const versionOfChecked = (msg: string): string | null => {
  const m = /^opencode (?:(\S+) -> )?(\d[0-9A-Za-z._+-]*|\?):/.exec(msg.trim());
  if (!m) return null;
  // `A -> ?:` (an older build's words for a file that did not start): the last version known is A.
  if (m[2] === "?") return m[1] !== undefined && /^\d/.test(m[1]) ? m[1] : null;
  return m[2] ?? null;
};

export type WatchOutcome =
  | { did: "nothing"; why: "no-file" | "same" | "unreadable" | "waiting" | "busy" | "quiet-window" | "later" | "recent-start" }
  | { did: "no-start"; stamp: string; looks: number }
  | { did: "first"; version: string }
  | { did: "checked"; from: string | null; version: string }
  | { did: "failed"; from: string | null; version: string; stage: string; detail: string }
  | { did: "unchecked"; version: string; detail: string; tries: number };

/**
 * One look. State is in the closure: the stamp last acted on, a stamp seen once and waiting to settle (a file being written is looked at again at the next tick before it is run), the version
 * last checked, and how often a check was refused for this file. The first look after a start reads the baseline from the events table, and a version that differs is checked like any later
 * one: not while a turn of the surface runs, not in the quiet window.
 */
export function makeOpenCodeWatch(deps: WatchDeps): () => Promise<WatchOutcome> {
  let acted: string | null = null;
  let pending: string | null = null;
  let baseline: string | null = null;
  let started = false;
  let baselineRead = false;
  let unchecked: { stamp: string; tries: number; nextAt: number } | null = null;
  /** A settled file that says no version at look after look: the looks in a row for that stamp, and the stamp once it was said to fail to start (never asked again until the file changes). */
  let silent: { stamp: string; looks: number } | null = null;
  let gave: string | null = null;
  return async () => {
    const file = deps.file();
    const stamp = deps.stamp(file);
    if (!stamp) return { did: "nothing", why: "no-file" };
    if (started && stamp === acted) return { did: "nothing", why: "same" };
    if (gave === stamp) return { did: "nothing", why: "same" };
    // A stamp new to us is looked at once more at the next tick: the app replaces the file while it is written. (The first look after a start finds the file as it is.)
    if (started && pending !== stamp) {
      pending = stamp;
      return { did: "nothing", why: "waiting" };
    }
    // The version last checked is read before the first `--version`, whether or not that look finds a version: a file that does not start is said with it, and a restart does not lose it.
    if (!baselineRead) {
      baselineRead = true;
      baseline = deps.lastVersionChecked();
    }
    // The gates come before the program is started with `--version`: not while a turn of the surface runs, not in the quiet window, not in the first ten minutes after a daemon start, and not
    // while a refused check waits for its next time.
    if (deps.turnsRunning() > 0) return { did: "nothing", why: "busy" };
    if (inQuietWindow(deps.now())) return { did: "nothing", why: "quiet-window" };
    if (deps.now() - deps.startedAt < START_GRACE_MS) return { did: "nothing", why: "recent-start" };
    if (unchecked && unchecked.stamp === stamp && deps.now() < unchecked.nextAt) return { did: "nothing", why: "later" };
    const version = await deps.version(file).catch(() => null);
    if (!version) {
      // A file that does not start is said once, after three looks in a row that found no version: a failed check at stage "starts", one event and one notice, and not asked again until the file changes.
      const looks = silent && silent.stamp === stamp ? silent.looks + 1 : 1;
      silent = { stamp, looks };
      if (looks < NO_VERSION_LOOKS) return { did: "nothing", why: "unreadable" };
      gave = stamp;
      silent = null;
      const detail = "the file did not say a version at three looks in a row";
      // "Changed" is said only where it is known: with a version last checked the words keep it first, so that it stays the baseline (`versionOfChecked`); without one nothing is claimed.
      const lead = baseline !== null ? `opencode ${baseline}: the file does not start` : "opencode: the file does not start (no version has been checked before)";
      deps.record({ level: "warn", type: "program.checked", msg: `${lead}; the check failed at starts (${detail}); the daemon goes on running it, nothing was switched` });
      deps.notify(`opencode:starts:${stamp}`, `${lead}; ${detail}. The daemon runs that file as it is; nothing was changed.`);
      return { did: "no-start", stamp, looks };
    }
    silent = null;
    if (!started) {
      started = true;
      pending = stamp;
      if (baseline === null) {
        // Nothing was ever checked here: what is found is the baseline, said once, so that a later change, even one made during a stop, is seen.
        baseline = version;
        acted = stamp;
        deps.record({ level: "info", type: "program.checked", msg: `opencode ${version}: first look at the opencode program's file; taken as the baseline, not checked` });
        return { did: "first", version };
      }
    }
    if (version === baseline) {
      acted = stamp; // the file was touched, or is the one last checked: nothing to check
      unchecked = null;
      return { did: "nothing", why: "same" };
    }
    return runCheck(baseline, version, stamp);
  };

  async function runCheck(from: string | null, version: string, stamp: string): Promise<WatchOutcome> {
    const file = deps.file();
    const result = await deps.check(file, version);
    if (result.unchecked) {
      // A limit or a missing sign-in says nothing about the program. The same file is asked again after an hour, then six, then once a day; the first refusal is said once.
      const tries = unchecked && unchecked.stamp === stamp ? unchecked.tries + 1 : 1;
      unchecked = { stamp, tries, nextAt: deps.now() + UNCHECKED_RETRY_MS[Math.min(tries - 1, UNCHECKED_RETRY_MS.length - 1)]! };
      const detail = result.detail ?? "a limit refused the question";
      if (tries === 1) deps.record({ level: "warn", type: "program.update_unchecked", msg: `opencode ${version}: not checked (${detail}); tried again after an hour, then after six, then once a day, until it is checked or the file changes` });
      return { did: "unchecked", version, detail, tries };
    }
    unchecked = null;
    acted = stamp;
    baseline = version;
    deps.forget();
    const move = from ? `${from} -> ${version}` : version;
    if (!result.ok) {
      const stage = result.stage ?? "check";
      const detail = result.detail ?? "failed";
      deps.record({ level: "warn", type: "program.checked", msg: `opencode ${move}: the file changed and the check failed at ${stage} (${detail}); the daemon goes on running it, nothing was switched` });
      deps.notify(`opencode:changed:${version}`, `opencode: the opencode program changed (${move}) and the daemon's check of it failed at ${stage} (${detail}). The daemon runs that file as it is; nothing was changed.`);
      return { did: "failed", from, version, stage, detail };
    }
    deps.record({ level: "info", type: "program.checked", msg: `opencode ${move}: the file changed; it starts, says the version, answers one question, and its model list was read again` });
    return { did: "checked", from, version };
  }
}
