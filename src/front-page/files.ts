/**
 * The front page's files, M30: per day, per source, the capture of the landing
 * page and the model's output.
 *
 * `<dir>/<YYYY-MM-DD>/<source>/capture.json` and `output.json`. The directory
 * tree is 0700 and each file 0600, written to a temporary name and renamed, so
 * a route never reads half a file. A capture is the page as the owner sees
 * it signed in — their name, paid text — so it lives under the data directory,
 * never under the repository, and leaves the machine only to the model.
 *
 * The day is the date in the block's time zone, so 05:00 in New York and the
 * page's "today" agree whatever the machine's clock says.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** One story link on the landing page, numbered in the order a reader meets it. */
export interface FrontLink {
  n: number;
  url: string;
  /** The anchor text as the page shows it. */
  text: string;
}

export interface Capture {
  source: string;
  url: string;
  finalUrl: string;
  title: string;
  capturedAt: string;
  /** The page top to bottom, each kept link marked ⟦n⟧, redacted and capped. */
  text: string;
  links: FrontLink[];
  bytes: number;
  truncated: boolean;
  scroll: { steps: number; settled: boolean };
  /**
   * A `read: latest-pdf` source's issue (plan 6ad784c): the PDF read, its name
   * (the masthead's date, else the file's) and its page count. `finalUrl` is the
   * PDF's too. Absent for a page.
   */
  pdf?: { url: string; issue: string; pages: number };
  /**
   * Read again at a press of Refresh with the headlines unsorted, after the day's stories were sorted: when the reading was that those are from (`sortedFrom`). Absent on every other one.
   */
  unsorted?: string;
}

/** When a day's sorted stories were read: at its capture, but for one read again since with nobody to sort it, which is newer than they are. */
export function sortedFrom(output: Pick<Output, "generatedAt">, capture: Pick<Capture, "capturedAt" | "unsorted">): string {
  return capture.unsorted !== undefined && capture.capturedAt > output.generatedAt ? capture.unsorted : capture.capturedAt;
}

export interface DrudgeItem {
  n: number;
  headline: string;
}

export interface Output {
  source: string;
  model: string;
  thinkingBudget: number;
  generatedAt: string;
  /** In the model's order of importance; each a link number and one readable line. */
  articles: { n: number; line: string }[];
  drudge: {
    splash: DrudgeItem[];
    rows: DrudgeItem[][];
    singles: (DrudgeItem & { rank: "caps" | "title" | "lower" })[];
  };
  /**
   * The third format, "what is this publication writing about now?": a few
   * paragraphs of prose, each a list of segments, a story's segment carrying
   * its number. Absent from outputs written before it existed.
   */
  narrative?: { paragraphs: NarrativeSegment[][] };
  /**
   * The links this output's numbers stand for, M31: the archive is read after
   * the capture is pruned, so an output carries its own addresses and words.
   * Absent from outputs written before; the backfill adds them while the
   * capture is still on disk.
   */
  links?: FrontLink[];
  /**
   * How many story links the capture numbered: the denominator of the per-article
   * format's "k of n stories", the whole page the articles answer for (5 October
   * 2026). Absent from outputs written before.
   */
  storyLinks?: number;
  /**
   * Per-article lines blanked because they only said the headline again
   * (model.ts, restatesHeadline). A story's line is "" when the page gave it
   * nothing beyond its headline. Absent from outputs written before 6 October 2026.
   */
  linesDropped?: number;
  /** The narrative's lint (model.ts). Absent from outputs written before 5 October 2026. */
  narrativeLint?: NarrativeLint;
  /** The issue a `read: latest-pdf` source's output was made from (plan 6ad784c), as its capture names it. */
  issue?: string;
  /** The language the page was in, when the output is a translation into English (plan 6ad784c). */
  translatedFrom?: "es";
}

/**
 * What the narrative's lint found, for measuring; the page shows nothing of
 * it. The hits on the first draft and on the narrative kept, the first draft's
 * coverage (so a retry shedding stories shows), and what became of the retry:
 * none needed, kept, not better (as many hits or more), shed stories (fewer
 * hits but fewer stories woven), or failed.
 */
export interface NarrativeLint {
  first: string[];
  final: string[];
  firstCoverage?: number;
  retry?: "none" | "kept" | "not better" | "shed stories" | "failed";
}

