/** The thread beside the daemon's own (src/standstill.ts). It writes one line to the error output and ends the process. */
import { writeFile, writeSync } from "node:fs";
import { workerData } from "node:worker_threads";

const { counter, countMs, stillMs, limit, note } = workerData as { counter: Int32Array; countMs: number; stillMs: number; limit: number; note: string | null };
const end = () => process.kill(process.pid, "SIGKILL");
let count = -1;
let looks = 0;

const looking = setInterval(() => {
  const now = Atomics.load(counter, 0);
  // Counted in looks, not by the clock: a computer that slept has not stood still.
  looks = now === count ? looks + 1 : 0;
  count = now;
  if (looks * countMs < stillMs) return;
  const held = process.memoryUsage.rss();
  if (held < limit) return;
  try {
    writeSync(2, `${new Date().toISOString()} onebrowser stood still for ${Math.round((looks * countMs) / 1000)} s and held ${(held / 1e9).toFixed(1)} GB of memory; it ends itself to be started again\n`);
  } catch {
    // Nowhere to say it.
  }
  if (note === null) return end();
  // For the next start to say. A disk that doesn't answer mustn't hold the end up.
  clearInterval(looking);
  setTimeout(end, 500);
  writeFile(note, JSON.stringify({ at: new Date().toISOString(), still_s: Math.round((looks * countMs) / 1000), held_gb: Number((held / 1e9).toFixed(1)) }), { mode: 0o600 }, end);
}, countMs);
