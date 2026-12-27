/**
 * Stale-Chrome cleanup, plan section 8: a previous daemon may have died leaving
 * its Chrome processes behind, and those hold the CDP ports and the profile
 * directories.
 *
 * The match is on the onebrowser profile root appearing in `--user-data-dir`,
 * which is precise enough that the owner's own Chrome, which uses
 * ~/Library/Application Support/Google/Chrome, can never be selected.
 *
 * One thing under that root is not the daemon's to kill: the `e2e` subtree,
 * where the test suite launches its own browsers. A daemon restarting while the
 * suite is running would otherwise take the suite's Chrome with it — which it
 * did on 6 September 2026, failing 46 tests with "profile e2epgcmls is crashed"
 * during an unrelated commit. Test profile ids all begin with `e2e` for exactly
 * this kind of reason.
 */
import { notBesideStuck, runWithin } from "../run-within.ts";
import { PROFILE_ROOT } from "../paths.ts";
import { sleep } from "./cdp.ts";

/**
 * The looks behind a card's figures come again and again, for every profile: each is waited for no longer than its limit, and while one that was let go hasn't
 * ended no other is started beside it. The figure is unknown meanwhile.
 */
type Look = ReturnType<typeof notBesideStuck>;
const processes: Look = notBesideStuck();
const footprints: Look = notBesideStuck();
const FOOTPRINT_LIMIT_MS = 5_000;

/**
 * Card L1: macOS's `ps` is at `/bin/ps`, and that is the path it has always been run by. Elsewhere it is found on PATH (procps, which takes
 * the same `ax`, `-Ao`, `-o pid=,command=` and `-o rss= -p` forms).
 */
export const psBinary = (platform: NodeJS.Platform = process.platform): string => (platform === "darwin" ? "/bin/ps" : "ps");

export interface StaleProcess {
  pid: number;
  command: string;
}

/**
 * Is this Chrome one the test suite launched? `<root>/e2e...`, and the flag has
 * to end there — at a space or the end of the line — so that a profile named
 * `e2etrap` cannot be shielded by a profile named `e2e`, and so that a real
 * profile whose name merely starts with those letters is not mistaken for one.
 */
export function isTestProfile(command: string, profileRoot: string = PROFILE_ROOT): boolean {
  const match = new RegExp(
    `--user-data-dir=${escapeForRegExp(profileRoot)}/(\\S+?)(?=\\s|$)`,
  ).exec(command);
  return match ? match[1]!.startsWith("e2e") : false;
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** How long the list of processes is waited for; a `ps` that never answers must not hold a start. */
export const PS_LIMIT_MS = 10_000;

export async function findStaleChrome(profileRoot: string = PROFILE_ROOT, ps: string = psBinary(), limitMs = PS_LIMIT_MS): Promise<StaleProcess[]> {
  const needle = `--user-data-dir=${profileRoot}`;
  const { stdout } = await runWithin(ps, ["-Ao", "pid=,command="], { timeout: limitMs, maxBuffer: 8 * 1024 * 1024 });
  const found: StaleProcess[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2]!;
    if (pid === process.pid) continue;
    if (!command.includes(needle)) continue;
    if (isTestProfile(command, profileRoot)) continue;
    found.push({ pid, command });
  }
  return found;
}

/** SIGTERM, wait, then SIGKILL anything still alive. Returns the pids acted on. */
export async function killStaleChrome(
  profileRoot: string = PROFILE_ROOT,
  graceMs = 3000,
  ps: string = psBinary(),
  limitMs = PS_LIMIT_MS,
): Promise<number[]> {
  const stale = await findStaleChrome(profileRoot, ps, limitMs);
  if (stale.length === 0) return [];

  for (const { pid } of stale) trySignal(pid, "SIGTERM");
  await sleep(graceMs);
  for (const { pid } of stale) if (isAlive(pid)) trySignal(pid, "SIGKILL");

  return stale.map((s) => s.pid);
}

/**
 * The sweep a start makes. Where the process list can't be read, the start goes on without it: a leftover Chrome then costs its own profile, not the
 * daemon (the supervisor's `leftoversUnread`). `unread` is given the reason as a sentence and never the error itself, which can carry the whole process list.
 */
