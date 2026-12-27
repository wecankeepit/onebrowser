/**
 * A public Google Calendar, M40: its ICS, read and cut to the weekend.
 *
 * `gcal` sources (Indivisible Baltimore County's events) are calendars with a
 * public ICS at calendar.google.com/calendar/ical/<id>/public/basic.ics, the
 * id from the embed URL the source names. Parsed here without a library:
 * unfolded lines, the escapes, DTSTART/DTEND as a TZID wall time, UTC or a
 * whole day, recurrence (DAILY, WEEKLY with BYDAY, MONTHLY by BYMONTHDAY or by
 * nth weekday, YEARLY on its date or BYMONTH's nth weekday, INTERVAL, COUNT, UNTIL), EXDATE, and moved occurrences
 * (RECURRENCE-ID). What comes out is each occurrence that overlaps the
 * weekend, its times as local wall time in the block's timezone.
 */
import { USER_AGENT } from "../feeds/poll.ts";
import type { Weekend } from "./weekend.ts";

export interface CalendarEvent {
  uid: string;
  title: string;
  /** Local wall time in the block's timezone, "YYYY-MM-DDTHH:MM", or "YYYY-MM-DD" all day. */
  start: string;
  end: string | null;
  allDay: boolean;
  location: string | null;
  /** A JSON feed's venue and street address apart (json-feed.ts); an ICS has only its LOCATION. */
  venue?: string | null;
  address?: string | null;
  url: string | null;
  description: string | null;
  /**
   * How its calendar repeats it, from its RRULE (the manager's ruling on run 38's Peace Vigil, a weekly row shown as a
   * one-weekend card): absent when it does not repeat. A moved or changed occurrence (RECURRENCE-ID) says its series'
   * repeat and `exception`.
   */
  recurs?: Recurrence;
  exception?: true;
}

/** An RRULE's kind: "monthly-by-weekday" is BYDAY's "second Saturday", "monthly" a day of the month. */
export type Recurrence = "daily" | "weekly" | "monthly" | "monthly-by-weekday" | "yearly";

/** An RRULE's kind, or null for one this does not name. */
export function recurrenceOf(rrule: string | null): Recurrence | null {
  if (!rrule) return null;
  const rule = Object.fromEntries(rrule.split(";").map((part) => part.split("=") as [string, string]));
  const freq = (rule["FREQ"] ?? "").toUpperCase();
  if (freq === "MONTHLY") return rule["BYDAY"] ? "monthly-by-weekday" : "monthly";
  return freq === "DAILY" ? "daily" : freq === "WEEKLY" ? "weekly" : freq === "YEARLY" ? "yearly" : null;
}

interface Property {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** RFC 5545 §3.1: a line beginning with a space or tab continues the one before. */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
}

function parseLine(line: string): Property | null {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...rest] = head.split(";");
  const params: Record<string, string> = {};
  for (const part of rest) {
    const eq = part.indexOf("=");
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: (name ?? "").toUpperCase(), params, value };
}

const unescapeText = (value: string) => value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

/* ---------- time, in a named zone ---------- */

/** The zone's offset from UTC at an instant, in ms (local = utc + offset). */
function offsetAt(utcMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(Number(parts["year"]), Number(parts["month"]) - 1, Number(parts["day"]), Number(parts["hour"]), Number(parts["minute"]), Number(parts["second"]));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** A wall time in a zone as an instant. */
export function zonedToUtc(wall: { y: number; m: number; d: number; h: number; min: number }, timeZone: string): number {
  const guess = Date.UTC(wall.y, wall.m - 1, wall.d, wall.h, wall.min);
  const first = guess - offsetAt(guess, timeZone);
  return guess - offsetAt(first, timeZone);
}

/** An instant as the wall time in a zone, "YYYY-MM-DDTHH:MM". */
export function utcToLocal(utcMs: number, timeZone: string): string {
  const local = new Date(utcMs + offsetAt(utcMs, timeZone));
  return local.toISOString().slice(0, 16);
}

/** A DTSTART-style value as an instant (timed) or a day (all day). */
function parseWhen(property: Property, timeZone: string): { utc: number; allDay: false } | { day: string; allDay: true } | null {
  const value = property.value.trim();
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (date || property.params["VALUE"] === "DATE") {
    if (!date) return null;
    return { day: `${date[1]}-${date[2]}-${date[3]}`, allDay: true };
  }
  const time = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!time) return null;
  const wall = { y: Number(time[1]), m: Number(time[2]), d: Number(time[3]), h: Number(time[4]), min: Number(time[5]) };
  if (time[7] === "Z") return { utc: Date.UTC(wall.y, wall.m - 1, wall.d, wall.h, wall.min, Number(time[6])), allDay: false };
  const zone = property.params["TZID"] || timeZone;
  try {
    return { utc: zonedToUtc(wall, zone), allDay: false };
  } catch {
    return { utc: zonedToUtc(wall, timeZone), allDay: false };
  }
}

