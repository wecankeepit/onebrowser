/**
 * The front page's hosted mirror, M34: what the page shows, published to
 * Firestore for a static, Google-signed-in copy of it (hosting/).
 *
 * **The same page, not a second one.** Each source on each day is published as
 * GET /api/front would answer it compared with yesterday — through
 * frontPageSources, the route's own function — so the mirror cannot say
 * something the daemon's page does not. What the hosted page computes itself is
 * only what depends on its viewer: "compared to my last visit" (from each
 * link's first sighting, published beside the page) and "compared to a date"
 * (from the archive index's addresses for that day, published per source and
 * day).
 *
 * **Shapes.** Firestore holds no arrays of arrays, and a page has them (Drudge
 * rows, the narrative's paragraphs), so a source's page is one JSON string
 * field. The documents:
 *
 *   frontPage/meta                  order, sources, today, nextRunAt, publishedAt
 *   frontPage/calendar              the calendar, as GET /api/front/calendar
 *   days/{day}/sources/{source}     { day, source, page: JSON, firstSeen: JSON }
 *   index/{source}__{day}           { source, day, urls, readAt }
 *
 * A page other than the front page (plan 6ad784c, paths as the manager bound
 * them) publishes the same documents at its own paths (`pagePath`):
 *
 *   pages/{page}                                 the meta
 *   pages/{page}/calendar/current                the calendar
 *   pages/{page}/days/{day}/sources/{source}
 *   pages/{page}/index/{source}__{day}
 *
 * with its own state file in its own directory. Every meta lists the pages.
 *
 * Nothing in them is anything the page does not already show; the redact list
 * and the email scrub were applied before the outputs were written.
 *
 * **Idempotent and quiet.** Every document's content is hashed and the hashes
 * kept beside the archive (front-page/published.json), so a publish writes only
 * what changed. It never holds a run up: a failure is a warn event and the next
 * publish tries again.
 */
import { ownZone } from "../config/zone.ts";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { calendarDays, frontPageSources, inOrder, type FrontPageDeps } from "../api/front-page.ts";
import { nextTurn } from "../loop-turn.ts";
import { CalendarCells } from "./calendar-cells.ts";
import { dayBefore, dayIn, nextRunAt } from "./files.ts";
import { withOwn } from "./restore.ts";
import { dirname, join } from "node:path";
import type { RecordedEvent } from "../registry/index.ts";
import type { FrontPageSource } from "../config/schema.ts";
import type { FrontPageRun } from "../store/index.ts";

export interface PublishedDoc {
  path: string;
  data: Record<string, unknown>;
}

/** Where documents go: Firestore in the daemon, a list in a test. */
export interface PublishWriter {
  write(docs: readonly PublishedDoc[]): Promise<void>;
  /** Delete documents by path: bmoreTGIF's pictures a republished weekend no longer has. */
  remove?(paths: readonly string[]): Promise<void>;
  /**
   * Card J1c: a published document as it stands, or null where there is none. The calendar, which is one document rebuilt from a node's own
   * day files, is merged with the published one before it is written, so a node that has only some days never drops the others. A writer with
   * no `read` writes the calendar as it always has.
   */
  read?(path: string): Promise<Record<string, unknown> | null>;
}

/** The calendar's shape as published and as built (`calendarDays`). */
interface CalendarDoc {
  from?: unknown;
  to?: unknown;
  today?: unknown;
  days?: unknown;
}
interface CalendarDay {
  day: string;
  stories: number;
  new: number;
}

const calendarDaysOf = (doc: CalendarDoc | null | undefined): CalendarDay[] =>
  Array.isArray(doc?.days) ? (doc!.days as unknown[]).filter((d): d is CalendarDay => !!d && typeof d === "object" && typeof (d as CalendarDay).day === "string") : [];

/**
 * Card J1c: the calendar this node would write, merged with the one published. A node whose own day files cover every day the published calendar
 * has inside the window is the full history, and writes what it built, as it always did. Otherwise (a node that has only some days) the published days
 * are kept, a day this node has is added, and a day both have keeps the larger count: the calendar never loses a day and never goes down.
 */
export function mergeCalendar(local: CalendarDoc & Record<string, unknown>, published: CalendarDoc | null, notWhole: ReadonlySet<string> = new Set()): Record<string, unknown> {
  if (!published) return local;
  const mine = calendarDaysOf(local);
  const theirs = calendarDaysOf(published);
  const from = typeof local.from === "string" ? local.from : "";
  const to = typeof local.to === "string" ? local.to : "9999-12-31";
  const have = new Set(mine.map((d) => d.day));
  const partial = theirs.some((d) => d.day >= from && d.day <= to && !have.has(d.day));
  if (!partial) {
    // Card HB4: a day with a source that has no output here (read and published by the other node, or not at all) is never put at less than it is published at.
    const said = new Map(theirs.map((d) => [d.day, d]));
    const days = mine.map((d) => {
      const kept = notWhole.has(d.day) ? said.get(d.day) : undefined;
      return kept && kept.stories > d.stories ? { ...kept, new: Math.max(d.new, kept.new) } : d;
    });
    return { ...local, days };
  }
  const byDay = new Map(theirs.map((d) => [d.day, d]));
  for (const d of mine) {
    const kept = byDay.get(d.day);
    if (!kept || d.stories > kept.stories) byDay.set(d.day, kept ? { day: d.day, stories: d.stories, new: Math.max(d.new, kept.new) } : d);
  }
  const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const earlier = typeof published.from === "string" && published.from < from ? published.from : local.from;
  return { ...local, from: earlier, days };
}

