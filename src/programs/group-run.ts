/**
 * Card PU4 (the Linux worker's reading of 6db74ac2, finding 1): a step that is cut off must end with everything it started. `execFile`'s timeout signals only the file it started
 * (`/bin/sh`, or the installer's shell), and the children of that shell write on afterwards, in the middle of the home the round is about to say it has left. So the step runs in a
 * **process group of its own** (`detached`), and on the time's end, or an exit that left something behind, the whole group gets TERM, then KILL after `GRACE_MS`, and the answer
 * comes only once the group is gone (or `GONE_MAX_MS` after the KILL, said in the detail), so the round's lock is not let go while anything of the step runs.
 *
 * **What it does not cover:** a child that starts a session of its own (`setsid`, as Hermes' updater git does, update_custody.py) is no longer in the group and is not ended; and a detached
 * group outlives a daemon that ends while the step runs (a launchd-managed daemon on a Mac is stopped with its job, children included, or not: not solved). Hence the docs' line that
 * no Hermes round runs on a Mac before that is solved.
 */
import { guardedSpawn } from "../spawn-guard.ts";
import { host } from "../host/index.ts";

export interface GroupResult {
  ok: boolean;
  stdout: string;
  detail: string;
  /** The step was cut off by its time. */
  timedOut: boolean;
  /** Something of the group was still running when the file itself ended, or at the time's end (and was ended). */
  leftBehind: boolean;
  /** The group was still there `GONE_MAX_MS` after the KILL (a process that cannot be killed: uninterruptible). */
  stillRunning: boolean;
}

export const GRACE_MS = 5_000;
export const GONE_MAX_MS = 10_000;
const POLL_MS = 50;
const TAIL = 200_000;

const groupAlive = (pgid: number): boolean => {
  try {
    // Windows has no group: there the program itself is what can be asked after (card NU7).
    process.kill(process.platform === "win32" ? pgid : -pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const signalGroup = (pgid: number, signal: NodeJS.Signals): void => {
  host.endTree(pgid, signal);
};

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** TERM, then KILL after `graceMs`; resolves with whether the group is gone. */
export async function endGroup(pgid: number, graceMs = GRACE_MS, goneMaxMs = GONE_MAX_MS): Promise<boolean> {
  if (!groupAlive(pgid)) return true;
  signalGroup(pgid, "SIGTERM");
  for (let waited = 0; waited < graceMs && groupAlive(pgid); waited += POLL_MS) await wait(POLL_MS);
  if (!groupAlive(pgid)) return true;
  signalGroup(pgid, "SIGKILL");
  for (let waited = 0; waited < goneMaxMs && groupAlive(pgid); waited += POLL_MS) await wait(POLL_MS);
  return !groupAlive(pgid);
}

export function runInGroup(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; timeout: number; graceMs?: number; goneMaxMs?: number },
): Promise<GroupResult> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const keep = (was: string, chunk: Buffer): string => (was + chunk.toString("utf8")).slice(-TAIL);
    let child;
    try {
      child = guardedSpawn(file, [...args], { ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.env ? { env: options.env } : {}), ...host.ownTree, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      // The guard's refusal (a test that would start a real program) is an answer, not a throw: the round says it failed at that step.
      resolve({ ok: false, stdout: "", detail: `not started: ${(error as Error).message.slice(0, 300)}`, timedOut: false, leftBehind: false, stillRunning: false });
      return;
    }
    const pgid = child.pid;
    child.stdout?.on("data", (c: Buffer) => (out = keep(out, c)));
    child.stderr?.on("data", (c: Buffer) => (err = keep(err, c)));
    let timedOut = false;
    let finished = false;
    const finish = async (code: number | null, signal: NodeJS.Signals | null, spawnError: Error | null): Promise<void> => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      let leftBehind = false;
      let gone = true;
      if (pgid !== undefined && groupAlive(pgid)) {
        leftBehind = true;
        gone = await endGroup(pgid, options.graceMs, options.goneMaxMs);
      }
      const words = `${out}\n${err}`.replace(/\s+/g, " ").trim();
      const ok = !spawnError && !timedOut && code === 0 && signal === null && gone;
      const why = spawnError ? `spawn: ${spawnError.message}` : timedOut ? "timeout" : signal ? `signal ${signal}` : code !== 0 ? `exit ${code}` : !gone ? "still running" : "";
      resolve({
        ok,
        stdout: out,
        detail: ok ? words.slice(-200) : `${why}${leftBehind ? " (what it had started was ended)" : ""}${!gone ? " (and could not be ended)" : ""}: ${words.slice(-300)}`,
        timedOut,
        leftBehind,
        stillRunning: !gone,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (pgid === undefined) return;
      // The file may end at once on TERM (then `close` runs `finish`, which ends the rest of the group); where it does not, the group is ended here.
      void endGroup(pgid, options.graceMs, options.goneMaxMs).then(() => void finish(null, null, null));
    }, options.timeout);
    timer.unref?.();
    child.on("error", (error) => void finish(null, null, error));
    child.on("close", (code, signal) => void finish(code, signal, null));
    // A child of the step that keeps the pipes open holds `close` back; the file's own end is acted on a second later, and the rest of the group is ended then.
    child.on("exit", (code, signal) => void setTimeout(() => void finish(code, signal, null), 1_000));
  });
}
