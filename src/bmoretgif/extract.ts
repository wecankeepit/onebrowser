/**
 * What bmoreTGIF reads off a page, M40: the page's text top to bottom with
 * each link marked `⟦n⟧` and each picture `⟦img n⟧`, and the links and
 * pictures themselves, numbered in reading order.
 *
 * **Numbers are the daemon's, never the model's** (M30's rule): the model is
 * shown the numbers and answers with them; every address is looked up here.
 *
 * Not the front page's extraction: that one keeps a publication's own stories
 * and treats `/events` as furniture, and numbers no pictures. An events page's
 * listings live exactly under `/events/…`, and a happening needs its picture,
 * so every visible http(s) link counts here, on any host, and every picture
 * large enough to be one (not an icon). The in-page half is a plain function
 * sent to the page as source; the Node half redacts and caps as the front
 * page's `finishCapture` does, keeping only the numbers the kept text shows.
 */
import { finishCapture } from "../front-page/extract.ts";
import type { FrontLink } from "../front-page/files.ts";

export interface TgifImage {
  n: number;
  /** Absolute: currentSrc, else src. */
  src: string;
  alt: string;
  /** As drawn on the page, CSS pixels. */
  width: number;
  height: number;
}

/**
 * A schema.org Event the page declares for itself (its JSON-LD), M40 v2
 * (plan b3f2695): its own dates, place and ticket offers, when it says them.
 */
export interface TgifEvent {
  name: string | null;
  /** As the page writes it: "2026-10-23T19:00:00-04:00", "2026-10-23T19:00", "2026-10-23". */
  startDate: string;
  endDate: string | null;
  venue: string | null;
  address: string | null;
  /** Its offers' addresses, absolute: where its tickets are sold. */
  offers: string[];
  url: string | null;
  /** Its picture, absolute (a calendar's list gives each event's); absent from pages read before it. */
  image?: string | null;
}

export interface TgifExtracted {
  title: string;
  finalUrl: string;
  text: string;
  links: FrontLink[];
  images: TgifImage[];
  /** The page's own schema.org Events; absent from captures read before them. */
  events?: TgifEvent[];
  /** Its picture for sharing, og:image else twitter:image, absolute (fba954c); absent from pages read before it. */
  ogImage?: string | null;
  /**
   * Plan d14be3c: the YouTube videos it plays in its own frames (youtube.com/embed, youtube-nocookie.com, youtu.be),
   * absolute, as their frames give them; never in its text or links. Absent from pages read before it.
   */
  videos?: string[];
  /**
   * Plan 80b1c83: the links any of whose words, wherever the page shows them, are a tickets call to action ("Tickets",
   * "Buy tickets", "Get tickets", "Reserve", "RSVP"), by number; a link keeps only its first words. Absent from pages
   * read before it.
   */
  ticketCalls?: number[];
  /**
   * Its icon as the page declares it, absolute (the manager's ruling, 30 October 2026, on run 43's seven curators
   * without one): the first http(s) link of rel icon or "shortcut icon", else of rel apple-touch-icon; null when it
   * declares none. Absent from pages read before it.
   */
  icon?: string | null;
}

/** A tickets call to action, as a link's whole words say it, arrows and the like aside (plan 80b1c83). */
export const TICKET_CALL = /^(?:(?:buy|get|purchase|book)\s+)?tickets?(?:\s+(?:now|here|online))?$|^reserve(?:\s+(?:now|tickets?|seats?|a\s+seat|your\s+seat))?$|^rsvp(?:\s+(?:now|here))?$/i;

