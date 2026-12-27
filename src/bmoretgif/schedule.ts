/**
 * An organiser's list of what it holds (the manager's ruling on run 38's Peace Vigil, part 2): read for one happening,
 * a list page names its own page by a link whose words are its title, else says how often it is held, in a row of its
 * "Regularly Scheduled" kind ("Fridays | 5:30 – 6:30 PM | Peace Vigil: No War on Iran", Homewood Friends' table). Read
 * from the words, standalone, so a place's own events list can feed it as a search's answer does today.
 */
import type { FrontLink } from "../front-page/files.ts";
import { linkWords, samePageAs } from "./listings.ts";

export interface ScheduledRow {
  /** The row's words as the page gives them, its weekday first. */
  words: string;
  /** The days it is held on, 0 Sunday to 6 Saturday. */
  weekdays: number[];
  /** Held on an nth weekday of each month ("1st Sundays"), not each week. */
  monthly: boolean;
}

const DAY = "(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?";
/** A weekday said to recur: "Every Sunday", "Fridays", "1st Sundays", "Friday evenings", "each Tue". */
const RECURRING = new RegExp(`\\b(?:(?:every|each)\\s+(?:(?:1st|2nd|3rd|4th|5th|last|first|second|third|fourth)\\s+)?${DAY}s?|(?:(1st|2nd|3rd|4th|5th|last|first|second|third|fourth)\\s+)?${DAY}s\\b|${DAY}\\s+(?:evenings|mornings|afternoons|nights))\\b`, "gi");
const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const SMALL = new Set(["the", "and", "for", "with", "from", "into", "our", "your"]);
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !SMALL.has(w));

/** Does a line name the happening: most of its title's words in it, and no long paragraph. */
function names(line: string, title: string): boolean {
  const own = [...new Set(words(title))];
  const said = new Set(words(line));
  return line.length <= 120 && own.length > 0 && own.filter((w) => said.has(w)).length / own.length >= 0.6;
}

/** The weekdays a recurring phrase names, and whether by the month. */
function recurring(line: string): { weekdays: number[]; monthly: boolean } | null {
  const weekdays: number[] = [];
  let monthly = false;
  for (const m of line.matchAll(RECURRING)) {
    const day = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[0]).toLowerCase();
    const at = NAMES.findIndex((n) => new RegExp(`\\b${n}`).test(m[0].toLowerCase()) || day.startsWith(n));
    if (at >= 0 && !weekdays.includes(at)) weekdays.push(at);
    if (/\b(1st|2nd|3rd|4th|5th|last|first|second|third|fourth)\b/i.test(m[0])) monthly = true;
  }
  return weekdays.length ? { weekdays, monthly } : null;
}

/**
 * The row that says how often the happening is held: a line naming it, with a recurring weekday on it or on one of the
 * three lines before it (a table's cells, one to a line: its day, its time, its name).
 */
export function scheduledRow(text: string, title: string): ScheduledRow | null {
  const lines = text.replace(/⟦(img )?\d+⟧/g, " ").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    if (!names(lines[i]!, title)) continue;
    for (let back = 0; back <= 3 && i - back >= 0; back++) {
      const found = recurring(lines[i - back]!);
      if (found) return { words: lines.slice(i - back, i + 1).join(" "), ...found };
    }
  }
  return null;
}

/** The list's link whose words are the happening's title, off the list itself: its own page to read. Null without one. */
export function titledOnList(links: readonly FrontLink[], list: string, title: string): string | null {
  const key = linkWords(title);
  if (key.length < 6) return null;
  return links.find((l) => /^https?:\/\//i.test(l.url) && linkWords(l.text) === key && !samePageAs(l.url, list))?.url ?? null;
}
