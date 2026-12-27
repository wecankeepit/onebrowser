/**
 * A happening's occurrences, M40 v2 (plan b3f2695, the second ruling): the
 * dates and start times its own page and its ticket page give, so the label
 * is the event's, "Fri 7p (also Sat 7p, Sun 3p)", not a curator's clockless
 * "Fri". An end is kept but never shown.
 *
 * From the page's own schema.org events when it declares them (extract.ts),
 * which need no model; else one small model call over the page's words,
 * held to real dates and clocks. Only those inside the weekend make the label;
 * the listing's own date is the fallback.
 */
import type { TgifEvent } from "./extract.ts";
import { utcToLocal } from "./ics.ts";
import type { Weekend } from "./weekend.ts";

export interface Occurrence {
  /** Local wall time, "YYYY-MM-DDTHH:MM" (or "YYYY-MM-DD" with no clock). */
  start: string;
  end: string | null;
}

const LOCAL = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/;
const ZONED = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

const realDay = (day: string) => {
  const at = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

/** A schema.org date as local wall time: one with an offset converted, one without taken as written. Null when it is not a date. */
export function localWhen(value: string, timeZone: string): string | null {
  const text = value.trim();
  if (ZONED.test(text) && text.includes("T")) {
    const at = Date.parse(text);
    return Number.isNaN(at) ? null : utcToLocal(at, timeZone);
  }
  const m = LOCAL.exec(text);
  if (!m || !realDay(m[1]!)) return null;
  if (m[2] === undefined) return m[1]!;
  return Number(m[2]) < 24 && Number(m[3]) < 60 ? `${m[1]}T${m[2]}:${m[3]}` : m[1]!;
}

const WORD = /[a-z0-9][a-z0-9'’-]{1,}/g;
const wordsOf = (text: string) => new Set(text.toLowerCase().match(WORD) ?? []);

/**
 * The page's declared events that are this happening's (named for it, or
 * the page's only one), as occurrences.
 */
/** The page's declared events that are this happening's: named for it by the shorter name's words, or the page's only one. */
export function eventsFor(events: readonly TgifEvent[], title: string): TgifEvent[] {
  const titleWords = wordsOf(title);
  // "Photograph 51" and "“Photograph 51” by Anna Ziegler" name one happening.
  const named = (e: TgifEvent) => {
    if (!e.name) return events.length === 1;
    const name = wordsOf(e.name);
    const [short, long] = name.size <= titleWords.size ? [name, titleWords] : [titleWords, name];
    return short.size > 0 && [...short].filter((w) => long.has(w)).length / short.size >= 0.6;
  };
  return events.filter(named);
}

export function eventOccurrences(events: readonly TgifEvent[], title: string, timeZone: string): Occurrence[] {
  const out = new Map<string, Occurrence>();
  for (const e of eventsFor(events, title)) {
    const start = localWhen(e.startDate, timeZone);
    if (!start) continue;
    const end = e.endDate ? localWhen(e.endDate, timeZone) : null;
    // An end that is not after the start (or on another day) is no end of this occurrence.
    if (!out.has(start)) out.set(start, { start, end: end && end > start && end.slice(0, 10) === start.slice(0, 10) ? end : null });
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}

export const OCCURRENCES_SCHEMA = {
  type: "OBJECT",
  properties: {
    occurrences: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          date: { type: "STRING", description: "YYYY-MM-DD" },
          start: { type: "STRING", nullable: true, description: "HH:MM, 24-hour, local; null when the page gives no time" },
          end: { type: "STRING", nullable: true, description: "HH:MM, 24-hour, local" },
        },
        required: ["date"],
      },
    },
  },
  required: ["occurrences"],
};

const fullDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function occurrencesPrompt(title: string, pageText: string, weekend: Weekend): { system: string; user: string } {
  return {
    system: [
      `You read one page about a happening and list its occurrences: each date it takes place, with its start time and end time when the page gives them. The weekend in question is ${fullDate(weekend.fri)} to ${fullDate(weekend.sun)}; resolve dates without a year from it.`,
      "Only this happening's own occurrences, never other events the page lists. Use only what the page says: leave out a time it does not give. An empty list when it gives no dates.",
    ].join("\n"),
    user: `Happening: ${title}\n\n${pageText.replace(/⟦(img )?\d+⟧/g, " ").replace(/[ \t]+/g, " ").slice(0, 12_000)}`,
  };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The model's answer, held to real dates and clocks, each once. */
export function validateOccurrences(answer: unknown): Occurrence[] {
  const raw = Array.isArray((answer as { occurrences?: unknown } | null)?.occurrences) ? ((answer as { occurrences: unknown[] }).occurrences as Record<string, unknown>[]) : [];
  const out = new Map<string, Occurrence>();
  for (const item of raw) {
    const date = item?.["date"];
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !realDay(date)) continue;
    const start = typeof item["start"] === "string" && TIME.test(item["start"]) ? `${date}T${item["start"]}` : date;
    const end = typeof item["end"] === "string" && TIME.test(item["end"]) && start.includes("T") && `${date}T${item["end"]}` > start ? `${date}T${item["end"]}` : null;
    if (!out.has(start)) out.set(start, { start, end });
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}

/** The occurrences inside the weekend, Friday to Sunday. */
export function weekendOccurrences(occurrences: readonly Occurrence[], weekend: Weekend): Occurrence[] {
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  return occurrences.filter((o) => days.has(o.start.slice(0, 10)));
}