/** Are these a link's words a tickets call to action? */
export function ticketCall(words: string): boolean {
  return TICKET_CALL.test(words.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").replace(/\s+/g, " "));
}

export interface TgifExtractOptions {
  maxLinks?: number;
  maxImages?: number;
  /** A picture smaller than this on both sides is an icon. */
  minImageSide?: number;
  /**
   * The source's capture: its declared icon loaded by the page itself, at most ICON_LOAD_MS, so the tab's own network
   * holds its bytes (the manager's ruling on run 45: bmoreart's Cloudflare answers the asset route's fetch 403).
   */
  loadIcon?: boolean;
}

/** The most the page waits for its declared icon to load (`loadIcon`), inside the read's budget. */
export const ICON_LOAD_MS = 2_000;

/** The in-page half. Self-contained: it is sent to the page as source. */
function inPage(opts: { maxLinks: number; maxImages: number; minImageSide: number; ticketCall: string; loadIcon: boolean; iconLoadMs: number }): TgifExtracted | Promise<TgifExtracted> {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "IFRAME", "OBJECT", "HEAD"]);
  const BLOCK = /^(P|DIV|LI|UL|OL|H[1-6]|SECTION|ARTICLE|HEADER|FOOTER|TR|TABLE|BR|DT|DD|FIGURE|FIGCAPTION|BLOCKQUOTE|MAIN|ASIDE|NAV|TIME)$/;
  const shown = new Map<Element, boolean>();
  const visible = (el: Element): boolean => {
    let known = shown.get(el);
    if (known === undefined) {
      const check = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
      known = check ? check.call(el, { checkOpacity: true, checkVisibilityCSS: true }) : (el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === "fixed";
      shown.set(el, known);
    }
    return known;
  };
  const norm = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const canonical = (href: string): string | null => {
    try {
      const url = new URL(href, location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      url.hash = "";
      return url.toString();
    } catch {
      return null;
    }
  };

  const links: FrontLink[] = [];
  const linkNumber = new Map<string, number>();
  const ticketCall = new RegExp(opts.ticketCall, "i");
  const calls = new Set<number>();
  const images: TgifImage[] = [];
  const imageNumber = new Map<string, number>();
  const out: string[] = [];

  const numberLink = (a: HTMLAnchorElement): number | null => {
    const url = canonical(a.getAttribute("href") || "");
    if (!url) return null;
    const words = norm(a.innerText) || norm(a.getAttribute("title")) || norm(a.getAttribute("aria-label")) || norm(a.querySelector("img")?.getAttribute("alt"));
    let n = linkNumber.get(url);
    if (n === undefined) {
      if (links.length >= opts.maxLinks) return null;
      n = links.length + 1;
      linkNumber.set(url, n);
      links.push({ n, url, text: words.slice(0, 200) });
    } else if (words && !/^\d{1,2}(:\d{2}){1,2}$/.test(words) && /^(\d{1,2}(:\d{2}){1,2})?$/.test(links[n - 1]!.text)) {
      // The same address linked again with words, where the first link had none but a length: a video's title after its thumbnail's "3:45".
      links[n - 1]!.text = words.slice(0, 200);
    }
    if (ticketCall.test(words.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ""))) calls.add(n);
    return n;
  };
  const numberImage = (img: HTMLImageElement): number | null => {
    const src = img.currentSrc || img.src || "";
    if (!/^(https?:|data:image\/)/i.test(src)) return null;
    const box = img.getBoundingClientRect();
    if (Math.max(box.width, box.height) < opts.minImageSide && Math.max(img.naturalWidth, img.naturalHeight) < opts.minImageSide) return null;
    let n = imageNumber.get(src);
    if (n === undefined) {
      if (images.length >= opts.maxImages) return null;
      n = images.length + 1;
      imageNumber.set(src, n);
      images.push({ n, src, alt: norm(img.getAttribute("alt")).slice(0, 200), width: Math.round(box.width), height: Math.round(box.height) });
    }
    return n;
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (parent && visible(parent)) out.push((node.textContent || "").replace(/\s+/g, " "));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (SKIP.has(el.tagName.toUpperCase())) return;
    if (!visible(el)) return;
    const block = BLOCK.test(el.tagName.toUpperCase());
    if (block) out.push("\n");
    if (el.tagName === "IMG") {
      const n = numberImage(el as HTMLImageElement);
      if (n !== null) out.push(` ⟦img ${n}⟧ `);
      return;
    }
    if (el.tagName === "A") {
      const n = numberLink(el as HTMLAnchorElement);
      if (n !== null) out.push(` ⟦${n}⟧ `);
    }
    for (const child of Array.from(el.childNodes)) walk(child);
    if (block) out.push("\n");
  };
  if (document.body) walk(document.body);

  const text = out
    .join("")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // The page's own schema.org Events, from its JSON-LD: an event page often says its dates, place and offers there.
  const events: TgifEvent[] = [];
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? norm(v).slice(0, 300) : null);
  const isEvent = (t: unknown) => (Array.isArray(t) ? t : [t]).some((x) => typeof x === "string" && /Event$/.test(x));
  const placeOf = (loc: unknown): { venue: string | null; address: string | null } => {
    const l = (Array.isArray(loc) ? loc[0] : loc) as Record<string, unknown> | string | null | undefined;
    if (typeof l === "string") return { venue: str(l), address: null };
    if (!l || typeof l !== "object") return { venue: null, address: null };
    const a = l["address"] as Record<string, unknown> | string | null | undefined;
    const address = typeof a === "string" ? str(a) : a && typeof a === "object" ? str([a["streetAddress"], a["addressLocality"], a["addressRegion"], a["postalCode"]].filter((x) => typeof x === "string" && x).join(", ")) : null;
    return { venue: str(l["name"]), address };
  };
  const offersOf = (o: unknown): string[] =>
    (Array.isArray(o) ? o : o ? [o] : [])
      .map((x) => (x && typeof x === "object" && typeof (x as Record<string, unknown>)["url"] === "string" ? canonical((x as Record<string, string>)["url"]!) : null))
      .filter((x): x is string => x !== null);
  const imageOf = (v: unknown): string | null => {
    const first = Array.isArray(v) ? v[0] : v;
    const src = typeof first === "string" ? first : first && typeof first === "object" ? ((first as Record<string, unknown>)["url"] ?? (first as Record<string, unknown>)["contentUrl"]) : null;
    return typeof src === "string" && src.trim() ? canonical(src) : null;
  };
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object" || depth > 6 || events.length >= 40) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    if (isEvent(o["@type"]) && typeof o["startDate"] === "string") {
      const place = placeOf(o["location"]);
      events.push({ name: str(o["name"]), startDate: o["startDate"].slice(0, 40), endDate: str(o["endDate"]), venue: place.venue, address: place.address, offers: offersOf(o["offers"]), url: typeof o["url"] === "string" ? canonical(o["url"]) : null, image: imageOf(o["image"]) });
    }
    for (const key of ["@graph", "subEvent", "subEvents", "event", "events", "itemListElement", "item", "mainEntity"]) if (o[key]) visit(o[key], depth + 1);
  };
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      visit(JSON.parse(script.textContent || ""), 0);
    } catch {
      // A page's broken JSON-LD is no event.
    }
  }
  // The page's own picture for sharing: the one its owner chose for it (fba954c).
  const shared = document.querySelector('meta[property="og:image"], meta[name="og:image"], meta[property="og:image:url"], meta[name="twitter:image"], meta[property="twitter:image"]');
  let ogImage: string | null = null;
  try {
    const url = new URL(shared?.getAttribute("content") || "", location.href);
    if (/^https?:$/.test(url.protocol) && (shared?.getAttribute("content") || "").trim()) ogImage = url.toString();
  } catch {
    ogImage = null;
  }
  // Its icon as it declares it: a site's /favicon.ico is often empty, missing or refused (run 43's seven).
  let icon: string | null = null;
  for (const rel of ["icon", "apple-touch-icon"]) {
    for (const link of Array.from(document.querySelectorAll(`link[rel~="${rel}" i]`))) {
      try {
        const url = new URL(link.getAttribute("href") || "", location.href);
        if (/^https?:$/.test(url.protocol) && (link.getAttribute("href") || "").trim()) icon = url.toString();
      } catch {
        // An icon with no address is none.
      }
      if (icon) break;
    }
    if (icon) break;
  }
  // The videos it plays in its own frames (plan d14be3c): a frame is never text, so they are kept apart.
  const videos: string[] = [];
  for (const frame of Array.from(document.querySelectorAll("iframe"))) {
    const src = frame.getAttribute("src") || frame.getAttribute("data-src") || frame.getAttribute("data-lazy-src") || "";
    try {
      const url = new URL(src, location.href);
      if (/^https?:$/.test(url.protocol) && /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i.test(url.hostname) && !videos.includes(url.toString())) videos.push(url.toString());
    } catch {
      // A frame with no address plays nothing.
    }
    if (videos.length >= 10) break;
  }
  const extracted = { title: document.title || "", finalUrl: location.href, text, links, images, events, ogImage, videos, ticketCalls: [...calls], icon };
  if (!opts.loadIcon || !icon) return extracted;
  // Its icon requested as the page's own picture, through the page's own network; answered when it loads, fails or waits too long.
  const declared = icon;
  return new Promise<TgifExtracted>((resolve) => {
    const done = () => resolve(extracted);
    const image = new Image();
    image.onload = done;
    image.onerror = done;
    setTimeout(done, opts.iconLoadMs);
    image.src = declared;
  });
}

