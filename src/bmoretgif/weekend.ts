/**
 * The weekend an issue is for, M40: Friday to Sunday of the nearest upcoming
 * weekend — this one when it is already Saturday or Sunday, and this Friday on
 * a Friday (the run is Friday 04:00). Days are the local calendar in the
 * block's timezone, as YYYY-MM-DD; the Friday names the issue's folder.
 */
import { dayIn } from "../front-page/files.ts";

export interface Weekend {
  fri: string;
  sat: string;
  sun: string;
}

const addDays = (day: string, n: number): string => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
};

/** 0 Sunday … 6 Saturday, of a YYYY-MM-DD as a calendar day. */
const weekdayOf = (day: string): number => new Date(`${day}T12:00:00Z`).getUTCDay();

export function weekendFor(now: Date, timeZone: string): Weekend {
  const today = dayIn(timeZone, now);
  const weekday = weekdayOf(today);
  // Back to this weekend's Friday on Sat (−1) and Sun (−2); otherwise on to the next Friday (Fri: 0).
  const toFriday = weekday === 6 ? -1 : weekday === 0 ? -2 : (5 - weekday + 7) % 7;
  const fri = addDays(today, toFriday);
  return { fri, sat: addDays(fri, 1), sun: addDays(fri, 2) };
}

/** Is a local day (YYYY-MM-DD) one of the weekend's three? */
export function inWeekend(day: string, weekend: Weekend): boolean {
  return day === weekend.fri || day === weekend.sat || day === weekend.sun;
}