export interface PublisherDeps {
  page: Pick<FrontPageDeps, "files" | "store" | "block">;
  /** Card PA1: the one sentence the hosted copy has at its top while the stories can't be sorted; its readers are told no more. */
  sorting?: () => string | null;
  /** Card NR1: what the page says in place of the reason of a source that refuses this machine (the runner's `refusalNote`), so the published copy says what the page does. */
  refusalNote?: (source: FrontPageSource, run: FrontPageRun | null) => string | null;
  /** The writer, or why the mirror is off (no publish block, switched off, no key file named). */
  writer: () => Promise<PublishWriter | { off: string }>;
  record: (event: RecordedEvent) => void;
  /** front-page/published.json: each document's last published hash. */
  stateFile: string;
  /** Card V5b: days whose run has not ended here: nothing of them is published, never a half page. */
  unfinished?: () => ReadonlySet<string>;
  /** The page published, plan 6ad784c: absent or `front` for the front page's own paths, else `pagePath`'s. */
  pageId?: string;
  /** Every page, for the meta's switch between them (plan 6ad784c). */
  pages?: () => { id: string; label: string; path: string }[];
  now?: () => Date;
  /**
   * Card S1/A: how the publisher gives the event loop back between one day's documents and the next (default `setImmediate`). A test counts it.
   */
  yieldToLoop?: () => Promise<void>;
  /** Card S1b: told the name and milliseconds of a unit whose synchronous stretch (built and hashed) took `SLOW_UNIT_MS` or more. */
  slow?: (unit: string, ms: number) => void;
  /** The threshold for `slow`, ms; tests lower it. Default `SLOW_UNIT_MS`. */
  slowMs?: number;
  /** Card w2-start: the threshold and the pause after a unit that reached it; a test lowers the one and counts the other. */
  pauseAfterMs?: number;
  pause?: () => Promise<void>;
  /** Card FI1: what the published copy holds that this node lacks is read before the first publish (restore.ts). */
  restorer?: { ensure(): Promise<void>; rebuilt?(day: string, source: string): boolean };
}

/** Card FI1: days of documents compared with the published copy after a take-over from another node. */
const VERIFY_DAYS = 3;

/** A document's data in a key order that does not depend on how it was built or read back. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

/** The day a front-page day or index document belongs to, or null (the meta, the calendar). */
const dayOfPath = (path: string): string | null => /(?:^|\/)days\/(\d{4}-\d{2}-\d{2})\/sources\//.exec(path)?.[1] ?? /(?:^|\/)index\/[^/]+__(\d{4}-\d{2}-\d{2})$/.exec(path)?.[1] ?? null;

const isDayDoc = (path: string): boolean => /(?:^|\/)days\/\d{4}-\d{2}-\d{2}\/sources\//.test(path);

const isIndexDoc = (path: string): boolean => /(?:^|\/)index\/[^/]+__\d{4}-\d{2}-\d{2}$/.test(path);

/**
 * Card FI1: the time of the read a day or index document was made from (ms), or null: a day document's page says it as `readAt`, an index
 * document says it itself. What is compared when two nodes made the same document: the later read stays.
 */
function readTimeOf(path: string, data: Record<string, unknown>): number | null {
  let at: unknown = data["readAt"];
  if (isDayDoc(path)) {
    try {
      at = (JSON.parse(String(data["page"])) as { readAt?: unknown }).readAt;
    } catch {
      at = null;
    }
  }
  const time = typeof at === "string" ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

/**
 * Card FI1: whether the published document is from a later read than ours, and so stays. Both times known: the later one. Otherwise `unknown`
 * says which way to lean: a document this node has just built is written (a page the published copy cannot date is older than a fresh read), one
 * it only holds unchanged is not (it would be its own last version put over whatever is there).
 */
export function publishedStays(path: string, ours: Record<string, unknown>, published: Record<string, unknown>, unknown: "write" | "leave"): boolean {
  const mine = readTimeOf(path, ours);
  const theirs = readTimeOf(path, published);
  if (mine !== null && theirs !== null) return theirs > mine;
  return unknown === "leave" || mine === null;
}

/** The published document with only its `firstSeen` corrected where ours is earlier for an address it already has; null when nothing changes. */
function publishedWithEarlier(path: string, ours: Record<string, unknown>, published: Record<string, unknown>): Record<string, unknown> | null {
  if (!isDayDoc(path)) return null;
  const { publishedAt: _at, ...theirs } = published;
  const merged = earlierFirstSeen(ours["firstSeen"], theirs["firstSeen"]);
  if (merged === null || typeof theirs["firstSeen"] !== "string") return null;
  const within: Record<string, string> = {};
  const known = JSON.parse(theirs["firstSeen"]) as Record<string, string>;
  for (const [url, at] of Object.entries(JSON.parse(merged) as Record<string, string>)) if (url in known) within[url] = at;
  const next = JSON.stringify(within);
  return canonical(JSON.parse(next)) === canonical(known) ? null : { ...theirs, firstSeen: next };
}

/** Two `firstSeen` maps (JSON strings) as one: per address the earlier sighting. */
export function earlierFirstSeen(local: unknown, published: unknown): string | null {
  const parse = (value: unknown): Record<string, string> | null => {
    if (typeof value !== "string") return null;
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : null;
    } catch {
      return null;
    }
  };
  const mine = parse(local);
  const theirs = parse(published);
  if (!mine || !theirs) return null;
  const merged: Record<string, string> = { ...mine };
  for (const [url, at] of Object.entries(theirs)) if (typeof at === "string" && (merged[url] === undefined || at < merged[url]!)) merged[url] = at;
  return JSON.stringify(merged);
}

