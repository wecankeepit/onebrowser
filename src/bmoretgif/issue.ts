/**
 * bmoreTGIF's issue, M40 piece 3: the seam (`issue.json`) and the parts of
 * collation that need no browser and no model — the start-time label, the
 * map link, the blurb's bounds, the sections, and one title at one
 * place as one run.
 *
 * The shape is the plan's, fixed (M40 placed, 23 October 2026):
 *
 *   {weekend:{fri,sat,sun}, assembledAt, sources:[{id,label,url,state}],
 *    happenings:[{id, title, start, end?, dayLabel, venue, address?, mapUrl,
 *    primaryUrl, secondary:[{source,url}], image:{path,width,height,from,
 *    source}, blurb, sources:[ids], section:"one-weekend"}]}
 *
 * v1 filled the one-weekend section only. v2 (23 October 2026) adds the
 * multi-weekend section by the owner's two-section principle (a run with
 * scheduled performances is multi-weekend; an exhibition is one-weekend on
 * its launch weekend and out after), `through` for a run's last day, the
 * sources' `curated`, and `excluded`: what was left out, and why, for the
 * owner to tune against. v2 (d) adds the sold-out section, with its
 * evidence (soldout.ts).
 */
import type { CardEdits } from "./edits.ts";
import type { CardFlag } from "./check.ts";
import type { Weekend } from "./weekend.ts";
import type { SoldOutEvidence, SoldOutSome } from "./soldout.ts";
import type { Trailer } from "./trailer.ts";

export type IssueSection = "one-weekend" | "multi-weekend" | "sold-out";

/** One link of a card's first row: its words, where it goes (null for a place no map could be made for), and what it is. */
export interface IssueLink {
  label: string;
  url: string | null;
  /** "trailer" (plan 289b728): a confident trailer, the fourth item, labelled "youtube" as the archive's. */
  kind: "primary" | "tickets" | "place" | "trailer";
}

export interface IssueImage {
  /** Local JPEG, at most 1000 px on its longer side, under the weekend's folder: final, its crop and edit applied. */
  path: string;
  width: number;
  height: number;
  /** "generated" (0860600): drawn for it, no picture being had. */
  from: "primary" | "secondary" | "generated";
  /** The source it came from: a source id, "primary" for the event's own page, "tickets", or "generated". */
  source: string;
  /** The card's crop of the picture as found, as fractions of it (0860600); absent when it is the whole. */
  crop?: { x: number; y: number; w: number; h: number };
  /** True when the image model blended redundant text out of it. */
  edited?: boolean;
}

/**
 * One picture its card could have printed instead (plan 9e332f5): kept whole under the weekend's `candidates`
 * folder, at most 1000 px on its longer side, for the page's "another picture" control.
 */
export interface IssueCandidate {
  path: string;
  width: number;
  height: number;
  from: "primary" | "secondary";
  source: string;
}

