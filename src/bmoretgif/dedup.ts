/**
 * bmoreTGIF's de-duplication, M40 v2 (b), the manager's design from the
 * owner's answers of 23 October 2026 (04b4afd): no reliable deterministic
 * rule tells two listings are one happening, so it is model judgment, but
 * only inside a block, never one call over the whole weekend.
 *
 * 1. **Deterministic first.** Listings that link the same outbound page (an
 *    event's own address, off the curator's site, specific enough to be one
 *    event's) are the same happening. A link one curator gives to several of
 *    its listings is a hub (a venue's calendar), not a key.
 * 2. **Blocking.** Two listings are candidates when they share a day of the
 *    weekend and a venue or a sponsor's site, or when their titles mostly
 *    agree (any day: a festival listed on Friday by one curator and on
 *    Saturday by another), or are one title run together ("ZooBOO" and
 *    "Zoo BOO", run 38). A venue is one when its names agree, one inside
 *    the other ("Lovely Lane" and "Lovely Lane Church"), or the place
 *    lookup's id is the same; on a shared day, one listing naming no venue,
 *    a distinctive title word shared is enough (plan 47f3dad: BmoreArt's
 *    "Saving Time: Preservation" and Balt Show Place's "Preservation (Heidi
 *    Ross + Rachel Beetz)" were never judged). The candidates' connected parts are the blocks;
 *    a part larger than a block holds is judged as each listing's own
 *    neighbourhood instead.
 * 3. **Judgment inside a block.** One small call per block, shown each
 *    listing's words and its links' sites: which are the same happening,
 *    each group with a reason. The answer is held to the block. Standing is
 *    judged apart, per happening (standing.ts; ruled 29 October 2026: the two judgments are orthogonal).
 *
 * The result is groups of listing ids, every listing in exactly one.
 */
import { registrableOf } from "../policy/resolve.ts";
import type { BmoretgifHappening, Store } from "../store/index.ts";
import { datesIn } from "./check.ts";
import { presents, titleKey, titleWords, venueKey, venuesAgree, withoutLabel } from "./issue.ts";
import { placesKey, placesQuery } from "./places.ts";
import type { Weekend } from "./weekend.ts";

/** At most this many listings judged in one call. */
export const MAX_BLOCK = 10;
/** Calls in flight at once. */
export const BLOCK_CONCURRENCY = 4;
/** Two titles are candidates when this share of the shorter one's words is in the other. */
export const TITLE_OVERLAP = 0.6;
/** A title word is distinctive when at most this many of the pool's listings have it ("halloween" on the 31st is not). */
export const DISTINCTIVE_TITLES = 3;

/** One listing as de-duplication sees it. */
export interface DedupListing {
  /** "<source>:<index>" */
  id: string;
  source: string;
  /** The curator's own page for its source, whose site's links are never keys. */
  sourceUrl: string;
  title: string;
  start: string;
  end: string | null;
  venue: string | null;
  address: string | null;
  /** The listing's own links, best first. */
  urls: readonly string[];
  /** The weekend's days it is on, "YYYY-MM-DD". */
  days: readonly string[];
  /** What its curator said, in the curator's words. */
  excerpt: string;
  /** The place lookup's id, once it has one (blocking again over the cards, plan 47f3dad). */
  placeId?: number | null;
}

/** A page's own later weeks are shown to the standing judgment when it lists a happening under at least this many. */
export const PAGE_REPEATS = 2;
const WEEKDAY = /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s/i;
const MARKS = /^(?:⟦(?:img )?\d+⟧\s*)+/;

/**
 * The later days a page lists a happening again under (the manager's ruling on run 37): SoBo Post's day headings
 * ("SATURDAY, NOV. 7") and, under them, a line beginning with its title (its category label cut) that names its
 * venue. Days after the weekend only, and none unless there are `PAGE_REPEATS` of them: evidence for the standing
 * judgment, never an exclusion by count.
 */