/** The capture's links an output's numbers use, in number order. */
export function linksFor(output: Output, capture: Capture): FrontLink[] {
  const used = new Set<number>([
    ...output.articles.map((a) => a.n),
    ...output.drudge.splash.map((d) => d.n),
    ...output.drudge.rows.flat().map((d) => d.n),
    ...output.drudge.singles.map((d) => d.n),
    ...(output.narrative?.paragraphs ?? []).flat().flatMap((s) => ("n" in s ? [s.n] : [])),
  ]);
  return capture.links.filter((link) => used.has(link.n));
}

/** A run of plain text, or a story's words linked by its number. */
export type NarrativeSegment = { text: string } | { n: number; text: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE = /^[a-z0-9][a-z0-9-]*$/;
/** The one page's file name under a day (one-page.ts); a dot, so never a source id. */
export const ONE_PAGE_FILE = "one-page.json";
/** Card V5b: the days whose run began here and has not ended, beside the page's `published.json`. */
export const UNFINISHED_FILE = "unfinished.json";
const LEFT_FILE = "left.json";
/**
 * Card LN1e: the times this node made its own claims on other nodes' asks, by this node's own clock, beside `published.json`: a restart counts the age of a claim of its
 * own from this, never from the server's stamp (a clock that is off by minutes made a claim of 29 minutes look new). Small, and kept for a day and a half.
 */
export const CLAIMS_FILE = "claims.json";
/** Its shape as the file store knows it: one-page.ts owns the rest. */
export interface OnePageFile {
  day: string;
}

/** The date in `timeZone` at `at`, as YYYY-MM-DD. */
export function dayIn(timeZone: string, at = new Date()): string {
  // en-CA formats a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The local hour in `timeZone` at `at`, 0–23. */
export function hourIn(timeZone: string, at = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(at));
}

/**
 * When the next daily run's hour begins in `timeZone`, after `at`: the first
 * top of an hour whose local hour is `hour`. The page's picked comparison date
 * lasts until then (M31 piece 4).
 */
export function nextRunAt(hour: number, timeZone: string, at = new Date()): string {
  const top = new Date(at);
  top.setUTCMinutes(0, 0, 0);
  for (let i = 1; i <= 26; i++) {
    const candidate = new Date(top.getTime() + i * 3_600_000);
    if (hourIn(timeZone, candidate) === hour) return candidate.toISOString();
  }
  return new Date(at.getTime() + 86_400_000).toISOString();
}

/** The calendar day before `day`. */
export function dayBefore(day: string): string {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString().slice(0, 10);
}

export class FrontPageFiles {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  #sourceDir(day: string, source: string, create: boolean): string {
    if (!DAY.test(day)) throw new Error(`not a day: ${day}`);
    if (!SOURCE.test(source)) throw new Error(`not a source id: ${source}`);
    const path = join(this.dir, day, source);
    if (create) {
      for (const level of [this.dir, join(this.dir, day), path]) {
        mkdirSync(level, { recursive: true, mode: 0o700 });
        chmodSync(level, 0o700);
      }
    }
    return path;
  }

  #write(day: string, source: string, name: string, value: unknown): void {
    const dir = this.#sourceDir(day, source, true);
    const final = join(dir, name);
    const temporary = join(dir, `.${name}.${process.pid}.tmp`);
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, final);
  }

  #read<T>(day: string, source: string, name: string): T | null {
    const path = join(this.#sourceDir(day, source, false), name);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as T;
    } catch {
      return null;
    }
  }

  writeCapture(day: string, capture: Capture): void {
    this.#write(day, capture.source, "capture.json", capture);
  }

  readCapture(day: string, source: string): Capture | null {
    return this.#read<Capture>(day, source, "capture.json");
  }

  /**
   * Card S1c: what changes when a source's file is written (its modification time to the nanosecond, and its size), or null when there is none.
   * A cache keyed on it need not read the file to know the file is the same.
   */
  stamp(day: string, source: string, name: "output.json" | "capture.json"): string | null {
    try {
      const stat = statSync(join(this.#sourceDir(day, source, false), name), { bigint: true });
      return `${stat.mtimeNs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  /**
   * Card W1c: the same questions asked without holding the event loop. A start's backfill asks them of every capture and output on disk; on a cold
   * disk each stat is a wait, and 1,700 of them in one synchronous run held the loop for seconds (kick120 and kick121: 10 s). These go to the
   * thread pool, so the loop turns while the disk is read. Same answers as `stamp`, `readCapture`, `readOutput`, `sourcesOn` and `days`.
   */
  async stampAsync(day: string, source: string, name: "output.json" | "capture.json"): Promise<string | null> {
    try {
      const found = await stat(join(this.#sourceDir(day, source, false), name), { bigint: true });
      return `${found.mtimeNs}:${found.size}`;
    } catch {
      return null;
    }
  }

  async readCaptureAsync(day: string, source: string): Promise<Capture | null> {
    return this.#readAsync<Capture>(day, source, "capture.json");
  }

  async readOutputAsync(day: string, source: string): Promise<Output | null> {
    return this.#readAsync<Output>(day, source, "output.json");
  }

  async #readAsync<T>(day: string, source: string, name: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(join(this.#sourceDir(day, source, false), name), "utf8")) as T;
    } catch {
      return null;
    }
  }

  async sourcesOnAsync(day: string): Promise<string[]> {
    if (!DAY.test(day)) return [];
    try {
      return (await readdir(join(this.dir, day))).filter((name) => SOURCE.test(name));
    } catch {
      return [];
    }
  }

  /**
   * Card V5b: the days whose whole run began here and has not ended: `open` while it may be taken up again here, `elsewhere` once another node has run the
   * day. Kept beside the page's `published.json`, so a restart knows them; no such file, or one that cannot be read, is none.
   */
  readUnfinished(): Record<string, "open" | "elsewhere"> {
    try {
      const value = JSON.parse(readFileSync(join(this.dir, UNFINISHED_FILE), "utf8")) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(value).filter(([day, state]) => DAY.test(day) && (state === "open" || state === "elsewhere"))) as Record<string, "open" | "elsewhere">;
    } catch {
      return {};
    }
  }

  writeUnfinished(days: Readonly<Record<string, "open" | "elsewhere">>): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const final = join(this.dir, UNFINISHED_FILE);
    const temporary = `${final}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(days), { mode: 0o600 });
    renameSync(temporary, final);
  }

  /**
   * Card NU8: the day's sources a reading left unsorted because nobody could sort any more: `read` was not opened, `sort` was, and its capture is kept. A Refresh goes on
   * with these; with none it starts from the front. Another day's are none.
   */
  readLeft(day: string): Record<string, "read" | "sort"> {
    try {
      const value = JSON.parse(readFileSync(join(this.dir, LEFT_FILE), "utf8")) as { day?: unknown; left?: Record<string, unknown> };
      return value.day === day ? (Object.fromEntries(Object.entries(value.left ?? {}).filter(([, what]) => what === "read" || what === "sort")) as Record<string, "read" | "sort">) : {};
    } catch {
      return {};
    }
  }

  setLeft(day: string, source: string, what: "read" | "sort" | null): void {
    const { [source]: was, ...rest } = this.readLeft(day);
    if ((was ?? null) === what) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const final = join(this.dir, LEFT_FILE);
    const temporary = `${final}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ day, left: what === null ? rest : { ...rest, [source]: what } }), { mode: 0o600 });
    renameSync(temporary, final);
  }

  /** Card LN1e: the claims this node made, `{ask id: its time by this node's clock}`, those under 36 hours old. Nothing where the file is not there. */
  readClaims(now = Date.now()): Record<string, number> {
    try {
      const value = JSON.parse(readFileSync(join(this.dir, CLAIMS_FILE), "utf8")) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0 && now - entry[1] < 36 * 3_600_000));
    } catch {
      return {};
    }
  }

  /** Card LN1e: one more claim, with those still to be kept. A failure to write is the caller's to say: a claim without its note is read no more after a restart. */
  noteClaim(id: string, at: number): void {
    const claims = { ...this.readClaims(at), [id]: at };
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const final = join(this.dir, CLAIMS_FILE);
    const temporary = `${final}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(claims), { mode: 0o600 });
    renameSync(temporary, final);
  }

  async daysAsync(): Promise<string[]> {
    try {
      return (await readdir(this.dir)).filter((name) => DAY.test(name)).sort().reverse();
    } catch {
      return [];
    }
  }

  writeOutput(day: string, output: Output): void {
    this.#write(day, output.source, "output.json", output);
  }

  readOutput(day: string, source: string): Output | null {
    return this.#read<Output>(day, source, "output.json");
  }

  /**
   * The one page (one-page.ts): `<day>/one-page.json`, beside the sources'
   * directories, a name no source id can have. Written as the outputs are.
   */
  writeOnePage(day: string, page: unknown): void {
    if (!DAY.test(day)) throw new Error(`not a day: ${day}`);
    const dir = join(this.dir, day);
    for (const level of [this.dir, dir]) {
      mkdirSync(level, { recursive: true, mode: 0o700 });
      chmodSync(level, 0o700);
    }
    const temporary = join(dir, `.one-page.json.${process.pid}.tmp`);
    writeFileSync(temporary, JSON.stringify(page), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, join(dir, ONE_PAGE_FILE));
  }

  readOnePage<T = OnePageFile>(day: string): T | null {
    if (!DAY.test(day)) return null;
    const path = join(this.dir, day, ONE_PAGE_FILE);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as T;
    } catch {
      return null;
    }
  }

  /** The sources with a directory under `day`. */
  sourcesOn(day: string): string[] {
    if (!DAY.test(day) || !existsSync(join(this.dir, day))) return [];
    return readdirSync(join(this.dir, day)).filter((name) => SOURCE.test(name));
  }

  /** The days on disk, newest first. */
  days(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((name) => DAY.test(name)).sort().reverse();
  }

  /**
   * The most recent output for a source on or before `day`, with the capture
   * it was made from: what the page shows when today's read failed.
   */
  latestOutput(source: string, day: string): { day: string; output: Output; capture: Capture | null } | null {
    for (const candidate of this.days()) {
      if (candidate > day) continue;
      const output = this.readOutput(candidate, source);
      if (output) return { day: candidate, output, capture: this.readCapture(candidate, source) };
    }
    return null;
  }

  /** The most recent capture of a source strictly before `day`: the model's background, and "new since". */
  latestCaptureBefore(source: string, day: string): { day: string; capture: Capture } | null {
    for (const candidate of this.days()) {
      if (candidate >= day) continue;
      const capture = this.readCapture(candidate, source);
      if (capture) return { day: candidate, capture };
    }
    return null;
  }

  /**
   * The archive's pruning, M31: captures past `retentionDays` are deleted — a
   * capture is a signed-in page, and a week of them is enough — while outputs
   * stay as the archive, unless `archiveDays` is given, past which they go too
   * and an emptied day directory with them. Returns how many files went.
   */
  prune(today: string, retentionDays: number, archiveDays?: number): number {
    const before = (days: number) => {
      let cutoff = today;
      for (let i = 0; i < days; i++) cutoff = dayBefore(cutoff);
      return cutoff;
    };
    const captureCutoff = before(retentionDays);
    const outputCutoff = archiveDays === undefined ? null : before(archiveDays);
    let removed = 0;
    for (const day of this.days()) {
      const dayDir = join(this.dir, day);
      for (const source of readdirSync(dayDir)) {
        if (!SOURCE.test(source)) continue;
        const sourceDir = join(dayDir, source);
        const targets = [
          ...(day < captureCutoff ? ["capture.json"] : []),
          ...(outputCutoff !== null && day < outputCutoff ? ["output.json"] : []),
        ];
        for (const name of targets) {
          if (!existsSync(join(sourceDir, name))) continue;
          rmSync(join(sourceDir, name), { force: true });
          removed += 1;
        }
        if (readdirSync(sourceDir).length === 0) rmSync(sourceDir, { recursive: true, force: true });
      }
      // The one page is an output of the day's, and goes with them.
      if (outputCutoff !== null && day < outputCutoff && existsSync(join(dayDir, ONE_PAGE_FILE))) {
        rmSync(join(dayDir, ONE_PAGE_FILE), { force: true });
        removed += 1;
      }
      if (readdirSync(dayDir).length === 0) rmSync(dayDir, { recursive: true, force: true });
    }
    return removed;
  }
}
