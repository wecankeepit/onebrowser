/**
 * Standing, judged on its own (ruled 29 October 2026: the two judgments are orthogonal):
 * dedup's block call answers "same" alone, and this asks, for one happening, whether it is held week after week (or
 * monthly on the same day of the week) in the same shape, on the evidence shown: its page's own later days, its curators' words, and
 * the registry's history of its host. A calendar's RRULE and an organiser's schedule row are the source's own word and
 * need no call (collate.ts). Yearly is never standing. Two sightings of a one-day happening are no recurrence: the
 * history decides alone only from three weekends of the same happening on the same host.
 */
import { registrableOf } from "../policy/resolve.ts";
import type { BmoretgifHappening, BmoretgifRepeat } from "../store/index.ts";
import type { IssueStanding } from "./issue.ts";
import type { Weekend } from "./weekend.ts";
import { titlesAgree, type HostHistory } from "./dedup.ts";

/** How often a standing happening is held, as its card's row says it ("Fri 7p · weekly"). */
export type Repeat = "weekly" | "monthly";

export interface StandingCase {
  title: string;
  start: string;
  venue: string | null;
  /** Its curators' words for it, each by its source. */
  words: { source: string; text: string }[];
  /** The later days its own page lists it again under (`pageRepeats`). */
  repeats: readonly string[];
  /** What the registry has seen from its hosts, the most recent first. */
  history: readonly HostHistory[];
}

export interface StandingVerdict {
  standing: boolean;
  recurs: Repeat;
  /** What it rests on: its page's later days, its curators' words, or its host's history. */
  evidence: "page" | "words" | "history";
  /** The words, or the history line, it rests on. */
  quote: string;
  reason: string;
}

/** A history of the same happening on its host this many weekends long decides alone. */
export const HISTORY_WEEKENDS = 3;

