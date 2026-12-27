/**
 * bmoreTGIF's sources, M40 (23 October 2026): the thirteen curatorial pages
 * the owner browses each weekend, as config.
 *
 * The `bmoretgif:` block itself — its hour, timezone, model and Drive folder —
 * is worker one's, in src/config/schema.ts; it composes `sources:` from this
 * file, so the two halves never edit each other's lines.
 *
 * A source is `{id, label, profile, url, kind}`:
 *
 * - `page` — a standing events page (bmoreart.com/events, a venue's calendar).
 *   `url` is a seed: the calendar locator remembers the last page that held
 *   dated listings, and finds the current one from the home page when neither
 *   does.
 * - `article-list` — a section whose newest article is this weekend's list (the
 *   Banner's things-to-do, the Beat's arts and culture events, the Fishbowl's
 *   weekend events): `url` is the section, and the locator finds the article.
 * - `gcal` — a public Google Calendar: `url` is its embed URL, and the calendar
 *   id in its `src` parameter names the public ICS.
 * - `newsletter` — mail from a sender the Google bridge allows (Odette Ramos's
 *   Constant Contact newsletter): read through the bridge, never a browser.
 * - `ics` — a public ICS feed by its address (Waterfront Partnership's Proxi
 *   calendar, whose page draws it in a shadow root no extraction reads): read
 *   as `gcal` is, no browser.
 * - `rss` — a feed whose posts are the listings (Balt Show Place's tumblr,
 *   whose pages answer every client with a bot check): the post for the
 *   weekend's month, its day sections for the weekend, read as a page, no
 *   browser. `url` is the feed; readers are sent to the site it is of.
 *
 * `curated` (M40 v2, the owner's admission constraint of 23 October 2026):
 * every happening in the issue needs at least one human-curated source. `yes`
 * (the default) admits on its own; `questionable` counts and is shown among
 * the sources but never admits alone (codecollective.us, baltimore.org); `no`
 * is evidence only.
 *
 * `home` (plan 9987ed3): the curator's page for readers, where a card's foot
 * mark and the key send them when the capture's own page is not one (an ICS
 * feed, a newsletter's mail). A reader page, never a feed, API or embed
 * address.
 *
 * `icon` (the manager's ruling on run 45): the curator's icon by its address, for a source whose capture reads no
 * page that declares one (a feed, a newsletter, a calendar): Balt Show Place's Tumblr avatar. An http(s) address.
 */
import { z } from "zod";
import { isSearchProfile } from "../policy/google-domains.ts";

export const BMORETGIF_KINDS = ["page", "article-list", "gcal", "newsletter", "ics", "rss", "json"] as const;

/** Kinds read as calendars: their events are the listings, no model. */
export const isCalendarKind = (kind: string): kind is "gcal" | "ics" | "json" => kind === "gcal" || kind === "ics" || kind === "json";

/** The site a feed is of, for readers: an `rss` source's url without its `/rss`. */
export const siteOf = (source: Pick<BmoretgifSource, "kind" | "url">): string => (source.kind === "rss" ? source.url.replace(/\/(?:rss|feed)\/?$/i, "/") : source.url);
export type BmoretgifKind = (typeof BMORETGIF_KINDS)[number];

/**
 * A page a reader can open (plan 9987ed3): an http(s) address that is not a feed, an API or an embed. A public Google
 * Calendar's own address (`calendar.google.com/calendar/embed?src=`) is the calendar shown whole, its public view.
 */
export function readerPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  if (/(^|\.)calendar\.google\.com$/i.test(parsed.hostname) && parsed.pathname === "/calendar/embed" && parsed.searchParams.get("src")) return true;
  if (/^api\./i.test(parsed.hostname)) return false;
  const path = parsed.pathname.toLowerCase();
  return !(/\.(ics|ical|xml|rss|atom|json)$/.test(path) || /\/(feed|rss|atom)\/?$/.test(path) || /\/(api|wp-json|embed)(\/|$)/.test(path));
}

/**
 * Where a sponsor asks a source to list a happening (plan 08259fa (1)): an http(s) form or page, a `mailto:` address,
 * or "none (…)" with the reason in a few words where the source takes none.
 */
