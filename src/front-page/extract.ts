/**
 * What the front page reads off a landing page, M30: the page's text top to
 * bottom with each story link marked `⟦n⟧`, and the links themselves, numbered
 * in the order a reader meets them on screen.
 *
 * **The links are the daemon's, never the model's.** The model is given the
 * numbers and answers with numbers; every address on the page it produces is
 * looked up here. So the extraction is deterministic, in the page, after the
 * scroll: every visible `a[href]` on the publication's own domains whose path
 * looks like a story, its anchor text, sorted by where it sits on screen (top,
 * then left, in 8 px rows), canonicalised and deduplicated with the first one
 * a reader would meet winning. A story linked twice — a headline and its
 * picture — keeps one number, and the text shows it each time, which is how
 * the model sees prominence.
 *
 * `extractExpression` builds the in-page half; `finishCapture` is the Node
 * half that redacts and caps. They are separate so the second is testable
 * without a browser and the first is tested in one (layout has no jsdom).
 */
import type { FrontLink } from "./files.ts";

export interface ExtractOptions {
  /** The publication's domains: the profile's own. */
  domains: readonly string[];
  /** The landing page, which is never one of its own stories. */
  landing: string;
  /** Anchor text shorter than this is a control, not a story. */
  minText?: number;
  /** At most this many links are numbered. */
  maxLinks?: number;
  /**
   * M32: a page of links elsewhere. Any host's story-like link counts, and its
   * words are its whole item (the paragraph or list item it sits in), since
   * such a page links the last few words of a sentence.
   */
  outbound?: boolean;
}

export interface Extracted {
  title: string;
  finalUrl: string;
  text: string;
  links: FrontLink[];
}

/**
 * Paths that are a publication's furniture rather than its stories, by their
 * first segment.
 */
export const FURNITURE =
  "^/(?:account|accounts|login|log-in|signin|sign-in|signup|sign-up|register|subscribe|subscription|subscriptions|" +
  "newsletter|newsletters|podcast|podcasts|search|games|crosswords|puzzles|help|privacy|terms|about|contact|careers|" +
  "jobs|store|shop|gift|gifts|giftcards|myaccount|my-account|profile|settings|preferences|manage|advertis[a-z-]*|" +
  "sponsor[a-z]*|tag|tags|topic|topics|author|authors|by|people|contributors|video|videos|audio|events|rss|" +
  // Measured on the first live run, 4 October 2026: hyphenated furniture slugs
  // look like stories (terms-and-conditions, sponsored-content), and a help
  // centre's articles sit under /hc/ with numbers in them.
  "hc|terms-[a-z-]+|privacy-[a-z-]+|cookie[a-z-]*|sponsored-[a-z-]+|partner-content|paid-post[a-z-]*|" +
  "(?:[a-z-]+-)?accessibility|site-?map|contact-[a-z-]+|about-[a-z-]+|work-with-us|responsible-disclosure|permissions|" +
  "submissions[a-z-]*|corrections-policy|ethics-policy|editorial-standards|" +
  // M32, Longreads: its consent page is a three-word slug.
  "opt-out[a-z-]*|" +
  // Plan 6ad784c, measured by worker two on the local sites' fifteen captures (541 links, 34 furniture, no story):
  // a category or a company page, a section's or a series' own page (a story under one, /section/<sec>/<slug>,
  // stays a story), an event, giving, promotions, a Spanish site's policies, "advertise-with-us" (which
  // advertis[a-z]* missed) and "digital-accessibility".
  "categor(?:y|ies)|(?:sections?|special-series)/[^/]+$|event|donat[a-z-]*|(?:more-)?ways-to-give|promotions?|" +
  "compan(?:y|ies)|politica-de-[a-z-]+)(?:/|$)";

/**
 * Hosts on a publication's domain that are its machinery, not its journalism:
 * a help centre, an account or subscription site, a shop. Measured on the first
 * live run: help.nytimes.com, support.theatlantic.com and
 * helpcenter.washingtonpost.com articles were numbered as stories.
 */
export const FURNITURE_HOSTS =
  "^(?:help|helpcenter|support|myaccount|account|accounts|subscribe|subscription|login|auth|careers|jobs|shop|store|" +
  "games|ads|advertising|mediakit|press|corporate|investors)\\.";

