/**
 * bmoreTGIF's sold out, M40 v2 (d), the owner's answer of 23 October 2026
 * (04b4afd): navigate at compilation time as far as needed to tell sold out
 * (a wasted visit) from available, reads only.
 *
 * In order, stopping at the first that says:
 *
 * 1. a curator's own words for it ("SOLD OUT" beside it on the list);
 * 2. the happening's own page, as collation already read it;
 * 3. one hop: that page's ticket link (a ticketing site's, or a link that
 *    says tickets), read as a page, its first step. Never further, never a
 *    form, never an account, never a purchase: readAsOperator reads.
 *
 * A marker counts only in a sentence about the happening: a venue's page
 * lists other nights, and "SOLD OUT" by the wrong one is not this one's. The words
 * found are kept as evidence.
 */
import type { FrontLink } from "../front-page/files.ts";
import { registrableOf } from "../policy/resolve.ts";
import { namesTitle } from "./trailer.ts";

/** Words that say no more tickets are to be had (55178ff (h): the Thrive Sanctuary's "Registration has closed."). */
const MARKER =
  /\b(sold[\s-]?out|no (?:more )?tickets (?:are )?(?:currently )?(?:left|available|remain(?:ing)?)|tickets? (?:are )?(?:no longer|not) available|(?:join|added to) (?:the )?wait[\s-]?list|wait[\s-]?list only|at (?:full )?capacity|registration (?:is |has )?(?:now )?(?:closed|full)|registrations (?:are )?(?:now )?closed|(?:this )?event is full)\b/gi;
/** Words before a marker that turn it into its opposite or a warning. */
const NOT_YET = /\b(not|never|before (?:it|they)|may|might|could|will|almost|nearly|likely to|about to|until|if|often|usually|always)\s+(?:be\s+|get\s+)?$/i;