/** The expression readAsOperator evaluates after the scroll. */
export function tgifExtractExpression(options: TgifExtractOptions = {}): string {
  const opts = { maxLinks: options.maxLinks ?? 400, maxImages: options.maxImages ?? 160, minImageSide: options.minImageSide ?? 120, ticketCall: TICKET_CALL.source, loadIcon: options.loadIcon === true, iconLoadMs: ICON_LOAD_MS };
  return `(${inPage.toString()})(${JSON.stringify(opts)})`;
}

export function isTgifExtracted(value: unknown): value is TgifExtracted {
  const v = value as TgifExtracted | null;
  return Boolean(v && typeof v.text === "string" && Array.isArray(v.links) && Array.isArray(v.images) && typeof v.finalUrl === "string");
}

/** Redact emails, cap, and keep only the links and pictures the kept text still shows. */
export function finishTgif(extracted: TgifExtracted, maxBytes: number): TgifExtracted & { bytes: number; truncated: boolean } {
  const finished = finishCapture({ title: extracted.title, finalUrl: extracted.finalUrl, text: extracted.text, links: extracted.links }, [], maxBytes);
  const shownImages = new Set([...finished.text.matchAll(/⟦img (\d+)⟧/g)].map((m) => Number(m[1])));
  return {
    title: extracted.title,
    finalUrl: extracted.finalUrl,
    text: finished.text,
    links: finished.links,
    images: extracted.images.filter((image) => shownImages.has(image.n)),
    ...(Array.isArray(extracted.events) ? { events: extracted.events.slice(0, 40) } : {}),
    ...(typeof extracted.ogImage === "string" && /^https?:\/\//i.test(extracted.ogImage) ? { ogImage: extracted.ogImage } : {}),
    ...(Array.isArray(extracted.ticketCalls) ? { ticketCalls: extracted.ticketCalls.filter((n) => Number.isInteger(n)) } : {}),
    ...(typeof extracted.icon === "string" && /^https?:\/\//i.test(extracted.icon) ? { icon: extracted.icon } : extracted.icon === null ? { icon: null } : {}),
    ...(Array.isArray(extracted.videos) ? { videos: extracted.videos.filter((v) => typeof v === "string" && /^https?:\/\//i.test(v)).slice(0, 10) } : {}),
    bytes: finished.bytes,
    truncated: finished.truncated,
  };
}

/* ---------- does this page hold dated listings? ---------- */

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYS = "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
/** "Oct 24", "October 24th", "24 Oct", "10/24", "Friday", "Sat.", "7:30 pm", "7pm". */
const DATE_WORD = new RegExp(
  `\\b(?:(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}\\s+(?:${MONTHS})\\b|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?|(?:${DAYS})\\b\\.?|\\d{1,2}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)(?![a-z]))`,
  "gi",
);

export interface Signature {
  links: number;
  images: number;
  /** Date and time words in the text: what a page of listings is full of. */
  dated: number;
}

export function signatureOf(extracted: Pick<TgifExtracted, "text" | "links" | "images">): Signature {
  return { links: extracted.links.length, images: extracted.images.length, dated: (extracted.text.match(DATE_WORD) ?? []).length };
}

/**
 * The page as it stands shows dated listings (`hasDatedListings` of the extraction's own signature), evaluated in the
 * page: the scroll's stop for a source whose listings render late (`render: late`; the manager's ruling on run 46,
 * Code Collective's calendar cards drawn by script after the read's network wait).
 */
export function datedListingsShownExpression(): string {
  return `(() => { const page = ${tgifExtractExpression()}; return page.links.length >= 3 && (page.text.match(new RegExp(${JSON.stringify(DATE_WORD.source)}, "gi")) || []).length >= 4; })()`;
}

/** Enough to be a page of happenings: a few links, and dates among them. */
export function hasDatedListings(signature: Signature): boolean {
  return signature.links >= 3 && signature.dated >= 4;
}
