/**
 * bmoreTGIF's listings, M40 piece 2: one model call per captured page, its
 * happenings as candidates — title, when, where, the links and pictures that
 * belong to each by number — cut to the weekend.
 *
 * **Numbers only** (M30's rule): the model answers with the capture's link
 * and picture numbers, and every address is looked up here; a number the
 * capture does not have is dropped and counted. **The window is the code's**:
 * the model is told the weekend and asked for what falls in it, but what
 * survives is decided here — a real date, a real clock time, and an overlap
 * with Friday to Sunday. **The words are the page's**: a listing's source
 * text must be drawn from the capture (most of its words found there), and
 * one that is not is replaced with the capture's own text around the listing's
 * first link, so a blurb written from it later rests on what the page said.
 * **A link that is its title is its own** (run 38's Beat: "Party on the Plaza
 * — Lexington Market" linked to the market's page for it, while the model
 * gave only the block's "for more information" link to the market's events
 * list): a link off the curator's site whose words are the listing's title
 * leads its links; on a source that lists only its own happenings, its own
 * site's link for it does too. **On a source whose pictures sit under their listings**
 * (`pictures: under`, the manager's ruling: run 38's SoBo Post put the football
 * game's photo on the line under it, and run 40's extraction gave it to the
 * shop hours below), a line of picture marks after a listing's block, before
 * the next line of words, is that listing's, whatever the model said.
 *
 * A calendar needs no model: its events are already listings.
 */
import { callGemini, type ModelUsage } from "../front-page/model.ts";
import type { CalendarCapture, PageCapture, SourceCapture } from "./files.ts";
import type { Recurrence } from "./ics.ts";
import type { TgifImage } from "./extract.ts";
import type { Weekend } from "./weekend.ts";
import { registrableOf } from "../policy/resolve.ts";
import { decodeHtml } from "./newsletter.ts";

export interface Listing {
  title: string;
  /** Local wall time "YYYY-MM-DDTHH:MM", or "YYYY-MM-DD" when the page gave no time. */
  start: string;
  end: string | null;
  venue: string | null;
  address: string | null;
  /** The capture's links that are this happening's own, by number, best first. */
  primaryUrls: { n: number; url: string }[];
  /** The capture's pictures of it, by number, best first. */
  images: TgifImage[];
  /** What the page said about it, in its words. */
  sourceText: string;
  /** Starts and ends inside the weekend (or names no end): the one-weekend section's kind. */
  oneWeekend: boolean;
  /**
   * M40 v2: a run's start times on this weekend's days ("2026-10-23T20:00"),
   * sorted; empty when it gives only opening hours, or none. A run with them
   * is a multi-weekend happening; one without, an exhibition. Absent in files
   * written before v2.
   */
  weekendStarts?: string[];
  /**
   * How it occurs, as the page says (issue 4, 23 October 2026: a one-time
   * talk listed with its series' end, a play with no times given): once, a
   * run of scheduled performances, or open during hours (an exhibition, a
   * market). Absent in files written before it.
   */
  occurs?: "once" | "performances" | "hours";
  /** Carried from the registry: an earlier listing of this Friday its source's read no longer lists, begun before it (collate.ts clockCarried). */
  carried?: "clock";
  /** A calendar's repeat of it, from its RRULE, and whether this occurrence is a moved or changed one (ics.ts). */
  recurs?: Recurrence;
  exception?: true;
}

