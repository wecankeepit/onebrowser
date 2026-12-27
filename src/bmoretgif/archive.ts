/**
 * The archive, read for the registry's seed, M40 v2 (23 October 2026).
 *
 * The owner's hand-made issues, 75 of them from 20241018 to 20260327,
 * exported from Google Docs as plain text to `<data>/bmoretgif/archive/
 * <YYYYMMDD>.txt`. Each has the five section headings twice, as the table of
 * contents and then as the sections; the seed reads the three in scope (one-
 * weekend, multi-weekend, sold out). An entry sits between underscore rules:
 * an optional blurb, a link line (the sponsor's bare hostname, or a word such
 * as "eventbrite", sometimes "host | youtube" or "eventbrite | curator"), then
 * the label ("Fri 6p (also Sat & Sun noon)"; a multi-weekend one "Fri-Sat 8p,
 * Sun 2p through Jun 22"). The titles were pictures, so the seed has hosts,
 * times and weekends, not titles.
 *
 * Three variants, measured on the 75 (23 October 2026): issues before 2025
 * call the first two sections "one-time" and "multi-time"; three issues
 * (20260130, 20260213, 20260313) put the one-weekend entries between the
 * table of contents and the section's own heading, which the export leaves
 * empty; and the first four (20241018–20241108) have no headings at all, only
 * a page address and a label per entry, all one-weekend, their addresses kept.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { popplerBin } from "./preview.ts";

export type ArchiveSection = "one-weekend" | "multi-weekend" | "sold-out";

export interface ArchiveEntry {
  section: ArchiveSection;
  /** One-weekend or multi-weekend: a sold-out entry is the one its label says. */
  kind: "one-weekend" | "multi-weekend";
  /** The link line's first part, lower-cased: a hostname, or a word such as "eventbrite". */
  host: string;
  /** What follows "|" on the link line ("youtube", a curator), or null. */
  companion: string | null;
  link: string;
  /** The page's address, when the link line was one (the first four issues). */
  url: string | null;
  label: string;
  blurb: string;
  /** Local ISO: the label's first day relative to the issue's Friday, and its first time when it has one. */
  start: string | null;
  /** YYYY-MM-DD: the label's "through" date, for a run. */
  end: string | null;
}

export interface ArchiveIssue {
  friday: string;
  entries: ArchiveEntry[];
}