export function pageRepeats(text: string, title: string, venue: string | null, labels: ReadonlySet<string>, weekend: Weekend): string[] {
  const own = titleKey(title);
  const place = venueKey(venue);
  if (!own) return [];
  const fri = Date.parse(`${weekend.fri}T12:00:00Z`);
  const days = new Set<string>();
  let day: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(MARKS, "");
    // A day's heading: a short line beginning with its weekday and naming one date, its year the weekend's or the next.
    const dated = line.length <= 40 && WEEKDAY.test(line) ? datesIn(line, Number(weekend.fri.slice(0, 4))) : [];
    if (dated.length === 1) {
      const at = Date.parse(`${dated[0]}T12:00:00Z`);
      day = at < fri - 183 * 86_400_000 ? `${Number(dated[0]!.slice(0, 4)) + 1}${dated[0]!.slice(4)}` : dated[0]!;
      continue;
    }
    if (!day || day <= weekend.sun) continue;
    const rest = withoutLabel(line, labels);
    const words = titleKey(rest);
    if ((words === own || words.startsWith(`${own} `)) && (!place || ` ${venueKey(rest)} `.includes(` ${place} `))) days.add(day);
  }
  return days.size >= PAGE_REPEATS ? [...days].sort() : [];
}

/** What the registry has seen from a site: for the standing judgment. */
export interface HostHistory {
  title: string;
  kind: string;
  firstSeen: string;
  lastSeen: string;
  /** Weekends it was seen on. */
  weekends: number;
}

/** Hosts whose pages are a curator's, a social profile or a list, never one event's, unless the path says an event. */
const SOCIAL = /(^|\.)(instagram\.com|facebook\.com|fb\.me|x\.com|twitter\.com|tiktok\.com|youtube\.com|youtu\.be|linktr\.ee|threads\.net|bsky\.app|wikipedia\.org)$/i;
const SOCIAL_EVENT = /^\/(p|reel|events?)\/[^/]+/i;
/** Path words that name a list, not an event. */
const GENERIC = new Set(["", "events", "event", "calendar", "tickets", "shows", "show", "whats-on", "upcoming", "home", "index.html", "index.php", "en", "all", "list"]);
const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ref$|source$)/i;

/**
 * A link as a key for "the same happening": host without www, path without a
 * trailing slash, the query without tracking; null when the link is the
 * curator's own site's, a social profile, or a list rather than one event.
 */