/** Card S1c: the calendar's cells are built this many days of the archive at a time. */
export const CALENDAR_BATCH_DAYS = 30;

/** Card S1b: a unit that holds the event loop this long (ms) is said by name. */
export const SLOW_UNIT_MS = 250;

/**
 * Card w2-start: a unit that held the loop `PAUSE_AFTER_MS` or more is followed by a pause of `PAUSE_MS`, so that a request that came meanwhile is read and
 * answered before the next unit. A turn of the loop alone lets a request on by one step only, and a request takes several.
 */
export const PAUSE_AFTER_MS = 100;
export const PAUSE_MS = 25;
const pauseBriefly = (): Promise<void> => new Promise((done) => setTimeout(done, PAUSE_MS));

/** Card HB4: a source this node doesn't list stays in the published list while one of this many days has a published page of it. */
export const LISTED_DAYS = 7;

export interface PublishOutcome {
  written: number;
  unchanged: number;
  skipped?: string;
  /** Card PR1: something of it did not go (all of it, the calendar, the list of sources, or the comparison after a take-over): the rest is owed. */
  owed?: true;
}

/** Card PR1: how long after a publish that failed it is tried again: the first, second and third time, and every time from then on. */
export const PUBLISH_RETRY_MS = [5 * 60_000, 10 * 60_000, 20 * 60_000, 30 * 60_000] as const;

/** Card PR1: a mirror that stays broken is said again this long after it was last said, while the publish is owed. */
export const PUBLISH_SAY_AGAIN_MS = 24 * 60 * 60_000;

/** Card PR1: a publish that failed and has not gone since. `saidAt`: when this node last said so; null where it has not (one taken over with the job was said by the machine it failed on). */
interface PublishDebt {
  since: number;
  tries: number;
  nextAt: number;
  saidAt: number | null;
}

const hashOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 32);

export class FrontPagePublisher {
  readonly #deps: PublisherDeps;
  #running: Promise<PublishOutcome> | null = null;
  #again = false;
  /** Why the mirror was last said to be off: said once, and again only if the reason changes. */
  #offSaid: string | null = null;

  /** Card S1c: the calendar's cells, kept beside the published hashes. */
  readonly #cells: CalendarCells;
  /** Card FI1: set by a take-over from another node: the next publish compares the last days' documents with the published ones. */
  #verify = false;

  /** Card PR1: kept in `publish-owed.json` beside the hashes, so a restart owes it still. */
  #debt: PublishDebt | null;
  /** When the publish that is going said that it failed; null where it did not. */
  #saidNow: number | null = null;

  constructor(deps: PublisherDeps) {
    this.#deps = deps;
    this.#debt = this.#readDebt();
    this.#cells = new CalendarCells(join(dirname(deps.stateFile), "calendar-cells.json"));
  }