export interface IssueHappening {
  id: string;
  /**
   * Plan 9e332f5: its row in the happenings registry, what an edit of its card is stored against; null when the run
   * was degraded or the registry write failed (its card cannot be edited then). Absent before the editable stage.
   */
  registryId?: number | null;
  /** The pictures its picture was chosen from, the chosen one among them; absent or empty when it was drawn. */
  candidates?: IssueCandidate[];
  /** The owner's edits applied to it (edits.ts), and any left unapplied with why. */
  edited?: CardEdits;
  /** Plan f4b87b1: the reason it would have been left out, had the owner not included it this Friday. */
  overrode?: ExcludedReason;
  /** Plan 589b9a4, item 7: the owner's standing preferences applied to it, by id. */
  preferences?: number[];
  /** Plan e47f47f: what the machine could not resolve, each with what it tried (check.ts); Review shows these. */
  flags?: CardFlag[];
  /** Run 21's ruling J: what the machine did that is no defect (a merge on evidence, a searched start undisputed). */
  notes?: CardFlag[];
  title: string;
  /** Local wall time, "YYYY-MM-DDTHH:MM" (or "YYYY-MM-DD" with no time). */
  start: string;
  end?: string;
  /** "Fri 11:30a", "Fri 6p (also Sat noon)"; a run's "Fri-Sat 8p, Sun 2p through Nov 8". */
  dayLabel: string;
  /**
   * Plan ef71ef8: its starts this weekend, "YYYY-MM-DDTHH:MM" (or "YYYY-MM-DD" with no time), the list its dayLabel
   * is written from (`weekendStarts`): the reader's day and time filters read it. Absent from an issue made before;
   * `startsFromLabel` reads it back from the label then.
   */
  starts?: string[];
  /** Its doors time, when its own words state one apart from the show's ("Doors 7:00 PM | Show 7:30 PM"): row 2 adds ", doors 7p". */
  doorsAt?: string;
  /** A multi-weekend run's last day, "YYYY-MM-DD": the section's order. */
  through?: string;
  /** The series' or exhibition's last day when a stated single day cut its span to this one (d5003cb): the blurb's context only. */
  seriesThrough?: string;
  /**
   * 73a4bc3: its place, the most meaningful name for where it happens ("F.
   * Scott Black Theatre at CCBC Essex"), with the Google Maps place link and
   * the city test when the lookup found it; mapsUrl and inCity null without.
   */
  place?: { name: string; label?: string; address: string | null; mapsUrl: string | null; inCity: boolean | null };
  /** Plan e057b71: its place's point (WGS84) as the lookup that placed it gives it, for the reader's distance filter. */
  coords?: Coords;
  /** 4f4eba7: where its start time came from when only a grounded search found it: the cited page. */
  startEvidence?: { url: string; title: string | null; words: string };
  /** Plan 70d0de9: its curators' differing starts, the one the curator order took and those it was taken over. */
  startRank?: RankedStart;
  /** 0860600: the curators shown at its card's foot, in order (the doc's; the pictures are issue.icons and icons/). */
  icons?: { source: string; questionable: boolean }[];
  /** 4b9dd55/3522484: a video sharing one of its people, or a curator's own; "| youtube" on the link line. */
  trailer?: Trailer;
  /** b3f2695: its ticket companion, shown after the primary on the link line as the archive's "host | companion". */
  ticketUrl?: string;
  /** v2 (d): why it is in the sold-out section: where that was seen, and the words. */
  soldOut?: SoldOutEvidence;
  /** Some of the weekend's performances sold out, not all: which, said on row 1's tickets link (`soldOutLabel`). */
  soldOutSome?: SoldOutSome;
  /** A standing happening shown because a starred source lists it (29 October 2026): how often, as its day's label says too. */
  recurs?: "weekly" | "monthly";
  venue: string | null;
  address?: string;
  /** Google Maps search on venue and address; null with neither to search on. */
  mapUrl: string | null;
  /** The happening's own page; null for a calendar's event that names none (never the calendar's embed). */
  primaryUrl: string | null;
  /**
   * Where primaryUrl came from (assembly 7): its own page, read and found to
   * name it; a platform's page for it (an Eventbrite event, an Instagram
   * post), read and found to name it, when its owner has no page of its own;
   * its sponsor's site or calendar, linked but not read (the archive's bare
   * hostname); or its curator's link. The check pass's: one of its material's
   * links (e47f47f), or its own page found by a search for a curator's
   * listing (run 14, finding 3). Never a curator's listing now (the manager's ruling on the Save Your Soul card,
   * f77a7c1): with no page of its own, its venue's site from the Places hit ("venue-site"), else no main link at all
   * (primaryUrl null, primaryFrom absent); "curator" is kept only for issues written before.
   */
  primaryFrom?: "own" | "platform" | "sponsor-site" | "curator" | "check" | "search" | "venue-site" | "venue" | "browse";
  /**
   * The card's first row (0860600), centred, in order: its owner's domain (a platform's by its name, 57fe758); the ticketing domain when it differs
   * (when its owner sells its own tickets, one link, to the ticket page); its place, linked to its Maps place. The
   * page, the twin and the doc print it as it is.
   */
  row1?: IssueLink[];
  secondary: { source: string; url: string }[];
  /**
   * Each curator's own event-level page for it, when its listing carries one (bmoreart.com/events/<slug>?instance=…):
   * the curator's mark links there, else to the curator's credit URL (the manager's ruling, 6a7c4df). Absent with none.
   */
  curatorPages?: { source: string; url: string }[];
  image: IssueImage | null;
  /** At most 60 words, informative, engaging and truthful, from all the text retrieved; "" when none could be written. */
  blurb: string;
  sources: string[];
  section: IssueSection;
}

export interface IssueSource {
  id: string;
  label: string;
  url: string;
  state: string;
  /** M40 v2: absent is "yes". A "questionable" source counts but never admits alone; "no" is evidence only. */
  curated?: "yes" | "questionable" | "no";
  /**
   * Plan 9987ed3: where a reader credits this curator for its leads this weekend, the foot marks' and the key's link:
   * the page its capture landed on when that is a reader's page, else the source's `home`. Absent when neither is.
   */
  creditUrl?: string;
}

/** A happening left out of the issue, with why: what the owner tunes against. */
export interface IssueExcluded {
  /** Plan 9e332f5: its card key, made as a happening's is and unique with them in the issue, so it can be included. */
  id?: string;
  /** Its registry row when the run recorded it (an exhibition, a standing one); null otherwise. */
  registryId?: number | null;
  /** An include waiting for the next assembly, or the owner's exclude (edits.ts). */
  edited?: CardEdits;
  /** The standing preference that left it out, by id. */
  preferences?: number[];
  title: string;
  /** One of EXCLUDED_REASONS' keys. */
  reason: ExcludedReason;
  /** Said for a reader: "an exhibition that opened before this weekend". */
  why: string;
  /** The judgment's own words, for a standing one. */
  detail?: string;
  start: string;
  sources: string[];
  /** Plan 8124511: where to judge it from: its own page when one was found, else its lead curator's link for it. */
  url?: string | null;
  /** The place the city test was decided on, for one left out outside the city or unplaced. */
  place?: { name: string; address: string | null; mapsUrl: string | null };
  /**
   * "uncurated": a questionable source's listing no curated source highlighted, which the review shows as one counted
   * line per source (the manager's ruling, d8ed815: 107 of run 50's 153 left out). Absent for every other reason.
   */
  group?: "uncurated";
}

export const EXCLUDED_REASONS = {
  uncurated: "no curated source highlighted it",
  exhibition: "an exhibition that opened before this weekend; it is listed on its launch weekend",
  "early-friday": "it is over by 2:30 p.m. Friday",
  standing: "a standing happening, held week after week, not this weekend's own",
  "outside-city": "its place is outside Baltimore City",
  unplaced: "its place could not be found on the map",
  "no-start-time": "no start time could be found for it this weekend",
  "not-this-weekend": "its sources put it on another date, or say it has ended",
  "wrong-day": "its curators list it for a day it is not held",
  "nothing-to-attend": "nothing to attend beyond the place being open",
  operator: "you left it out",
  preference: "you always leave these out",
} as const;
export type ExcludedReason = keyof typeof EXCLUDED_REASONS;