const HEADINGS = [
  "one-weekend happenings this weekend",
  "one-time happenings this weekend",
  "multi-weekend happenings this weekend",
  "multi-time happenings this weekend",
  "sold out maybe next time",
  "standing happenings",
  "a few upcoming happenings",
];
const IN_SCOPE: Record<string, ArchiveSection> = {
  "one-weekend happenings this weekend": "one-weekend",
  "one-time happenings this weekend": "one-weekend",
  "multi-weekend happenings this weekend": "multi-weekend",
  "multi-time happenings this weekend": "multi-weekend",
  "sold out maybe next time": "sold-out",
};
const RULE = /^_{4,}$/;
const DAY = /^(mon|tue|wed|thu|fri|sat|sun)\b/i;
const FURNITURE = /^(back to top|\(listed|scroll down|chronological order|key to page organization|\[graphic excerpt\]|\[blurb excerpt\]|\[link to learn more\]|\[start time\])/i;
const OFFSET: Record<string, number> = { thu: -1, fri: 0, sat: 1, sun: 2, mon: 3, tue: 4, wed: 5 };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A line with every kind of space trimmed, the exported doc's no-break spaces included. */
const clean = (line: string) => line.replace(/[\s ​]+/g, " ").trim();

/** `20260327.txt` → `2026-03-27`; null for anything else. */
export function fridayOfFile(name: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})\.txt$/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function addDays(day: string, n: number): string {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

/** The label's first day and time, against the issue's Friday. */
export function startOf(label: string, friday: string): string | null {
  const day = DAY.exec(label)?.[1]?.toLowerCase();
  if (!day) return null;
  const date = addDays(friday, OFFSET[day]!);
  if (/^\S*\s+noon\b/i.test(label) || /^[A-Za-z-]+\s+noon/i.test(label)) return `${date}T12:00`;
  // "6p", "11:30a", and the compact "945a".
  const time = /(?<![\d:])(\d{1,2})(?::?(\d{2}))?\s*([ap])(?:m|\.m\.)?(?![a-z])/i.exec(label);
  if (!time) return date;
  let hour = Number(time[1]) % 12;
  if (time[3]!.toLowerCase() === "p") hour += 12;
  return `${date}T${String(hour).padStart(2, "0")}:${time[2] ?? "00"}`;
}

/** A run's last day: "through Jun 22" or "thru Mar 29", in the year that puts it on or after the Friday. */
export function endOf(label: string, friday: string): string | null {
  const m = /\b(?:through|thru)\s+([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b/i.exec(label);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return null;
  const year = Number(friday.slice(0, 4));
  const at = (y: number) => `${y}-${String(month + 1).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
  return at(year) >= friday ? at(year) : at(year + 1);
}

/** The entry a label line closes, from the lines before it in its block. */
function entryOf(section: ArchiveSection, kept: readonly string[], labelAt: number, friday: string): ArchiveEntry | null {
  const label = kept[labelAt]!;
  const link = kept[labelAt - 1]!;
  let url: string | null = null;
  let host: string;
  let companion: string | null = null;
  if (/^https?:\/\//i.test(link)) {
    try {
      url = link;
      host = new URL(link).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      return null;
    }
  } else {
    const [hostPart, ...rest] = link.split("|");
    host = clean(hostPart ?? "").toLowerCase();
    companion = rest.length > 0 ? clean(rest.join("|")) || null : null;
  }
  if (!host) return null;
  const end = endOf(label, friday);
  return {
    section,
    kind: section === "multi-weekend" || (section === "sold-out" && end) ? "multi-weekend" : "one-weekend",
    host,
    companion,
    link,
    url,
    label,
    blurb: kept.slice(0, labelAt - 1).join(" "),
    start: startOf(label, friday),
    end,
  };
}

/** One issue's in-scope entries. */
export function parseArchive(text: string, friday: string): ArchiveIssue {
  const lines = text.split(/\r?\n/).map(clean);
  const entries: ArchiveEntry[] = [];
  const read = (section: ArchiveSection, body: readonly string[]) => {
    let block: string[] = [];
    const flush = () => {
      const kept = block.filter((line) => line && !FURNITURE.test(line));
      block = [];
      // A block may hold several entries when its rules were lost: each label closes one.
      let from = 0;
      kept.forEach((line, at) => {
        if (!DAY.test(line) || at - from < 1) return;
        const entry = entryOf(section, kept.slice(from, at + 1), at - from, friday);
        if (entry) entries.push(entry);
        from = at + 1;
      });
    };
    for (const line of body) {
      if (RULE.test(line)) flush();
      else block.push(line);
    }
    flush();
  };
  // Each heading's second occurrence starts its section; the first is the table of contents.
  const seen = new Map<string, number>();
  const starts: { heading: string; at: number }[] = [];
  let tocEnd = -1;
  lines.forEach((line, at) => {
    const heading = line.toLowerCase();
    if (!HEADINGS.includes(heading)) return;
    const count = (seen.get(heading) ?? 0) + 1;
    seen.set(heading, count);
    if (count === 1) tocEnd = at;
    if (count === 2) starts.push({ heading, at });
  });
  starts.sort((a, b) => a.at - b.at);

  // No headings at all (the first four issues): every label is a one-weekend entry.
  if (seen.size === 0) {
    read("one-weekend", lines);
    return { friday, entries };
  }
  // Entries between the table of contents and the first section are the one-weekend ones.
  if (starts.length > 0 && tocEnd >= 0 && tocEnd < starts[0]!.at) read("one-weekend", lines.slice(tocEnd + 1, starts[0]!.at));
  starts.forEach((start, i) => {
    const section = IN_SCOPE[start.heading];
    if (section) read(section, lines.slice(start.at + 1, starts[i + 1]?.at ?? lines.length));
  });
  return { friday, entries };
}

/** Every issue in the archive folder, in date order. */
export function readArchive(dir: string): ArchiveIssue[] {
  return readdirSync(dir)
    .map((name) => ({ name, friday: fridayOfFile(name) }))
    .filter((f): f is { name: string; friday: string } => f.friday !== null)
    .sort((a, b) => a.friday.localeCompare(b.friday))
    .map((f) => parseArchive(readFileSync(join(dir, f.name), "utf8"), f.friday));
}

/* ---------- the overview, for the public site (plan 359c0b6) ---------- */

/** Each section's number of items; null for a section the issue did not have. */
export interface ArchiveCounts {
  oneWeekend: number | null;
  multiWeekend: number | null;
  soldOut: number | null;
  standing: number | null;
  upcoming: number | null;
}

export interface ArchiveOverview {
  friday: string;
  counts: ArchiveCounts;
  /** The "thank you sources!" names, as the issue wrote them. */
  sources: string[];
}

/**
 * Every heading the 75 issues used, measured 28 October 2026, the old names
 * counted as the new: the 2024 issues' "one-time", "multi-time" and "selected
 * …" headings, and "one-time happenings later" and "upcoming happenings to
 * keep an eye on" as upcoming.
 */
const OVERVIEW_HEADINGS: Record<string, keyof ArchiveCounts> = {
  "one-weekend happenings this weekend": "oneWeekend",
  "one-time happenings this weekend": "oneWeekend",
  "one-time happenings": "oneWeekend",
  "selected one-time happenings (in chronological order)": "oneWeekend",
  "multi-weekend happenings this weekend": "multiWeekend",
  "multi-time happenings this weekend": "multiWeekend",
  "multi-time happenings": "multiWeekend",
  "selected multi-time happenings": "multiWeekend",
  "sold out maybe next time": "soldOut",
  "standing happenings": "standing",
  "selected standing happenings": "standing",
  "a few upcoming happenings": "upcoming",
  "one-time happenings later": "upcoming",
  "upcoming happenings to keep an eye on": "upcoming",
};
/** A section's own furniture, "listed in chronological order" with or without its brackets included. */
const OVERVIEW_FURNITURE = /^(\(?listed\b|back to top)/i;

/**
 * A section's items: each block between rules, a label closing each item as
 * parseArchive reads them; a block with words and no day label ("weekly Mon
 * 4p", "museum hours through Sep 2025", "ongoing") is one item.
 */
function itemsIn(body: readonly string[]): number {
  let items = 0;
  let block: string[] = [];
  const flush = () => {
    const kept = block.filter((line) => line && !FURNITURE.test(line) && !OVERVIEW_FURNITURE.test(line));
    block = [];
    let labels = 0;
    let from = 0;
    kept.forEach((line, at) => {
      if (!DAY.test(line) || at - from < 1) return;
      labels += 1;
      from = at + 1;
    });
    items += labels > 0 ? labels : kept.length > 0 ? 1 : 0;
  };
  for (const line of body) {
    if (RULE.test(line)) flush();
    else block.push(line);
  }
  flush();
  return items;
}

/** "thank you sources!", the 2024 issues' "thank you, sources!", and 20250307's "you sources!". */
const THANKS = /^(?:thank )?you,? sources\b!?/i;

/** The names after "thank you sources!": on its line or the lines below, up to the first blank one. */
function sourcesIn(lines: readonly string[]): string[] {
  const at = lines.findIndex((line) => THANKS.test(line));
  if (at < 0) return [];
  const said = [lines[at]!.replace(THANKS, "")];
  for (const line of lines.slice(at + 1)) {
    if (!line) {
      if (said.some((s) => s.trim())) break;
      continue;
    }
    const heading = line.toLowerCase();
    if (heading in OVERVIEW_HEADINGS || heading === "table of contents" || heading === "happiness rhymes with happening" || RULE.test(line)) break;
    said.push(line);
  }
  return said.flatMap((line) => line.split(",")).map(clean).filter(Boolean);
}

/**
 * One issue's overview: each section's items, and its sources. A heading's
 * last occurrence starts its section and any before it are the table of
 * contents; items between the table of contents and the first section are
 * one-weekend ones (the three issues whose export left that section empty).
 * An issue with no headings at all (the first four) is all one-weekend.
 */
export function overviewOf(text: string, friday: string): ArchiveOverview {
  const lines = text.split(/\r?\n/).map(clean);
  const counts: ArchiveCounts = { oneWeekend: null, multiWeekend: null, soldOut: null, standing: null, upcoming: null };
  const last = new Map<string, number>();
  lines.forEach((line, at) => {
    if (line.toLowerCase() in OVERVIEW_HEADINGS) last.set(line.toLowerCase(), at);
  });
  const starts = [...last.entries()].map(([heading, at]) => ({ section: OVERVIEW_HEADINGS[heading]!, at })).sort((a, b) => a.at - b.at);
  const add = (section: keyof ArchiveCounts, n: number) => (counts[section] = (counts[section] ?? 0) + n);
  if (starts.length === 0) {
    add("oneWeekend", itemsIn(lines));
    return { friday, counts, sources: sourcesIn(lines) };
  }
  let tocEnd = -1;
  lines.forEach((line, at) => {
    const heading = line.toLowerCase();
    if (heading in OVERVIEW_HEADINGS && last.get(heading) !== at && at < starts[0]!.at) tocEnd = at;
  });
  if (tocEnd >= 0) {
    const before = itemsIn(lines.slice(tocEnd + 1, starts[0]!.at));
    if (before > 0) add("oneWeekend", before);
  }
  starts.forEach((start, i) => add(start.section, itemsIn(lines.slice(start.at + 1, starts[i + 1]?.at ?? lines.length))));
  return { friday, counts, sources: sourcesIn(lines) };
}

/**
 * The week's quotes, `<archive>/quotes.json` `{YYYYMMDD: quote}`: not in the
 * texts (they were in the e-mails), written by the manager from the Group's
 * posts (plan f05d82f). By Friday; an empty object when the file is absent or
 * unreadable, and a non-string or empty quote left out.
 */
export function archiveQuotes(dir: string): Record<string, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, "quotes.json"), "utf8"));
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const quotes: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const friday = fridayOfFile(`${key}.txt`);
    if (friday && typeof value === "string" && value.trim()) quotes[friday] = value.trim();
  }
  return quotes;
}

/* ---------- the record's standing section, the seed (the manager's ruling 3eaf3eb) ---------- */

/** How a standing row of the record says it recurs. */
export interface RecordRepeat {
  /** "irregular": "once or twice a month (various time)", shown while fresh, never matched by its ordinal. */
  recurs: "weekly" | "monthly" | "every-other-month" | "irregular";
  /** Its days, 0 Sunday to 6 Saturday; empty when it names none. */
  weekdays: number[];
  ordinal: "first" | "second" | "third" | "fourth" | "last" | null;
  /** "HH:MM"; null for "(times vary)", "various" or none. */
  time: string | null;
  /** Its own words after "through" or "except", as written ("Oct 28", "Jan-Mar"); null when none. */
  through: string | null;
  except: string | null;
}

/** One row of the record's standing section: its page, its links in order, its repeat line and its sentence. */
export interface RecordRow {
  page: number;
  links: string[];
  repeatLine: string;
  repeat: RecordRepeat | null;
  sentence: string | null;
}

const RECORD_DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** A repeat line as the record writes it: "weekly Mon and Fri 7p", "monthly first Fri 5p", "every other month last Sun noon". */
export function recordRepeat(line: string): RecordRepeat | null {
  const words = line.trim().replace(/\s+/g, " ");
  const recurs = /^weekly\b/i.test(words) ? "weekly" : /^every other month\b/i.test(words) ? "every-other-month" : /^monthly\b/i.test(words) ? "monthly" : /^(once|twice)\b.*\bmonth\b/i.test(words) ? "irregular" : null;
  if (!recurs) return null;
  // Its days and time before any "through" or "except", an "(also …)" note's days among them ("weekly Fri 8p (also Sat 3p)").
  const head = words.replace(/\((?!also\b)[^)]*\)/gi, " ").split(/\bthrough\b|\bexcept\b/i)[0]!;
  // A day's word whole ("Mon", "Mondays", "Thurs"): never "month"'s "mon".
  const weekdays = [...new Set([...head.matchAll(/\b(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)(?:day|days|s)?\b/gi)].map((m) => RECORD_DAYS[m[1]!.slice(0, 3).toLowerCase()]!))];
  const ordinal = (/\b(first|second|third|fourth|last)\b/i.exec(head)?.[1]?.toLowerCase() ?? null) as RecordRepeat["ordinal"];
  const clock = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\b|\bnoon\b/i.exec(head);
  const time = !clock ? null : /noon/i.test(clock[0]) ? "12:00" : `${String((Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0")}:${clock[2] ?? "00"}`;
  const through = /\bthrough\s+([A-Za-z]{3,9}\.?(?:\s+\d{1,2})?)/i.exec(words)?.[1] ?? null;
  const except = /\bexcept\s+([^)]+)/i.exec(words)?.[1]?.trim() ?? null;
  return { recurs, weekdays: recurs === "irregular" ? [] : weekdays, ordinal: recurs === "irregular" ? null : ordinal, time: recurs === "irregular" ? null : time, through, except };
}

const unXml = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/**
 * The record's standing section from poppler's `pdftohtml -xml` of its PDF: the pages after the "standing happenings"
 * heading's own page up to the "a few upcoming happenings" page, one row each (the 27 March 2026 issue: pages 83 to 138,
 * 56 rows). Its links are the page's annotations, which keep what a text export lost ("facebook" a real address).
 */
export function parseStandingRecord(xml: string): RecordRow[] {
  const pages = [...xml.matchAll(/<page number="(\d+)"[^>]*>([\s\S]*?)<\/page>/g)].map((m) => ({ page: Number(m[1]), body: m[2]! }));
  const heading = (body: string, words: RegExp) => [...body.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].some((t) => words.test(unXml(t[1]!).trim()));
  // The section's own heading page, the last before the next section's: the table of contents names both earlier.
  const upcoming = pages.findLastIndex((p) => heading(p.body, /^a few upcoming happenings$/i));
  const end = upcoming < 0 ? pages.length : upcoming;
  const start = pages.slice(0, end).findLastIndex((p) => heading(p.body, /^standing happenings$/i));
  if (start < 0) return [];
  const rows: RecordRow[] = [];
  for (const { page, body } of pages.slice(start + 1, end)) {
    const texts = [...body.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((t) => t[1]!);
    const links = [...new Set(texts.flatMap((t) => [...t.matchAll(/<a href="([^"]+)"/g)].map((a) => unXml(a[1]!))).filter((u) => /^https?:\/\//i.test(u)))];
    const plain = texts.map((t) => (/<a href/.test(t) ? "" : unXml(t).trim())).filter(Boolean);
    const repeatLine = plain.find((t) => recordRepeat(t) !== null) ?? plain.find((t) => /\b(weekly|monthly|month)\b/i.test(t)) ?? "";
    if (!repeatLine && links.length === 0) continue;
    const sentence = plain.filter((t) => t !== repeatLine).join(" ").replace(/\s+/g, " ").trim();
    rows.push({ page, links, repeatLine, repeat: repeatLine ? recordRepeat(repeatLine) : null, sentence: sentence.split(" ").length >= 6 ? sentence : null });
  }
  return rows;
}

/** poppler's pdftohtml -xml of a PDF, its text and link annotations by page, to stdout. */
async function pdfXml(pdf: string): Promise<string> {
  const { stdout } = await promisify(execFile)(popplerBin("pdftohtml"), ["-xml", "-i", "-q", "-stdout", pdf], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** The record's standing rows from its PDF (the owner's own export, as `archive/<YYYYMMDD>.pdf`); `xml` injected in tests. */
export async function readStandingRecord(pdf: string, xml: (pdf: string) => Promise<string> = pdfXml): Promise<RecordRow[]> {
  return parseStandingRecord(await xml(pdf));
}