  /**
   * Publish whatever changed. One at a time: a call while one runs asks for one
   * more pass after it, so the last state is always the one published.
   */
  async publish(why: string): Promise<PublishOutcome> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    // Card PR1: no caller waits for this one, so whatever is thrown in it (the store, a day's file, a full disk) ends here, as a publish that failed: owed, and made again.
    this.#running = this.#publishOnce(why).catch((error: unknown) => this.#threw(why, error)).then((outcome) => this.#settle(outcome)).finally(() => {
      this.#running = null;
      if (this.#again) {
        this.#again = false;
        void this.publish(why);
      }
    });
    return this.#running;
  }

  /**
   * Card PR1: the minute's tick, asked only where this node has the page's job: a publish that failed is made again when its time has come. It is a publish like any other: what
   * stands here at this moment, compared with what is published.
   */
  tryOwed(): Promise<PublishOutcome> | null {
    if (this.#debt === null || this.busy || this.#nowMs() < this.#debt.nextAt) return null;
    const page = this.#deps.pageId;
    return this.publish(`again, after one that failed${page === undefined || page === "front" ? "" : `, page ${page}`}`);
  }

  /** Card PR1: whether a publish is owed; the page's job state says it on to the next holder. */
  owed(): boolean {
    return this.#debt !== null;
  }

  /** Card PR1: the last holder of the page's job owed a publish: this node does from now on, and its next tick tries. */
  owe(): void {
    if (this.#debt === null) this.#keepDebt({ since: this.#nowMs(), tries: 0, nextAt: this.#nowMs(), saidAt: null });
  }

  /** Every publish ends here: one that did not go in full is owed (its next try a little later each time), one that did settles it. The mirror switched off is neither. */
  #settle(outcome: PublishOutcome): PublishOutcome {
    const now = this.#nowMs();
    if (outcome.owed) {
      const tries = this.#debt?.tries ?? 0;
      // What fails without a word of its own (the comparison after a take-over) is said too once it has stood for a day.
      if (this.#debt !== null && this.#saidNow === null && now - (this.#debt.saidAt ?? this.#debt.since) >= PUBLISH_SAY_AGAIN_MS) this.#tryWarn("a publish of the page has not gone in full");
      this.#keepDebt({ since: this.#debt?.since ?? now, tries: tries + 1, nextAt: now + PUBLISH_RETRY_MS[Math.min(tries, PUBLISH_RETRY_MS.length - 1)]!, saidAt: this.#saidNow ?? this.#debt?.saidAt ?? null });
    } else if (outcome.skipped === undefined && this.#debt !== null) this.#keepDebt(null);
    this.#saidNow = null;
    return outcome;
  }

  /** Whether a failure is to be said: the first of a time of failing, and again a day after it was last said. */
  #sayDue(): boolean {
    const saidAt = this.#debt?.saidAt ?? null;
    return saidAt === null || this.#nowMs() - saidAt >= PUBLISH_SAY_AGAIN_MS;
  }

  #warn(msg: string): void {
    this.#saidNow = this.#nowMs();
    const debt = this.#debt;
    const since = debt === null ? "" : `; it is owed since ${new Date(debt.since).toISOString()}${debt.tries > 0 ? ` (${debt.tries} failed before)` : ""}`;
    this.#deps.record({ level: "warn", type: "front_page.publish_failed", msg: `${msg}${since}` });
  }

  /** The same, where nothing stands behind it: a store that fails can't take the event either, and that must end nothing. */
  #tryWarn(msg: string): void {
    try {
      this.#warn(msg);
    } catch {
      this.#saidNow = null;
    }
  }

  #threw(why: string, error: unknown): PublishOutcome {
    const msg = (error as Error | null)?.message ?? String(error);
    if (this.#sayDue()) this.#tryWarn(`the publish stopped (${why}): ${msg}`);
    return { written: 0, unchanged: 0, skipped: msg, owed: true };
  }

  #nowMs(): number {
    return (this.#deps.now ?? (() => new Date()))().getTime();
  }

  get #debtFile(): string {
    return join(dirname(this.#deps.stateFile), "publish-owed.json");
  }

  #readDebt(): PublishDebt | null {
    try {
      const { since, tries, nextAt, saidAt } = JSON.parse(readFileSync(this.#debtFile, "utf8")) as Partial<PublishDebt>;
      if (![since, tries, nextAt].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return null;
      // A clock that was ahead when it was written must not put the next try off for longer than the longest wait.
      return { since: since!, tries: tries!, nextAt: Math.min(nextAt!, this.#nowMs() + PUBLISH_RETRY_MS.at(-1)!), saidAt: typeof saidAt === "number" && Number.isFinite(saidAt) ? Math.min(saidAt, this.#nowMs()) : null };
    } catch {
      return null;
    }
  }

  #keepDebt(debt: PublishDebt | null): void {
    this.#debt = debt;
    try {
      if (debt === null) return rmSync(this.#debtFile, { force: true });
      writeFileSync(`${this.#debtFile}.tmp`, JSON.stringify(debt), { mode: 0o600 });
      renameSync(`${this.#debtFile}.tmp`, this.#debtFile);
    } catch {
      // It stands in memory; only a restart would forget it.
    }
  }

  /** Card HB4: a publish is going, or one more was asked for behind it. */
  get busy(): boolean {
    return this.#running !== null;
  }

  /**
   * Card FI1: the page's job came here from another node, which can have published documents of its own meanwhile. The next publish compares the last
   * days' day and index documents with what is published (reads counted), so the mini's hash file alone no longer leaves a poorer version in place.
   */
  handedOver(): void {
    this.#verify = true;
  }

  /**
   * Card J1d: the latest day this node has published a source's page for, by its own hash file; null before it has. A control mark for the job's state
   * (never the hashes).
   */
  publishedThrough(): string | null {
    const at = pagePath(this.#deps.pageId, "days/");
    let through: string | null = null;
    for (const path of Object.keys(this.#readState())) {
      if (!path.startsWith(at)) continue;
      const day = path.slice(at.length).split("/")[0]!;
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && (through === null || day > through)) through = day;
    }
    return through;
  }

  /** Every document the mirror should hold now, at the page's paths. */
  documents(): PublishedDoc[] {
    const page = this.#deps.pageId;
    return [...this.#units()].flatMap((unit) => unit.docs).map((doc) => ({ ...doc, path: pagePath(page, doc.path) }));
  }

  /**
   * Card S1/A: the documents in the units they are built in, in the order they were always in: the meta and the calendar, then one unit for each
   * day's sources, then one for each source's index of a day. `publish` builds and hashes one unit and gives the loop back before the next;
   * `documents()` joins them for the callers that want the list. The calendar or a day that has held the loop for `PAUSE_AFTER_MS` gives it back in the
   * middle, by a unit of its name with no documents.
   */
  *#units(): Generator<{ name: string; docs: PublishedDoc[] }> {
    const { files, store, block: blockOf } = this.#deps.page;
    const block = blockOf();
    if (!block) return;
    const now = (this.#deps.now ?? (() => new Date()))();
    const today = dayIn(block.timezone, now);
    const unfinished = this.#deps.unfinished?.() ?? new Set<string>();
    const sources = inOrder(block.sources, store.frontPageOrder());
    const sorting = this.#deps.sorting?.() ?? null;
    const meta: PublishedDoc[] = [
      {
        path: "frontPage/meta",
        data: {
          order: sources.map((s) => s.id),
          sources: sources.map((s) => ({ id: s.id, label: s.label })),
          today,
          nextRunAt: nextRunAt(block.hour, block.timezone, now),
          timezone: block.timezone,
          ...(this.#deps.pages ? { pages: this.#deps.pages() } : {}),
          ...(sorting !== null ? { sorting } : {}),
        },
      },
    ];
    yield { name: "meta", docs: meta };
    // Card S1b: the calendar is a unit of its own (it reads every day's output and index once), so the loop is given back before and after it.
    let from = today;
    for (let i = 0; i < 371; i++) from = dayBefore(from);
    const deps = { files, store, block: blockOf, runner: { refusalNote: this.#deps.refusalNote } } as unknown as FrontPageDeps;
    // Card S1c: the cells (one source on one day) are kept, and a cell is read again only when its output or index changed. Those that must be
    // built (the first publish after this change, a new day, a day whose output was rewritten) are built a batch of days at a time with the loop
    // given back between, so the one calendar document is then a pass over cells already in hand.
    const ids = block.sources.map((s) => s.id);
    const cells = this.#cells;
    const pauseAfter = this.#deps.pauseAfterMs ?? PAUSE_AFTER_MS;
    // `frontPageIndexSummary()`, this page's sources alone and one at a time: on a cold drive the one query held the loop for up to 1.7 s.
    const summary: ReturnType<typeof store.frontPageIndexSummary> = new Map();
    let since = performance.now();
    for (const id of ids) {
      summary.set(id, store.frontPageIndexSummaryOf(id));
      if (performance.now() - since < pauseAfter) continue;
      yield { name: "calendar", docs: [] };
      since = performance.now();
    }
    const window = { from, to: today };
    const onDisk = [...files.days()].reverse().filter((day) => day >= from && day <= today);
    for (let at = 0; at < onDisk.length; at += CALENDAR_BATCH_DAYS) {
      const batch = onDisk.slice(at, at + CALENDAR_BATCH_DAYS);
      const before = cells.computed;
      calendarDays(deps, ids, batch[0]!, batch[batch.length - 1]!, { cells, summary });
      if (cells.computed > before) yield { name: `calendar cells ${batch[0]}..${batch[batch.length - 1]}`, docs: [] };
    }
    const calendar = { from, to: today, today, days: calendarDays(deps, ids, from, today, { cells, summary }).filter(({ day }) => !unfinished.has(day)) };
    cells.save(window);
    yield { name: "calendar", docs: [{ path: "frontPage/calendar", data: calendar }] };

    // Each day there is an output for: every source as the page shows it that day, with its links' first sightings.
    for (const day of files.days()) {
      if (day > today || unfinished.has(day)) continue;
      const docs: PublishedDoc[] = [];
      since = performance.now();
      // One source at a time: a source's page is one document, read from its files and the store in one stretch.
      for (const source of sources) {
        if (performance.now() - since >= pauseAfter) {
          yield { name: `day ${day}`, docs: [] };
          since = performance.now();
        }
        const page = frontPageSources(deps, { ...block, sources: [source] }, day, { kind: "yesterday" })[0]!;
        if (!page.outputDay) continue;
        // Every address the page links, the narrative's too, so the hosted page can compare each of them with a visit.
        const linked = page.narrative.flat().flatMap((segment) => ("url" in segment ? [segment] : []));
        const urls = [...new Set([...page.articles, ...page.drudge.splash, ...page.drudge.rows.flat(), ...page.drudge.singles, ...linked].map((item) => item.url))];
        // An address the page has had every day has a row for each, anywhere in the store's file: after a start the first day published reads them all
        // from the drive, seconds of it. One address at a time, then. The page above is made already, and a read that ends meanwhile changes no first
        // sighting of its addresses: rows are only added, and a page's own were there before or with its output.
        const firstSeen: Record<string, string> = {};
        for (const url of urls) {
          if (performance.now() - since >= pauseAfter) {
            yield { name: `day ${day}`, docs: [] };
            since = performance.now();
          }
          const seen = store.frontPageFirstSeen(page.id, [url]).get(url);
          if (seen !== undefined) firstSeen[url] = seen;
        }
        docs.push({ path: `days/${day}/sources/${page.id}`, data: { day, source: page.id, page: JSON.stringify(page), firstSeen: JSON.stringify(firstSeen) } });
      }
      // A run of the day can have begun while the loop was given back: then nothing of the day, as above.
      if (docs.length > 0 && !this.#deps.unfinished?.().has(day)) yield { name: `day ${day}`, docs };
    }
    // The archive's index, for "compared to a date": the addresses each source's read numbered, per day.
    for (const source of block.sources) {
      for (const day of store.frontPageIndexDays(source.id)) {
        if (unfinished.has(day)) continue;
        yield {
          name: `index ${source.id} ${day}`,
          docs: [
            {
              path: `index/${source.id}__${day}`,
              data: { source: source.id, day, urls: [...store.frontPageIndexed(source.id, day)], readAt: files.readCapture(day, source.id)?.capturedAt ?? store.frontPageReadAt(source.id, day) },
            },
          ],
        };
      }
    }
  }

  async #publishOnce(why: string): Promise<PublishOutcome> {
    // Card PR1: said when a publish begins to fail and once a day after, not at every try; `owed` once anything of this one did not go.
    const due = this.#sayDue();
    const owed: { owed?: true } = {};
    const failed = (msg: string): void => {
      owed.owed = true;
      if (due) this.#warn(msg);
    };
    let writer: PublishWriter | { off: string };
    try {
      writer = await this.#deps.writer();
    } catch (error) {
      failed(`the mirror could not start: ${(error as Error).message}`);
      return { written: 0, unchanged: 0, skipped: (error as Error).message, ...owed };
    }
    /**
     * Off: one line saying why, the first time (at start), not one per run, so
     * "never ran" is in the store as itself and not as silence. 8 October 2026.
     */
    if ("off" in writer) {
      if (this.#offSaid !== writer.off) {
        this.#offSaid = writer.off;
        this.#deps.record({ level: "info", type: "front_page.publish_off", msg: `the hosted mirror is not published: ${writer.off}` });
      }
      return { written: 0, unchanged: 0, skipped: writer.off };
    }
    this.#offSaid = null;

    // Card FI1: before the first publish, what the published copy holds that this node lacks.
    await this.#deps.restorer?.ensure();
    const state = this.#readState();
    // Card S1/A: one unit at a time (a day's sources, a source's index of a day), each hashed as it is built and dropped unless it changed, and the
    // loop given back between units: a start used to hold it for the whole archive (about 30 s on the mini). The documents and hashes are the same.
    const page = this.#deps.pageId;
    const changed: { doc: PublishedDoc; hash: string }[] = [];
    // Card FI1: after a take-over from another node, the unchanged documents of the last days, to be compared with the published ones.
    const kept: { doc: PublishedDoc; hash: string }[] = [];
    const verifyFrom = this.#verify ? this.#verifyFrom() : null;
    let total = 0;
    // Card S1c: the turn is shared with every other publisher, so two units never run in one loop iteration; the first waits its turn too.
    const yieldToLoop = this.#deps.yieldToLoop ?? nextTurn;
    await yieldToLoop();
    let stretch = performance.now();
    for (const unit of this.#units()) {
      for (const built of unit.docs) {
        const doc = { ...built, path: pagePath(page, built.path) };
        const hash = hashOf(doc.data);
        total += 1;
        if (state[doc.path] !== hash) changed.push({ doc, hash });
        else if (verifyFrom !== null) {
          const day = dayOfPath(doc.path);
          if (day !== null && day >= verifyFrom) kept.push({ doc, hash });
        }
      }
      // Card S1b: the synchronous stretch since the loop was last given back: this unit built and hashed.
      const took = Math.round(performance.now() - stretch);
      if (took >= (this.#deps.slowMs ?? SLOW_UNIT_MS)) this.#deps.slow?.(unit.name, took);
      await yieldToLoop();
      if (took >= (this.#deps.pauseAfterMs ?? PAUSE_AFTER_MS)) await (this.#deps.pause ?? pauseBriefly)();
      stretch = performance.now();
    }
    // Card PG1: a day's page of a source whose output was rebuilt from the published page is never written back: the rebuild lacks what the mirror did
    // not carry (the real model, the budget), so the published page stays, whatever the two read times say. Its hash is kept as settled, so a later
    // read made here (a different output) is a change and is written.
    const rebuilt = this.#deps.restorer?.rebuilt;
    const isRebuilt = (doc: PublishedDoc): boolean => {
      if (!rebuilt || !isDayDoc(doc.path)) return false;
      try {
        const shown = JSON.parse(String(doc.data["page"])) as { outputDay?: unknown };
        return typeof shown.outputDay === "string" && rebuilt.call(this.#deps.restorer, shown.outputDay, String(doc.data["source"]));
      } catch {
        return false;
      }
    };
    const settled: { path: string; hash: string }[] = [];
    let heldBack = 0;
    for (let i = changed.length - 1; i >= 0; i--) {
      if (!isRebuilt(changed[i]!.doc)) continue;
      settled.push({ path: changed[i]!.doc.path, hash: changed[i]!.hash });
      changed.splice(i, 1);
      heldBack += 1;
    }
    for (let i = kept.length - 1; i >= 0; i--) if (isRebuilt(kept[i]!.doc)) kept.splice(i, 1);
    // Card J1c: the calendar is merged with the published one before it is written (a node with only some days never drops the others).
    const calendarAt = pagePath(page, "frontPage/calendar");
    const at = changed.findIndex(({ doc }) => doc.path === calendarAt);
    if (at >= 0 && writer.read) {
      try {
        const merged = mergeCalendar(changed[at]!.doc.data as CalendarDoc & Record<string, unknown>, (await writer.read(calendarAt)) as CalendarDoc | null, this.#notWhole());
        const hash = hashOf(merged);
        if (state[calendarAt] === hash) changed.splice(at, 1);
        else changed[at] = { doc: { path: calendarAt, data: merged }, hash };
      } catch (error) {
        // Not written rather than written from a partial window; the other documents go, and the calendar lags until it can be read.
        changed.splice(at, 1);
        failed(`the calendar was not written (${why}): the published one could not be read (${(error as Error).message})`);
      }
    }
    // Card HB4: a source only the other machine lists stays in the published list and order while the last days hold a page of it.
    const metaAt = pagePath(page, "frontPage/meta");
    const metaIn = changed.findIndex(({ doc }) => doc.path === metaAt);
    if (metaIn >= 0 && writer.read) {
      try {
        const data = await this.#withListedThere(changed[metaIn]!.doc.data, metaAt, writer.read.bind(writer));
        const hash = hashOf(data);
        if (state[metaAt] === hash) changed.splice(metaIn, 1);
        else changed[metaIn] = { doc: { path: metaAt, data }, hash };
      } catch (error) {
        changed.splice(metaIn, 1);
        failed(`the list of sources was not written (${why}): the published one could not be read (${(error as Error).message})`);
      }
    }
    // Card FI1: a day document never goes out with a later sighting of an address than the published one has, and after a take-over the last days'
    // documents are compared with the published ones, so what the other node wrote poorer is written again. Reads are counted and said.
    let compared = 0;
    // Documents left as published because the published one is from a later read, and ones settled (nothing to write) whose hash is kept.
    let later = 0;
    let verified = verifyFrom === null;
    if (writer.read) {
      const read = writer.read.bind(writer);
      for (let i = changed.length - 1; i >= 0; i--) {
        const { doc, hash: built } = changed[i]!;
        if (!isDayDoc(doc.path) && !isIndexDoc(doc.path)) continue;
        try {
          compared += 1;
          const published = await read(doc.path);
          if (published && publishedStays(doc.path, doc.data, published, "write")) {
            // The other node read later: its page stays, with at most its `firstSeen` corrected.
            later += 1;
            const keep = publishedWithEarlier(doc.path, doc.data, published);
            if (keep === null) {
              changed.splice(i, 1);
              settled.push({ path: doc.path, hash: built });
            } else changed[i] = { doc: { path: doc.path, data: keep }, hash: built };
            continue;
          }
          const merged = published && isDayDoc(doc.path) ? earlierFirstSeen(doc.data["firstSeen"], published["firstSeen"]) : null;
          if (merged === null || merged === doc.data["firstSeen"]) continue;
          const data = { ...doc.data, firstSeen: merged };
          const hash = hashOf(data);
          if (state[doc.path] === hash) changed.splice(i, 1);
          else changed[i] = { doc: { path: doc.path, data }, hash };
        } catch (error) {
          // Card FI2: the published one could not be read to be compared (a failed read, not an absent document: that is `null` above and goes out). Ours is not written: it may be
          // older than what the other node has there, and it would go over it. It stays unwritten (its hash is not kept), and the publish is owed: PR1 makes it again.
          changed.splice(i, 1);
          failed(`${doc.path} was not written (${why}): the published one could not be read to compare it (${(error as Error).message})`);
        }
      }
      if (verifyFrom !== null) {
        verified = true;
        for (const { doc, hash } of kept) {
          try {
            compared += 1;
            const published = await read(doc.path);
            if (!published) {
              changed.push({ doc, hash });
              continue;
            }
            if (publishedStays(doc.path, doc.data, published, "leave")) {
              later += 1;
              const keep = publishedWithEarlier(doc.path, doc.data, published);
              if (keep !== null) changed.push({ doc: { path: doc.path, data: keep }, hash });
              continue;
            }
            const { publishedAt: _at, ...theirs } = published;
            let data = doc.data;
            if (isDayDoc(doc.path)) {
              const merged = earlierFirstSeen(doc.data["firstSeen"], theirs["firstSeen"]);
              if (merged !== null) data = { ...doc.data, firstSeen: merged };
            }
            if (canonical(data) !== canonical(theirs)) changed.push({ doc: { path: doc.path, data }, hash: hashOf(data) });
          } catch {
            verified = false;
            // Compared again at the next try; nothing is said of it, as before.
            owed.owed = true;
          }
        }
      }
    }
    // Card PR1: the end of a time of failing is said with the publish that went in full.
    const debt = this.#debt;
    const through = debt !== null && !owed.owed ? `; it was owed since ${new Date(debt.since).toISOString()}${debt.tries > 0 ? ` (${debt.tries} failed)` : ""}` : "";
    const said = `${heldBack > 0 ? `; ${heldBack} rebuilt pages left as published` : ""}${compared > 0 ? `; ${compared} published documents read to compare` : ""}${later > 0 ? `, ${later} left as published (a later read there)` : ""}${through}`;
    if (changed.length === 0) {
      if (verified) this.#verify = false;
      if (settled.length > 0) {
        for (const { path, hash } of settled) state[path] = hash;
        this.#writeState(state);
      }
      // A publish that found nothing to write says so, so it is not mistaken for one that never ran.
      this.#deps.record({ level: "info", type: "front_page.published", msg: `0 documents written, ${total} unchanged (${why}); 0 days of pages${said}` });
      return { written: 0, unchanged: total, ...owed };
    }
    try {
      // The time a document was published is not part of what it says, so it is added after hashing.
      const publishedAt = (this.#deps.now ?? (() => new Date()))().toISOString();
      await writer.write(changed.map(({ doc }) => ({ path: doc.path, data: { ...doc.data, publishedAt } })));
    } catch (error) {
      failed(`${changed.length} documents not published (${why}): ${(error as Error).message}`);
      return { written: 0, unchanged: total - changed.length, skipped: (error as Error).message, ...owed };
    }
    for (const { doc, hash } of changed) state[doc.path] = hash;
    for (const { path, hash } of settled) state[path] = hash;
    this.#writeState(state);
    if (verified) this.#verify = false;
    const daysAt = pagePath(this.#deps.pageId, "days/");
    const days = new Set(changed.filter(({ doc }) => doc.path.startsWith(daysAt)).map(({ doc }) => doc.path.slice(daysAt.length).split("/")[0]));
    this.#deps.record({
      level: "info",
      type: "front_page.published",
      msg:
        `${changed.length} documents written, ${total - changed.length} unchanged (${why}); ${days.size} ${days.size === 1 ? "day" : "days"} of pages` +
        said,
    });
    return { written: changed.length, unchanged: total - changed.length, ...owed };
  }

  /** Card HB4: this node's list of sources, with each one the published list has besides that has a published page in the last `LISTED_DAYS` days, at its place there. */
  async #withListedThere(ours: Record<string, unknown>, at: string, read: NonNullable<PublishWriter["read"]>): Promise<Record<string, unknown>> {
    const published = await read(at);
    const listed = Array.isArray(published?.["sources"]) ? (published["sources"] as unknown[]) : [];
    const own = ours["order"] as string[];
    const kept: { id: string; label: string }[] = [];
    for (const entry of listed) {
      const { id, label } = (entry ?? {}) as { id?: unknown; label?: unknown };
      if (typeof id !== "string" || !/^[a-z0-9_-]+$/i.test(id) || typeof label !== "string" || own.includes(id)) continue;
      let day = String(ours["today"]);
      for (let i = 0; i < LISTED_DAYS; i++, day = dayBefore(day)) {
        if ((await read(pagePath(this.#deps.pageId, `days/${day}/sources/${id}`))) === null) continue;
        kept.push({ id, label });
        break;
      }
    }
    if (kept.length === 0) return ours;
    const there = Array.isArray(published?.["order"]) ? (published["order"] as unknown[]).filter((id) => own.includes(id as string) || kept.some((k) => k.id === id)) : [];
    // A kept source the published order doesn't name goes last, not to the front of the list.
    const merged = withOwn(own, there as string[]);
    const order = [...merged, ...kept.map((k) => k.id).filter((id) => !merged.includes(id))];
    const all = [...(ours["sources"] as { id: string; label: string }[]), ...kept];
    return { ...ours, order, sources: order.map((id) => all.find((s) => s.id === id)!) };
  }

  /** Card HB4: the last week's days that lack an output of some source here. */
  #notWhole(): Set<string> {
    const { files, block: blockOf } = this.#deps.page;
    const block = blockOf();
    const out = new Set<string>();
    if (!block) return out;
    let day = dayIn(block.timezone, (this.#deps.now ?? (() => new Date()))());
    for (let i = 0; i < 7; i++, day = dayBefore(day)) if (!block.sources.every((source) => files.readOutput(day, source.id))) out.add(day);
    return out;
  }

  /** The first day compared after a take-over: today's and the days before it, `VERIFY_DAYS` in all. */
  #verifyFrom(): string {
    const block = this.#deps.page.block();
    let day = dayIn(block?.timezone ?? ownZone(), (this.#deps.now ?? (() => new Date()))());
    for (let i = 1; i < VERIFY_DAYS; i++) day = dayBefore(day);
    return day;
  }

  #readState(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.#deps.stateFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  #writeState(state: Record<string, string>): void {
    writeFileSync(this.#deps.stateFile, JSON.stringify(state), { mode: 0o600 });
  }
}

/** A front-page document's path as another page publishes it (plan 6ad784c); the front page's unchanged. */
export function pagePath(page: string | undefined, path: string): string {
  if (page === undefined || page === "front") return path;
  if (path === "frontPage/meta") return `pages/${page}`;
  if (path === "frontPage/calendar") return `pages/${page}/calendar/current`;
  return `pages/${page}/${path}`;
}

/** A batched commit's limits, under Firestore's 500 writes and 10 MiB a request. */
export const BATCH_MAX_WRITES = 400;
export const BATCH_MAX_BYTES = 8 * 1024 * 1024;

/** A document's size as a write carries it, near enough: its path and its data as JSON. */
const sizeOfDoc = (doc: PublishedDoc) => Buffer.byteLength(doc.path) + Buffer.byteLength(JSON.stringify(doc.data));

/**
 * The documents in commit-sized batches, in order: at most BATCH_MAX_WRITES
 * each and BATCH_MAX_BYTES in all. A document larger than that alone is a
 * batch of its own (Firestore's 1 MiB document cap is the publisher's to
 * keep). bmoreTGIF's issue 9, 76 documents with its pictures, was one batch
 * over 10 MiB and refused whole (23 October 2026).
 */
export function batchesOf(docs: readonly PublishedDoc[], maxWrites = BATCH_MAX_WRITES, maxBytes = BATCH_MAX_BYTES): PublishedDoc[][] {
  const batches: PublishedDoc[][] = [];
  let current: PublishedDoc[] = [];
  let bytes = 0;
  for (const doc of docs) {
    const size = sizeOfDoc(doc);
    if (current.length > 0 && (current.length >= maxWrites || bytes + size > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(doc);
    bytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * The Firestore writer: the Admin SDK on the service account key the daemon
 * reads and nobody else does. Batches under Firestore's limits by count and
 * by bytes (batchesOf).
 */
export async function firestoreWriter(options: { projectId: string; credential: Record<string, unknown> }): Promise<PublishWriter> {
  const { cert, initializeApp, getApps } = await import("firebase-admin/app");
  const { restFirestore } = await import("../net/firestore-rest.ts");
  const name = `front-page-${options.projectId}`;
  const app = getApps().find((a) => a.name === name) ?? initializeApp({ credential: cert(options.credential as never), projectId: options.projectId }, name);
  const db = restFirestore(app, options.credential);
  return {
    async write(docs) {
      for (const docsOfBatch of batchesOf(docs)) {
        const batch = db.batch();
        for (const doc of docsOfBatch) batch.set(db.doc(doc.path), doc.data);
        await batch.commit();
      }
    },
    async read(path) {
      const snapshot = await db.doc(path).get();
      return snapshot.exists ? (snapshot.data() as Record<string, unknown>) : null;
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += BATCH_MAX_WRITES) {
        const batch = db.batch();
        for (const path of paths.slice(i, i + BATCH_MAX_WRITES)) batch.delete(db.doc(path));
        await batch.commit();
      }
    },
  };
}