export interface ListingsFile {
  source: string;
  kind: SourceCapture["kind"];
  extractedAt: string;
  model: string | null;
  usage: ModelUsage | null;
  listings: Listing[];
  /** What was thrown away, and why, so a thin issue can be read. */
  dropped: {
    outsideWeekend: number;
    badDate: number;
    unknownNumbers: number;
    sourceTextReplaced: number;
    /** The titles thrown away, by why (the manager's ruling on run 40: Six The Musical vanished, counted but unnamed). Absent before it. */
    titles?: { outsideWeekend: string[]; badDate: string[] };
  };
  /**
   * What the code found that the model left out: links that are a listing's title put first, pictures under their
   * listings, runs a page stamped with the day it was read (`readDayRuns`), and titles that kept their line's full stop
   * (`titleStops`, run 43). Absent before it; `titleStops` absent before run 44.
   */
  found?: { titleLinks: number; picturesUnder: number; picturesReassigned: number; readDayRuns: number; titleStops?: number };
  /**
   * The model's answer as it came, and the read it judged (run 44: a kept file reused by its capture's hash kept the
   * code's judgment of an earlier commit, 32 titles with a full stop the title rule never saw). A reused file is judged
   * again from it (`judgedAgain`); a page's file without it is extracted again. Absent on calendars and before run 45.
   */
  answer?: { json: unknown; capturedAt: string };
}

/* ---------- the model's half ---------- */

export const LISTINGS_SCHEMA = {
  type: "OBJECT",
  properties: {
    listings: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          startDate: { type: "STRING", description: "YYYY-MM-DD" },
          startTime: { type: "STRING", nullable: true, description: "HH:MM, 24-hour, local; null when the page gives none" },
          endDate: { type: "STRING", nullable: true },
          endTime: { type: "STRING", nullable: true },
          venue: { type: "STRING", nullable: true },
          address: { type: "STRING", nullable: true },
          links: { type: "ARRAY", items: { type: "INTEGER" }, description: "the numbers of this happening's own links, best first" },
          images: { type: "ARRAY", items: { type: "INTEGER" }, description: "the numbers of this happening's pictures, best first" },
          sourceText: { type: "STRING", description: "what the page says about this happening, in the page's own words" },
          occurs: {
            type: "STRING",
            enum: ["once", "performances", "hours"],
            description: "once: a single occasion (a talk, a workshop, a concert, one festival); performances: a run of scheduled showings over weeks (a play, a film series); hours: open during hours over weeks (an exhibition, an installation, a market)",
          },
          weekendTimes: {
            type: "ARRAY",
            description: "for a happening running over several days or weeks: each start it has on this weekend's Friday, Saturday or Sunday; empty when it has only opening hours or the page gives no times",
            items: { type: "OBJECT", properties: { date: { type: "STRING", description: "YYYY-MM-DD" }, time: { type: "STRING", description: "HH:MM, 24-hour" } }, required: ["date", "time"] },
          },
        },
        required: ["title", "startDate", "links", "images", "sourceText"],
      },
    },
  },
  required: ["listings"],
};

const fullDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function listingsPrompt(capture: PageCapture, weekend: Weekend): { system: string; user: string } {
  return {
    system: [
      "You read one page from a curator of Baltimore happenings and list the happenings on it: events, openings, performances, markets, talks, tours, festivals.",
      `List only those that take place during the weekend of ${fullDate(weekend.fri)} to ${fullDate(weekend.sun)}: on one of those days, or running across one of them.`,
      "For each: its title as the page gives it; its start date (YYYY-MM-DD) and start time (HH:MM, 24-hour) if the page gives one; its end date and time if given; the venue and street address if given.",
      "The page marks each link ⟦n⟧ and each picture ⟦img n⟧. For each happening give the numbers of its own links (its event page, its tickets, its venue's page for it), best first, and the numbers of its pictures, best first. Use only numbers the page shows; never write an address.",
      "sourceText is what the page says about the happening, copied in the page's own words: no summary, no addition.",
      "For a happening that runs over several days or weeks (a play's run, a series of screenings), its start and end dates are the run's, and weekendTimes lists each start time it has on this weekend's Friday, Saturday or Sunday. An exhibition or anything with only opening hours has no weekendTimes.",
      "Say how each occurs: once (a single talk, workshop, concert or festival, even when the page also gives the end of a series it belongs to), performances (a run of scheduled showings), or hours (open during hours: an exhibition, an installation, a market). A one-time event's start and end are its own, not its series'.",
      "Resolve words like \"this Saturday\" from the dates given. Leave out anything you cannot date. Leave out the site's own menus, ads and newsletter offers.",
    ].join("\n"),
    user: `Source: ${capture.source}\nPage: ${capture.title} (${capture.finalUrl})\nRead: ${capture.capturedAt}\n\n${capture.text}`,
  };
}