export interface Issue {
  weekend: Weekend;
  assembledAt: string;
  sources: IssueSource[];
  happenings: IssueHappening[];
  /** M40 v2: absent in v1 issues. */
  excluded?: IssueExcluded[];
  /** 0860600: each source's icon for the cards' feet, a PNG as a data: address, or its initials alone. */
  icons?: IssueIcon[];
  /**
   * Plan d4ec37c: "later" when assembled with pictures later (each card's best real picture as found, none drawn,
   * cropped or edited; a card with none shows "picture to come"), until finishPictures makes it "done". Absent is done.
   */
  pictureStage?: "later" | "done";
  standing?: IssueStanding[];
}

/** A point on the map, WGS84 (plan e057b71). */
export interface Coords {
  lat: number;
  lng: number;
}

/** A place's point as the store keeps it (lat, lon), when it has one. */
export const coordsOf = (place: { lat?: number | null; lon?: number | null } | null | undefined): Coords | null =>
  place && Number.isFinite(place.lat) && Number.isFinite(place.lon) ? { lat: place.lat!, lng: place.lon! } : null;

/** A standing happening of the weekend, as the web issue's section shows it. */
export interface IssueStanding {
  title: string;
  venue: string | null;
  /** Its repeat line, the record's words or the judgment's ("weekly Mon and Fri 7p"). */
  words: string;
  links: string[];
  /** Its starts this weekend ("2026-11-06T19:00", or a day alone when its rule states no time); none for an irregular one. */
  starts: string[];
  lastSeen: string;
  /** Its place's point, where its place is known (plan e057b71). */
  coords?: Coords;
  /** The record's rule, collation's judgment, or the owner's move to standing (030a00d (g)). */
  from: "record" | "collation" | "operator";
}

export interface IssueIcon {
  source: string;
  label: string;
  /** "BF" of "Baltimore Fishbowl": shown when there is no icon. */
  initials: string;
  /** Shown dimmed: a source that is not curated per item. */
  questionable: boolean;
  data: string | null;
}

