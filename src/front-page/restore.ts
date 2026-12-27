/**
 * Card FI1: a node that takes a page's job with less than the last holder had reads what was published, once, before its first run or publish.
 *
 * A page made on the other node was poorer than the mini's: `front_page_index` was empty there, so every first sighting was that node's own first
 * read ("new" wrongly marked, no comparison with yesterday); a saved order it did not have went back to the config's order on publish; and it had no
 * capture of yesterday, so the model had no background. The hosted copy already holds most of it (the per-source index documents, the meta's order,
 * the day's page), so this reads those, and adds what is missing here:
 *
 *   - the index of the last `WINDOW_DAYS` days, for each (source, day) this node has none for: `index/<source>__<day>`, one read each, kept with
 *     INSERT OR IGNORE so a first sighting is only ever moved earlier;
 *   - the saved order, when this node has none: the meta's `order`;
 *   - a background for a source with no capture of its own before today: yesterday's published page (or the day before's), its readable lines. In
 *     memory only; a capture of the node's own always wins.
 *
 * Reads are counted and said in one event, `front_page.restored`. After a take-over from another node (`again`) the window is shorter and the same
 * rules apply. No picture, no article text and nothing but what the hosted page already shows is read or kept.
 *
 * Card PG1 (CP2 finding 3, 23 December 2026): after the other node made the pages for days (the mini was off three), this node's own page was its last
 * one from before, and the day's outputs were not there for its calendar, its "compared to" or its publish. So, after a take-over (or on a node that
 * never published this page), each (source, day) of the last `OUTPUT_DAYS` that has no output here is rebuilt from the published page of that day
 * (`days/<day>/sources/<source>`, the page as it was shown), written as the day's `output.json` with a run row `ok`, and the day is thereby read: the
 * job's catch-up finds it attempted and reads nothing of it again. No site is visited. A day this node attempted itself (a row that is not `skipped`)
 * is left as it is, and an output of its own is never overwritten. The model's background is the newer of this node's last capture and the published
 * page: a capture from before the outage no longer shadows yesterday's.
 */
import { dayBefore, dayIn, type Capture, type FrontLink, type FrontPageFiles, type Output } from "./files.ts";
import { LANGUAGE_NAMES } from "./model.ts";
import { pagePath, type PublishWriter } from "./publish.ts";
import { reachOf } from "../policy/reach.ts";
import type { FrontPageConfig } from "../config/schema.ts";
import type { Store } from "../store/index.ts";
import type { RecordedEvent } from "../registry/index.ts";
import { plainWhy } from "../failing/names.ts";

/** The days of index read on the first restore: a link still listed after a fortnight is rare, and a fortnight of one source is 14 documents. */
export const WINDOW_DAYS = 14;
/** And after a take-over from another node: the days that node can have made (a week; card PG1, after a three-day absence of the mini). */
export const HANDED_OVER_DAYS = 7;
/** Card PG1: the `model` of an output rebuilt from a published page: what marks it as one, in the file itself, so a restart does not forget it. */
export const RESTORED_MODEL = "the published copy";
/** Card PG1: the days of outputs rebuilt from the published pages after a take-over; the archive's own retention is longer. */
export const OUTPUT_DAYS = 7;
/** Card PG2: how long the one page waits for a restore that is owed. */
export const PENDING_MAX_MS = 30 * 60_000;
/** Card HB4: after a take-over whose restore failed or left sources of the day out (the other node's publish came later), it is tried again after each of these waits, two hours in all; then this node makes what is missing itself. */
export const RETRY_MS = [1, 2, 4, 8, 15, 30, 60].map((minutes) => minutes * 60_000);
/** And after a look that could not read the copy (the line is out, or the store): these looks don't count towards the two hours, and what can't be read can't be published to either. */
const UNREAD_MAX_MS = 15 * 60_000;
/**
 * Card HB4, closing 2: a copy that cannot be read although this machine's line is up (an authority or a rule error, or only the store away) for this long
 * counts as given up: the missing part is made here. Looks that fail because this machine's own line is out don't count: that time stands still.
 */
