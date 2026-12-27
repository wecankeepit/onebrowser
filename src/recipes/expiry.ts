/**
 * Reading an expiry date off a page, plan section 13.
 *
 * The New York Times confirmation says "Your access will expire on September 8,
 * 2026" and nothing more precise. A date with no time is the end of that day
 * where the site is, not midnight where the daemon is, so the whole day is
 * counted and the refresh is scheduled from its end.
 */

export const SITE_TIME_ZONE = "America/New_York";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** How far a zone's wall clock is from UTC at a given instant. */
function offsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return asUtc - at;
}

/** The last second of a calendar day in a zone, as an instant. */
export function endOfDayIn(
  year: number,
  month: number,
  day: number,
  timeZone = SITE_TIME_ZONE,
): Date {
  const wall = Date.UTC(year, month - 1, day, 23, 59, 59);
  // Two passes, because the offset itself depends on the instant and a day that
  // changes offset would otherwise land an hour out.
  let instant = wall - offsetMs(wall, timeZone);
  instant = wall - offsetMs(instant, timeZone);
  return new Date(instant);
}

/**
 * "Your access will expire on September 8, 2026" and the shapes around it.
 * Returns null rather than guessing when the wording is not what was expected.
 */
export function parseExpiry(text: string, timeZone = SITE_TIME_ZONE): string | null {
  const match = /expire[sd]?\s+on\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/i.exec(text);
  if (!match) return null;

  const month = MONTHS.indexOf(match[1]!.toLowerCase());
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (month < 0 || day < 1 || day > 31 || year < 2000 || year > 2100) return null;

  return endOfDayIn(year, month + 1, day, timeZone).toISOString();
}