/** The in-page expression. Pure: it reads the page and returns `Extracted`. */
export function extractExpression(options: ExtractOptions): string {
  const opts = {
    domains: options.domains.map((d) => d.toLowerCase()),
    landing: options.landing,
    minText: options.minText ?? 12,
    maxLinks: options.maxLinks ?? 400,
    outbound: options.outbound ?? false,
    furniture: FURNITURE,
    furnitureHosts: FURNITURE_HOSTS,
  };
  return `(() => {
  const OPTS = ${JSON.stringify(opts)};
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const ownSite = (host) => OPTS.domains.some((d) => host === d || host.endsWith("." + d));
  const onSite = (host) => OPTS.outbound || ownSite(host);
  const furniture = new RegExp(OPTS.furniture, "i");
  const furnitureHost = new RegExp(OPTS.furnitureHosts, "i");
  const landing = new URL(OPTS.landing);
  const landingPath = landing.pathname.replace(/\\/+$/, "") || "/";
  const TRACKING = /^(utm_|fbclid$|gclid$|smid$|smtyp$|ref$|cmpid$|campaign_id$|algo$|block$|position$|pgtype$|module$|itm_|int_|intcmp$)/i;

  const storyLike = (path) => {
    const segments = path.split("/").filter(Boolean);
    if (segments.length === 0) return false;
    const last = segments[segments.length - 1];
    if (/\\d/.test(path) && segments.length >= 2) return true;
    if (/[a-z0-9]+-[a-z0-9]+-[a-z0-9]+/i.test(last)) return true;
    return false;
  };

  const canonical = (href) => {
    let u;
    try { u = new URL(href, location.href); } catch { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!onSite(u.hostname.toLowerCase())) return null;
    if (furnitureHost.test(u.hostname)) return null;
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
    const path = u.pathname.replace(/\\/+$/, "") || "/";
    if (path === "/" || path === landingPath) return null;
    // Furniture paths are a publication's own machinery; another site's /podcasts/ piece is a story.
    if (furniture.test(path) && ownSite(u.hostname.toLowerCase())) return null;
    if (!storyLike(path)) return null;
    return u.origin + path + u.search;
  };

  const visible = (el) => {
    if (typeof el.checkVisibility === "function") {
      return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    return el.getClientRects().length > 0;
  };

  const anchorText = (a) => {
    const own = norm(a.innerText);
    if (own) return own;
    const label = norm(a.getAttribute("aria-label"));
    if (label) return label;
    const img = a.querySelector("img[alt]");
    return img ? norm(img.getAttribute("alt")) : "";
  };

  /**
   * A story's words are its headline (5 October 2026: the Banner's first story
   * was named by the photo caption its picture link wraps, which sat above the
   * headline). So a link inside or around a heading names the story with the
   * heading's words; a link around a picture never names it from its caption
   * or alt — it takes the nearest heading in its own card for this story, or
   * failing that the address's own words; any other link names it with its
   * own words. Rank 0 beats 1 beats 2, whichever a reader meets first.
   */
  const HEADINGS = "h1,h2,h3,h4,h5,h6";
  const pictureLink = (a) => Boolean(a.querySelector("img,picture,video,figure") || a.closest("figure"));
  // Its own card only: climbing stops at the first box that also links another story.
  const cardHeading = (a, url) => {
    let el = a.parentElement;
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const other = [...el.querySelectorAll("a[href]")].some((x) => {
        const to = canonical(x.getAttribute("href"));
        return to !== null && to !== url;
      });
      if (other) return "";
      for (const h of el.querySelectorAll(HEADINGS)) {
        const link = h.querySelector("a[href]") || h.closest("a[href]");
        if (link && canonical(link.getAttribute("href")) !== url) continue;
        const words = norm(h.innerText);
        if (words) return words;
      }
    }
    return "";
  };
  const slugWords = (url) => {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
    const words = last.replace(/\\.html?$/i, "").split("-")
      .filter((w) => !(/\\d/.test(w) && /^[A-Z0-9]{6,}$/i.test(w)) && !/^\\d+$/.test(w));
    const text = words.join(" ");
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
  };
  // The headline among a link's headings: the most prominent (h3 before h4), then the longest, and long
  // enough to be one. New Scientist's card holds its section label ("Life") in an h4 ahead of its headline.
  const headlineIn = (a) => {
    const found = [...a.querySelectorAll(HEADINGS)]
      .map((h) => ({ level: Number(h.tagName.slice(1)), text: norm(h.innerText) }))
      .filter((h) => h.text.length >= OPTS.minText)
      .sort((x, y) => x.level - y.level || y.text.length - x.text.length);
    return found.length ? found[0].text : "";
  };
  const wordsOutsidePictures = (a) => {
    const parts = [];
    const walk = (node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) parts.push(child.nodeValue);
        else if (child.nodeType === 1 && !/^(FIGURE|FIGCAPTION|PICTURE|IMG|SVG|VIDEO|NOSCRIPT|SCRIPT|STYLE)$/i.test(child.tagName)) {
          walk(child);
          parts.push(" ");
        }
      }
    };
    walk(a);
    return norm(parts.join(" "));
  };
  /**
   * An outbound card's title, by its type (the owner, 25 November 2026):
   * Substack's inbox links a whole card — publication, date, title, subtitle,
   * byline, read time and counts — with no heading in it, so its words ran
   * together as one name. The title is the card's largest type: of the
   * elements with words of their own, the largest font, then the heaviest,
   * then the first. Only when it is less than the whole card.
   */
  const titleIn = (a) => {
    const whole = norm(a.innerText);
    let best = null;
    for (const el of a.querySelectorAll("*")) {
      if (!visible(el)) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
      if (!own) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize) || 0;
      const weight = parseFloat(style.fontWeight) || 400;
      if (!best || size > best.size || (size === best.size && weight > best.weight)) best = { el, size, weight };
    }
    if (!best) return "";
    const text = norm(best.el.innerText);
    return text.length >= OPTS.minText && text.length < whole.length ? text : "";
  };
  const naming = (a, url) => {
    const inside = headlineIn(a);
    if (inside) return { text: inside, rank: 0 };
    if (OPTS.outbound) {
      const title = titleIn(a);
      if (title) return { text: title, rank: 0 };
    }
    if (a.closest(HEADINGS)) return { text: anchorText(a), rank: 0 };
    if (pictureLink(a)) {
      // Its own words outside the picture (a writer's headshot card has a byline and a headline beside the
      // image), never the caption or alt; with none, the card's heading or the address.
      const own = wordsOutsidePictures(a);
      if (own.length >= OPTS.minText) return { text: own, rank: 1 };
      return { text: cardHeading(a, url) || slugWords(url), rank: 2 };
    }
    return { text: anchorText(a), rank: 1 };
  };

  // Every candidate, where it sits on screen.
  const candidates = [];
  for (const a of document.querySelectorAll("a[href]")) {
    if (!visible(a)) continue;
    const url = canonical(a.getAttribute("href"));
    if (!url) continue;
    const item = OPTS.outbound ? a.closest("p,li,dd,blockquote,h1,h2,h3,h4,h5,h6,figcaption") : null;
    const named = item ? { text: norm(item.innerText).slice(0, 400), rank: 1 } : naming(a, url);
    if (named.text.length < OPTS.minText) continue;
    const rect = a.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    candidates.push({ a, url, text: named.text, rank: named.rank, row: Math.round((rect.top + window.scrollY) / 8), left: rect.left });
  }
  candidates.sort((x, y) => x.row - y.row || x.left - y.left);

  // Numbered in the order a reader meets them; named by the best of its links, the longest among equals
  // (plan 6ad784c: a kicker, "THINGS TO DO", met first over the headline linked after it).
  const best = new Map();
  for (const c of candidates) {
    const held = best.get(c.url);
    if (!held || c.rank < held.rank || (c.rank === held.rank && c.text.length > held.text.length)) best.set(c.url, c);
  }
  const numberOf = new Map();
  const links = [];
  for (const c of candidates) {
    if (!numberOf.has(c.url)) {
      if (links.length >= OPTS.maxLinks) continue;
      numberOf.set(c.url, links.length + 1);
      links.push({ n: links.length + 1, url: c.url, text: best.get(c.url).text });
    }
  }
  const marked = new Map();
  for (const c of candidates) if (numberOf.has(c.url)) marked.set(c.a, numberOf.get(c.url));

  // The text, in document order, each story link as ⟦n⟧ and its words.
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|SVG|TEMPLATE|IFRAME|CANVAS|VIDEO|AUDIO|PICTURE|IMG|BUTTON|SELECT|OPTION|INPUT|TEXTAREA|FORM|DIALOG)$/;
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|HEADER|FOOTER|ASIDE|NAV|MAIN|LI|UL|OL|H1|H2|H3|H4|H5|H6|FIGURE|FIGCAPTION|BLOCKQUOTE|TABLE|TR|BR|HR|DL|DT|DD)$/;
  const out = [];
  const walk = (node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) { out.push(child.nodeValue); continue; }
      if (child.nodeType !== 1) continue;
      if (SKIP.test(child.tagName)) continue;
      const contents = getComputedStyle(child).display === "contents";
      if (!contents && !visible(child)) continue;
      const n = marked.get(child);
      if (n !== undefined) {
        // A picture link with no words beside the picture says only its caption: marked as one, so the
        // model can tell it from a dek (6 October 2026, the Banner's captions read as deks).
        const caption = pictureLink(child) && wordsOutsidePictures(child).length < OPTS.minText;
        out.push(" ⟦" + n + "⟧ " + (caption ? "Picture: " : "") + anchorText(child) + " ");
        continue;
      }
      const block = BLOCK.test(child.tagName);
      if (block) out.push("\\n");
      walk(child);
      if (block) out.push("\\n");
    }
  };
  if (document.body) walk(document.body);
  const text = out.join("")
    .split("\\n")
    .map((line) => line.replace(/[ \\t\\u00a0]+/g, " ").trim())
    .join("\\n")
    .replace(/\\n{3,}/g, "\\n\\n")
    .trim();

  return { title: document.title, finalUrl: location.href, text, links };
})()`;
}

