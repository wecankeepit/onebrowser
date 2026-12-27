/**
 * bmoreTGIF's on-view span (the manager's card from the owner's read of the
 * 30 October issue): an exhibition's own page, or a curator's words, saying
 * when it is on view decides its launch weekend, however many days of gallery
 * hours a curator prints for it. Run 38's "Jones Falls 2076 Exhibition": Visit
 * Baltimore and the Fishbowl listed Sunday's hours, and thepeale.org said "On
 * View October 15 – November 22, 2026"; it opened before the weekend, so it is
 * an exhibition left out (issue.ts, goal 2).
 *
 * Read from the words, never inferred: a span counts only beside words that
 * say on view ("On view", "on display", "exhibition dates"), and only with
 * both its first and its last day.
 */
import type { Weekend } from "./weekend.ts";

export interface OnViewSpan {
  /** "YYYY-MM-DD", its first and last days on view. */
  start: string;
  end: string;
  /** The words that say so, as the page has them. */
  words: string;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(?:,?\\s+(\\d{4}))?";
/** Words that say a span is when it is on view, and the span after them: "On View October 15 – November 22, 2026", "on view Oct. 3–31". */
const ON_VIEW = new RegExp(
  `\\b(?:on view|on display|on exhibit|exhibition dates?|exhibition runs?|exhibit runs?)\\b[\\s:,]*(?:from\\s+)?${MONTH}\\s+${DAY}${YEAR}\\s*(?:[–—-]|to|through|thru|until)\\s*(?:${MONTH}\\s+)?${DAY}${YEAR}\\b`,
  "gi",
);

const pad = (n: number) => String(n).padStart(2, "0");
const realDay = (day: string) => {
  const at = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};
const monthOf = (word: string) => MONTHS[word.toLowerCase().slice(0, 3)]!;

/**
 * The first span on view the text states, or null. A year it leaves out is
 * the weekend's, or the year before for a span that would otherwise begin
 * months after it; an end before its start is in the next year.
 */
export function onViewSpan(text: string, weekend: Weekend): OnViewSpan | null {
  const flat = text.replace(/⟦(img )?\d+⟧/g, " ").replace(/\s+/g, " ");
  for (const m of flat.matchAll(ON_VIEW)) {
    const [words, fromMonth, fromDay, fromYear, toMonth, toDay, toYear] = m as unknown as [string, string, string, string | undefined, string | undefined, string, string | undefined];
    const startMonth = monthOf(fromMonth);
    const endMonth = toMonth ? monthOf(toMonth) : startMonth;
    const weekendYear = Number(weekend.fri.slice(0, 4));
    const weekendMonth = Number(weekend.fri.slice(5, 7));
    let startYear = Number(fromYear ?? toYear ?? weekendYear);
    let endYear = Number(toYear ?? startYear);
    // "October 15 – January 10, 2027": the year given is the end's; it began the year before.
    if (!fromYear && toYear && endMonth < startMonth) startYear = endYear - 1;
    // No year at all: a span beginning more than six months after the weekend began the year before.
    if (!fromYear && !toYear && startMonth - weekendMonth > 6) {
      startYear -= 1;
      endYear -= 1;
    }
    if (!toYear && endMonth < startMonth) endYear = startYear + 1;
    const start = `${startYear}-${pad(startMonth)}-${pad(Number(fromDay))}`;
    const end = `${endYear}-${pad(endMonth)}-${pad(Number(toDay))}`;
    if (!realDay(start) || !realDay(end) || end < start) continue;
    return { start, end, words: words.trim() };
  }
  return null;
}

/** On view since before this Friday and still on view this weekend: an exhibition past its launch weekend. */
export function openedBefore(span: OnViewSpan, weekend: Weekend): boolean {
  return span.start < weekend.fri && span.end >= weekend.fri;
}

/** One event an exhibition's page dates and times: a reception, a talk, a closing. */
export interface ExhibitionEvent {
  /** Its name as the page has it: "Artist Roundtable". */
  name: string;
  /** "YYYY-MM-DDTHH:MM", local. */
  start: string;
  end: string | null;
  /** The page's line for it. */
  words: string;
}

/** Words that name an event, not the opening hours: a name without one is not read. */
const EVENT_WORD = /\b(reception|opening|closing|talk|tour|roundtable|panel|discussion|conversation|lecture|reading|performance|screening|workshop|charr?ette|celebration|party|concert|demonstration|walk-?through|q ?& ?a|signing|symposium|launch)\b/i;
const HOURS_WORD = /\b(hours|open daily|admission)\b/i;
const MERIDIEM = "(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?|noon)";
/** A date with its clock: "October 15, 2026, 5-7 PM", "Saturday, Oct. 31, 1–4pm", "November 1 at 2 p.m.". */
const DATED = new RegExp(
  `(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s+)?${MONTH}\\s+${DAY}${YEAR}[,\\s]*(?:at|from|@|\\|)?\\s*(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}?(?:\\s*(?:[–—-]|to)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM})?`,
  "gi",
);

/** A month and its day ("Nov 1"), never inside a listed name: a name never runs over another date. */
const SAYS_DATE_SOURCE = `\\b${MONTH.replace("(", "(?:")}\\s+\\d{1,2}\\b`;
/** A name holding a date or a clock is a run of a page's words, never one event's name. */
const NOT_A_NAME = new RegExp(`${SAYS_DATE_SOURCE}|\\b\\d{1,2}(?::\\d{2})?\\s*${MERIDIEM.replace("(", "(?:")}`, "i");
/** A site's list of what is on, its name between its date and its clock: "Nov 1 Jones Falls 2076 Communiy Design Charette 1:00 pm" (the Peale's What's On). */
const LISTED = new RegExp(`\\b${MONTH}\\s+${DAY}\\s+([A-Za-z](?:(?!${SAYS_DATE_SOURCE})[^|»\\n]){2,88}?)\\s+(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}(?:\\s*(?:[–—-]|to)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM})?`, "gi");

/** A clock as 24-hour minutes, by its own meridiem, else the one after it ("5-7 PM"), unless that puts it after its end. */
function minutesAt(hour: string, minute: string | undefined, meridiem: string | undefined): number | null {
  let h = Number(hour);
  const m = Number(minute ?? 0);
  if (h > 23 || m > 59) return null;
  const said = (meridiem ?? "").toLowerCase().replace(/[.\s]/g, "");
  if (said === "noon") return 12 * 60 + m;
  if (said === "pm" && h < 12) h += 12;
  if (said === "am" && h === 12) h = 0;
  return h * 60 + m;
}

/**
 * The events an exhibition's page dates inside the weekend, each with its clock: a line that names an event
 * ("Opening Reception: October 15, 2026, 5-7 PM | RSVP", the Peale's), by the words before its date on the
 * line, else after its clock; or a site's list of what is on, its name between its date and its clock ("Nov 1
 * Jones Falls 2076 Communiy Design Charette 1:00 pm", the Peale's home page). Never its opening hours: a line that
 * names no event, or names hours, is not read.
 */
export function exhibitionEvents(text: string, weekend: Weekend): ExhibitionEvent[] {
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  const weekendYear = Number(weekend.fri.slice(0, 4));
  const weekendMonth = Number(weekend.fri.slice(5, 7));
  const out = new Map<string, ExhibitionEvent>();
  type Said = { month: string; day: string; year: string | undefined; fromHour: string; fromMinute?: string; fromMeridiem?: string; toHour?: string; toMinute?: string; toMeridiem?: string };
  const add = (names: readonly string[], said: Said, words: string) => {
    // A bare number after the date is a clock only with a meridiem somewhere: "October 15, 2026" alone is not one.
    if (!said.fromMeridiem && !said.toMeridiem) return;
    const monthNo = MONTHS[said.month.toLowerCase().slice(0, 3)]!;
    const yearNo = said.year ? Number(said.year) : monthNo - weekendMonth > 6 ? weekendYear - 1 : weekendYear;
    const date = `${yearNo}-${pad(monthNo)}-${pad(Number(said.day))}`;
    if (!days.has(date)) return;
    const end = said.toHour ? minutesAt(said.toHour, said.toMinute, said.toMeridiem) : null;
    let begin = minutesAt(said.fromHour, said.fromMinute, said.fromMeridiem ?? said.toMeridiem);
    // "11-2 PM": its own morning, not 11 at night.
    if (begin !== null && end !== null && !said.fromMeridiem && begin > end) begin -= 12 * 60;
    if (begin === null || begin < 0) return;
    const name = names.find((n) => n && EVENT_WORD.test(n) && !HOURS_WORD.test(n) && !NOT_A_NAME.test(n));
    if (!name || name.length > 90) return;
    const clock = (minutes: number) => `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
    const start = clock(begin);
    if (!out.has(start)) out.set(start, { name, start, end: end !== null && end > begin ? clock(end) : null, words });
  };
  for (const raw of text.replace(/⟦(img )?\d+⟧/g, " ").split(/\n+/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    for (const m of line.matchAll(DATED)) {
      const [, month, day, year, fromHour, fromMinute, fromMeridiem, toHour, toMinute, toMeridiem] = m as unknown as (string | undefined)[];
      const before = line.slice(0, m.index).replace(/[\s:–—|,-]+$/, "").split(/[|•·]/).at(-1)!.trim();
      const after = line.slice(m.index! + m[0].length).replace(/^[\s:–—|,-]+/, "").split(/[|•·.]/)[0]!.trim();
      add([before, after], { month: month!, day: day!, year, fromHour: fromHour!, fromMinute, fromMeridiem, toHour, toMinute, toMeridiem }, line.length > 200 ? m[0] : line);
    }
  }
  // A list's date, name and clock are often three lines of one item: read over the page's words as one run.
  for (const m of text.replace(/⟦(img )?\d+⟧/g, " ").replace(/\s+/g, " ").matchAll(LISTED)) {
    const [words, month, day, name, fromHour, fromMinute, fromMeridiem, toHour, toMinute, toMeridiem] = m as unknown as (string | undefined)[];
    add([name!.trim()], { month: month!, day: day!, year: undefined, fromHour: fromHour!, fromMinute, fromMeridiem, toHour, toMinute, toMeridiem }, words!);
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}

const GENERIC = new Set(["the", "a", "an", "at", "of", "and", "in", "on", "exhibition", "exhibit", "show", "gallery", "galleries"]);
const titleWords = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !GENERIC.has(w));

/** Does an event a site lists name the exhibition: most of its title's own words, "exhibition" and the like aside. */
export function namesExhibition(name: string, exhibition: string): boolean {
  const own = [...new Set(titleWords(exhibition))];
  const said = new Set(titleWords(name));
  return own.length > 0 && own.filter((w) => said.has(w)).length / own.length >= 0.6;
}