export async function sweepStaleAtStart(unread: (why: string) => void, profileRoot: string = PROFILE_ROOT, ps: string = psBinary(), limitMs = PS_LIMIT_MS): Promise<number[]> {
  try {
    return await killStaleChrome(profileRoot, 3000, ps, limitMs);
  } catch (error) {
    unread((error as Error).message);
    return [];
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function trySignal(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    /* already gone */
  }
}

/** Resident memory in MB for a pid, or null if it is gone. */
export async function memoryMb(pid: number): Promise<number | null> {
  try {
    const { stdout } = await processes(psBinary(), ["-o", "rss=", "-p", String(pid)], { timeout: PS_LIMIT_MS });
    const kb = Number(stdout.trim());
    if (!Number.isFinite(kb)) return null;
    return Math.round(kb / 1024);
  } catch {
    return null;
  }
}

/**
 * Resident memory in MB across every process belonging to one profile.
 *
 * Chrome splits itself into a browser process and one process per renderer and
 * utility, and they all carry the profile's `--user-data-dir` on the command
 * line. Sampling only the process the daemon spawned would report a fraction of
 * what the profile actually costs, and the 16 GB on this machine is what bounds
 * how many profiles can run at once.
 *
 * Summed RSS is not a budget, and M21 measured how badly. See
 * `profileFootprintMb`, which is what the card shows now; this stays for
 * liveness, where "is it resident at all" is the whole question and the figure
 * does not have to be right.
 */
export async function profileMemoryMb(userDataDir: string, look: Look = processes): Promise<number | null> {
  // The flag has to end where the directory ends. Matching it as a bare
  // substring would fold every profile whose id merely starts with this one —
  // "anon" would swallow "anontest" — into this profile's figure.
  const needle = `--user-data-dir=${userDataDir}`;
  const matches = (command: string) => {
    const at = command.indexOf(needle);
    if (at === -1) return false;
    const next = command[at + needle.length];
    return next === undefined || next === " ";
  };
  try {
    const { stdout } = await look(psBinary(), ["-Ao", "rss=,command="], {
      timeout: PS_LIMIT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    let kb = 0;
    let matched = false;
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      if (!matches(match[2]!)) continue;
      kb += Number(match[1]);
      matched = true;
    }
    return matched ? Math.round(kb / 1024) : null;
  } catch {
    return null;
  }
}


/**
 * Every pid belonging to one profile, by its `--user-data-dir`.
 *
 * Split out of `profileMemoryMb` when footprint needed the same list: two
 * places deciding separately which processes are a profile's is two places to
 * disagree about it.
 */
export async function profilePids(userDataDir: string, look: Look = processes): Promise<number[]> {
  const needle = `--user-data-dir=${userDataDir}`;
  const matches = (command: string) => {
    const at = command.indexOf(needle);
    if (at === -1) return false;
    const next = command[at + needle.length];
    return next === undefined || next === " ";
  };
  try {
    const { stdout } = await look(psBinary(), ["-Ao", "pid=,command="], {
      timeout: PS_LIMIT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    const pids: number[] = [];
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match || !matches(match[2]!)) continue;
      pids.push(Number(match[1]));
    }
    return pids;
  } catch {
    return [];
  }
}

/** `phys_footprint` in MB for one pid, or null if it is gone or unreadable. Throws where the tool gave no answer in time: that is no word about the process. */
export async function footprintMb(pid: number, look: Look = footprints): Promise<number | null> {
  try {
    const { stdout } = await look("/usr/bin/footprint", [String(pid)], { timeout: FOOTPRINT_LIMIT_MS });
    const match = /phys_footprint:\s*([\d.]+)\s*([KMG]B)/.exec(stdout);
    if (!match) return null;
    const value = Number(match[1]);
    if (!Number.isFinite(value)) return null;
    const unit = match[2];
    return Math.round(unit === "GB" ? value * 1024 : unit === "KB" ? value / 1024 : value);
  } catch (error) {
    // The tool ended by itself, or isn't there: it has a code. Cut off at its limit, or not asked beside one that is stuck: it has none.
    if ((error as { code?: unknown }).code == null) throw error;
    return null;
  }
}

/**
 * Physical memory footprint in MB across every process belonging to one
 * profile, M21 — the number the card shows.
 *
 * ## Why this and not summed RSS
 *
 * Measured on `wired`, same moment, same nine processes: summed RSS **1145 MB**,
 * summed footprint **402 MB**. RSS over-reports by about 2.8x, because each of
 * Chrome's nine processes counts the framework pages it shares with the other
 * eight as its own.
 *
 * And it is wrong in the other direction too: **RSS excludes pages the machine
 * has swapped out**, so it falls as memory gets tight. Three readings of one
 * unchanged profile on 15 September — 850 MB shortly after a restart, 275 MB at
 * peak pressure, 400 MB two hours later — were all correct readings of the same
 * field, and the owner, the manager and I each had a different one and each
 * thought the others were mistaken.
 *
 * A number that under-reports exactly when memory is short is the wrong number
 * for deciding how many profiles this machine can hold. `phys_footprint` counts
 * compressed and swapped pages the process owns, so it does not collapse under
 * the pressure it is meant to measure.
 *
 * ## The trap
 *
 * **`footprint pid1 pid2 … pid9` does not aggregate.** It printed 107 MB for
 * all nine of wired's processes — the same as for the browser process alone. An
 * implementation that passed the whole list would produce a number four times
 * too small and look entirely plausible beside the RSS figure it replaced.
 * There is a test for that, because a comment would not have stopped it.
 *
 * ## The cost
 *
 * One spawn per process, about 50 ms each, so roughly half a second per profile
 * against 40 ms for one `ps` covering all of them. That is why this is sampled
 * on its own slow interval and RSS keeps the fast one.
 */
export async function profileFootprintMb(
  userDataDir: string,
  /**
   * How one process is measured, and how many pids it is given.
   *
   * Injectable so the test drives **this** summing rather than a copy of it. A
   * test that reimplements the loop it is checking agrees with itself and would
   * not notice somebody passing the whole list to `footprint` — which is the
   * one mistake this function exists to avoid.
   */
  read: (pid: number) => Promise<number | null> = footprintMb,
  list: (dir: string) => Promise<number[]> = profilePids,
): Promise<number | null> {
  const pids = await list(userDataDir);
  if (pids.length === 0) return null;

  let total = 0;
  let measured = false;
  // One call per pid, summed here. Never one call with the list; see the trap.
  try {
    for (const pid of pids) {
      const mb = await read(pid);
      if (mb === null) continue;
      total += mb;
      measured = true;
    }
  } catch {
    // One of them couldn't be measured: a sum without it would be too small and look right.
    return null;
  }
  return measured ? total : null;
}
