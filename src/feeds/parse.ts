/**
 * M23: a feed item is a headline, a summary, a link and maybe a picture.
 *
 * Measured against the owner's seven feeds on 16 September 2026; every
 * shape handled here is one a real feed produced, and the evidence is in
 * `docs/feeds/findings.md`. The rules this file implements are in
 * `docs/feeds/parser-contract.md`.
 *
 * **There is no body field on `FeedItem`, and that is the point.** The store
 * never holds the body of a paid article — the Atlantic's public feed carries
 * complete text, median 7,857 characters, `/magazine/` pieces included. Stated
 * as "the parser drops the body" that would be a discipline; stated as a type
 * with nowhere to put one it is a guarantee, and nothing downstream can store
 * what it was never handed.
 */

import {
  childrenNamed,
  decodeEntities,
  firstNamed,
  parseXml,
  textOf,
  type XmlNode,
} from "./xml.ts";

export interface FeedItem {
  /** The publisher's own identifier, falling back to the link. */
  readonly id: string;
  readonly title: string;
  readonly link: string;
  /** Plain text. A standfirst on five of the seven, a truncation on two. */
  readonly summary: string;
  /** ISO 8601, or null when the feed gave no date this parser could read. */
  readonly published: string | null;
  /** Absolute https, or null. Null is a value and not a failure. */
  readonly imageUrl: string | null;
}

export interface ParsedFeed {
  readonly title: string;
  /**
   * The feed's own `lastBuildDate` or Atom `updated`, ISO, or null.
   *
   * This is what the poller sends as `If-Modified-Since` to the two feeds that
   * answer 304 while advertising no validator at all. See the contract: a
   * conditional request is something the daemon tries, never something the
   * config asserts.
   */
  readonly lastBuilt: string | null;
  readonly items: readonly FeedItem[];
}

const ATOM_ENTRY = "entry";

/**
 * HTML to plain text, in an order that matters.
 *
 * A description is **HTML inside XML**, so it carries two layers of encoding
 * and the reader has only undone one. The Verge wraps its summaries in CDATA —
 * literal by definition — so `&#8230;` arrives here as six characters and not
 * as an ellipsis. Hence the second decode.
 *
 * **Decode before stripping, never after.** Decoding last would turn
 * `&lt;script&gt;` into `<script>` *after* the tag stripper had run, leaving
 * markup in a string the rest of the daemon believes is plain text. Decoding
 * first turns it into a tag, and the stripper removes it.
 */