/* ---------- events and their recurrences ---------- */

interface RawEvent {
  uid: string;
  title: string;
  start: Property | null;
  end: Property | null;
  rrule: string | null;
  exdates: Property[];
  recurrenceId: Property | null;
  location: string | null;
  url: string | null;
  description: string | null;
  cancelled: boolean;
}

function readEvents(ics: string): RawEvent[] {
  const events: RawEvent[] = [];
  let current: RawEvent | null = null;
  let depth = 0;
  for (const line of unfold(ics)) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      current = { uid: "", title: "", start: null, end: null, rrule: null, exdates: [], recurrenceId: null, location: null, url: null, description: null, cancelled: false };
      depth = 0;
      continue;
    }
    if (!current) continue;
    // A VALARM or other sub-component inside the event says nothing about it.
    if (/^BEGIN:/i.test(line)) {
      depth++;
      continue;
    }
    if (/^END:VEVENT$/i.test(line)) {
      events.push(current);
      current = null;
      continue;
    }
    if (/^END:/i.test(line)) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue;
    const property = parseLine(line);
    if (!property) continue;
    switch (property.name) {
      case "UID":
        current.uid = property.value.trim();
        break;
      case "SUMMARY":
        current.title = unescapeText(property.value).trim();
        break;
      case "DTSTART":
        current.start = property;
        break;
      case "DTEND":
        current.end = property;
        break;
      case "RRULE":
        current.rrule = property.value.trim();
        break;
      case "EXDATE":
        current.exdates.push(property);
        break;
      case "RECURRENCE-ID":
        current.recurrenceId = property;
        break;
      case "LOCATION":
        current.location = unescapeText(property.value).trim() || null;
        break;
      case "URL":
        current.url = property.value.trim() || null;
        break;
      case "DESCRIPTION":
        current.description = unescapeText(property.value).trim() || null;
        break;
      case "STATUS":
        current.cancelled = /^CANCELLED$/i.test(property.value.trim());
        break;
    }
  }
  return events;
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const DAY_MS = 86_400_000;
/** Recurrences are walked at most this far: enough for a weekly event started years ago. */
const MAX_STEPS = 5_000;

/** A YYYY-MM-DD and its weekday, as calendar days (UTC noon, so no zone moves them). */
const dayNumber = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const dayOf = (n: number) => new Date(n).toISOString().slice(0, 10);

/**
 * The days a rule produces from its first day, as calendar days, up to `until`
 * (inclusive) — the wall time is carried separately, so a rule never drifts an
 * hour across a daylight-saving change.
 */