/* ---------- the code's half ---------- */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function realDay(day: unknown): day is string {
  if (typeof day !== "string" || !DATE.test(day)) return false;
  const at = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

const when = (day: string, time: unknown): string => (typeof time === "string" && TIME.test(time) ? `${day}T${time}` : day);
const dayOfWhen = (value: string) => value.slice(0, 10);
const clean = (value: unknown, max = 400): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

/**
 * A title without the full stop its line puts after it. Showplace's line is "Title. time, price @ venue" (run 43:
 * "Horror Sip and Paint. 6:30PM, $FREE @ Old Major"), and the model, asked for the title as the page gives it, kept
 * the stop on 33 of 119 cards where run 42 kept none. One trailing period goes, unless it ends an ellipsis ("..."),
 * an initial ("DJ SHANNELL "SHAZZLE" B."), a dotted acronym ("T.A.T.") or a short abbreviation ("Jr.", "Vol.").
 */
const INITIAL = /(?:^|[\s("“‘'])[A-Z]\.$/;
const ACRONYM = /(?:^|[\s("“‘'])(?:[A-Za-z]\.)+[A-Za-z]\.$/;
const ABBREVIATION = /(?:^|[\s("“‘'])(?:jr|sr|vol|pt|st|mt|dr|ave|blvd|rd|co|inc|ltd|bros|vs|feat|etc)\.$/i;
export function withoutStop(title: string): string {
  if (!title.endsWith(".") || title.endsWith("...") || INITIAL.test(title) || ACRONYM.test(title) || ABBREVIATION.test(title)) return title;
  return title.slice(0, -1).trimEnd();
}

/** Words worth checking for provenance: lower-cased, four letters and up. */
const contentWords = (text: string) => (text.toLowerCase().match(/[a-z0-9][a-z0-9'’-]{3,}/g) ?? []).map((w) => w.replace(/['’]s$/, ""));

/** Is this text drawn from the page: most of its words found there? */
export function drawnFromPage(sourceText: string, pageText: string): boolean {
  const words = contentWords(sourceText);
  if (words.length === 0) return false;
  const page = new Set(contentWords(pageText));
  return words.filter((w) => page.has(w)).length / words.length >= 0.75;
}

/**
 * The capture's own words for a happening: the block its link's first marker
 * sits in (the extraction breaks lines at blocks), and the next block or two
 * when that one is too short to say anything — never the blocks before it.
 */
export function textAround(pageText: string, n: number | undefined, minChars = 30, maxChars = 600): string {
  const at = n === undefined ? -1 : pageText.indexOf(`⟦${n}⟧`);
  if (at < 0) return "";
  const words = (from: number, to: number) => pageText.slice(from, to).replace(/⟦(img )?\d+⟧/g, " ").replace(/\s+/g, " ").trim();
  const start = pageText.lastIndexOf("\n", at) + 1;
  let end = pageText.indexOf("\n", at);
  if (end < 0) end = pageText.length;
  for (let more = 0; more < 2 && words(start, end).length < minChars && end < pageText.length; more++) {
    const next = pageText.indexOf("\n", end + 1);
    end = next < 0 ? pageText.length : next;
  }
  return words(start, end).slice(0, maxChars);
}

/** A title as a link's words may give it: case, quotes, dashes and entities aside. */
export const linkWords = (text: string) => text.normalize("NFKD").toLowerCase().replace(/&#0?38;|&amp;/g, "&").replace(/[^a-z0-9&]+/g, " ").trim();

/** A link's words that call to an action, never a happening's title, however long: "Buy Tickets", "More Info". */
const CALL = /^(?:(?:buy |get |book |reserve )?tickets?(?: here| now)?|more info(?:rmation)?|details|learn more|read more|register(?: now| here)?|rsvp(?: here)?|book now|click here|here|info|event|events|calendar|website|visit (?:the )?website)$/;

/** One page by its host (www aside) and path (a trailing slash and letters' case aside), whatever its scheme. */
export function samePageAs(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    // Host and path by their letters alone (run 42: Power Plant Live!'s /Halloween and /halloween, one page).
    const key = (u: URL) => `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").toLowerCase()}${u.search}`;
    return key(x) === key(y);
  } catch {
    return false;
  }
}

/**
 * The capture's link whose words are the listing's title, off the curator's own site: its own page. Null without one.
 * On a source that lists only its own happenings (`lists: "own"`), its own site's link for it is its own page too
 * (run 53's Baltimore Heritage: each tour's title linked to its event page there), never the page read itself.
 */
export function titledLink(title: string, capture: Pick<PageCapture, "finalUrl" | "links">, listsOwn = false): { n: number; url: string } | null {
  const key = linkWords(title);
  if (key.length < 6 || CALL.test(key)) return null;
  const site = registrableOf(capture.finalUrl);
  const link = capture.links.find((l) => /^https?:\/\//i.test(l.url) && linkWords(l.text) === key && (listsOwn ? !samePageAs(l.url, capture.finalUrl) : registrableOf(l.url) !== site));
  return link ? { n: link.n, url: link.url } : null;
}

/**
 * The line a listing's block is on: the one line holding its title's words, else the one line holding one of its
 * link marks; -1 when neither is one line. A venue's "Learn more" link recurs under each of its nights (SoBo's ⟦12⟧).
 */
function blockLine(lines: readonly string[], listing: Pick<Listing, "title" | "primaryUrls">): number {
  const only = (holds: (line: string) => boolean) => {
    const at = lines.flatMap((line, i) => (holds(line) ? [i] : []));
    return at.length === 1 ? at[0]! : -1;
  };
  const key = linkWords(listing.title);
  const titled = key.length >= 6 ? only((line) => linkWords(line.replace(/⟦(img )?\d+⟧/g, " ")).includes(key)) : -1;
  if (titled >= 0) return titled;
  for (const { n } of listing.primaryUrls) {
    const at = only((line) => line.includes(`⟦${n}⟧`));
    if (at >= 0) return at;
  }
  return -1;
}

/** The local day a page was read on: its UTC date, or the day before it (an evening read in the city is the next day UTC). */
function readDaysOf(capturedAt: string | undefined): string[] {
  if (!capturedAt || !realDay(capturedAt.slice(0, 10))) return [];
  const at = new Date(`${capturedAt.slice(0, 10)}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return [capturedAt.slice(0, 10), at.toISOString().slice(0, 10)];
}

/** A happening overlaps the weekend's days. */
function overlaps(start: string, end: string | null, weekend: Weekend): boolean {
  const first = dayOfWhen(start);
  const last = end ? dayOfWhen(end) : first;
  return first <= weekend.sun && last >= weekend.fri;
}

/** Inside the weekend from start to end (or with no end): a one-weekend happening. */
function insideWeekend(start: string, end: string | null, weekend: Weekend): boolean {
  const first = dayOfWhen(start);
  const last = end ? dayOfWhen(end) : first;
  return first >= weekend.fri && last <= weekend.sun;
}

/**
 * A run's starts on the weekend's days: the model's weekendTimes held to real
 * days of this weekend and real clock times, with the listing's own start
 * when that is a clocked start this weekend.
 */
function weekendStartsOf(times: unknown, start: string, weekend: Weekend): string[] {
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  const out = new Set<string>();
  if (start.includes("T") && days.has(dayOfWhen(start))) out.add(start);
  for (const item of Array.isArray(times) ? (times as Record<string, unknown>[]) : []) {
    if (item && realDay(item["date"]) && days.has(item["date"] as string) && typeof item["time"] === "string" && TIME.test(item["time"])) out.add(`${item["date"]}T${item["time"]}`);
  }
  return [...out].sort();
}

/** The model's answer, held to the capture and the window. */
export function validateListings(answer: unknown, capture: PageCapture, weekend: Weekend, options: { picturesUnder?: boolean; listsOwn?: boolean } = {}): { listings: Listing[]; dropped: ListingsFile["dropped"]; found: NonNullable<ListingsFile["found"]> } {
  const titles = { outsideWeekend: [] as string[], badDate: [] as string[] };
  const dropped = { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0, titles };
  const found = { titleLinks: 0, picturesUnder: 0, picturesReassigned: 0, readDayRuns: 0, titleStops: 0 };
  // The day the page was read, local by either side of midnight UTC: a run a page stamps with it is still running.
  const readDays = readDaysOf(capture.capturedAt);
  const links = new Map(capture.links.map((link) => [link.n, link]));
  const images = new Map(capture.images.map((image) => [image.n, image]));
  const raw = Array.isArray((answer as { listings?: unknown } | null)?.listings) ? ((answer as { listings: unknown[] }).listings as Record<string, unknown>[]) : [];
  const out: Listing[] = [];
  for (const item of raw) {
    const given = clean(item["title"], 200);
    const title = (given && withoutStop(given)) || null;
    if (title !== given) found.titleStops++;
    if (!title || !realDay(item["startDate"])) {
      dropped.badDate++;
      titles.badDate.push(title ?? "(no title)");
      continue;
    }
    const start = when(item["startDate"] as string, item["startTime"]);
    // An end that is a bare date on a clocked start's own day, with no end time, is no end time (run 42: BmoreArt's
    // "Saturday, October 31, 2026 | 9am" answered with endDate that day, an end "before" 09:00; nine dropped).
    const bareSameDay = realDay(item["endDate"]) && item["endDate"] === dayOfWhen(start) && start.includes("T") && !(typeof item["endTime"] === "string" && TIME.test(item["endTime"]));
    const end = bareSameDay ? null : realDay(item["endDate"]) ? when(item["endDate"] as string, item["endTime"]) : typeof item["endTime"] === "string" && TIME.test(item["endTime"]) ? `${dayOfWhen(start)}T${item["endTime"]}` : null;
    if (end && end < start) {
      dropped.badDate++;
      titles.badDate.push(title);
      continue;
    }
    // The manager's ruling on run 40: BmoreArt lists each ongoing run under the day it is read ("Thursday, October 29,
    // 2026 | All Day | Six The Musical"), so a run or an exhibition dated that day, with no clock and no end, has begun
    // before Friday, its end unknown: kept, for its own or its detail page to date. A clocked Thursday event is that
    // day's own, and dropped as before.
    const occurs = item["occurs"];
    const readDayRun = !end && (occurs === "performances" || occurs === "hours") && (!start.includes("T") || start.endsWith("T00:00")) && readDays.includes(dayOfWhen(start)) && dayOfWhen(start) < weekend.fri;
    if (!overlaps(start, end, weekend) && !readDayRun) {
      dropped.outsideWeekend++;
      titles.outsideWeekend.push(title);
      continue;
    }
    if (readDayRun) found.readDayRuns++;
    const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((n): n is number => Number.isInteger(n)) : []);
    const ownLinks = [...new Set(numbers(item["links"]))];
    const ownImages = [...new Set(numbers(item["images"]))];
    dropped.unknownNumbers += ownLinks.filter((n) => !links.has(n)).length + ownImages.filter((n) => !images.has(n)).length;
    let primaryUrls = ownLinks.filter((n) => links.has(n)).map((n) => ({ n, url: links.get(n)!.url }));
    // Its title's own link leads, ahead of a "for more information" one to a site's list.
    const titled = titledLink(title, capture, options.listsOwn === true);
    if (titled && !(primaryUrls[0] && samePageAs(primaryUrls[0].url, titled.url))) {
      primaryUrls = [titled, ...primaryUrls.filter((p) => !samePageAs(p.url, titled.url))];
      found.titleLinks++;
    }
    let sourceText = clean(item["sourceText"], 1_500) ?? "";
    if (!drawnFromPage(sourceText, capture.text)) {
      dropped.sourceTextReplaced++;
      sourceText = textAround(capture.text, primaryUrls[0]?.n) || title;
    }
    out.push({
      title,
      start,
      end,
      venue: clean(item["venue"], 200),
      address: clean(item["address"], 300),
      primaryUrls,
      images: ownImages.filter((n) => images.has(n)).map((n) => images.get(n)!),
      sourceText,
      oneWeekend: insideWeekend(start, end, weekend),
      weekendStarts: weekendStartsOf(item["weekendTimes"], start, weekend),
      ...(item["occurs"] === "once" || item["occurs"] === "performances" || item["occurs"] === "hours" ? { occurs: item["occurs"] } : {}),
    });
  }
  // On a source whose pictures sit under their listings: the marks on the lines after a listing's block, before the
  // next line of words (a day's heading or another listing), are that listing's, taken from any other the model gave
  // them to. A mark under a heading is no listing's above it, and stays as the model gave it.
  if (options.picturesUnder) {
    const lines = capture.text.split("\n");
    const owner = new Map<number, Listing>();
    for (const listing of out) {
      const at = blockLine(lines, listing);
      if (at < 0) continue;
      for (let i = at + 1; i < lines.length; i++) {
        const line = lines[i]!.trim();
        if (!line) continue;
        if (!/^(?:⟦img \d+⟧\s*)+$/.test(line)) break;
        for (const m of line.matchAll(/⟦img (\d+)⟧/g)) if (images.has(Number(m[1])) && !owner.has(Number(m[1]))) owner.set(Number(m[1]), listing);
      }
    }
    for (const [n, listing] of owner) {
      for (const other of out) {
        if (other === listing || !other.images.some((i) => i.n === n)) continue;
        other.images = other.images.filter((i) => i.n !== n);
        found.picturesReassigned++;
      }
      if (listing.images.some((i) => i.n === n)) continue;
      listing.images = [images.get(n)!, ...listing.images];
      found.picturesUnder++;
    }
  }
  return { listings: out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title)), dropped, found };
}

/** Hosts a calendar's description links to that are never the event's own page: the calendar, maps, meetings. */
const NOT_EVENT_HOSTS = /(^|\.)(google\.com|goo\.gl|zoom\.us|teams\.microsoft\.com)$/i;

/** A calendar event's own page: its URL property, else the first link in its description that is one; null with neither. */
export function eventUrl(event: { url: string | null; description: string | null }): string | null {
  const own = (candidate: string): string | null => {
    try {
      const url = new URL(candidate);
      return (url.protocol === "https:" || url.protocol === "http:") && !NOT_EVENT_HOSTS.test(url.hostname) ? url.toString() : null;
    } catch {
      return null;
    }
  };
  if (event.url) {
    const found = own(event.url.trim());
    if (found) return found;
  }
  for (const match of (event.description ?? "").matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const found = own(match[0].replace(/[.,;:!?)\]]+$/, ""));
    if (found) return found;
  }
  return null;
}

/**
 * A calendar's words as text (plan a0b6a5e: run 52's VAIPL row read "Power &amp; Light"): its tags dropped, a break or a
 * block's end a space, and its entities decoded, twice for a JSON feed's description, which escapes its HTML.
 */
export function calendarText(html: string): string {
  const once = decodeHtml(html);
  return decodeHtml(once.replace(/<\s*(?:br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, " ").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

/** A calendar's events, as listings: no model, its own words. */
export function calendarListings(capture: CalendarCapture, weekend: Weekend): Listing[] {
  return capture.events.map((event) => ({
    title: calendarText(event.title),
    start: event.start,
    end: event.end,
    venue: event.venue !== undefined ? event.venue : event.location,
    address: event.address !== undefined ? event.address : event.location,
    primaryUrls: ((url) => (url ? [{ n: 0, url }] : []))(eventUrl(event)),
    images: [],
    sourceText: [event.title, event.description].filter((s): s is string => Boolean(s)).map(calendarText).filter(Boolean).join(". ").slice(0, 1_500),
    oneWeekend: insideWeekend(event.start, event.end, weekend),
    // Each occurrence is its own event, so a calendar's run is its starts this weekend.
    weekendStarts: weekendStartsOf([], event.start, weekend),
    occurs: "once" as const,
    ...(event.recurs ? { recurs: event.recurs } : {}),
    ...(event.exception ? { exception: true as const } : {}),
  }));
}

export interface ListingsDeps {
  apiKey: string;
  model: string;
  /** The source's `pictures: under`: its picture marks are the listing above's (validateListings). */
  picturesUnder?: boolean;
  /** The source's `lists: "own"`: its own site's link titled as a listing is that listing's own page (titledLink). */
  listsOwn?: boolean;
  thinkingBudget?: number;
  /** Injected in tests: the one model call. */
  call?: typeof callGemini;
  now?: () => Date;
}

/** One capture's listings: one model call for a page, none for a calendar. */
export async function extractListings(capture: SourceCapture, weekend: Weekend, deps: ListingsDeps): Promise<ListingsFile> {
  const extractedAt = (deps.now ?? (() => new Date()))().toISOString();
  if (capture.kind === "gcal" || capture.kind === "ics" || capture.kind === "json") {
    const calendar = capture as CalendarCapture;
    return { source: calendar.source, kind: calendar.kind, extractedAt, model: null, usage: null, listings: calendarListings(calendar, weekend), dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 } };
  }
  const page = capture as PageCapture;
  const prompt = listingsPrompt(page, weekend);
  const { json, usage } = await (deps.call ?? callGemini)({
    apiKey: deps.apiKey,
    model: deps.model,
    thinkingBudget: deps.thinkingBudget ?? 1024,
    system: prompt.system,
    user: prompt.user,
    schema: LISTINGS_SCHEMA,
  });
  const { listings, dropped, found } = validateListings(json, page, weekend, { picturesUnder: deps.picturesUnder === true, listsOwn: deps.listsOwn === true });
  return { source: page.source, kind: page.kind, extractedAt, model: deps.model, usage, listings, dropped, found, answer: { json, capturedAt: page.capturedAt } };
}

/**
 * A kept listings file, judged again by today's code (the manager's ruling on run 44): the model's answer is kept, the
 * code's judgment of it is not. A page's kept answer is validated again against the capture as it was read then; a
 * calendar's listings are made again from the capture. Null for a page's file that keeps no answer: it is extracted again.
 */
export function judgedAgain(kept: ListingsFile, capture: SourceCapture, weekend: Weekend, options: { picturesUnder?: boolean; listsOwn?: boolean } = {}): ListingsFile | null {
  if (capture.kind === "gcal" || capture.kind === "ics" || capture.kind === "json") return { ...kept, listings: calendarListings(capture as CalendarCapture, weekend) };
  if (!kept.answer) return null;
  const { listings, dropped, found } = validateListings(kept.answer.json, { ...(capture as PageCapture), capturedAt: kept.answer.capturedAt }, weekend, options);
  return { ...kept, listings, dropped, found };
}