function plain(html: string): string {
  return decodeEntities(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * RFC 822 as RSS writes it, ISO 8601 as Atom does, and nothing invented.
 *
 * A date this cannot read yields null rather than `now`. A made-up timestamp
 * would sort an item into a position it did not earn, and the front page is
 * ordered by this.
 */
function toIso(raw: string): string | null {
  const s = raw.trim();
  if (s === "") return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

/**
 * Extensions that say "this is not a picture" loudly enough to skip.
 *
 * The New Yorker's feed carries one item whose `media:thumbnail` is an `.mp4`,
 * 1080×1080, **with no `type` attribute declaring it**. Nothing but the URL
 * says so, and nothing further on that item offers a picture — so the cost of
 * believing it is a fetch of up to 2 MB of video, refused on content type at
 * the far end, for a card that ends up with no picture either way.
 */
const NOT_A_PICTURE = /\.(mp4|m4v|mov|webm|mp3|m4a|wav|pdf|zip)$/i;

/**
 * Absolute https only, and not an obvious video.
 *
 * **This is not the daemon deciding type from a URL** — the content type comes
 * from the response and only from the response, because 158 of the 159 image
 * addresses measured across the seven feeds carry an extension and one of them
 * lies. It is a negative filter: skipping an obvious non-image lets the next
 * candidate be tried and saves a pointless fetch, while the positive question
 * stays where it belongs.
 */
function usableImage(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  return NOT_A_PICTURE.test(parsed.pathname) ? null : parsed.toString();
}

/**
 * **Every carrier is a source of candidates, never an answer.**
 *
 * The bug this shape exists to prevent is not a wrong precedence order. Wired
 * and The New Yorker emit a completely empty `<media:content/>` — no `url`, no
 * attributes at all — and put the real picture on `media:thumbnail`. A parser
 * that reads the first mechanism and takes its `url` answers "no image" for
 * two of seven publishers while looking straight at one. **Presence is not an
 * answer**, so no carrier may end the search by existing, and a carrier nobody
 * has met yet is covered by the same rule.
 */
function imageFrom(item: XmlNode): string | null {
  const candidates: (string | undefined)[] = [];

  for (const el of childrenNamed(item, "media:content")) candidates.push(el.attrs.url);
  for (const el of childrenNamed(item, "media:thumbnail")) candidates.push(el.attrs.url);
  for (const el of childrenNamed(item, "media:group")) {
    for (const inner of el.children) candidates.push(inner.attrs.url);
  }
  for (const el of childrenNamed(item, "enclosure")) {
    // An enclosure may be audio: a podcast feed's attachment is not a picture.
    const type = el.attrs.type ?? "";
    if (type === "" || type.startsWith("image/")) candidates.push(el.attrs.url);
  }
  // The Verge carries no media:* and no enclosure at all; its only picture is
  // an <img> inside the entry body.
  for (const el of item.children) {
    const match = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(el.text);
    if (match) candidates.push(match[1]);
  }

  for (const candidate of candidates) {
    const usable = usableImage(candidate);
    if (usable !== null) return usable;
  }
  return null;
}

/** Atom's link is an attribute; `rel="alternate"` or no rel is the article. */
function atomLink(entry: XmlNode): string {
  const links = childrenNamed(entry, "link");
  const alternate = links.find((l) => (l.attrs.rel ?? "alternate") === "alternate");
  return (alternate ?? links[0])?.attrs.href?.trim() ?? "";
}

function rssItem(item: XmlNode): FeedItem {
  // The Banner's titles arrive with leading whitespace, so this trim is load
  // bearing rather than tidiness.
  const title = textOf(item, "title");
  const link = textOf(item, "link");
  const summary = plain(textOf(item, "description"));
  return {
    id: textOf(item, "guid") || link || title,
    title,
    link,
    summary,
    published: toIso(textOf(item, "pubDate", "dc:date")),
    imageUrl: imageFrom(item),
  };
}

function atomEntry(entry: XmlNode): FeedItem {
  const title = textOf(entry, "title");
  const link = atomLink(entry);
  const summary = plain(textOf(entry, "summary") || "");
  return {
    id: textOf(entry, "id") || link || title,
    title,
    link,
    summary,
    published: toIso(textOf(entry, "published", "updated")),
    imageUrl: imageFrom(entry),
  };
}

/**
 * An item that could not be a card is not one.
 *
 * **Found by truncating a real feed at every boundary**, which is the realistic
 * hostile input: a connection drops, a CDN returns a partial body, a proxy
 * closes early. Cut inside the first `<item>`, the Wired capture yielded an
 * entry with a title and **no link** — a card on the front page that goes
 * nowhere when the owner taps it, which is worse than a card that is absent.
 *
 * Dropped here rather than filtered later for the reason the body rule is a
 * type: what leaves the parser should be a thing a card can be made of.
 * `id` also falls back to the link, so two linkless items would share an empty
 * id and the store would treat them as the same row.
 */
function isCard(item: FeedItem): boolean {
  return item.title !== "" && item.link !== "" && item.id !== "";
}

/**
 * Parse RSS 2.0 or Atom. Anything else yields an empty feed rather than an
 * exception: a publisher serving an error page with an XML content type should
 * cost one quiet row, not the poll.
 */
export function parseFeed(source: string): ParsedFeed {
  const root = parseXml(source);
  if (root === null) return { title: "", lastBuilt: null, items: [] };

  if (root.name === "rss" || root.name === "rdf:RDF") {
    const channel = firstNamed(root, "channel");
    if (channel === null) return { title: "", lastBuilt: null, items: [] };
    // RSS 1.0 puts items beside the channel rather than inside it.
    const items = [...childrenNamed(channel, "item"), ...childrenNamed(root, "item")];
    return {
      title: textOf(channel, "title"),
      lastBuilt: toIso(textOf(channel, "lastBuildDate", "pubDate")),
      items: items.map(rssItem).filter(isCard),
    };
  }

  if (root.name === "feed") {
    return {
      title: textOf(root, "title"),
      lastBuilt: toIso(textOf(root, "updated")),
      items: childrenNamed(root, ATOM_ENTRY).map(atomEntry).filter(isCard),
    };
  }

  return { title: "", lastBuilt: null, items: [] };
}

/**
 * The Verge's oversized images, resized by a parameter the feed's own URL
 * already carries a query string for.
 *
 * **This is a transformation we perform, not something the feed said** — the
 * distinction the manager attached to approving it on 16 September, alongside:
 * only ever a parameter on a URL the feed gave us, never a host, never a path,
 * never a URL assembled from parts. The third condition — fall back to the
 * original before falling back to no image — belongs to whoever fetches, since
 * only the fetch can see the failure. This function therefore returns a
 * candidate, and the caller keeps the original to fall back to.
 *
 * Two of ten Verge images exceeded the 2 MB proxy cap when measured, the
 * largest at 5.59 MB; `w=800` returned 93 KB for that one.
 */
export function resizedCandidate(url: string, params: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  for (const pair of params.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    parsed.searchParams.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return parsed.toString();
}
