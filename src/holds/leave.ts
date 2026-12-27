/**
 * Card ST1 (24 December 2026): how a daemon that stops gives up what it holds. Before it, a stop released the holds one after another and wrote no job's
 * state: what had changed in the last minute (a cap, a message, the feeds' marks) stayed in this machine's own store, and the other machine went on from a state
 * up to a minute old.
 *
 * Every hold is released at the same time. Only a job that still owes its state (`JobStates.owes`) writes it first and is released right after, so an
 * owed state holds up no other identity. All of it has one limit, because launchd and systemd give a stop only so long and the Chromes come after it
 * (shutdown.ts): `LAST_WRITES_MS` for the states, `LEAVE_MS` for states and releases together. What was not written or released by then is named in one warning
 * and the stop goes on; a hold not released runs out by itself within 115 s, as after a crash.
 */
import { JOB_PREFIX } from "./jobs.ts";

export const LAST_WRITES_MS = 5_000;
export const LEAVE_MS = 8_000;

export interface LeaveParts {
  holds: {
    heldNow(): string[];
    releaseAll(options: { restart?: boolean; first?: (identity: string) => Promise<unknown> | null; released?: (identity: string) => void }): Promise<string[]>;
  };
  jobStates: { owes(job: string): boolean; writeOwed(job: string): Promise<boolean> } | null;
  /** The stop is a restart (card R1g): the releases keep the names for 30 s. */
  restart: boolean;
  record(event: { level: "info" | "warn"; type: string; msg: string }): void;
  writesMs?: number;
  allMs?: number;
}

export async function leaveHolds(parts: LeaveParts): Promise<{ unwritten: string[]; unreleased: string[] }> {
  const writesMs = parts.writesMs ?? LAST_WRITES_MS;
  const unwritten = new Set<string>();
  const unreleased = new Set(parts.holds.heldNow());
  const timers: NodeJS.Timeout[] = [];
  const after = (ms: number) => new Promise<void>((resolve) => void timers.push(setTimeout(resolve, ms)));
  const writesOver = after(writesMs);
  const over = after(parts.allMs ?? LEAVE_MS);

  const all = parts.holds.releaseAll({
    restart: parts.restart,
    first: (identity) => {
      const job = identity.startsWith(JOB_PREFIX) ? identity.slice(JOB_PREFIX.length) : null;
      if (job === null || !parts.jobStates?.owes(job)) return null;
      unwritten.add(identity);
      const write = parts.jobStates.writeOwed(job).then((done) => void (done && unwritten.delete(identity)));
      return Promise.race([write.catch(() => undefined), writesOver]);
    },
    released: (identity) => void unreleased.delete(identity),
  });
  await Promise.race([all.catch(() => undefined), over]);
  for (const timer of timers) clearTimeout(timer);

  const left = { unwritten: [...unwritten].sort(), unreleased: [...unreleased].sort() };
  if (left.unwritten.length > 0 || left.unreleased.length > 0) {
    const said = [
      ...(left.unwritten.length > 0 ? [`the last state of ${left.unwritten.join(", ")} was not written, so the next holder goes on from the one before`] : []),
      ...(left.unreleased.length > 0 ? [`${left.unreleased.join(", ")} not released, so another machine waits until the hold runs out (115 s at most)`] : []),
    ];
    parts.record({ level: "warn", type: "holds.stop_unfinished", msg: `the stop goes on: ${said.join("; ")}` });
  }
  return left;
}