function occurrenceDays(firstDay: string, rrule: string | null, lastDay: string): string[] {
  if (!rrule) return [firstDay];
  const rule = Object.fromEntries(rrule.split(";").map((part) => part.split("=") as [string, string]));
  const freq = (rule["FREQ"] ?? "").toUpperCase();
  const interval = Math.max(1, Number(rule["INTERVAL"] ?? 1) || 1);
  const count = rule["COUNT"] ? Number(rule["COUNT"]) : Infinity;
  const untilDay = rule["UNTIL"] ? `${rule["UNTIL"].slice(0, 4)}-${rule["UNTIL"].slice(4, 6)}-${rule["UNTIL"].slice(6, 8)}` : null;
  const stop = untilDay && untilDay < lastDay ? untilDay : lastDay;
  const days: string[] = [];
  let produced = 0;
  const emit = (day: string): boolean => {
    if (day < firstDay) return true;
    if (day > stop || produced >= count) return false;
    produced++;
    days.push(day);
    return true;
  };
  const start = dayNumber(firstDay);
  if (freq === "DAILY") {
    for (let i = 0; i < MAX_STEPS; i++) if (!emit(dayOf(start + i * interval * DAY_MS))) break;
  } else if (freq === "WEEKLY") {
    const byday = (rule["BYDAY"] ?? WEEKDAYS[new Date(start).getUTCDay()]!).split(",").map((d) => WEEKDAYS.indexOf(d.slice(-2).toUpperCase())).filter((d) => d >= 0).sort();
    const weekStart = start - new Date(start).getUTCDay() * DAY_MS;
    outer: for (let w = 0; w < MAX_STEPS; w++) {
      for (const weekday of byday) {
        if (!emit(dayOf(weekStart + (w * interval * 7 + weekday) * DAY_MS))) break outer;
      }
    }
  } else if (freq === "MONTHLY") {
    const first = new Date(start);
    for (let m = 0; m < MAX_STEPS / 4; m++) {
      const y = first.getUTCFullYear() + Math.floor((first.getUTCMonth() + m * interval) / 12);
      const month = (first.getUTCMonth() + m * interval) % 12;
      const inMonth: number[] = [];
      if (rule["BYDAY"]) {
        for (const spec of rule["BYDAY"].split(",")) {
          const match = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(spec);
          if (!match) continue;
          const weekday = WEEKDAYS.indexOf(match[2]!.toUpperCase());
          const nth = match[1] ? Number(match[1]) : 0;
          const all: number[] = [];
          for (let d = 1; d <= 31; d++) {
            const at = Date.UTC(y, month, d);
            if (new Date(at).getUTCMonth() !== month) break;
            if (new Date(at).getUTCDay() === weekday) all.push(at);
          }
          if (nth > 0 && all[nth - 1] !== undefined) inMonth.push(all[nth - 1]!);
          else if (nth < 0 && all[all.length + nth] !== undefined) inMonth.push(all[all.length + nth]!);
          else if (nth === 0) inMonth.push(...all);
        }
      } else {
        const d = Number(rule["BYMONTHDAY"] ?? first.getUTCDate());
        const at = Date.UTC(y, month, d);
        if (new Date(at).getUTCMonth() === month) inMonth.push(at);
      }
      let more = true;
      for (const at of inMonth.sort((a, b) => a - b)) if (!(more = emit(dayOf(at)))) break;
      if (!more || dayOf(Date.UTC(y, month, 1)) > stop) break;
    }
  } else if (freq === "YEARLY") {
    // The manager's card on 97b319d: a yearly row on its date in any year, by its BYMONTH (else its first month) and
    // its BYMONTHDAY (else its first day), or BYMONTH's nth weekday ("FREQ=YEARLY;BYMONTH=11;BYDAY=4TH").
    const first = new Date(start);
    const months = (rule["BYMONTH"] ? rule["BYMONTH"].split(",").map(Number) : [first.getUTCMonth() + 1]).filter((m) => m >= 1 && m <= 12).sort((a, b) => a - b);
    for (let n = 0; n < MAX_STEPS / 12; n++) {
      const y = first.getUTCFullYear() + n * interval;
      if (dayOf(Date.UTC(y, 0, 1)) > stop) break;
      const inYear: number[] = [];
      for (const m of months) {
        if (rule["BYDAY"]) {
          const match = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(rule["BYDAY"].split(",")[0]!);
          if (!match) continue;
          const weekday = WEEKDAYS.indexOf(match[2]!.toUpperCase());
          const nth = match[1] ? Number(match[1]) : 1;
          const all: number[] = [];
          for (let d = 1; d <= 31; d++) {
            const at = Date.UTC(y, m - 1, d);
            if (new Date(at).getUTCMonth() !== m - 1) break;
            if (new Date(at).getUTCDay() === weekday) all.push(at);
          }
          const at = nth > 0 ? all[nth - 1] : all[all.length + nth];
          if (at !== undefined) inYear.push(at);
        } else {
          const d = Number(rule["BYMONTHDAY"] ?? first.getUTCDate());
          const at = Date.UTC(y, m - 1, d);
          if (new Date(at).getUTCMonth() === m - 1) inYear.push(at);
        }
      }
      let more = true;
      for (const at of inYear.sort((a, b) => a - b)) if (!(more = emit(dayOf(at)))) break;
      if (!more) break;
    }
  } else {
    // A rule this does not read: the first occurrence alone, which is never wrong about the day it names.
    return [firstDay];
  }
  return days;
}

/**
 * The events that overlap the weekend (Friday 00:00 to Sunday 24:00, local),
 * each occurrence once, cancelled ones and EXDATEs left out, a moved
 * occurrence taking the place of the one it moves.
 */