/** Initials for a curator with no usable icon, as the page makes them. */
export function initialsOf(label: string): string {
  return (label.match(/[A-Za-z0-9]+/g) ?? []).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

/* ---------- "Fri 11:30a" ---------- */

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One start as the doc writes it: "Fri 11:30a", "Sat 6p", "Sun noon", "Fri midnight", "Sat" with no time. */
export function startLabel(start: string): string {
  const day = DAY_NAMES[new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay()]!;
  const time = /T(\d{2}):(\d{2})/.exec(start);
  if (!time) return day;
  const hour = Number(time[1]);
  const minute = time[2]!;
  if (hour === 12 && minute === "00") return `${day} noon`;
  if (hour === 0 && minute === "00") return `${day} midnight`;
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${day} ${h}${minute === "00" ? "" : `:${minute}`}${hour < 12 ? "a" : "p"}`;
}

/**
 * A happening's starts as its label says them: a day without a clock is
 * dropped when the same day has one with a clock (a curator's "Fri" beside the
 * event's own "Fri 8p" is the same start, said less), so a run whose lead has
 * no clock takes its earliest clocked member's.
 */
export function clockedStarts(starts: readonly string[]): string[] {
  const unique = [...new Set(starts)].sort();
  return unique.filter((start) => start.includes("T") || !unique.some((other) => other.includes("T") && other.slice(0, 10) === start));
}

/**
 * The happening's label: its first start, and any later starts the same
 * weekend in brackets, a later one on the first's day by its time alone, as
 * the archive writes them: "Fri 6p (also 9p)", "Sat 8p (also Sun 3p)".
 */
export function dayLabel(starts: readonly string[]): string {
  const ordered = clockedStarts(starts);
  if (ordered.length === 0) return "";
  const first = startLabel(ordered[0]!);
  const day = ordered[0]!.slice(0, 10);
  const rest = ordered.slice(1).map((start) => (start.slice(0, 10) === day ? startLabel(start).replace(/^\S+ /, "") : startLabel(start)));
  const also = [...new Set(rest.filter((label) => label !== first))];
  return also.length ? `${first} (also ${also.join(", ")})` : first!;
}

/* ---------- the sections ---------- */

/** "This weekend" begins for a reader arriving at this local time on Friday. */
export const FRIDAY_ARRIVAL = "14:30";

/** Is a start open to a reader arriving at 2:30 p.m. Friday: not a Friday start before it, unless it ends after. */
export function fridayOpen(start: string, end: string | null | undefined, weekend: Weekend): boolean {
  const arrival = `${weekend.fri}T${FRIDAY_ARRIVAL}`;
  return !(start.startsWith(weekend.fri) && start.includes("T") && start < arrival) || (end != null && end > arrival);
}

/** One listing of a happening, as placing it needs. */
export interface PlacedListing {
  start: string;
  end: string | null;
  oneWeekend: boolean;
  weekendStarts?: readonly string[];
  occurs?: "once" | "performances" | "hours";
}

export type Placement =
  | { section: "one-weekend" | "multi-weekend"; starts: string[]; through?: string }
  | { excluded: "exhibition" | "early-friday" };

const shiftDay = (day: string, days: number) => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};

/**
 * Where a happening goes, by the owner's two-section principle and the
 * Friday arrival (23 October 2026):
 *
 * - a run that reaches another weekend (begun by last Sunday, or ending on
 *   or after next Friday) of scheduled performances: multi-weekend, at its
 *   performances this weekend (none known: still the run), through its last
 *   day;
 * - such a run open during hours, an exhibition: one-weekend on its launch
 *   weekend (its opening this Friday to Sunday), left out after;
 * - anything else is this weekend's own, one-weekend: at its starts, a
 *   festival begun on Thursday at its weekend times or days, and a one-time
 *   event at its own start whatever series end its page gives (issue 4);
 * - a Friday start before 2:30 p.m. counts only when its end runs past it;
 *   a happening with no start left is left out.
 *
 * How a listing occurs is the model's reading of the page (`occurs`); a
 * listing without it (before issue 4) is a run of performances when it gives
 * times this weekend, and opening hours when it does not.
 */
export function placeHappening(listings: readonly PlacedListing[], weekend: Weekend): Placement {
  const weekendDays = [weekend.fri, weekend.sat, weekend.sun];
  const days = new Set(weekendDays);
  const dayOf = (when: string) => when.slice(0, 10);
  // A Friday start before the arrival stands only when its listing ends after it.
  const open = (start: string, end: string | null) => fridayOpen(start, end, weekend);
  const lastSunday = shiftDay(weekend.fri, -5);
  const nextFriday = shiftDay(weekend.fri, 7);
  const reaches = (l: PlacedListing) =>
    !l.oneWeekend && !(l.occurs === "once" && days.has(dayOf(l.start))) && (dayOf(l.start) <= lastSunday || (l.end !== null && dayOf(l.end) >= nextFriday));
  const spanning = listings.filter(reaches);
  if (spanning.length > 0) {
    const isRun = (l: PlacedListing) => (l.occurs === undefined ? (l.weekendStarts ?? []).length > 0 : l.occurs === "performances");
    const through = spanning.map((l) => dayOf(l.end ?? l.start)).sort().at(-1)!;
    if (!spanning.some((l) => l.occurs === "hours") && spanning.some(isRun)) {
      // The run's own performances; a curator's single showing of it joins them.
      const performances = new Set<string>();
      for (const l of spanning) for (const start of l.weekendStarts ?? []) if (open(start, null)) performances.add(start);
      for (const l of listings) if (!reaches(l) && l.start.includes("T") && days.has(dayOf(l.start)) && open(l.start, l.end)) performances.add(l.start);
      return { section: "multi-weekend", starts: [...performances].sort(), through };
    }
    // An exhibition: listed on its launch weekend only, at its opening (a curator's reception, or the run's first day).
    const launch = listings.filter((l) => days.has(dayOf(l.start)) && (!reaches(l) || !spanning.some((s) => dayOf(s.start) < weekend.fri)));
    if (launch.length === 0) return { excluded: "exhibition" };
    return { section: "one-weekend", starts: [...new Set(launch.map((l) => l.start))].sort() };
  }
  // This weekend's own: a one-time event at its start; anything else at its start and its weekend times,
  // or, begun before Friday with no times, at the weekend's days it covers.
  const starts = new Set<string>();
  for (const l of listings) {
    const own = days.has(dayOf(l.start)) ? [l.start] : [];
    // A one-time event on the weekend is at its own start; its page's other times are its series'.
    const times = l.occurs === "once" && own.length ? [] : [...(l.weekendStarts ?? [])];
    const covered = own.length || times.length ? [] : weekendDays.filter((d) => d >= dayOf(l.start) && (l.end === null || d <= dayOf(l.end)));
    for (const start of [...own, ...times, ...covered]) if (open(start, l.end)) starts.add(start);
  }
  return starts.size > 0 ? { section: "one-weekend", starts: [...starts].sort() } : { excluded: "early-friday" };
}

/**
 * A run's performances this weekend, as the archive's multi-weekend lines
 * have them: a day's times joined, days with the same times run together,
 * then its last day: "Fri-Sat 8p, Sun 2p through Nov 8",
 * "Sat 2p & 7:30p, Sun 2p & 7p through Apr 19".
 */
export function runLabel(starts: readonly string[], through: string): string {
  const byDay = new Map<string, string[]>();
  for (const start of [...new Set(starts)].sort()) {
    const day = start.slice(0, 10);
    const time = startLabel(start).replace(/^\S+ ?/, "");
    if (!byDay.has(day)) byDay.set(day, []);
    if (time) byDay.get(day)!.push(time);
  }
  const runs: { first: string; last: string; times: string }[] = [];
  for (const [day, times] of byDay) {
    const joined = times.join(" & ");
    const previous = runs.at(-1);
    const next = new Date(`${previous?.last ?? day}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    if (previous && previous.times === joined && next.toISOString().slice(0, 10) === day) previous.last = day;
    else runs.push({ first: day, last: day, times: joined });
  }
  const name = (day: string) => DAY_NAMES[new Date(`${day}T12:00:00Z`).getUTCDay()]!;
  const parts = runs.map((r) => `${name(r.first)}${r.last !== r.first ? `-${name(r.last)}` : ""}${r.times ? ` ${r.times}` : ""}`);
  const end = new Date(`${through}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  // A run whose times this weekend are not known is still said: "through Nov 8".
  return parts.length ? `${parts.join(", ")} through ${end}` : `through ${end}`;
}

/** A card's starts as its label says them (plan ef71ef8): those dayLabel and runLabel write, on the weekend's three days. */
export function weekendStarts(starts: readonly string[], weekend: Weekend): string[] {
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  return clockedStarts(starts).filter((start) => days.has(start.slice(0, 10)));
}

/** "6p", "11:30a", "noon", "midnight" as "HH:MM", or null. */
function clockOf(text: string): string | null {
  if (text === "noon") return "12:00";
  if (text === "midnight") return "00:00";
  const clock = /^(\d{1,2})(?::(\d{2}))?([ap])$/.exec(text);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = clock[2] ?? "00";
  if (hour < 1 || hour > 12 || Number(minute) > 59) return null;
  return `${String((hour % 12) + (clock[3] === "p" ? 12 : 0)).padStart(2, "0")}:${minute}`;
}

/**
 * The inverse of dayLabel and runLabel for the weekend's three days (plan ef71ef8), for an issue made before cards
 * carried `starts`: "Fri 6p (also 9p, Sat noon)" and "Fri-Sat 8p, Sun 2p through Nov 15" read back to their starts,
 * a day said without a time to the day alone, in order. A run's days outside the weekend are dropped; a doors time
 * (", doors 7p") and a standing card's repeat (" · weekly") are no starts. A label it cannot read is [].
 */
export function startsFromLabel(label: string, weekend: Weekend): string[] {
  const dates = new Map([[5, weekend.fri], [6, weekend.sat], [0, weekend.sun]]);
  const dayOf = (name: string) => DAY_NAMES.indexOf(name);
  const said = label.trim().replace(/ · (?:weekly|monthly)$/, "").replace(/, doors \S+$/, "");
  const starts: string[] = [];
  /** A day's starts at its times, or the day alone; false when a time cannot be read. */
  const add = (day: number, times: readonly string[]) => {
    const clocks = times.map(clockOf);
    if (clocks.some((clock) => clock === null)) return false;
    const date = dates.get(day);
    if (date !== undefined) starts.push(...(clocks.length ? clocks.map((clock) => `${date}T${clock}`) : [date]));
    return true;
  };
  const run = /^(.+) through [A-Z][a-z]{2} \d{1,2}$/.exec(said);
  if (run) {
    for (const part of run[1]!.split(", ")) {
      const days = /^([A-Z][a-z]{2})(?:-([A-Z][a-z]{2}))?(?: (.+))?$/.exec(part);
      const first = days ? dayOf(days[1]!) : -1;
      const last = days ? dayOf(days[2] ?? days[1]!) : -1;
      if (first < 0 || last < 0) return [];
      const times = days![3] ? days![3].split(" & ") : [];
      for (let day = first, step = 0; step < 7; day = (day + 1) % 7, step++) {
        if (!add(day, times)) return [];
        if (day === last) break;
      }
    }
  } else {
    const said1 = /^([A-Z][a-z]{2})(?: (\S+))?(?: \(also (.+)\))?$/.exec(said);
    const day = said1 ? dayOf(said1[1]!) : -1;
    if (day < 0 || !add(day, said1![2] ? [said1![2]] : [])) return [];
    for (const also of said1![3]?.split(", ") ?? []) {
      // A later start on the first's day is said by its time alone.
      const other = /^([A-Z][a-z]{2})(?: (\S+))?$/.exec(also);
      const ok = other && dayOf(other[1]!) >= 0 ? add(dayOf(other[1]!), other[2] ? [other[2]] : []) : add(day, [also]);
      if (!ok) return [];
    }
  }
  return [...new Set(starts)].sort();
}

/* ---------- the map ---------- */

/** Google Maps' keyless search link (`api=1`), on the venue and the address. */
export function mapUrlFor(venue: string | null | undefined, address: string | null | undefined): string | null {
  const parts = [venue, address].map((part) => (part ?? "").trim()).filter(Boolean);
  // An address that already names the venue is said once.
  const query = parts.length === 2 && parts[1]!.toLowerCase().includes(parts[0]!.toLowerCase()) ? parts[1]! : parts.join(", ");
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : null;
}

/* ---------- the blurb ---------- */


const wordsOf = (text: string) => text.toLowerCase().replace(/[’']/g, "'").match(/[a-z0-9']+/g) ?? [];

/**
 * A guide's stock opening, which says nothing of the happening: "Join…",
 * "Experience…", "Don't miss…", an order to the reader. The blurb leads with
 * the thing itself. Issue 2 (23 October 2026) opened 94 of 138 blurbs with
 * Join, Experience, Attend, Enjoy, Discover, Explore, Catch or Visit.
 */
export const STOCK_OPENER = /^\W*(join|experience|discover|explore|attend|visit|catch|immerse|celebrate|come|get ready|don'?t miss|do not miss|step into|enjoy|calling all|looking for|ready for|mark your calendars?)\b/i;

/** Why a blurb's opening is house style, or null. Asked again for, but not refused: a blurb that opens badly beats none. */
export function stockOpening(blurb: string): string | null {
  const found = STOCK_OPENER.exec(blurb.replace(/[’]/g, "'"));
  return found ? `it opens with "${found[1]}", a stock opening; lead with the happening itself` : null;
}

/**
 * A price in a card's words (the manager's ruling on the Afghan Whigs card, 0e4bfbe: "Tickets are $42."): a sum in
 * dollars, a price, fee, discount or tier, an early-bird or sliding scale. "Free" is not a price.
 */
const PRICE = /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d+(?:\.\d{2})?\s?(?:dollars|usd)\b|\b(?:prices?|priced|fees?|discounts?|discounted|tiers?|tiered|early[- ]bird|sliding[- ]scale)\b/i;

/** A capitalised Price after a given name: a person's name ("Florence Price", "Leontyne Price's"), never a price. */
const NAMED_PRICE = /\b[A-Z][a-z]+\.?\s+Price\b/g;

/**
 * A card's words with every Price that is a name blanked (the manager's ruling, card 10: run 53's writer test, "it
 * states a price ("Price")" of the composer Florence Price): one after a given name; and, when its sources carry such a
 * name, any capitalised Price within a sentence ("Price's first quartet").
 */
function withoutNamedPrices(text: string, sources: readonly string[]): string {
  const carried = sources.some((source) => new RegExp(NAMED_PRICE.source).test(source));
  const named = text.replace(NAMED_PRICE, (m) => " ".repeat(m.length));
  return carried ? named.replace(/(?<![.!?]\s*|^\s*)\bPrice\b/g, (m) => " ".repeat(m.length)) : named;
}

/** Why a card's words state a price, or null: asked about once more, as a stock opening is. Its sources say which Price is a name. */
export function priceProblem(text: string, sources: readonly string[] = []): string | null {
  const found = PRICE.exec(withoutNamedPrices(text, sources));
  return found ? `it states a price ("${found[0]}"); never prices, fees, tiers or discounts, and "free" in two words at most when a source says so` : null;
}

/** A card's words without each sentence that states a price; as given when every sentence does. */
export function withoutPrices(text: string, sources: readonly string[] = []): string {
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [text];
  const kept = sentences.filter((s) => !PRICE.test(withoutNamedPrices(s, sources)));
  return kept.length === sentences.length || kept.length === 0 ? text : kept.join("").trim();
}

/**
 * Why a blurb is not acceptable, or null: only an empty one. Copying is no fault (85150be), and its length is the
 * card page's to set, not a word count (the owner, 23 October, c7e5d83): collation measures it against card.ts.
 */
export function blurbProblem(blurb: string): string | null {
  return wordsOf(blurb).length === 0 ? "it is empty" : null;
}

/* ---------- the matching ---------- */

export interface PoolListing {
  /** "<source>:<index>" */
  id: string;
  source: string;
  title: string;
  start: string;
  venue: string | null;
}

// A multiplication sign read as the x it stands for: SoBo Post's "The 8×10" is Balt Show Place's "8x10" (run 37).
export const venueKey = (venue: string | null) =>
  (venue ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/×/g, "x")
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Two venues as one (plan 47f3dad, the Preservation pair): their keys equal, or one word-bounded inside the other
 * ("lovely lane" in "lovely lane church"); or, when both have one, the place lookup's id the same. Neither named is
 * no agreement.
 */
export function venuesAgree(a: { venue: string | null; placeId?: number | null }, b: { venue: string | null; placeId?: number | null }): boolean {
  if (a.placeId != null && b.placeId != null && a.placeId === b.placeId) return true;
  const [x, y] = [venueKey(a.venue), venueKey(b.venue)];
  return x !== "" && y !== "" && (x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
}

/**
 * A title without the venue a page's line carries after it (run 37: SoBo Post's "Title, Venue, Street address."
 * read as "Haunted Halloween, Ella Bailey Recreation Center"; run 44: the Banner's "Monster Madness at Ottobar", its
 * venue Ottobar): its last comma clause, else what follows its last " at ", cut when that is its own venue, the venue
 * kept as the place.
 */
export function withoutVenue(title: string, venue: string | null): string {
  const key = venueKey(venue);
  if (!key) return title;
  const comma = title.lastIndexOf(",");
  const at = [...title.matchAll(/\s+at\s+/gi)].at(-1);
  for (const [cut, from] of [[comma, comma + 1], at ? [at.index, at.index + at[0].length] : [-1, -1]] as const) {
    const head = cut < 0 ? "" : title.slice(0, cut).trim();
    // A venue inside a closing parenthetical is taken or left with it whole (the manager's ruling on run 48: the Banner's
    // "‘The Rocky Horror Picture Show’ (Screening at M&T Bank Exchange)" cut to "… (Screening"): the parenthetical goes
    // when what it says besides its venue is one bare word, else the title stands.
    const open = cut < 0 ? -1 : title.lastIndexOf("(", cut);
    if (open >= 0 && !title.slice(open, cut).includes(")")) {
      const tail = title.slice(from).trim();
      if (!tail.endsWith(")") || venueKey(tail.slice(0, -1)) !== key) continue;
      const besides = title.slice(open + 1, cut).trim();
      const before = title.slice(0, open).trim();
      return /^\p{L}+$/u.test(besides) && before ? before : title;
    }
    if (head && venueKey(title.slice(from).trim()) === key) return head;
  }
  return title;
}

/** A curator's category label is one before at least this many different lines of one capture (run 37's measurement). */
export const LABEL_LINES = 4;
/** A leading label: one to three words, each capitalised, then a colon and more ("Music: Flamingosis"). */
const LABEL = /^((?:\p{Lu}[\p{L}\p{N}&'’.+-]*\s+){0,2}\p{Lu}[\p{L}\p{N}&'’.+-]*):\s+(?=\S)/u;
const MARKS = /^(?:⟦(?:img )?\d+⟧\s*)+/;

/**
 * A capture's category labels (run 37, ruled on the measurement): a leading label before four or more different
 * lines of one page is the curator's taxonomy, SoBo Post's "Music:". A label before fewer is part of a name: Visit
 * Baltimore's "Billy Strings:" printed twice, BmoreArt's "Artist Talk:" before two talks.
 */
export function pageLabels(text: string, least = LABEL_LINES): Set<string> {
  const after = new Map<string, Set<string>>();
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(MARKS, "");
    const label = LABEL.exec(line)?.[1];
    if (!label) continue;
    const rest = titleKey(line.slice(label.length + 1));
    if (rest) after.set(label, (after.get(label) ?? new Set()).add(rest));
  }
  return new Set([...after].filter(([, rests]) => rests.size >= least).map(([label]) => label));
}

/** A title without its page's category label, when it leads with one and something follows. */
export function withoutLabel(title: string, labels: ReadonlySet<string>): string {
  const label = LABEL.exec(title)?.[1];
  const rest = label && labels.has(label) ? title.slice(label.length + 1).trim() : "";
  return rest || title;
}

/** Plan 70d0de9: one curator's start for a happening, by the curator order. */
export interface RankedStartOf {
  source: string;
  label: string;
  start: string;
}

/** The curators' starts for a one-time happening, where they differ: the one taken by the curator order, and those it was taken over. */
export interface RankedStart {
  taken: RankedStartOf;
  over: RankedStartOf[];
}

/**
 * Plan 70d0de9, the curator rank: a one-time happening whose curators each give it one start this weekend, the
 * starts differing (Baltimore Beat's 2 PM, another's 3 PM), takes the highest-ranked curator's; the others are kept
 * as what it was taken over. A curator not in the order ranks after those in it, in the order given. Null when they
 * agree, when fewer than two give a start, when one gives several (a run's showings), or when it is not one-time.
 */
export function rankedStart(
  listings: readonly { source: string; label: string; listing: { start: string; weekendStarts?: readonly string[]; occurs?: string } }[],
  rank: readonly string[],
  weekend: { fri: string; sat: string; sun: string },
): RankedStart | null {
  if (listings.some((l) => l.listing.occurs !== undefined && l.listing.occurs !== "once")) return null;
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  const bySource = new Map<string, { label: string; starts: Set<string>; at: number }>();
  listings.forEach((l, at) => {
    const given = [l.listing.start, ...(l.listing.weekendStarts ?? [])].filter((s) => s.includes("T") && days.has(s.slice(0, 10)));
    if (given.length === 0) return;
    const kept = bySource.get(l.source) ?? { label: l.label, starts: new Set<string>(), at };
    for (const s of given) kept.starts.add(s);
    bySource.set(l.source, kept);
  });
  const given = [...bySource].map(([source, kept]) => ({ source, label: kept.label, starts: [...kept.starts], at: kept.at }));
  if (given.length < 2 || given.some((g) => g.starts.length !== 1) || new Set(given.map((g) => g.starts[0])).size < 2) return null;
  const place = (source: string) => (rank.includes(source) ? rank.indexOf(source) : rank.length);
  const [first, ...rest] = given.sort((a, b) => place(a.source) - place(b.source) || a.at - b.at).map((g) => ({ source: g.source, label: g.label, start: g.starts[0]! }));
  return { taken: first!, over: rest.filter((r) => r.start !== first!.start) };
}

/** A start as said in a fix: "2 PM", "2:30 PM", "noon"; its day first ("Sat 2 PM") when `withDay`. */
export function clockWords(start: string, withDay = false): string {
  const day = DAY_NAMES[new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay()]!;
  const time = /T(\d{2}):(\d{2})/.exec(start);
  const hour = time ? Number(time[1]) : null;
  const clock = hour === null ? "" : hour === 12 && time![2] === "00" ? "noon" : hour === 0 && time![2] === "00" ? "midnight" : `${hour % 12 === 0 ? 12 : hour % 12}${time![2] === "00" ? "" : `:${time![2]}`} ${hour < 12 ? "AM" : "PM"}`;
  return [withDay || !clock ? day : "", clock].filter(Boolean).join(" ");
}

const CLOCK = String.raw`(\d{1,2})(?::(\d{2})|(\d{2}))?\s*([ap])\.?\s*m?\.?(?![a-z])`;
const DOORS = new RegExp(String.raw`\bdoors?(?:\s+(?:open|opening|at|@))?\s*[:@]?\s*(?:at\s+)?${CLOCK}`, "gi");
const SHOW = new RegExp(String.raw`\b(?:show|showtime|music|performance|concert|program|programme)(?:\s+(?:starts?|begins?|time|at|@))?\s*[:@]?\s*(?:at\s+)?${CLOCK}`, "gi");
const clockAt = (hour: number, minute: number, half: string): string | null => {
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const h = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
};
const hhmm = (m: RegExpExecArray): string | null => clockAt(Number(m[1]), Number(m[2] ?? m[3] ?? "0"), m[4]!);
/** Any time stated with its a.m. or p.m. */
const STATED = new RegExp(String.raw`\b${CLOCK}`, "gi");
/** Doors and show as bare hours, the doors first (Wax Atlas's "7 doors 8 show", run 56's Cold Vein). */
const BARE_PAIR = /\b(\d{1,2})(?::(\d{2}))?\s*doors?\b[\s|,/&+-]*(\d{1,2})(?::(\d{2}))?\s*(?:show|music)\b/gi;
/** A show's bare hour after its word (Wax Atlas's "Doors at 7pm Music 8:00", run 55's Miss Malaria). */
const BARE_SHOW = /\b(?:show|showtime|music|performance|concert)(?:\s+(?:starts?|begins?|time|at|@))?\s*[:@]?\s*(?:at\s+)?(\d{1,2})(?::(\d{2}))?\b(?!\s*[ap]\.?\s*m\b)/gi;

/**
 * The doors and show times a happening's own words state ("Doors 7:00 PM | Show 7:30 PM", "DOORS 630PM", "MUSIC @ 7PM",
 * "Doors at 7pm, show at 8pm"; the manager's rulings 36ba15a, 1754ab2, 0e4bfbe): every distinct show time, and the
 * first doors time, "HH:MM". A bare hour with no a.m. or p.m. is none, unless the same words give its half of the day:
 * "7 doors 8 show" beside a "7:00 pm" is doors at 7 p.m. and the show at 8 (run 56's Cold Vein), and a bare show hour
 * after doors stated so is in the doors' half, when later ("Doors at 7pm Music 8:00").
 */
export function doorsAndShow(texts: readonly string[]): { doors: string | null; shows: string[] } {
  let doors: string | null = null;
  const shows = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(DOORS)) doors ??= hhmm(m);
    for (const m of text.matchAll(SHOW)) {
      const at = hhmm(m);
      if (at) shows.add(at);
    }
    const halves = [...text.matchAll(STATED)].map((m) => ({ hour: Number(m[1]), half: m[4]! }));
    for (const m of text.matchAll(BARE_PAIR)) {
      const half = halves.find((h) => h.hour === Number(m[1]))?.half;
      const opens = half ? clockAt(Number(m[1]), Number(m[2] ?? "0"), half) : null;
      const starts = half ? clockAt(Number(m[3]), Number(m[4] ?? "0"), half) : null;
      if (!opens || !starts || starts <= opens) continue;
      doors ??= opens;
      shows.add(starts);
    }
  }
  if (doors && shows.size === 0) {
    const half = doors >= "12:00" ? "p" : "a";
    for (const text of texts) {
      for (const m of text.matchAll(BARE_SHOW)) {
        const at = clockAt(Number(m[1]), Number(m[2] ?? "0"), half);
        if (at && at > doors) shows.add(at);
      }
    }
  }
  return { doors, shows: [...shows] };
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * The end of the time range a text states for one day ("November 8, 2026, 3-6pm", "Sun, Nov 8 · 3:00 PM – 6:00 PM"; the
 * manager's ruling d5003cb, the candle-making workshop): "HH:MM", or null when no line states that day with a range.
 */
export function statedDayRange(texts: readonly string[], day: string): string | null {
  const month = MONTHS[Number(day.slice(5, 7)) - 1]!;
  const date = Number(day.slice(8, 10));
  const named = String.raw`\b(?:${month}|${month.slice(0, 3)}\.?)\s+0?${date}(?:st|nd|rd|th)?\b(?:,?\s*\d{4})?`;
  const range = String.raw`(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m\.?)?\s*(?:-|–|—|to)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?`;
  const pattern = new RegExp(String.raw`${named}[^\n\d]{0,12}${range}`, "i");
  for (const text of texts) {
    const m = pattern.exec(text);
    if (!m) continue;
    const hour = Number(m[4]);
    const minute = Number(m[5] ?? "0");
    if (hour < 1 || hour > 12 || minute > 59) continue;
    const h = (hour % 12) + (m[6]!.toLowerCase() === "p" ? 12 : 0);
    return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }
  return null;
}

/** "Baltimore Beat's 2 PM taken over Visit Baltimore's 3 PM": what the curator order did, its days said when they differ. */
export function rankedWords(ranked: RankedStart): string {
  const all = [ranked.taken, ...ranked.over];
  const withDay = new Set(all.map((r) => r.start.slice(0, 10))).size > 1;
  const said = (r: RankedStartOf) => `${r.label}'s ${clockWords(r.start, withDay)}`;
  return `${said(ranked.taken)} taken over ${ranked.over.map(said).join(" and ")}`;
}

export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[“”"'‘’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const WORD = /[a-z0-9][a-z0-9'’-]{2,}/g;
const STOP = new Set(["the", "and", "for", "with", "from", "night", "day", "live", "presents", "featuring", "feat", "baltimore", "event", "show"]);
/** A title's words of three letters or more, less the common ones. */
export const titleWords = (title: string) => new Set((titleKey(title).match(WORD) ?? []).filter((w: string) => !STOP.has(w)));

/**
 * A venue that is the other's presenter (run 30's BROS pair): BmoreArt's "Baltimore Rock Opera Society", the company,
 * named in Balt Show Place's "Baltimore Rock Opera Society: The Orb of Pondering" at Zion Church. Its key, of six
 * letters or more, word-bounded in the other's title, and the two titles sharing a word besides: no place to set
 * against the other's.
 */
export function presents(venue: string | null, title: string, otherTitle: string): boolean {
  const key = venueKey(venue);
  if (key.length < 6 || !` ${titleKey(otherTitle)} `.includes(` ${key} `)) return false;
  const name = titleWords(key);
  const mine = titleWords(title);
  return [...titleWords(otherTitle)].some((w) => !name.has(w) && mine.has(w));
}

/**
 * One title at one place over the weekend is one run, whoever listed it and
 * however many days (the first live issue, 23 October 2026: "Photograph 51"
 * listed for Friday, Saturday and Sunday by one curator, three entries where
 * the doc has one, "Fri (also Sat, Sun)"). Groups whose listings share a title
 * are joined when their venues agree or one names none; the judged grouping
 * (dedup.ts) is kept otherwise.
 */
export function joinRuns(groups: readonly string[][], pool: readonly PoolListing[]): string[][] {
  const known = new Map(pool.map((listing) => [listing.id, listing]));
  const groupOf = new Map<string, number>();
  groups.forEach((group, index) => group.forEach((id) => groupOf.set(id, index)));
  const parent = groups.map((_, index) => index);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  const byTitle = new Map<string, PoolListing[]>();
  for (const listing of pool) {
    const key = titleKey(listing.title);
    if (key) byTitle.set(key, [...(byTitle.get(key) ?? []), listing]);
  }
  for (const same of byTitle.values()) {
    for (let i = 0; i < same.length; i++) {
      for (let j = i + 1; j < same.length; j++) {
        const [a, b] = [same[i]!, same[j]!];
        if (venueKey(a.venue) && venueKey(b.venue) && !venuesAgree(a, b)) continue;
        const gi = groupOf.get(same[i]!.id);
        const gj = groupOf.get(same[j]!.id);
        if (gi !== undefined && gj !== undefined) parent[root(gj)] = root(gi);
      }
    }
  }
  const joined = new Map<number, string[]>();
  groups.forEach((group, index) => joined.set(root(index), [...(joined.get(root(index)) ?? []), ...group]));
  return [...joined.values()].map((ids) => ids.sort((x, y) => known.get(x)!.start.localeCompare(known.get(y)!.start)));
}

/** A stable id for a happening: its day and a slug of its title, made unique in the issue. */
export function happeningIds(titlesAndStarts: readonly { title: string; start: string }[]): string[] {
  const seen = new Map<string, number>();
  return titlesAndStarts.map(({ title, start }) => {
    const slug =
      title
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
        .replace(/-+$/, "") || "happening";
    const base = `${start.slice(0, 10)}-${slug}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}