/**
 * Several landing pages read back to back as one, M32 (Longreads' picks, then
 * its features): each later page's text after a line naming it, its numbers
 * run on from the pages before, and a story already numbered on an earlier
 * page keeps that number. A page that could not be read is a line saying so.
 */
export function mergeExtracted(pages: ({ url: string; extracted: Extracted } | { url: string; failed: string })[]): Extracted {
  const first = pages.find((page): page is { url: string; extracted: Extracted } => "extracted" in page);
  if (!first) throw new Error("no page was read");
  const links: FrontLink[] = [];
  const numberOf = new Map<string, number>();
  const texts: string[] = [];
  pages.forEach((page, index) => {
    const heading = index === 0 ? "" : `— the next page, ${page.url} —\n\n`;
    if ("failed" in page) {
      texts.push(`${heading}[this page could not be read: ${page.failed}]`);
      return;
    }
    const renumber = new Map<number, number>();
    for (const link of page.extracted.links) {
      let n = numberOf.get(link.url);
      if (n === undefined) {
        n = links.length + 1;
        numberOf.set(link.url, n);
        links.push({ ...link, n });
      }
      renumber.set(link.n, n);
    }
    texts.push(heading + page.extracted.text.replace(/⟦(\d+)⟧/g, (whole, n: string) => {
      const to = renumber.get(Number(n));
      return to === undefined ? whole : `⟦${to}⟧`;
    }));
  });
  return { title: first.extracted.title, finalUrl: first.extracted.finalUrl, text: texts.join("\n\n"), links };
}