export function urlKey(url: string, sourceUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const own = registrableOf(sourceUrl);
  if (own && (host === own || host.endsWith(`.${own}`))) return null;
  const path = parsed.pathname.replace(/\/+$/, "");
  if (SOCIAL.test(host) && !SOCIAL_EVENT.test(path)) return null;
  const segments = path.split("/").filter(Boolean);
  const query = [...parsed.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  if (segments.every((s) => GENERIC.has(s.toLowerCase())) && query.length === 0) return null;
  return `${host}${path.toLowerCase()}${query.length ? `?${new URLSearchParams(query).toString()}` : ""}`;
}

/**
 * Do two titles mostly agree: most of the shorter one's words in the other,
 * at least two of them; a title of one word agrees only with one of the same
 * word ("Jazz night" is not every jazz title).
 */
export function titlesAgree(a: string, b: string): boolean {
  const x = titleWords(a);
  const y = titleWords(b);
  const [short, long] = x.size <= y.size ? [x, y] : [y, x];
  if (short.size === 0) return titleKey(a) !== "" && titleKey(a) === titleKey(b);
  let shared = 0;
  for (const w of short) if (long.has(w)) shared++;
  return shared / short.size >= TITLE_OVERLAP && (shared >= 2 || (short.size === 1 && long.size === 1));
}

/**
 * A title run together, as one key (the manager's ruling on run 38: BmoreArt's "Zoo BOO!" and the Banner's "ZooBOO! at
 * the Maryland Zoo" shared no word and were never judged): its words without spaces, a trailing "at" its own venue
 * cut. Two titles with one such key are candidates, on any day; the judgment decides.
 */
export function runTogether(title: string, venue: string | null): string {
  let key = titleKey(title);
  const place = venueKey(venue);
  const at = key.lastIndexOf(" at ");
  if (place && at > 0) {
    const tail = key.slice(at + 4).replace(/^the /, "");
    if (tail === place || ` ${place} `.includes(` ${tail} `) || ` ${tail} `.includes(` ${place} `)) key = key.slice(0, at);
  }
  return key.replace(/ /g, "");
}

const hostOf = (url: string) => {
  try {
    return registrableOf(url);
  } catch {
    return null;
  }
};

class Union {
  #parent = new Map<string, string>();
  find(id: string): string {
    const p = this.#parent.get(id) ?? id;
    if (p === id) return id;
    const r = this.find(p);
    this.#parent.set(id, r);
    return r;
  }
  join(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.#parent.set(rb, ra);
  }
}

/**
 * The deterministic half: the listings joined by one outbound page, and the
 * blocks the model is to judge. A block is a set of candidates not already
 * one by their links. `byLinks` false joins none by their links, so every
 * join is judged (blocking again over the cards, plan 47f3dad).
 */
export function blocksFor(pool: readonly DedupListing[], maxBlock = MAX_BLOCK, byLinks = true): { merged: Union; mergedByUrl: number; blocks: string[][] } {
  const merged = new Union();
  // A link one source gives to listings of different titles is a hub: its calendar, not an event.
  const byKey = new Map<string, DedupListing[]>();
  for (const listing of pool) {
    for (const key of new Set(listing.urls.map((url) => urlKey(url, listing.sourceUrl)).filter((k): k is string => k !== null))) {
      byKey.set(key, [...(byKey.get(key) ?? []), listing]);
    }
  }
  let mergedByUrl = 0;
  for (const listings of byKey.values()) {
    if (!byLinks || listings.length < 2) continue;
    const titlesPerSource = new Map<string, Set<string>>();
    for (const l of listings) titlesPerSource.set(l.source, (titlesPerSource.get(l.source) ?? new Set()).add(titleKey(l.title)));
    if ([...titlesPerSource.values()].some((titles) => titles.size > 1)) continue;
    for (const l of listings.slice(1)) {
      if (merged.find(l.id) !== merged.find(listings[0]!.id)) mergedByUrl++;
      merged.join(listings[0]!.id, l.id);
    }
  }

  // The candidates: a shared day and a venue or a sponsor's site, or, one naming none or its presenter for its venue
  // (run 30's BROS pair), a distinctive title word; or titles that agree, or that are one run together (run 38).
  const wordsOf = new Map(pool.map((l) => [l.id, titleWords(l.title)]));
  const joinedOf = new Map(pool.map((l) => [l.id, runTogether(l.title, l.venue)]));
  const listingsWith = new Map<string, number>();
  for (const words of wordsOf.values()) for (const w of words) listingsWith.set(w, (listingsWith.get(w) ?? 0) + 1);
  const distinctiveShared = (a: DedupListing, b: DedupListing) => [...wordsOf.get(a.id)!].some((w) => wordsOf.get(b.id)!.has(w) && listingsWith.get(w)! <= DISTINCTIVE_TITLES);
  const sites = new Map(pool.map((l) => [l.id, new Set(l.urls.filter((url) => urlKey(url, l.sourceUrl) !== null).map(hostOf).filter((h): h is string => h !== null))]));
  const neighbours = new Map<string, Set<string>>(pool.map((l) => [l.id, new Set<string>()]));
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i]!;
      const b = pool[j]!;
      const sameDay = a.days.some((d) => b.days.includes(d));
      const venue = venuesAgree(a, b);
      const site = [...sites.get(a.id)!].some((h) => sites.get(b.id)!.has(h));
      const unplaced = venueKey(a.venue) === "" || venueKey(b.venue) === "" || presents(a.venue, a.title, b.title) || presents(b.venue, b.title, a.title);
      const joined = joinedOf.get(a.id)!;
      if ((sameDay && (venue || site || (unplaced && distinctiveShared(a, b)))) || titlesAgree(a.title, b.title) || (joined.length >= 4 && joined === joinedOf.get(b.id))) {
        neighbours.get(a.id)!.add(b.id);
        neighbours.get(b.id)!.add(a.id);
      }
    }
  }
  const candidates = new Union();
  for (const [id, near] of neighbours) for (const other of near) candidates.join(id, other);
  const parts = new Map<string, string[]>();
  for (const l of pool) parts.set(candidates.find(l.id), [...(parts.get(candidates.find(l.id)) ?? []), l.id]);

  const byStart = new Map(pool.map((l) => [l.id, l.start]));
  const blocks: string[][] = [];
  const seen = new Set<string>();
  const add = (ids: string[]) => {
    // A block whose listings are already one by their links needs no judging.
    if (new Set(ids.map((id) => merged.find(id))).size < 2) return;
    const key = [...ids].sort().join(" ");
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push(ids);
  };
  for (const ids of parts.values()) {
    if (ids.length < 2) continue;
    if (ids.length <= maxBlock) add(ids);
    // Too large to judge at once: each listing with its own candidates, the nearest in time first.
    else {
      const at = (id: string) => Date.parse(`${byStart.get(id)!.slice(0, 16)}${byStart.get(id)!.length > 10 ? "" : "T12:00"}:00Z`);
      for (const id of ids) add([id, ...[...neighbours.get(id)!].sort((x, y) => Math.abs(at(x) - at(id)) - Math.abs(at(y) - at(id)) || x.localeCompare(y)).slice(0, maxBlock - 1)]);
    }
  }
  return { merged, mergedByUrl, blocks };
}