export const UNREAD_GIVE_UP_MS = 4 * 3_600_000;
/** A failed restore is said once in this long, though it is tried at every run. */
const WARN_EVERY_MS = 3_600_000;
/** How many days back a missing background looks for a published page. */
const BACKGROUND_DAYS = 3;

export interface RestoreDeps {
  store: Pick<Store, "frontPageIndexDays" | "frontPageOrder" | "setFrontPageOrder" | "restoreFrontPageIndex" | "latestFrontPageRun" | "startFrontPageRun" | "finishFrontPageRun">;
  files: Pick<FrontPageFiles, "latestCaptureBefore" | "readOutput" | "writeOutput">;
  block: () => FrontPageConfig | null;
  /** The mirror's writer, or why it is off. A writer that cannot read, or is off, restores nothing. */
  writer: () => Promise<PublishWriter | { off: string }>;
  record: (event: RecordedEvent) => void;
  pageId?: string;
  now?: () => Date;
  /** Whether this node has never published this page: its order is then the store's seed, not one the owner saved. */
  neverPublished?: () => boolean;
}

const PAGE = "front";

/** A new take-over came while an older restore was still reading: what it read may be older than what the new one writes, so it stops. */
class Superseded extends Error {}

export class FrontPageRestorer {
  readonly #deps: RestoreDeps;
  #done: Promise<void> | null = null;
  #warnedAt: number | null = null;
  #days = WINDOW_DAYS;
  #completed = false;
  /** Card PG2: nothing to restore from here (no page block, the mirror off or unable to read): a restore is not owed. Cleared by a new take-over. */
  #cannot = false;
  #pendingSince: number | null = null;
  /** A take-over from another node: what it published last is the order to go on with. */
  #handedOver = false;
  readonly #background = new Map<string, Capture>();
  /** Card HB4: from a take-over until the day is whole here or the tries are used up. `unread`: the looks in a row that could not read the copy. */
  #owed: { day: string; tries: number; unread: number; nextAt: number | null; busy: boolean; unreadMs: number; lastUnreadAt: number | null; wait: number } | null = null;
  /** Card HB4: which take-over it is; a read begun under an older one is dropped. */
  #term = 0;
  /** Card HB4: this node's own order at the take-over, until the published one was taken; null when none is to be taken. */
  #orderWas: string | null = null;
  /** Card HB4: why the last look could not read the copy. */
  #unread: string | null = null;
  /** Card HB4: whether that look failed because this machine's own line was out. */
  #unreadLine = false;
  /** Card HB4: whether the last look had nothing to read with (the mirror off, or one that only writes). */
  #noReader = false;
  /** Card HB4: the day of the last take-over's debt, kept until the day is over: the one page's rebuild rule is for such a day. */
  #handedOverDay: string | null = null;
  /** Card HB4: told when sources came in from the published copy (a `#fill` that found some): the one page is rebuilt once. */
  onRestored: (() => void) | null = null;

  constructor(deps: RestoreDeps) {
    this.#deps = deps;
  }

