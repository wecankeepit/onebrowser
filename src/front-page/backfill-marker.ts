/**
 * Card S1c: what the start's backfill has already walked. The backfill (runner.ts) reads every capture on disk to index its links and every
 * output to give it its links; both are idempotent, and at kick117 they were 8.0 s of the start for 1,188 captures that had been walked on every
 * start before. The marker keeps, for each source and day, the stamp (modification time and size) of the capture file whose links were indexed
 * and of the output file that has its links; a start walks only what is not marked with the file's current stamp, so a new capture, a rewritten
 * one, a new output, or anything the daemon changed is walked, and the rest is not read.
 *
 * It is a cache: a file that is missing or damaged marks nothing and the next start walks everything, as before. A capture is also walked again
 * when the index has no rows for its source and day (a restored store), whatever the marker says (runner.ts).
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = 1;
export const BACKFILL_MARKER_NAME = ".backfill-marker.json";
/** Card S1d: the index mark of a capture whose file the retention removed while its index rows stayed. */
export const PRUNED = "pruned";

export class BackfillMarker {
  readonly #file: string | null;
  readonly index = new Map<string, string>();
  readonly links = new Map<string, string>();
  #dirty = false;

  constructor(dir: string | null) {
    this.#file = dir ? join(dir, BACKFILL_MARKER_NAME) : null;
    if (!this.#file) return;
    try {
      const saved = JSON.parse(readFileSync(this.#file, "utf8")) as { version?: number; index?: Record<string, string>; links?: Record<string, string> };
      if (saved.version !== VERSION) return;
      for (const [key, stamp] of Object.entries(saved.index ?? {})) if (typeof stamp === "string") this.index.set(key, stamp);
      for (const [key, stamp] of Object.entries(saved.links ?? {})) if (typeof stamp === "string") this.links.set(key, stamp);
    } catch {
      /* a cache: everything is walked */
    }
  }

  static key(day: string, source: string): string {
    return `${day}/${source}`;
  }

  markIndex(key: string, stamp: string): void {
    if (this.index.get(key) !== stamp) {
      this.index.set(key, stamp);
      this.#dirty = true;
    }
  }

  markLinks(key: string, stamp: string): void {
    if (this.links.get(key) !== stamp) {
      this.links.set(key, stamp);
      this.#dirty = true;
    }
  }

  /** Written when something was marked, atomically. */
  save(): void {
    if (!this.#file || !this.#dirty) return;
    try {
      const temporary = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: VERSION, index: Object.fromEntries(this.index), links: Object.fromEntries(this.links) }), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.#file);
      this.#dirty = false;
    } catch {
      /* not saved: the next start walks them again */
    }
  }
}