export const BLOCK_SCHEMA = {
  type: "OBJECT",
  properties: {
    groups: {
      type: "ARRAY",
      description: "the listings that are one happening, each group with its reason; a listing alone needs no group",
      items: {
        type: "OBJECT",
        properties: {
          ids: { type: "ARRAY", items: { type: "STRING" } },
          reason: { type: "STRING" },
          whole: { type: "STRING", nullable: true, description: "the id of the listing that names the whole happening (the festival, not one venue's part of it); null when none does" },
        },
        required: ["ids", "reason"],
      },
    },
  },
  required: ["groups"],
};

/** One block's call: which of its listings are one happening. Standing is judged apart (standing.ts). */
export function blockPrompt(block: readonly DedupListing[], guidance: readonly string[] = []): { system: string; user: string } {
  const lines = block.map((l) => {
    const hosts = [...new Set(l.urls.map(hostOf).filter((h): h is string => h !== null))];
    return [
      `${l.id} (from ${l.source})`,
      `  title: ${l.title}`,
      `  when: ${l.start}${l.end ? ` to ${l.end}` : ""}`,
      `  where: ${[l.venue, l.address].filter(Boolean).join(", ") || "-"}`,
      `  links to: ${hosts.join(", ") || "-"}`,
      `  says: ${l.excerpt.replace(/\s+/g, " ").slice(0, 400)}`,
    ].join("\n");
  });
  return {
    system: [
      "These listings come from Baltimore curators' pages for one weekend, and may name the same happening more than once: under other titles, from other curators, on more than one of the weekend's days, or at a venue named differently.",
      "Group the listings that are one happening: the same event, run, festival or exhibition, whoever listed it. Different happenings stay apart, even at one venue on one night. Give a reason for each group.",
      // 47f3dad: the Preservation pair, one curator giving its doors time and the other its performance time.
      "A doors time and a performance time within an hour of each other, with the same people at the same address, are one happening, whatever its titles.",
      // Run 30: the BROS pair, BmoreArt giving the company for its venue and Balt Show Place the church it plays.
      "A venue that is the company or presenter another listing's title names is who presents it, no other place.",
      // a5091e1: issue 11 printed "Doors Open Baltimore" and "Doors Open Baltimore—Free Admission Day at MCHC" apart.
      'A venue\'s or a site\'s part of a festival, an open-house weekend, a crawl or a tour listed the same weekend ("Doors Open Baltimore—Free Admission Day at MCHC" beside "Doors Open Baltimore") is one happening with it: group them, and name the festival\'s own listing as the group\'s whole.',
      // 0f92a0e: a pregame party and two watch parties were grouped with the Ravens game they were held around.
      "A party, pregame, tailgate, watch party or after-party held around another event is its own happening, never a part of it: never group it with that event.",
      // The owner's inclusion notes (plan 589b9a4, item 8), under the rules above.
      ...(guidance.length > 0 ? ["The owner's guidance, under the rules above:", ...guidance.map((g) => `- ${g}`)] : []),
    ].join("\n"),
    user: lines.join("\n\n"),
  };
}

/** The model's answer, held to the block: groups of its ids, each id once. */
export function validateBlock(answer: unknown, block: readonly DedupListing[]): { groups: { ids: string[]; reason: string; whole?: string }[] } {
  const known = new Set(block.map((l) => l.id));
  const placed = new Set<string>();
  const groups: { ids: string[]; reason: string; whole?: string }[] = [];
  const a = (answer ?? {}) as { groups?: unknown };
  for (const raw of Array.isArray(a.groups) ? a.groups : []) {
    const item = (raw ?? {}) as { ids?: unknown; reason?: unknown; whole?: unknown };
    const ids = [...new Set((Array.isArray(item.ids) ? item.ids : []).filter((id): id is string => typeof id === "string" && known.has(id) && !placed.has(id)))];
    if (ids.length < 2) continue;
    for (const id of ids) placed.add(id);
    // The listing that names the whole of it, when one of the group's does: its card's lead.
    const whole = typeof item.whole === "string" && ids.includes(item.whole) ? item.whole : undefined;
    groups.push({ ids, reason: typeof item.reason === "string" ? item.reason.slice(0, 300) : "", ...(whole ? { whole } : {}) });
  }
  return { groups };
}

