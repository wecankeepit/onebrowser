/**
 * Card S1c: the calendar's cells, kept. A cell is one source on one day: how many stories the page shows and how many of them are new against the
 * source's previous indexed day (`calendarDays`, api/front-page.ts). Computing one reads the day's output (and maybe its capture) and loads the
 * previous day's index, and the calendar has about 370 days of them: at kick117 the calendar was 8.6 s of one stretch of the event loop.
 *
 * A cell's inputs are the output file, the capture file, which day is the previous indexed day, and that day's index (addresses are only ever
 * added, so its count and latest first sighting say whether it changed). The key is exactly those, so a cell is read again only when one of them
 * is: a publish rebuilds the days whose output or index changed, and nothing else. The cells are kept in a file beside the published hashes, so
 * a restart does not lose them. The file is a cache: missing, unreadable or of another version, it is built again, and the answer is the same.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const VERSION = 1;

export interface CalendarCell {
  /** The inputs the cell was computed from; see `cellKey`. */
  key: string;
  stories: number;
  fresh: number;
}

/** Every source's index, by day: what `Store.frontPageIndexSummary` returns. */
export type IndexSummary = ReadonlyMap<string, ReadonlyMap<string, { count: number; lastAt: string }>>;

/** The latest day before `day` in this source's index, as `Store.frontPageIndexedBefore` answers it, from the summary. */
export function previousIndexed(summary: IndexSummary, source: string, day: string): string | null {
  let before: string | null = null;
  for (const indexed of summary.get(source)?.keys() ?? []) {
    if (indexed < day && (before === null || indexed > before)) before = indexed;
  }
  return before;
}

export function cellKey(output: string, capture: string | null, before: string | null, summary: IndexSummary, source: string): string {
  const index = before ? summary.get(source)?.get(before) : undefined;
  return [output, capture ?? "", before ?? "", index ? `${index.count}@${index.lastAt}` : ""].join("|");
}

export class CalendarCells {
  readonly #file: string | null;
  #cells = new Map<string, CalendarCell>();
  #touched = new Set<string>();
  #dirty = false;
  /** How many cells were computed rather than found, since the last `save`: what a test and the slow-unit line can say. */
  computed = 0;

  constructor(file: string | null = null) {
    this.#file = file;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { version?: number; cells?: Record<string, CalendarCell> };
      if (saved.version === VERSION && saved.cells) {
        for (const [name, cell] of Object.entries(saved.cells)) {
          if (typeof cell?.key === "string" && Number.isInteger(cell.stories) && Number.isInteger(cell.fresh)) this.#cells.set(name, cell);
        }
      }
    } catch {
      /* a cache: built again */
    }
  }

  get(day: string, source: string, key: string): CalendarCell | null {
    const name = `${day}/${source}`;
    const cell = this.#cells.get(name);
    if (cell && cell.key === key) {
      this.#touched.add(name);
      return cell;
    }
    return null;
  }

  set(day: string, source: string, cell: CalendarCell): void {
    const name = `${day}/${source}`;
    this.#cells.set(name, cell);
    this.#touched.add(name);
    this.#dirty = true;
    this.computed += 1;
  }

  /** Written when something changed (or a cell fell out of the window), and only then; atomically, as the publisher's state is. */
  save(window: { from: string; to: string }): void {
    for (const name of [...this.#cells.keys()]) {
      const day = name.slice(0, 10);
      if (day < window.from || day > window.to) {
        this.#cells.delete(name);
        this.#dirty = true;
      }
    }
    this.computed = 0;
    if (!this.#file || !this.#dirty) return;
    try {
      const temporary = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: VERSION, cells: Object.fromEntries(this.#cells) }), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.#file);
      this.#dirty = false;
    } catch {
      /* not saved: the next publish builds what it must again */
    }
  }
}