const WORD = /[a-z0-9][a-z0-9'’-]{2,}/g;
const STOP = new Set(["the", "and", "for", "with", "from", "night", "live", "presents", "featuring", "tickets", "event"]);
const wordsOf = (text: string) => [...new Set((text.toLowerCase().match(WORD) ?? []).filter((w) => !STOP.has(w)))];
/** Words that make a sentence about the page's own happening. */
const SELF = /\bthis (?:event|show|performance|concert|class|tour|program|programme|screening|workshop|session|date)\b/i;

/** Does this text name the happening: most of its title's words in it? */
const names = (text: string, titleWords: readonly string[]) => {
  const words = new Set(wordsOf(text));
  return titleWords.length > 0 && titleWords.filter((w) => words.has(w)).length / titleWords.length >= 0.6;
};

/** The sentence around a place in the text, by its stops and line breaks. */
function sentenceAt(text: string, from: number, to: number): { start: number; end: number } {
  let start = from;
  while (start > 0 && !/[.!?\n]/.test(text[start - 1]!)) start--;
  let end = to;
  while (end < text.length && !/[.!?\n]/.test(text[end]!)) end++;
  return { start, end: Math.min(text.length, end + 1) };
}

const clean = (text: string) => text.replace(/⟦(img )?\d+⟧/g, " ").replace(/\s+/g, " ").trim();

/**
 * The words that say this happening is sold out, or null. A marker counts,
 * unless the words before it turn it ("nearly sold out"), when its sentence
 * names the happening; or when the sentence is the bare marker ("SOLD OUT.")
 * after one that names it; or when it says "this event" on a page whose
 * title names it. A venue's "also tonight: the Quartet, sold out" on the
 * Trio's page is the Quartet's.
 */
export function soldOutWords(text: string, title: string, pageTitle = "", own = false): string | null {
  const titleWords = wordsOf(title);
  if (titleWords.length === 0) return null;
  // A curator's own words for one listing are about it: a marker anywhere in them counts when they name it
  // (Balt Show Place: "Earl Sweatshirt, Mike. 7PM, $SOLD OUT @ Nevermore Hall").
  const ownWords = own && names(text, titleWords);
  for (const match of text.matchAll(MARKER)) {
    const at = match.index!;
    if (NOT_YET.test(text.slice(Math.max(0, at - 30), at))) continue;
    const here = sentenceAt(text, at, at + match[0].length);
    const sentence = text.slice(here.start, here.end);
    if (ownWords) return clean(text);
    if (names(sentence, titleWords)) return clean(sentence);
    const bare = wordsOf(sentence.replace(match[0], " ")).length <= 1;
    if (bare && here.start > 1) {
      const before = sentenceAt(text, here.start - 2, here.start - 2);
      const previous = text.slice(before.start, here.start);
      if (names(previous, titleWords)) return clean(`${previous} ${sentence}`);
    }
    if ((bare || SELF.test(sentence)) && names(pageTitle, titleWords)) return clean(sentence);
  }
  return null;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A date a page lists a performance under: "October 30, 2026", "Oct. 30", "10/30". */
const DATED = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s*\d{4})?|\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/gi;
/** The performance's clock, soon after its date: "8:00 PM", "8pm", "noon". */
const CLOCK = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b|\b(noon)\b/i;
/** How far after its date a performance's clock may be, and how long its entry may run. */
const CLOCK_WITHIN = 40;
const ENTRY_WITHIN = 200;

/** A weekend's performances as its page lists them, each marked sold out or not. */
export interface PagePerformances {
  /** "YYYY-MM-DDTHH:MM", or the day alone when the page gives no clock; those the page marks sold out. */
  sold: string[];
  /** Every performance of the weekend, the page's and the card's: sold out as a whole only when all are in `sold`. */
  all: string[];
  /** The page's own words for the sold-out ones, as evidence. */
  words: string;
}

/**
 * The weekend's performances a page lists by date, each marked sold out when its own entry, from its date to the
 * next, says so (the manager's ruling on run 36's Iron Crow page: "Friday, October 30, 2026 - 08:00 PM EDT Join the
 * wait list Sold Out", Saturday at 3 "2 tickets available"). The card's own starts are performances too: one the page
 * does not list is never taken for sold out. Null when the page is no list of dates (fewer than two) or dates none of
 * the weekend's: one event's page, read as before.
 */
export function performancesOn(text: string, days: readonly string[], starts: readonly string[]): PagePerformances | null {
  const plain = clean(text).replace(/\b0(\d)(?=:\d{2})/g, "$1");
  const year = Number(days[0]!.slice(0, 4));
  const at: { index: number; end: number; day: string | null }[] = [];
  for (const hit of plain.matchAll(DATED)) {
    const [m, d] = hit[1] ? [MONTH_NAMES.indexOf(hit[1].slice(0, 3).toLowerCase()) + 1, Number(hit[2])] : [Number(hit[3]), Number(hit[4])];
    const day = m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
    at.push({ index: hit.index!, end: hit.index! + hit[0].length, day });
  }
  if (at.filter((date) => date.day !== null).length < 2) return null;
  const listed = new Map<string, { sold: boolean; words: string[] }>();
  at.forEach((date, k) => {
    if (!date.day || !days.includes(date.day)) return;
    const entry = plain.slice(date.index, Math.min(at[k + 1]?.index ?? plain.length, date.index + ENTRY_WITHIN));
    const clock = CLOCK.exec(plain.slice(date.end, date.end + CLOCK_WITHIN));
    const hour = clock ? (clock[4] ? 12 : (Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === "p" ? 12 : 0)) : null;
    const key = hour === null ? date.day : `${date.day}T${String(hour).padStart(2, "0")}:${clock![2] ?? "00"}`;
    const sold = [...entry.matchAll(MARKER)].some((marker) => !NOT_YET.test(entry.slice(Math.max(0, marker.index! - 30), marker.index!)));
    const was = listed.get(key) ?? { sold: false, words: [] };
    listed.set(key, { sold: was.sold || sold, words: sold ? [...was.words, entry.trim()] : was.words });
  });
  if (listed.size === 0) return null;
  // The card's starts the page does not list, by their clock or by their day alone: performances none can call sold out.
  const unlisted = starts.filter((start) => days.includes(start.slice(0, 10)) && !listed.has(start) && !listed.has(start.slice(0, 10)));
  const sold = [...listed].filter(([, v]) => v.sold).map(([key]) => key).sort();
  return { sold, all: [...new Set([...listed.keys(), ...unlisted])].sort(), words: [...listed.values()].flatMap((v) => v.words).join(" … ") };
}

/** Sites that sell a happening's tickets: their page is the first step of buying. */
export const TICKET_HOSTS = [
  "eventbrite.com",
  "ticketmaster.com",
  "livenation.com",
  "axs.com",
  "etix.com",
  "ticketweb.com",
  "seetickets.us",
  "dice.fm",
  "tixr.com",
  "universe.com",
  "showclix.com",
  "instantseats.com",
  "fareharbor.com",
  "ludus.com",
  "eventive.org",
  "simpletix.com",
  "prekindle.com",
  "humanitix.com",
  "ticketleap.com",
  "ovationtix.com",
  "thundertix.com",
  "ticketsauce.com",
  "tickettailor.com",
  "lu.ma",
  "luma.com",
  "mobilize.us",
  "audiencerewards.com",
  "arts-people.com",
  // Plan b3f2695's list, beside those met before.
  "universitytickets.com",
  "ticketstripe.com",
  "squareup.com",
  "square.site",
  "tix.com",
  "brownpapertickets.com",
  // Resident Advisor: a promoter's own event page, its tickets on it (run 53's Coffintexts, called "a listings page").
  "ra.co",
  "residentadvisor.net",
];
/**
 * Plan d14be3c: on these sites only such a path is one event's page; any other is the site's own (run 25: T4Tfest's
 * tickets were Eventbrite's /product-updates, its own /e/ page beside it in the material).
 */
const EVENT_PATHS: readonly (readonly [string, RegExp])[] = [
  ["eventbrite.com", /^\/e\//],
  ["ticketmaster.com", /\/event\//],
  ["livenation.com", /\/event\//],
  ["axs.com", /^\/events\//],
  ["dice.fm", /^\/event\//],
  ["etix.com", /^\/ticket\//],
  ["mobilize.us", /\/event\/\d+/],
  ["meetup.com", /\/events\/\d+/],
  ["ra.co", /^\/events\/\d+/],
  ["residentadvisor.net", /^\/events\/\d+/],
];

/** Is this one event's page on a site with event pages (Eventbrite's /e/, Dice's /event/), as EVENT_PATHS reads them? */
export function onEventPath(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  const rule = EVENT_PATHS.find(([h]) => host === h || host.endsWith(`.${h}`));
  return rule !== undefined && rule[1].test(u.pathname);
}

/**
 * Is this a happening's own tickets page (plan d14be3c)? Its address carries the happening's slug or title words, and
 * on a site with event pages it is one; a login, a venue's or an artist's page, another event's, or the site's chrome
 * never is. `offered` (plan acf9811): its own page declares it as this event's schema.org offer, or as the Event's own
 * address on a ticket host; then an address that is a number alone is its tickets too (BSO's /20456/20738).
 */
export function ticketsPage(url: string, title: string, offered = false): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  const rule = EVENT_PATHS.find(([h]) => host === h || host.endsWith(`.${h}`));
  if (rule && !rule[1].test(u.pathname)) return false;
  if (offered) return true;
  let said = `${u.pathname} ${u.search}`;
  try {
    said = decodeURIComponent(said);
  } catch {
    // Its words as they are.
  }
  // One of its own words: a slug is often the title's head alone ("photograph-51" for "Photograph 51" by Anna Ziegler).
  return namesTitle(title, said, 1);
}

/** Sites that take donations, never a happening's tickets, whatever a link to them says (issue 5: Iron Crow's Givebutter page). */
export const DONATION_HOSTS = ["givebutter.com", "zeffy.com", "paypal.com", "paypal.me", "venmo.com", "patreon.com", "gofundme.com", "donorbox.org", "actblue.com", "every.org"];
/**
 * Flows that are never a happening's tickets, never its page, and never read (plan 65eb0a4): giving, raffles,
 * auctions, bookings and reservations. Assembly 7 reached reCAPTCHA on three, an onrealm giving form, a onecause
 * raffle shop and an OpenTable booking, and the third rested anon for three hours.
 */
export const FLOW_HOSTS = [
  ...DONATION_HOSTS,
  "onrealm.org",
  "onecause.com",
  "givesmart.com",
  "qgiv.com",
  "classy.org",
  "networkforgood.com",
  "bloomerang.co",
  "biddingowl.com",
  "32auctions.com",
  "opentable.com",
  "resy.com",
  "exploretock.com",
  "sevenrooms.com",
  // Ticketmaster's Account Manager: a season-ticket holder's sign-in, never an event's page (assembly 9's reCAPTCHA).
  "am.ticketmaster.com",
];
/** A path naming one of these is a flow on any host: /form/give/October, /shop/raffle, /booking/…. */
const FLOW_WORDS = new Set(["give", "giving", "donate", "donation", "donations", "raffle", "raffles", "checkout", "cart", "booking", "bookings", "login", "signin", "account", "accounts", "myaccount"]);

/** A giving, raffle, auction, booking or reservation flow: on one of their hosts, or on a path that names one. */
export function isFlow(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  const host = u.hostname.toLowerCase();
  if (FLOW_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return u.pathname.toLowerCase().split(/[/_.-]+/).some((word) => FLOW_WORDS.has(word));
}

/**
 * May a ticket or sold-out hop read this page (plan 65eb0a4): an allowlist, not a blocklist. Only a host on
 * the ticketing list, or a page of the sponsor's own site; never a flow.
 */
export function hopAllowed(url: string, sponsorUrl: string | null): boolean {
  if (isFlow(url)) return false;
  if (onTicketHost(url)) return true;
  const site = sponsorUrl ? registrableOf(sponsorUrl) : null;
  return site !== null && registrableOf(url) === site;
}

const TICKET_WORDS = /\b(tickets?|buy|purchase|rsvp|register|reserve|book now|get passes?)\b/i;
/** The words of a link that is the happening's ticket companion (b3f2695): "Tickets", "Purchase tickets". */
export const COMPANION_WORDS = /\btickets?\b/i;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};
/** Is this page on a ticketing site? */
export const onTicketHost = (url: string) => {
  const host = hostOf(url);
  return TICKET_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
};

/** The page's ticket link: a ticketing site's first, else one whose words say tickets; never the page itself, never anything but a web page. */
export function ticketLink(links: readonly FrontLink[], pageUrl: string, words: RegExp = TICKET_WORDS): string | null {
  return ticketLinks(links, pageUrl, words)[0] ?? null;
}

/** Every ticket link on the page, the ticketing sites' first, then those whose words say tickets. */
export function ticketLinks(links: readonly FrontLink[], pageUrl: string, words: RegExp = TICKET_WORDS): string[] {
  const page = (() => {
    try {
      const u = new URL(pageUrl);
      return `${u.hostname}${u.pathname}`.replace(/\/+$/, "");
    } catch {
      return pageUrl;
    }
  })();
  const web = links.filter((link) => {
    try {
      const u = new URL(link.url);
      return (u.protocol === "https:" || u.protocol === "http:") && `${u.hostname}${u.pathname}`.replace(/\/+$/, "") !== page && !isFlow(link.url);
    } catch {
      return false;
    }
  });
  return [...new Set([...web.filter((link) => onTicketHost(link.url)), ...web.filter((link) => words.test(link.text))].map((link) => link.url))];
}

/** Why a happening is taken for sold out: where it was seen, at what address, in which words. */
export interface SoldOutEvidence {
  from: "curator" | "primary" | "tickets";
  /** The curator's source id, for "curator". */
  source?: string;
  url: string | null;
  words: string;
}

/** Some of the weekend's performances sold out, not all (the manager's ruling on run 36): which, said on row 1's tickets link. */
export interface SoldOutSome extends SoldOutEvidence {
  /** The ones sold out, "YYYY-MM-DDTHH:MM" or the day alone. */
  starts: string[];
}