export interface DedupOutcome {
  /** Every listing in exactly one group. */
  groups: string[][];
  /** Why each judged group is one, by its first id. */
  reasons: Map<string, string>;
  /** The listings that name a whole happening its group's others are parts of (a5091e1): each group's lead. */
  wholes: Set<string>;
  /** Each block as judged, its ids and the answer held to them, or why the call failed: kept to be read (a5091e1). */
  answers: { ids: string[]; answer: ReturnType<typeof validateBlock> | null; failed?: string }[];
  counts: { mergedByUrl: number; blocks: number; blockCalls: number; blocksFailed: number };
}

/**
 * The weekend's listings into groups: joined by their links, then judged
 * block by block. A block whose call fails keeps its listings apart (but for
 * their links), and is counted. Blocking again over the cards (plan 47f3dad),
 * `again` joins none by links and judges only the blocks it keeps.
 */
export async function dedupe(
  pool: readonly DedupListing[],
  ask: (call: { system: string; user: string; schema: object }) => Promise<unknown>,
  concurrency = BLOCK_CONCURRENCY,
  again: { keep: (ids: readonly string[]) => boolean } | null = null,
  guidance: readonly string[] = [],
): Promise<DedupOutcome> {
  const byId = new Map(pool.map((l) => [l.id, l]));
  const found = blocksFor(pool, MAX_BLOCK, again === null);
  const { merged, mergedByUrl } = found;
  const blocks = again ? found.blocks.filter((ids) => again.keep(ids)) : [...found.blocks];
  const counts = { mergedByUrl, blocks: blocks.length, blockCalls: 0, blocksFailed: 0 };
  const answers: ReturnType<typeof validateBlock>[] = [];
  const judged: DedupOutcome["answers"] = [];
  let next = 0;
  const worker = async () => {
    while (next < blocks.length) {
      const block = blocks[next++]!.map((id) => byId.get(id)!);
      counts.blockCalls++;
      try {
        const answer = validateBlock(await ask({ ...blockPrompt(block, guidance), schema: BLOCK_SCHEMA }), block);
        answers.push(answer);
        judged.push({ ids: block.map((l) => l.id), answer });
      } catch (error) {
        counts.blocksFailed++;
        judged.push({ ids: block.map((l) => l.id), answer: null, failed: (error as Error).message.slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, blocks.length)) }, worker));

  const reasons = new Map<string, string>();
  const wholes = new Set<string>();
  for (const answer of answers) {
    for (const group of answer.groups) {
      for (const id of group.ids.slice(1)) merged.join(group.ids[0]!, id);
      if (group.reason) reasons.set(group.ids[0]!, group.reason);
      if (group.whole) wholes.add(group.whole);
    }
  }
  const groups = new Map<string, string[]>();
  for (const l of pool) groups.set(merged.find(l.id), [...(groups.get(merged.find(l.id)) ?? []), l.id]);
  return { groups: [...groups.values()], reasons, wholes, answers: judged, counts };
}

/** The registry as the standing judgment reads it: worker one's tables, by host, the most recently seen first. */
export function historyFromStore(store: Pick<Store, "bmoretgifHappeningsByHost" | "bmoretgifListingsFor">, max = 8): (host: string) => HostHistory[] {
  return (host) =>
    store
      .bmoretgifHappeningsByHost(host)
      .slice(0, max)
      .map((h) => ({ title: h.title, kind: h.kind, firstSeen: h.first_seen, lastSeen: h.last_seen, weekends: new Set(store.bmoretgifListingsFor(h.id).map((l) => l.friday)).size }));
}

const weekdayOf = (start: string) => new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay();
const minutesOf = (start: string) => {
  const clock = /T(\d{2}):(\d{2})/.exec(start);
  return clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
};