export function calendarEventsIn(ics: string, weekend: Weekend, timeZone: string): CalendarEvent[] {
  const raw = readEvents(ics);
  const windowStart = zonedToUtc({ y: Number(weekend.fri.slice(0, 4)), m: Number(weekend.fri.slice(5, 7)), d: Number(weekend.fri.slice(8, 10)), h: 0, min: 0 }, timeZone);
  const windowEnd = windowStart + 3 * DAY_MS + 2 * 3_600_000; // to Sunday's end, with room for a DST change
  const sunEnd = zonedToUtc({ y: Number(weekend.sun.slice(0, 4)), m: Number(weekend.sun.slice(5, 7)), d: Number(weekend.sun.slice(8, 10)), h: 24, min: 0 }, timeZone);
  const lastDay = weekend.sun;

  // Moved occurrences, by event and the start they replace.
  const moved = new Map<string, Set<string>>();
  for (const event of raw) {
    if (!event.recurrenceId) continue;
    const when = parseWhen(event.recurrenceId, timeZone);
    if (!when) continue;
    const key = when.allDay ? when.day : utcToLocal(when.utc, timeZone);
    if (!moved.has(event.uid)) moved.set(event.uid, new Set());
    moved.get(event.uid)!.add(key);
  }

  // Each series' repeat, by its uid, for its moved occurrences too.
  const seriesOf = new Map(raw.filter((e) => e.rrule).map((e) => [e.uid, recurrenceOf(e.rrule)]));
  const out: CalendarEvent[] = [];
  for (const event of raw) {
    if (event.cancelled || !event.start) continue;
    const recurs = seriesOf.get(event.uid) ?? null;
    const repeat = { ...(recurs ? { recurs } : {}), ...(event.recurrenceId ? { exception: true as const } : {}) };
    const start = parseWhen(event.start, timeZone);
    if (!start) continue;
    const end = event.end ? parseWhen(event.end, timeZone) : null;
    const excluded = new Set(
      event.exdates.flatMap((property) =>
        property.value.split(",").map((value) => {
          const when = parseWhen({ ...property, value }, timeZone);
          return when ? (when.allDay ? when.day : utcToLocal(when.utc, timeZone)) : "";
        }),
      ),
    );
    const skipped = event.recurrenceId ? new Set<string>() : (moved.get(event.uid) ?? new Set<string>());

    if (start.allDay) {
      const length = end && end.allDay ? Math.max(1, Math.round((dayNumber(end.day) - dayNumber(start.day)) / DAY_MS)) : 1;
      for (const day of occurrenceDays(start.day, event.recurrenceId ? null : event.rrule, lastDay)) {
        if (excluded.has(day) || skipped.has(day)) continue;
        const lastOf = dayOf(dayNumber(day) + (length - 1) * DAY_MS);
        if (lastOf < weekend.fri || day > weekend.sun) continue;
        out.push({ uid: event.uid, title: event.title, start: day, end: length > 1 ? lastOf : null, allDay: true, location: event.location, url: event.url, description: event.description, ...repeat });
      }
      continue;
    }

    const duration = end && !end.allDay ? Math.max(0, end.utc - start.utc) : 0;
    const wall = utcToLocal(start.utc, event.start.params["TZID"] || timeZone);
    const zone = event.start.params["TZID"] || timeZone;
    const [firstDay, clock] = [wall.slice(0, 10), wall.slice(11)];
    for (const day of occurrenceDays(firstDay, event.recurrenceId ? null : event.rrule, lastDay)) {
      const at =
        day === firstDay
          ? start.utc
          : zonedToUtc({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)), d: Number(day.slice(8, 10)), h: Number(clock.slice(0, 2)), min: Number(clock.slice(3, 5)) }, zone);
      const local = utcToLocal(at, timeZone);
      if (excluded.has(local) || skipped.has(local)) continue;
      if (at >= sunEnd || at + duration <= windowStart || at > windowEnd) continue;
      out.push({ uid: event.uid, title: event.title, start: local, end: duration ? utcToLocal(at + duration, timeZone) : null, allDay: false, location: event.location, url: event.url, description: event.description, ...repeat });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}

/** The public ICS address for a calendar id. */
export function icsUrlFor(calendarId: string): string {
  return `https://calendar.google.com/calendar/ical/${encodeURIComponent(calendarId)}/public/basic.ics`;
}

export const ICS_TIMEOUT_MS = 30_000;
export const ICS_MAX_BYTES = 5_000_000;

/**
 * Read a public calendar's ICS: that one address, once, bounded, in the feeds
 * poller's manner (manager's ruling, 23 October 2026): no cookies, the
 * User-Agent naming onebrowser, the host named by config, never by a page.
 */
export async function fetchCalendar(calendarId: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  return fetchIcs(icsUrlFor(calendarId), fetchImpl);
}

/** A public ICS by its address, as a calendar is read: onebrowser's User-Agent, no cookies, no redirect, capped. */
export async function fetchIcs(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/calendar" },
    credentials: "omit",
    signal: AbortSignal.timeout(ICS_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`the calendar answered HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > ICS_MAX_BYTES) throw new Error(`the calendar is larger than ${ICS_MAX_BYTES} bytes`);
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error("the calendar's answer is not an ICS calendar");
  return text;
}