/** Words that say a happening recurs: "every Friday", "weekly", "monthly", "first Saturdays". */
const SAYS_REPEAT = /\b(weekly|monthly|bi-?weekly|every\s+(?:two|2)\s+weeks|every\s+other\s+week|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days|every\s+(?:week|month|(?:other\s+)?(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?s?|(?:first|second|third|fourth|last)\s+\w+)|each\s+(?:week|month|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?)|(?:1st|2nd|3rd|4th|first|second|third|fourth|last)\s+(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*days)\b/i;

/**
 * Its words: its title's first when its title says it repeats (run 58, card m: "Monthly Bingo", SoBo Post's, stayed a
 * card), then each source's.
 */
const wordsOf = (c: StandingCase): StandingCase["words"] => (SAYS_REPEAT.test(c.title) ? [{ source: "its title", text: c.title }, ...c.words] : c.words);

/** Its host's history of this same happening: entries whose titles agree with its own. */
const ownHistory = (c: StandingCase) => c.history.filter((h) => h.title && titlesAgree(h.title, c.title));

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SERIES_DAY = "(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+([a-z]{3})[a-z]*\\.?\\s+(\\d{1,2})";
/** A series' page, as Wix events write one (1bcf553 (i): GBDSA's "POC Happy Hour 2 Times Fri, Nov 6 - Fri, Dec 4"). */
const SERIES = new RegExp(`\\b(\\d+)\\s+times\\s+${SERIES_DAY}\\s*[-–]\\s*${SERIES_DAY}`, "i");

/**
 * The later days a series' own page says it is held again (1bcf553 (i)): "<N> Times <first> - <last>", N two or more,
 * its last day after the weekend; its year the weekend's, or the next when its month is earlier. The middle ones are
 * not said, so the last alone; evidence for the standing judgment as its page's later days are.
 */
export function seriesRepeats(text: string, weekend: Weekend): string[] {
  const series = SERIES.exec(text);
  if (!series || Number(series[1]) < 2) return [];
  const month = MONTHS.indexOf(series[4]!.toLowerCase());
  if (month < 0) return [];
  const year = Number(weekend.fri.slice(0, 4)) + (month < Number(weekend.fri.slice(5, 7)) - 1 ? 1 : 0);
  const last = `${year}-${String(month + 1).padStart(2, "0")}-${series[5]!.padStart(2, "0")}`;
  return last > weekend.sun ? [last] : [];
}

/**
 * The repeat its words say, for a happening the owner moved to standing (030a00d (g)): monthly when they name a
 * month or a week of it ("first Fridays", "every month"), weekly when they say it repeats otherwise, else none.
 */
export function repeatIn(text: string): Repeat | null {
  if (/\b(?:monthly|every month|each month|(?:first|second|third|fourth|last|1st|2nd|3rd|4th)\s+(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)\b/i.test(text)) return "monthly";
  return SAYS_REPEAT.test(text) ? "weekly" : null;
}

/** Is there anything to judge: its page's later days, its curators' words saying it repeats, or any history of it. */
export function standingEvidence(c: StandingCase): boolean {
  return c.repeats.length > 0 || wordsOf(c).some((w) => SAYS_REPEAT.test(w.text)) || ownHistory(c).length > 0;
}

export const STANDING_SCHEMA = {
  type: "OBJECT",
  properties: {
    standing: { type: "BOOLEAN", description: "true only when it is held week after week, or monthly on the same day of the week (any day, Saturday and Sunday too), in the same shape" },
    recurs: { type: "STRING", enum: ["weekly", "monthly"], nullable: true, description: "when standing: how often" },
    evidence: { type: "STRING", enum: ["page", "words", "history"], nullable: true, description: "when standing: what it rests on" },
    quote: { type: "STRING", nullable: true, description: "when standing: the words or the history line it rests on, exactly as shown" },
    reason: { type: "STRING" },
  },
  required: ["standing", "reason"],
};

const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const historyLine = (h: HostHistory) => `${h.title || "(untitled)"} [${h.kind}, ${h.weekends} weekend${h.weekends === 1 ? "" : "s"}, ${h.firstSeen} to ${h.lastSeen}]`;

export function standingPrompt(c: StandingCase, guidance: readonly string[] = []): { system: string; user: string } {
  return {
    system: [
      "You judge one happening from Baltimore curators' listings for one weekend: is it a standing happening, held week after week (or monthly on the same day of the week, any day, Saturday and Sunday too) in the same shape, like a weekly trivia night, an open mic, a standing protest, a weekly market or a monthly swap?",
      "Judge only on the evidence shown: its curators' words saying it recurs (\"every Saturday\", \"weekly\", \"first Fridays\"), its own page listing it again on later days, or its host's history of this same happening. A title that sounds regular is no evidence (\"Trivia Night\"), but a title that says it repeats (\"Monthly Bingo\", \"Weekly Jazz Jam\") is its own words, as are its own page's and the description written of it. An annual happening is not standing.",
      "Two sightings are no recurrence: a class, a workshop or a party seen on two weekends is not standing unless its own words say it repeats. A run of dated events, each its own (a play's run, a festival's days), is not standing.",
      "Answer standing true or false. When true, say how often (weekly or monthly), what it rests on (page, words or history), and quote that evidence exactly as shown.",
      ...(guidance.length > 0 ? ["The owner's standing guidance, under the rules above:", ...guidance.map((g) => `- ${g}`)] : []),
    ].join("\n"),
    user: [
      `Happening: ${c.title}`,
      `When: ${c.start}${c.venue ? `, at ${c.venue}` : ""}`,
      ...wordsOf(c).map((w) => `${w.source} says: ${w.text.replace(/\s+/g, " ").slice(0, 400)}`),
      ...(c.repeats.length ? [`Its page lists it again on: ${c.repeats.map(shortDay).join("; ")}`] : []),
      ...(c.history.length ? [`Its host has listed before: ${c.history.slice(0, 8).map(historyLine).join("; ")}`] : []),
    ].join("\n"),
  };
}

/**
 * The model's answer, held to its evidence: words quoted from its curators, its title or its pages that say it
 * repeats; its page's later days when it has them; its host's history only from HISTORY_WEEKENDS weekends of this same
 * happening. A quote that holds as words is taken as words whatever evidence it was named (run 58, card m: the late
 * call's words are "its own page", which a model may name "page" with no later days shown). Anything else, not standing.
 */
export function validateStanding(answer: unknown, c: StandingCase): StandingVerdict | null {
  const a = (answer ?? {}) as Record<string, unknown>;
  if (a["standing"] !== true) return null;
  const recurs: Repeat = a["recurs"] === "monthly" ? "monthly" : "weekly";
  const quote = typeof a["quote"] === "string" ? a["quote"].replace(/\s+/g, " ").trim().slice(0, 300) : "";
  const reason = typeof a["reason"] === "string" ? a["reason"].replace(/\s+/g, " ").trim().slice(0, 300) : "";
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  const words = quote && SAYS_REPEAT.test(quote) && wordsOf(c).some((w) => norm(w.text).includes(norm(quote))) ? { standing: true, recurs, evidence: "words" as const, quote, reason } : null;
  switch (a["evidence"]) {
    case "page":
      return c.repeats.length > 0 ? { standing: true, recurs, evidence: "page", quote: quote || `its page lists it again on ${c.repeats.map(shortDay).join("; ")}`, reason } : words;
    case "history": {
      const long = ownHistory(c).find((h) => h.weekends >= HISTORY_WEEKENDS);
      return long ? { standing: true, recurs, evidence: "history", quote: historyLine(long), reason } : words;
    }
    default:
      return words;
  }
}

const shiftDay = (day: string, n: number) => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
};
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const page = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "");

/** The months an except names, "Jan-Mar,Nov" as indexes 0..11, wrapping the year. */
function exceptMonths(except: string | null): Set<number> {
  const out = new Set<number>();
  for (const part of (except ?? "").split(",").filter(Boolean)) {
    const [a, b] = part.split("-").map((m) => MONTH_NAMES.indexOf(m));
    if (a === undefined || a < 0) continue;
    for (let m = a; ; m = (m + 1) % 12) {
      out.add(m);
      if (b === undefined || b < 0 || m === b) break;
    }
  }
  return out;
}

/** Its week of the month as the record names it: first to fourth by its date, last when a week on is the next month. */
function weekOfMonth(day: string): Set<NonNullable<BmoretgifRepeat["ordinal"]>> {
  const date = Number(day.slice(8, 10));
  const out = new Set<NonNullable<BmoretgifRepeat["ordinal"]>>();
  const nth = (["first", "second", "third", "fourth"] as const)[Math.floor((date - 1) / 7)];
  if (nth) out.add(nth);
  const next = new Date(`${day}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 7);
  if (next.getUTCMonth() !== new Date(`${day}T12:00:00Z`).getUTCMonth()) out.add("last");
  return out;
}

/**
 * The record's standing row a listing is (the manager's ruling 3eaf3eb): the same venue, by its host or its link, or by
 * its place once known (a5c0cfd (c)); one of
 * the rule's days, and its week of the month for a monthly one; its time within an hour, when both have one; inside
 * the rule's dates and not in a month it skips. An irregular rule ("once or twice a month") is never matched.
 */
export function recordMatch(repeats: readonly (BmoretgifRepeat & { happening: BmoretgifHappening })[], links: readonly string[], start: string, place: number | null = null): (BmoretgifRepeat & { happening: BmoretgifHappening }) | null {
  const atVenue = sameVenue(links, place);
  return repeats.find((r) => r.decided_by === "record" && fallsOn(r, start) && atVenue(r)) ?? null;
}

/**
 * Whether a rule falls on a start: one of its days, and its week of the month for a monthly one; its time within an
 * hour, when both have one; inside its dates and not in a month it skips. An irregular rule falls on none.
 */
function fallsOn(r: BmoretgifRepeat, start: string): boolean {
  const day = start.slice(0, 10);
  if (r.recurs === "irregular" || !r.weekdays.includes(DAY_NAMES[new Date(`${day}T12:00:00Z`).getUTCDay()]!)) return false;
  if (r.recurs !== "weekly" && r.ordinal && !weekOfMonth(day).has(r.ordinal)) return false;
  if ((r.since && day < r.since) || (r.through && day > r.through) || exceptMonths(r.except).has(Number(day.slice(5, 7)) - 1)) return false;
  const clock = /T(\d{2}):(\d{2})/.exec(start);
  return !(r.time && clock && Math.abs(Number(r.time.slice(0, 2)) * 60 + Number(r.time.slice(3, 5)) - (Number(clock[1]) * 60 + Number(clock[2]))) > 60);
}

/** A row at the same venue as a listing's links or place: by its link's page, its host, or its place. */
function sameVenue(links: readonly string[], place: number | null): (r: BmoretgifRepeat & { happening: BmoretgifHappening }) => boolean {
  const hosts = new Set(links.map((l) => registrableOf(l)).filter((h): h is string => h !== null));
  const pages = new Set(links.map(page));
  return (r) => Boolean((r.link && pages.has(page(r.link))) || (r.happening.sponsor_host !== "" && hosts.has(r.happening.sponsor_host)) || (place !== null && r.happening.place_id === place));
}

const venueKey = (name: string) => name.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Collation's own standing row a listing is (the manager's card l on run 58: Family Game Night at Ella Bailey
 * Recreation Center, from SoBo Post, a card and also the row run 57 judged it, in one issue): a row fresh as the section
 * keeps it, and one `keep` admits to the section; its title agreeing with the listing's; its rule falling on the
 * listing's start as a record row's must; at the same venue, by its link, its host or its place, or its place's name
 * the listing's venue. The record's rows are recordMatch's.
 */
export function rowMatch(
  repeats: readonly (BmoretgifRepeat & { happening: BmoretgifHappening })[],
  listing: { title: string; start: string; links: readonly string[]; place?: number | null; venue?: string | null },
  weekend: Weekend,
  placeName: (id: number) => string | null = () => null,
  keep: (repeat: BmoretgifRepeat & { happening: BmoretgifHappening }) => boolean = () => true,
): (BmoretgifRepeat & { happening: BmoretgifHappening }) | null {
  const atVenue = sameVenue(listing.links, listing.place ?? null);
  const venue = listing.venue ? venueKey(listing.venue) : "";
  const named = (r: BmoretgifRepeat & { happening: BmoretgifHappening }) => {
    const name = venue && r.happening.place_id !== null ? placeName(r.happening.place_id) : null;
    return name !== null && venueKey(name) === venue;
  };
  return (
    repeats.find(
      (r) =>
        r.decided_by === "collation" &&
        r.happening.last_seen >= shiftDay(weekend.fri, -7 * COLLATION_FRESH_WEEKENDS) &&
        titlesAgree(r.happening.title, listing.title) &&
        fallsOn(r, listing.start) &&
        (atVenue(r) || named(r)) &&
        keep(r),
    ) ?? null
  );
}

/** A collation row is fresh while sighted within this many weekends (the manager's ruling, 845b880). */
export const COLLATION_FRESH_WEEKENDS = 8;

/**
 * The repeat rule collation judged a listing by (845b880): weekly, the listing's weekday and time; monthly, also its week
 * of the month by its date (a fifth is the last). Its words as the record would write them: "weekly Fri 8p",
 * "monthly first Sat 9:30a".
 */
export function judgedRepeat(start: string, recurs: Repeat): Omit<BmoretgifRepeat, "happening_id" | "updated_at"> {
  const day = start.slice(0, 10);
  const weekday = DAY_NAMES[new Date(`${day}T12:00:00Z`).getUTCDay()]!;
  const ordinal = recurs === "monthly" ? ((["first", "second", "third", "fourth", "last"] as const)[Math.floor((Number(day.slice(8, 10)) - 1) / 7)] ?? null) : null;
  const clock = /T(\d{2}):(\d{2})/.exec(start);
  const time = clock ? `${clock[1]}:${clock[2]}` : null;
  const said = clock ? `${Number(clock[1]) % 12 || 12}${clock[2] === "00" ? "" : `:${clock[2]}`}${Number(clock[1]) < 12 ? "a" : "p"}` : "";
  return { recurs, weekdays: [weekday], ordinal, time, since: null, through: null, except: null, words: [recurs, ordinal, weekday, said].filter(Boolean).join(" "), link: null, link_checked_at: null, link_alive: null, decided_by: "collation" };
}

/**
 * The standing rows on this weekend (3eaf3eb, 845b880): each a rule falls on, at its days of Friday to Sunday by its
 * week, its dates and the months it skips, at its time; an irregular one every weekend, with no start. Fresh only: a
 * record row while its link is not found dead, a collation row while sighted within COLLATION_FRESH_WEEKENDS weekends.
 * `places` names a row's place.
 */
export function standingThisWeekend(
  repeats: readonly (BmoretgifRepeat & { happening: BmoretgifHappening })[],
  weekend: Weekend,
  places: (id: number) => string | null = () => null,
  /** Plan a0b6a5e: whether a row on this weekend enters the section (collation's, its place in the city); all, absent. */
  keep: (repeat: BmoretgifRepeat & { happening: BmoretgifHappening }) => boolean = () => true,
): IssueStanding[] {
  const out: IssueStanding[] = [];
  for (const r of repeats) {
    const fresh =
      r.decided_by === "record" ? r.link_alive !== false : r.decided_by === "collation" ? r.happening.last_seen >= shiftDay(weekend.fri, -7 * COLLATION_FRESH_WEEKENDS) : false;
    if (!fresh) continue;
    const starts =
      r.recurs === "irregular"
        ? []
        : [weekend.fri, weekend.sat, weekend.sun]
            .filter((day) => {
              if (!r.weekdays.includes(DAY_NAMES[new Date(`${day}T12:00:00Z`).getUTCDay()]!)) return false;
              if (r.recurs !== "weekly" && r.ordinal && !weekOfMonth(day).has(r.ordinal)) return false;
              return !((r.since && day < r.since) || (r.through && day > r.through) || exceptMonths(r.except).has(Number(day.slice(5, 7)) - 1));
            })
            .map((day) => (r.time ? `${day}T${r.time}` : day));
    if (r.recurs !== "irregular" && starts.length === 0) continue;
    if (!keep(r)) continue;
    out.push({ title: r.happening.title, venue: r.happening.place_id !== null ? places(r.happening.place_id) : null, words: r.words, links: [r.link ?? r.happening.primary_url].filter((u): u is string => Boolean(u)), starts, lastSeen: r.happening.last_seen, from: r.decided_by === "record" ? "record" : "collation" });
  }
  return out;
}