/**
 * Rows of one happening, as one history line (the manager's card u on run 58: Players Ball at Old Major, listed on
 * three of four Saturdays at 6:30 in two rows whose titles differ by a word, "…Board Games & Karaoke" and "…Board Game
 * Night & Karaoke", so HISTORY_WEEKENDS saw 1 + 2): two or more rows at its place, their titles agreeing, whose listings
 * fall on its start's weekday and within the hour of its time; the weekends any of them was seen on, counted once each.
 * Its title the most recently seen row's. None for fewer than two such rows, or no start.
 */
function sameHappening(store: Pick<Store, "bmoretgifListingsFor">, rows: readonly BmoretgifHappening[], start: string | undefined): HostHistory | null {
  if (!start || rows.length < 2) return null;
  const day = weekdayOf(start);
  const at = minutesOf(start);
  const fridays = new Set<string>();
  const counted: BmoretgifHappening[] = [];
  for (const h of rows) {
    const held = store.bmoretgifListingsFor(h.id).filter((l) => {
      if (!l.start || weekdayOf(l.start) !== day) return false;
      const m = minutesOf(l.start);
      return at === null || m === null || Math.abs(m - at) <= 60;
    });
    if (held.length === 0) continue;
    counted.push(h);
    for (const l of held) fridays.add(l.friday);
  }
  if (counted.length < 2) return null;
  return {
    title: counted[0]!.title,
    kind: counted[0]!.kind,
    firstSeen: counted.map((h) => h.first_seen).sort()[0]!,
    lastSeen: counted.map((h) => h.last_seen).sort().at(-1)!,
    weekends: fridays.size,
  };
}

/** What the registry holds by a happening's venue and title, for the standing judgment and its venue's site. */
export interface VenueHistory {
  /** Happenings at its place or of its title (punctuation aside) whose titles agree with its own, the most recently seen first. */
  history: HostHistory[];
  /** The hosts of the main and ticket links of every one at its place or of its title: where its venue's site may be known. */
  hosts: string[];
}

/**
 * The registry by a listing's venue (the manager's ruling on run 42's Swing Night, a listing with no link, so no host):
 * the happenings at its place, every places row its Google place is, and those of its title. Of its title is as the
 * registry's record is found (collate's earlierRecord, titleKey): punctuation aside, so run 43's "Swing Night." is
 * "Swing Night"'s history. The store's looser fetch holds the key's words in order; the key decides.
 */
export function venueHistoryFromStore(
  store: Pick<Store, "bmoretgifPlace" | "bmoretgifPlaceIdsByGooglePlace" | "bmoretgifHappeningsAtPlaces" | "bmoretgifHappeningsTitled" | "bmoretgifHappeningsTitledLike" | "bmoretgifListingsFor">,
  max = 8,
): (venue: string | null, address: string | null | undefined, title: string, start?: string) => VenueHistory {
  return (venue, address, title, start) => {
    const place = venue ? store.bmoretgifPlace(placesKey(placesQuery(venue, address))) : null;
    const ids = place ? (place.google_place_id ? store.bmoretgifPlaceIdsByGooglePlace(place.google_place_id) : [place.id]) : [];
    const seen = new Set<number>();
    // titleKey leaves only a-z, 0-9 and single spaces, so the pattern needs no escape.
    const key = titleKey(title);
    const keyed = key ? store.bmoretgifHappeningsTitledLike(`%${key.replaceAll(" ", "%")}%`).filter((h) => titleKey(h.title) === key) : [];
    const rows = [...store.bmoretgifHappeningsAtPlaces(ids), ...store.bmoretgifHappeningsTitled(title), ...keyed].filter((h) => !seen.has(h.id) && Boolean(seen.add(h.id)));
    const host = (url: string | null) => {
      try {
        return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null;
      } catch {
        return null;
      }
    };
    const agreeing = rows.filter((h) => h.title && titlesAgree(h.title, title)).sort((a, b) => b.last_seen.localeCompare(a.last_seen) || b.id - a.id);
    const one = sameHappening(store, agreeing.filter((h) => h.place_id !== null && ids.includes(h.place_id)), start);
    return {
      history: [
        ...(one ? [one] : []),
        ...agreeing.slice(0, max).map((h) => ({ title: h.title, kind: h.kind, firstSeen: h.first_seen, lastSeen: h.last_seen, weekends: new Set(store.bmoretgifListingsFor(h.id).map((l) => l.friday)).size })),
      ].slice(0, max),
      hosts: [...new Set(rows.flatMap((h) => [host(h.primary_url), host(h.ticket_url)]).filter((h): h is string => h !== null))],
    };
  };
}