  /**
   * Done once per take-over, when it was completed: every caller waits for the same read. One that failed, or found the mirror off (or unable to
   * read) at that moment, is tried again at the next call, and its warning is said at most once an hour. Never throws.
   */
  ensure(): Promise<void> {
    if (this.#done) return this.#done;
    const attempt = this.#run().then(
      (completed) => {
        if (!completed && this.#done === attempt) this.#done = null;
        if (this.#done === attempt) this.#completed = completed;
      },
      (error: unknown) => {
        // Card HB4: who waited for the older take-over's restore waits for the new one's.
        if (error instanceof Superseded) return this.ensure();
        if (this.#done === attempt) this.#done = null;
        this.#couldNotRead(error);
      },
    );
    this.#done = attempt;
    return attempt;
  }

  /**
   * Card PG2: a restore is owed and not done: this node took the page over (or never published it), and what the other node made is not here yet. Only for
   * `PENDING_MAX_MS` from the first ask: a mirror that cannot be read does not hold anything back for ever.
   */
  pending(): boolean {
    if (this.#completed || this.#cannot || !(this.#handedOver || this.#deps.neverPublished?.() === true)) return false;
    // Asked: the restore is started if nothing has, and a mirror that is off or cannot read says so, which ends the wait.
    void this.ensure();
    const now = this.#now().getTime();
    this.#pendingSince ??= now;
    return now - this.#pendingSince < PENDING_MAX_MS;
  }

  /** Card HB3: the restore of this take-over has been completed (not failed, not still reading, not asked for again by a new take-over). */
  completed(): boolean {
    return this.#completed;
  }

  /** Card PG1: whether the output a page shows for (day, source) is one rebuilt from the published page, and not a read made here. */
  rebuilt(day: string, source: string): boolean {
    return this.#deps.files.readOutput(day, source)?.model === RESTORED_MODEL;
  }

  /** A take-over from another node: the next `ensure` restores what that node made. */
  again(): void {
    this.owe();
    this.#orderWas = this.#deps.store.frontPageOrder(this.#orderPage).join("\n");
  }

  /** Card HB4: what another node made of today isn't here: from a take-over, or found so after a restart (then the order was taken before it). */
  owe(): void {
    this.#term += 1;
    this.#orderWas = null;
    this.#days = HANDED_OVER_DAYS;
    this.#handedOver = true;
    this.#done = null;
    this.#completed = false;
    this.#cannot = false;
    this.#pendingSince = null;
    const zone = this.#deps.block()?.timezone;
    this.#owed = zone === undefined ? null : { day: dayIn(zone, this.#now()), tries: 0, unread: 0, nextAt: null, busy: false, unreadMs: 0, lastUnreadAt: null, wait: 0 };
    this.#handedOverDay = this.#owed?.day ?? null;
  }

  /** Card HB4: the day this node took over and was owed sources of; null before any. */
  handedOverDay(): string | null {
    return this.#handedOverDay;
  }

  /**
   * Card HB4: how the day was given up on. `why`: the copy could not be read here, in plain words; null where it was read and did not have it. `hours`: how
   * long it was asked for.
   */
  gaveUp(): { why: string | null; hours: 2 | 4 } {
    if (this.#unread !== null) return { why: plainWhy(this.#unread), hours: 4 };
    return { why: this.#noReader ? "reading it is switched off on this machine" : null, hours: 2 };
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  /** The copy's reader, or null where there is none; a read that ends after a newer take-over is dropped. */
  async #reader(): Promise<NonNullable<PublishWriter["read"]> | null> {
    const term = this.#term;
    const writer = await this.#deps.writer();
    this.#noReader = "off" in writer || !writer.read;
    if ("off" in writer || !writer.read) return null;
    const read = writer.read.bind(writer);
    return async (path) => {
      if (term !== this.#term) throw new Superseded();
      const data = await read(path);
      if (term !== this.#term) throw new Superseded();
      return data;
    };
  }

  #couldNotRead(error: unknown): void {
    this.#unreadLine = reachOf(error) === "never_reached";
    this.#unread = this.#unreadLine ? "this machine's line was down" : (error as Error).message;
    const now = this.#now().getTime();
    if (this.#warnedAt !== null && now - this.#warnedAt < WARN_EVERY_MS) return;
    this.#warnedAt = now;
    this.#deps.record({ level: "warn", type: "front_page.restored", msg: `${this.#label()}the published copy could not be read to restore from (${this.#unread}); it is tried again` });
  }

  /** Card HB4: the day of which it isn't known yet that all another node made is here; null when nothing is owed. */
  owedDay(): string | null {
    return this.#owed?.day ?? null;
  }

  /**
   * Card HB4, asked at each tick while a day is owed: `missing` are its sources that another node read well and that have no output here. None, and the restore
   * completed: done. Else tried again after the next of `RETRY_MS` (only what is missing, where the restore itself was completed). True once the tries are used
   * up, the last look a moment ago, until `settle`. A look that could not read the copy is no try: it is asked again after a growing wait of its own.
   */
  tryAgain(missing: readonly string[]): boolean {
    const owed = this.#owed;
    if (!owed || owed.busy) return false;
    if (this.#completed && missing.length === 0) {
      this.#owed = null;
      return false;
    }
    const now = this.#now().getTime();
    if (owed.nextAt === null) {
      // The first ask starts the restore itself, if nothing else has; the waits begin here.
      owed.nextAt = now + RETRY_MS[0]!;
      if (!this.#completed) void this.ensure();
      return false;
    }
    if (owed.tries >= RETRY_MS.length) return true;
    if (now < owed.nextAt) return false;
    owed.busy = true;
    this.#unread = null;
    void (this.#completed ? this.#fill(owed.day, missing, owed.tries + 1) : this.ensure()).finally(() => {
      owed.busy = false;
      if (this.#unread !== null) {
        // What the time since the last failed look may count for: no more than the wait planned after it, or a machine's sleep would count as looking.
        const planned = owed.wait;
        owed.wait = Math.min(UNREAD_MAX_MS, 60_000 * 2 ** owed.unread);
        owed.nextAt = now + owed.wait;
        owed.unread += 1;
        // Closing 2: with this machine's line up the time of looks that fail in a row counts; with it out, it stands still (and starts again after).
        if (this.#unreadLine) owed.lastUnreadAt = null;
        else {
          const at = this.#now().getTime();
          if (owed.lastUnreadAt !== null) owed.unreadMs += Math.min(planned, at - owed.lastUnreadAt);
          owed.lastUnreadAt = at;
          if (owed.unreadMs >= UNREAD_GIVE_UP_MS) owed.tries = RETRY_MS.length;
        }
        return;
      }
      owed.unread = 0;
      owed.unreadMs = 0;
      owed.lastUnreadAt = null;
      owed.tries += 1;
      owed.nextAt = now + (RETRY_MS[owed.tries] ?? 0);
    });
    return false;
  }

  /** Card HB4: nothing more is waited for: this node makes what is missing. */
  settle(): void {
    this.#owed = null;
  }

  /** Card HB4: the owed day is over with `missing` still not here. Said once; a day gone is not repaired. */
  dayOver(missing: readonly string[]): void {
    const day = this.#owed?.day;
    this.#owed = null;
    if (day === undefined || missing.length === 0) return;
    this.#deps.record({ level: "warn", type: "front_page.restore_gave_up", msg: `${this.#label()}${day} ended before the other machine's page of ${missing.join(", ")} was here${this.#unread === null ? "" : ` (the published copy could not be read: ${this.#unread})`}; that day is left as it is here` });
  }

  /** The missing sources of one day, from the published copy: their index and their page. A read that fails is the next try's. */
  async #fill(day: string, missing: readonly string[], tries: number): Promise<void> {
    try {
      const read = await this.#reader();
      if (read === null) return;
      const found: string[] = [];
      for (const source of missing) {
        if (!this.#deps.store.frontPageIndexDays(source).includes(day)) await this.#index(read, source, day);
        if ((await this.#output(read, source, day)) === "rebuilt") found.push(source);
      }
      if (found.length > 0) {
        this.#deps.record({ level: "info", type: "front_page.restored", msg: `${this.#label()}restored from the published copy at try ${tries} after the take-over: ${found.join(", ")} of ${day}` });
        this.onRestored?.();
      }
    } catch (error) {
      if (!(error instanceof Superseded)) this.#couldNotRead(error);
    }
  }

  /** One source's index of a day, from its published document: how many addresses were new, or null where there is no such document. */
  async #index(read: NonNullable<PublishWriter["read"]>, source: string, day: string): Promise<number | null> {
    const doc = await read(pagePath(this.#deps.pageId, `index/${source}__${day}`));
    const urls = Array.isArray(doc?.["urls"]) ? (doc!["urls"] as unknown[]).filter((u): u is string => typeof u === "string") : [];
    if (urls.length === 0) return null;
    const readAt = typeof doc?.["readAt"] === "string" && doc["readAt"] ? (doc["readAt"] as string) : `${day}T12:00:00.000Z`;
    return this.#deps.store.restoreFrontPageIndex(day, source, urls, readAt);
  }

  /** Card PG1: one source's page of a day as an output here. `own`: this node attempted the day itself, and it is left as it is. */
  async #output(read: NonNullable<PublishWriter["read"]>, source: string, day: string): Promise<"rebuilt" | "own" | "none"> {
    const row = this.#deps.store.latestFrontPageRun(source, day);
    if (row && row.state !== "skipped") return "own";
    const doc = await read(pagePath(this.#deps.pageId, `days/${day}/sources/${source}`));
    const output = outputFromPage(doc?.["page"], source, day);
    if (output === null) return "none";
    // Card HB4: asked again right before it is written: a Refresh can have read the source while the copy was read, and what was read here stays.
    const now = this.#deps.store.latestFrontPageRun(source, day);
    if ((now && now.state !== "skipped") || this.#deps.files.readOutput(day, source)) return "own";
    this.#deps.files.writeOutput(day, output);
    const at = output.generatedAt;
    if (now) this.#deps.store.finishFrontPageRun(now.id, { state: "ok", reason: `restored from the published copy (${now.reason ?? "read elsewhere"})`, woke: false, finished_at: at });
    else {
      const id = this.#deps.store.startFrontPageRun(source, day, at, null);
      this.#deps.store.finishFrontPageRun(id, { state: "ok", reason: "restored from the published copy", woke: false, finished_at: at });
    }
    return "rebuilt";
  }

  /** The published page's lines as yesterday's background for a source that has no capture of its own, or null. */
  background(source: string): Capture | null {
    return this.#background.get(source) ?? null;
  }

  /** Card OR1: whose saved order this is. The store takes an order without a page as the front page's, and Local news's restore wrote its own sources there. */
  get #orderPage(): string {
    return this.#deps.pageId ?? PAGE;
  }

  #label(): string {
    return this.#deps.pageId && this.#deps.pageId !== PAGE ? `page ${this.#deps.pageId}: ` : "";
  }

  /** Whether the restore was completed: false where there was nothing to read from (no block, the mirror off or unable to read), to be tried again. */
  async #run(): Promise<boolean> {
    const block = this.#deps.block();
    this.#cannot = false;
    if (!block) return false;
    const read = await this.#reader();
    if (read === null) {
      this.#cannot = true;
      return false;
    }
    const page = this.#deps.pageId;
    const now = this.#now();
    const today = dayIn(block.timezone, now);
    const days: string[] = [];
    for (let day = today, i = 0; i < this.#days; i++, day = dayBefore(day)) days.push(day);

    let reads = 0;
    let rows = 0;
    let indexed = 0;
    for (const source of block.sources) {
      const have = new Set(this.#deps.store.frontPageIndexDays(source.id));
      for (const day of days) {
        if (have.has(day)) continue;
        reads += 1;
        const added = await this.#index(read, source.id, day);
        if (added === null) continue;
        rows += added;
        indexed += 1;
      }
    }

    // Card PG1: the days the other node made, as outputs here.
    let outputs = 0;
    let left = 0;
    if (this.#handedOver || this.#deps.neverPublished?.() === true) {
      for (const source of block.sources) {
        for (const day of days.slice(0, OUTPUT_DAYS)) {
          if (this.#deps.files.readOutput(day, source.id)) continue;
          const made = await this.#output(read, source.id, day);
          if (made === "own") {
            left += 1;
            continue;
          }
          reads += 1;
          if (made === "rebuilt") outputs += 1;
        }
      }
    }

    // The order the last holder published, when this node has none of its own saved (the store's seed on a node that never published) or has just
    // taken the job over from another: a saved order is the owner's, and the one published is the last holder's.
    let order = "kept";
    const local = this.#deps.store.frontPageOrder(this.#orderPage);
    // Card HB4: once a take-over, and not where the owner set another here since: an order set after it stays.
    const taken = this.#orderWas !== null && this.#orderWas === local.join("\n");
    if (local.length === 0 || taken || (!this.#handedOver && this.#deps.neverPublished?.() === true)) {
      reads += 1;
      const meta = await read(pagePath(page, "frontPage/meta"));
      const ids = new Set(block.sources.map((s) => s.id));
      const named = Array.isArray(meta?.["order"]) ? (meta!["order"] as unknown[]).filter((id): id is string => typeof id === "string" && ids.has(id)) : [];
      const published = withOwn(named, local.filter((id) => ids.has(id)));
      if (named.length === 0) order = "none published";
      else if (published.join("\n") === local.join("\n")) order = "same";
      else {
        this.#deps.store.setFrontPageOrder(published, this.#orderPage);
        order = "restored";
      }
    }
    this.#orderWas = null;

    let backgrounds = 0;
    {
      for (const source of block.sources) {
        // Card PG1: a capture of its own from yesterday or later is the background; one from before the outage is not, and the published page is read.
        const own = this.#deps.files.latestCaptureBefore(source.id, today);
        if (own && own.day >= dayBefore(today)) continue;
        let day = dayBefore(today);
        for (let back = 0; back < BACKGROUND_DAYS; back++, day = dayBefore(day)) {
          reads += 1;
          const doc = await read(pagePath(page, `days/${day}/sources/${source.id}`));
          const text = linesOf(doc?.["page"]);
          if (text === null) continue;
          this.#background.set(source.id, {
            source: source.id,
            url: source.url,
            finalUrl: source.url,
            title: source.label,
            capturedAt: `${day}T12:00:00.000Z`,
            text,
            links: [],
            bytes: Buffer.byteLength(text, "utf8"),
            truncated: false,
            scroll: { steps: 0, settled: true },
          });
          backgrounds += 1;
          break;
        }
      }
    }
    this.#deps.record({
      level: "info",
      type: "front_page.restored",
      msg:
        `${this.#label()}restored from the published copy: ${indexed} index documents of ${days.length} days (${rows} addresses), order ${order}, ` +
        `${backgrounds} backgrounds, ${outputs} days of outputs rebuilt (${left} left as this node's own attempts); ${reads} documents read`,
    });
    return true;
  }
}

/** Card HB4: the published order, and each source it doesn't name at the place it has in this node's own: the other node's list need not be the same as this one's. */
export function withOwn(published: readonly string[], own: readonly string[]): string[] {
  const out = [...published];
  for (const [place, id] of own.entries()) if (!out.includes(id)) out.splice(place, 0, id);
  return out;
}

/**
 * Card PG1: an output rebuilt from a published source page (`days/<day>/sources/<source>`'s `page`, a JSON string of what the page showed): the
 * stories' lines and Drudge headlines with their numbers, the narrative, and the links those numbers stand for (their address and words, as an
 * archived output carries them). Null where the page is not a read of `day` (its `outputDay` is another day's: the source was not read that day) or has
 * nothing in it. The model and its budget are not in the published page: they are named for what they are.
 */
export function outputFromPage(published: unknown, source: string, day: string): Output | null {
  let page: unknown = published;
  if (typeof published === "string") {
    try {
      page = JSON.parse(published);
    } catch {
      return null;
    }
  }
  if (!page || typeof page !== "object") return null;
  const shown = page as Record<string, unknown>;
  if (shown["outputDay"] !== day) return null;
  const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : []);
  const links = new Map<number, FrontLink>();
  const note = (item: Record<string, unknown>): number | null => {
    const n = item["n"];
    if (typeof n !== "number") return null;
    if (typeof item["url"] === "string" && !links.has(n)) links.set(n, { n, url: item["url"], text: typeof item["text"] === "string" ? item["text"] : "" });
    return n;
  };
  const articles = list(shown["articles"]).flatMap((item) => {
    const n = note(item);
    return n === null || typeof item["line"] !== "string" ? [] : [{ n, line: item["line"] }];
  });
  const headline = (item: Record<string, unknown>) => {
    const n = note(item);
    return n === null || typeof item["headline"] !== "string" ? null : { n, headline: item["headline"] };
  };
  const drudge = (shown["drudge"] ?? {}) as Record<string, unknown>;
  const splash = list(drudge["splash"]).flatMap((item) => headline(item) ?? []);
  const rows = (Array.isArray(drudge["rows"]) ? drudge["rows"] : []).map((row) => list(row).flatMap((item) => headline(item) ?? [])).filter((row) => row.length > 0);
  const singles = list(drudge["singles"]).flatMap((item) => {
    const base = headline(item);
    const rank = item["rank"];
    return base && (rank === "caps" || rank === "title" || rank === "lower") ? [{ ...base, rank: rank as "caps" | "title" | "lower" }] : [];
  });
  const paragraphs = (Array.isArray(shown["narrative"]) ? shown["narrative"] : [])
    .map((paragraph) =>
      list(paragraph).flatMap((segment) => {
        if (typeof segment["text"] !== "string") return [];
        const n = "n" in segment ? note(segment) : null;
        return [n === null ? { text: segment["text"] } : { n, text: segment["text"] }];
      }),
    )
    .filter((paragraph) => paragraph.length > 0);
  if (articles.length === 0 && splash.length === 0 && rows.length === 0 && singles.length === 0 && paragraphs.length === 0) return null;
  const readAt = typeof shown["readAt"] === "string" && shown["readAt"] ? shown["readAt"] : `${day}T12:00:00.000Z`;
  const language = Object.entries(LANGUAGE_NAMES).find(([, name]) => name === shown["translatedFrom"])?.[0];
  return {
    source,
    model: RESTORED_MODEL,
    thinkingBudget: 0,
    generatedAt: readAt,
    articles,
    drudge: { splash, rows, singles },
    ...(paragraphs.length > 0 ? { narrative: { paragraphs } } : {}),
    links: [...links.values()].sort((a, b) => a.n - b.n),
    ...(typeof shown["storyLinks"] === "number" ? { storyLinks: shown["storyLinks"] } : {}),
    ...(typeof shown["issue"] === "string" ? { issue: shown["issue"] } : {}),
    ...(language === "es" ? { translatedFrom: "es" as const } : {}),
  };
}

/** A published page's readable lines: its articles' lines, else its Drudge headlines; null when there are none. */
export function linesOf(published: unknown): string | null {
  let page: unknown = published;
  if (typeof published === "string") {
    try {
      page = JSON.parse(published);
    } catch {
      return null;
    }
  }
  if (!page || typeof page !== "object") return null;
  const record = page as { articles?: unknown; drudge?: { splash?: unknown; rows?: unknown; singles?: unknown } };
  const lines: string[] = [];
  const take = (list: unknown, key: string) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const text = item && typeof item === "object" ? (item as Record<string, unknown>)[key] : null;
      if (typeof text === "string" && text.trim()) lines.push(text.trim());
    }
  };
  take(record.articles, "line");
  if (lines.length === 0) {
    take(record.drudge?.splash, "headline");
    if (Array.isArray(record.drudge?.rows)) for (const row of record.drudge!.rows as unknown[]) take(row, "headline");
    take(record.drudge?.singles, "headline");
  }
  return lines.length === 0 ? null : lines.map((line) => `• ${line}`).join("\n");
}