/** The marker the model sees in place of the rest of a page that was too long. */
export const CUT_MARKER = "[the rest of the page was cut here]";

/** An email address, anyone's: never stored, never sent. */
export const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Every email address in `text` replaced with "[email]". */
export function scrubEmails(text: string): string {
  return text.replace(EMAIL, "[email]");
}

/**
 * Redact, then cap: the Node half.
 *
 * Email addresses first, whoever's they are: the first live run (4 October
 * 2026) found a subscription-sharing banner on one landing page naming the
 * address of the person a gift subscription was sent to — a private person's
 * address the owner's `redact` list could not have known to name. Then the
 * owner's own names. Both before the cap, so nothing that straddles it can
 * survive half of it. Each name is replaced wherever it appears,
 * case-insensitively, in the text and in the links' own text, with "[reader]".
 *
 * The cap cuts before the last ⟦n⟧ that starts inside the limit, so no link
 * is cut through, and the links list keeps only the numbers the kept text
 * still shows: the model is never given a number it cannot see.
 */
export function finishCapture(
  extracted: Extracted,
  redact: readonly string[],
  maxBytes: number,
): { text: string; links: FrontLink[]; bytes: number; truncated: boolean } {
  const scrub = (value: string) =>
    redact.reduce((acc, name) => acc.replace(new RegExp(escapeRegExp(name), "gi"), "[reader]"), scrubEmails(value));
  let text = scrub(extracted.text);
  const links = extracted.links.map((link) => ({ ...link, text: scrub(link.text) }));

  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    truncated = true;
    let cut = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8").replace(/�$/, "");
    const lastMarker = cut.lastIndexOf("⟦");
    if (lastMarker > 0) cut = cut.slice(0, lastMarker);
    text = `${cut.trimEnd()}\n${CUT_MARKER}`;
  }
  const shown = new Set([...text.matchAll(/⟦(\d+)⟧/g)].map((m) => Number(m[1])));
  return {
    text,
    links: links.filter((link) => shown.has(link.n)),
    bytes: Buffer.byteLength(text, "utf8"),
    truncated,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
