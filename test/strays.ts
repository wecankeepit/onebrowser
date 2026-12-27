/**
 * Card TF1 (24 December 2026): what a run leaves running. At the end of a run the global setup lists the processes (`ps -axo pid=,ppid=,uid=,args=`, never an environment) and ends, by pid, the ones
 * that are certainly this run's own strays: (a) any whose arguments name a path inside the run's own `obt-…` folder, (b) any whose arguments name `test/fixtures/` of this tree **and** whose parent
 * is gone: 1 (macOS's launchd, or init), or the same user's `systemd --user` (card TF1b: on Linux an orphan goes to the user manager, not to 1). Always by the path the arguments name, never by a
 * bare program name: the owner's own `claude` under `systemd --user` is not named by either and stays. A second suite running at the same time in the same tree keeps its stand-ins: they have a live parent, and they name another run's folder. Each is
 * reported by name, so that its test is repaired; the exit code of the run is unchanged.
 */
import { execFileSync } from "node:child_process";
import { sep } from "node:path";

export interface Proc {
  pid: number;
  ppid: number;
  /** The owner, from `ps -o uid=`; absent in a list made without it. */
  uid?: number;
  args: string;
}

/** The lines of `ps -axo pid=,ppid=,uid=,args=`. */
export function parseProcesses(output: string): Proc[] {
  const out: Proc[] = [];
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), args: m[4]! });
  }
  return out;
}

const names = (args: string, dir: string): boolean => args.includes(dir.endsWith(sep) ? dir : dir + sep);

/** `systemd --user`, as `ps` writes it: a path or not in front, nothing between the program and its flag, and further arguments allowed after it (after a `daemon-reexec` the line may carry `--deserialize N`). */
const USER_MANAGER = /(^|\/)systemd --user(\s.*)?$/;

/** Card TF1b: a process whose parent is gone: 1, or the same user's `systemd --user` (where `uid` is the user running this; none given: only 1). */
export function orphaned(p: Proc, procs: readonly Proc[], uid?: number): boolean {
  if (p.ppid === 1) return true;
  if (uid === undefined) return false;
  const parent = procs.find((q) => q.pid === p.ppid);
  return parent !== undefined && parent.uid === uid && USER_MANAGER.test(parent.args);
}

/** The strays among `procs`: see the header. `self` and its parent are never among them. */
export function strays(procs: readonly Proc[], where: { parent: string; fixtures: string; self: number; selfParent?: number; uid?: number }): Proc[] {
  return procs.filter((p) => {
    if (p.pid === where.self || p.pid === where.selfParent) return false;
    if (names(p.args, where.parent)) return true;
    return names(p.args, where.fixtures) && orphaned(p, procs, where.uid);
  });
}

export const report = (found: readonly Proc[]): string =>
  found.length === 0
    ? ""
    : `\n[strays] ${found.length} process(es) left running by tests were ended; each test that started one must end it itself:\n` +
      found.map((p) => `  pid ${p.pid} (parent ${p.ppid}): ${p.args.slice(0, 200)}`).join("\n") +
      "\n";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const list = (): Proc[] => parseProcesses(execFileSync("ps", ["-axo", "pid=,ppid=,uid=,args="], { encoding: "utf8", maxBuffer: 64 << 20 }));

/** Ends the strays (TERM; those still there and still the same after two seconds, KILL) and returns them. Never throws. */
export function reapStrays(where: { parent: string; fixtures: string }, grace = 2_000): Proc[] {
  try {
    const found = strays(list(), { ...where, self: process.pid, selfParent: process.ppid, uid: process.getuid?.() });
    for (const p of found) {
      try {
        process.kill(p.pid, "SIGTERM");
      } catch {
        // gone already
      }
    }
    if (found.length > 0) {
      const until = Date.now() + grace;
      while (Date.now() < until && found.some((p) => alive(p.pid))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      const again = new Map(list().map((p) => [p.pid, p.args]));
      for (const p of found) if (again.get(p.pid) === p.args) {
        try {
          process.kill(p.pid, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
    return found;
  } catch {
    return [];
  }
}
