/**
 * Ends the daemon when it stands still and its memory grows past all bounds, so that it is started again within seconds instead of taking the computer with it.
 *
 * On 26 December 2026 a loop inside Node filled 26 GB within 45 seconds on one computer and kept another swapping for half an hour (src/net/http1.ts). Nothing the
 * daemon does itself can notice that: its one thread is in the loop. So a small thread beside it (src/standstill-thread.ts) looks twice a second whether the main
 * one still counts. **Both have to be true:** no count for `STILL_MS`, and more memory than `LIMIT_BYTES`. A long piece of work alone, or much memory alone, ends
 * nothing. What was not written yet is lost as in a power cut, which the database is made for; launchd, systemd or `scripts/windows-start.mjs` starts it again.
 */
import { readFileSync, rmSync } from "node:fs";
import { totalmem } from "node:os";
import { Worker } from "node:worker_threads";

/** Two counts a second. In that loop memory grew by about 1.5 GB a second, so not much longer; a sound daemon that stands this long holds far less than the limit. */
export const COUNT_MS = 500;
export const STILL_MS = 3_000;
/**
 * A sound daemon holds 0.4 to 0.6 GB. A quarter of what it may have where that is less than 3 GB, and never under 1.5 GB. What it may have is the computer's memory,
 * or less where the system sets the daemon a limit of its own (a unit's `MemoryMax`); without one the system names 0 or a figure beyond any computer's.
 */
export const limitBytes = (total = totalmem(), allowed = process.constrainedMemory()): number => Math.max(1.5e9, Math.min(3e9, Math.min(total, allowed > 0 ? allowed : total) / 4));

export interface Watched {
  countMs?: number;
  stillMs?: number;
  limit?: number;
  /** Where the thread leaves word of it for the next start. */
  note?: string;
}

/** Starts the thread. It keeps nothing running, and a daemon that can't have one goes on without. */
export function endAtStandstill(watched: Watched = {}, failed: (error: Error) => void = () => undefined): () => void {
  const counter = new Int32Array(new SharedArrayBuffer(4));
  const countMs = watched.countMs ?? COUNT_MS;
  const thread = new Worker(new URL("./standstill-thread.ts", import.meta.url), {
    workerData: { counter, countMs, stillMs: watched.stillMs ?? STILL_MS, limit: watched.limit ?? limitBytes(), note: watched.note ?? null },
    // None of the daemon's environment: it holds keys, and the thread needs none of it.
    env: {},
    // Nor the flags the daemon was started with: some don't go with a file.
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 32 },
  });
  const timer = setInterval(() => void Atomics.add(counter, 0, 1), countMs).unref();
  thread.on("error", (error) => {
    clearInterval(timer);
    failed(error as Error);
  });
  thread.unref();
  return () => {
    clearInterval(timer);
    void thread.terminate();
  };
}

/** Null for a file that was cut off: that it is there says enough. */
function wordOf(said: string): { at?: unknown; still_s?: unknown; held_gb?: unknown } | null {
  try {
    return JSON.parse(said) as { at?: unknown } | null;
  } catch {
    return null;
  }
}

/** What a start says of the one before it, if that ended itself here; the word is taken away, so it is said once. Null otherwise. */
export function stoodStill(note: string): { level: "warn"; profile: null; type: string; msg: string } | null {
  let said: string;
  try {
    said = readFileSync(note, "utf8");
  } catch {
    return null;
  }
  rmSync(note, { force: true });
  const word = wordOf(said);
  const figures =
    typeof word?.at === "string" && Number.isFinite(Date.parse(word.at)) && typeof word.still_s === "number" && typeof word.held_gb === "number"
      ? ` at ${new Date(word.at).toISOString()}: it had stood still for ${word.still_s} s and held ${word.held_gb} GB of memory`
      : ": it had stood still and held too much memory";
  return { level: "warn", profile: null, type: "daemon.stood_still", msg: `onebrowser ended itself${figures}, and was started again` };
}