export function submitValue(value: string): boolean {
  if (/^none \([^()]{1,60}\)$/.test(value)) return true;
  if (/^mailto:[^\s@/?]+@[^\s@/?]+\.[a-z]{2,}$/i.test(value)) return true;
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

export const bmoretgifSourceSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a slug such as bmoreart"),
  label: z.string().min(1),
  profile: z.string().min(1),
  url: z.string().url().refine((url) => /^https?:\/\//i.test(url), "must be an http(s) address"),
  kind: z.enum(BMORETGIF_KINDS),
  curated: z.enum(["yes", "questionable", "no"]).optional(),
  home: z.string().refine(readerPage, "must be a page readers can open: http(s), not a feed, API or embed address").optional(),
  /**
   * Where its page puts a listing's picture (the manager's ruling on run 38's SoBo Post): "under", on the line after
   * the listing's words, so a picture is the listing's above it, whatever the model read. Absent: the model's reading.
   */
  pictures: z.enum(["under"]).optional(),
  icon: z.string().url().refine((url) => /^https?:\/\//i.test(url), "must be an http(s) address").optional(),
  /**
   * When its page draws its listings (the manager's ruling on run 46): "late", by script after the read's network
   * wait, so the read's scroll keeps looking until the page shows dated listings (Code Collective's calendar cards).
   * Absent: the read as every page's.
   */
  render: z.enum(["late"]).optional(),
  /**
   * How it is curated, in one sentence from the sponsor's side, its named people where the site publishes them (the
   * owner's ask, 30 October; docs/bmoretgif-sources.md): shown under the source on the Make tab.
   */
  curation: z.string().min(1).optional(),
  /** Where to ask for a listing (submitValue), the last line of its background on the Make tab as "Submit: …". */
  submit: z.string().refine(submitValue, 'must be an http(s) address, a mailto: address, or "none (a reason)"').optional(),
  lists: z.enum(["own"]).optional(),
  words: z.enum(["never"]).optional(),
});

/**
 * User-generated listing platforms (c4769fa): anyone can post there, so a
 * listing on one is never a curator's, whatever a source says. Threads at
 * both its names (run 56: a threads.com post).
 */
export const UGC_HOSTS = ["eventbrite.com", "instagram.com", "facebook.com", "meetup.com", "mobilize.us", "lu.ma", "luma.com", "threads.net", "threads.com", "x.com", "twitter.com", "tiktok.com"];

/** Is this address on a user-generated platform? */
export function onUgcHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return UGC_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Does a listing from this source admit a happening on its own? Absent is yes; a source on a user-generated platform never does. */
export const admits = (source: Pick<BmoretgifSource, "curated" | "url">): boolean => (source.curated ?? "yes") === "yes" && !onUgcHost(source.url);

export type BmoretgifSource = z.infer<typeof bmoretgifSourceSchema>;

export const bmoretgifSourcesSchema = z.array(bmoretgifSourceSchema).superRefine((sources, ctx) => {
  const seen = new Set<string>();
  sources.forEach((source, index) => {
    if (seen.has(source.id)) ctx.addIssue({ code: "custom", path: [index, "id"], message: `"${source.id}" is listed twice` });
    seen.add(source.id);
  });
});

/**
 * A public calendar's id, from its embed URL (`…/calendar/embed?src=<id>&…`),
 * or from an ICS address already (`…/calendar/ical/<id>/public/basic.ics`).
 * Null when the URL names none.
 */
export function calendarIdOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)calendar\.google\.com$/i.test(parsed.hostname)) return null;
  const src = parsed.searchParams.get("src");
  if (src && src.trim()) return src.trim();
  const ical = /^\/calendar\/ical\/([^/]+)\/public\/basic\.ics$/i.exec(parsed.pathname);
  return ical ? decodeURIComponent(ical[1]!) : null;
}

/**
 * What the config loader should refuse about the sources, given the profiles:
 * a profile that does not exist; a calendar with no id; a newsletter on any
 * profile but anon (it is read through the bridge, so no browser profile is
 * involved, and naming a signed-in one would suggest otherwise).
 */
export function bmoretgifSourceProblems(sources: readonly BmoretgifSource[], profiles: readonly { id: string; class?: string; google_product?: string }[]): string[] {
  const known = new Set(profiles.map((profile) => profile.id));
  const problems: string[] = [];
  for (const source of sources) {
    if (!known.has(source.profile)) problems.push(`bmoretgif source "${source.id}" names profile "${source.profile}", which is not configured`);
    // Card G2f: never the Google search profile; its pages are seen only by the Google recipes and the owner's live view.
    if (isSearchProfile(profiles.find((profile) => profile.id === source.profile))) {
      problems.push(`bmoretgif source "${source.id}" names "${source.profile}", the Google search profile, which serves the Google recipes alone; no bmoreTGIF source reads on it`);
    }
    if (source.kind === "gcal" && !calendarIdOf(source.url)) {
      problems.push(`bmoretgif source "${source.id}" is a gcal source, but its url names no calendar (expected …calendar.google.com/calendar/embed?src=<id>)`);
    }
    if ((source.kind === "ics" || source.kind === "rss" || source.kind === "json") && !/^https:\/\//i.test(source.url)) {
      problems.push(`bmoretgif source "${source.id}" is an ${source.kind} feed; its url must be https`);
    }
    if ((source.kind === "ics" || source.kind === "rss" || source.kind === "json") && source.profile !== "anon") {
      problems.push(`bmoretgif source "${source.id}" is an ${source.kind} feed, read without a browser; its profile must be anon, not "${source.profile}"`);
    }
    if (source.kind === "newsletter" && source.profile !== "anon") {
      problems.push(`bmoretgif source "${source.id}" is a newsletter, read through the Google bridge; its profile must be anon, not "${source.profile}"`);
    }
  }
  return problems;
}
