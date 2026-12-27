/**
 * The reader view on /via, M36 (9 October 2026): what Chrome's reader mode
 * shows, served by the daemon. `view=reader` on `/via?url=…` asks for it.
 *
 * The extraction is Mozilla's Readability, the library behind Firefox's
 * reader view (Apache-2.0), evaluated inside the profile's page over CDP the
 * way rewriteDocument is, after the page has settled, on a clone so the live
 * DOM is not touched. Its result is put into this module's own template, one
 * readable column, and that document goes through the same rewriter as a
 * mirror: every asset through the asset route, every link back through via in
 * reader view, scripts and handlers stripped.
 *
 * A reader page that came out thin is worse than none, so a thin extraction
 * serves the mirror instead, with a line saying why (`readerVerdict`).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/** Below this many characters of article text, the reader view is not worth showing. */
export const READER_MIN_CHARS = 500;
/** Nor below this share of the page's own visible text. */
export const READER_MIN_SHARE = 0.3;

export interface ReaderArticle {
  title: string | null;
  byline: string | null;
  siteName: string | null;
  publishedTime: string | null;
  excerpt: string | null;
  content: string;
  /** The article's text, whitespace folded, in characters. */
  textLength: number;
}

export interface ReaderExtraction {
  /** Readability's own quick check. */
  readerable: boolean;
  /** The page's visible text, in characters, for the share test. */
  pageTextLength: number;
  article: ReaderArticle | null;
  /** What the promo prune did to the copy Readability read, M39; absent from an older page. */
  prune?: PruneResult;
}

/**
 * Promo blocks, pruned before Readability reads the page, 16 October 2026.
 *
 * bitsin's first article on the HTML path (a Banner brief) carried one image,
 * and it was not the story's: it was an inline related-story promo whose alt
 * was another Banner headline, which Readability kept mid-body, and two empty
 * trailing section headings ("RECOMMENDED FOR YOU", "MORE FROM THE BANNER").
 * Pruned here, the reader view, the PDF, the archive and bitsin all lose them.
 *
 * Conservative, three rules, on the copy Readability is given:
 *
 *   (a) an element marked as a promo by its class, id, data-testid or
 *       aria-label (PROMO_MARKS), never a figure with a figcaption, the body,
 *       an article or main, something holding the h1, or half the page's words;
 *   (b) an image whose alt is the text of a link to another article on the
 *       same site, with the link or picture around it;
 *   (c) a heading (not the h1) with no text or image after it before the
 *       next heading of the same or a higher level, or the end.
 *
 * If the three together would remove more than PRUNE_MAX_SHARE of the page's
 * words, nothing is removed and the result says so.
 */
export const PROMO_MARKS: readonly string[] = [
  "related",
  "recommend",
  "promo",
  "teaser",
  "more-from",
  "morefrom",
  "newsletter",
  "trending",
  "most-read",
  "mostread",
  "outbrain",
  "taboola",
];
/** The most of a page's words the prune may take; above it, nothing is pruned. */
export const PRUNE_MAX_SHARE = 0.1;

export interface PruneResult {
  /** Elements removed by each rule. */
  marked: number;
  images: number;
  headings: number;
  wordsBefore: number;
  wordsAfter: number;
  imagesBefore: number;
  imagesAfter: number;
  /** Set when the prune would have taken more than its share: the share it would have taken. */
  skipped: number | null;
  /**
   * Headings left empty in Readability's own output, removed from it. On the
   * page they are followed by promo cards' text, which Readability then drops
   * (the Banner's "RECOMMENDED FOR YOU", measured 16 October 2026).
   */
  emptyAfter?: number;
}

/**
 * Rule (c): the headings under `root`, not the h1, with no text or image after
 * them before the next heading of the same or a higher level, or the end.
 * Nodes inside `gone` do not count as content. Self-contained, for the page.
 */
export function findEmptyHeadings(doc: Document, root: Element, gone: readonly Element[]): Element[] {
  const empty: Element[] = [];
  const isGone = (node: Node) => gone.some((el) => el.contains(node)) || empty.some((el) => el.contains(node));
  const headings = [...root.querySelectorAll("h2, h3, h4, h5, h6")];
  for (let i = headings.length - 1; i >= 0; i--) {
    const heading = headings[i]!;
    if (isGone(heading)) continue;
    const level = Number(heading.tagName[1]);
    const walker = doc.createTreeWalker(root, 0x1 | 0x4);
    walker.currentNode = heading;
    let content = false;
    let node: Node | null = walker.nextNode();
    while (node) {
      if (!heading.contains(node) && !isGone(node)) {
        if (node.nodeType === 1) {
          const el = node as Element;
          const match = /^H([1-6])$/.exec(el.tagName);
          if (match && Number(match[1]) <= level) break;
          if (el.matches("img, picture, video, svg, table, iframe")) {
            content = true;
            break;
          }
        } else if ((node.textContent ?? "").trim() !== "") {
          content = true;
          break;
        }
      }
      node = walker.nextNode();
    }
    if (!content) empty.push(heading);
  }
  return empty;
}

/**
 * Prune promo blocks from `doc`, a copy, in place. Self-contained, because it
 * is serialised into the page as `rewriteDocument` is: nothing from module
 * scope, DOM only.
 */
export function prunePromos(
  doc: Document,
  pageUrl: string,
  marks: readonly string[],
  maxShare: number,
  findEmptyHeadings: (doc: Document, root: Element, gone: readonly Element[]) => Element[],
): PruneResult {
  const body = doc.body;
  const wordsOf = (node: Node | null) => ((node?.textContent ?? "").match(/\S+/g) ?? []).length;
  const norm = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const wordsBefore = wordsOf(body);
  const imagesBefore = body ? body.querySelectorAll("img").length : 0;
  const none: PruneResult = { marked: 0, images: 0, headings: 0, wordsBefore, wordsAfter: wordsBefore, imagesBefore, imagesAfter: imagesBefore, skipped: null };
  if (!body) return none;

  // (a) marked as a promo.
  // Spaces and underscores read as hyphens within a value ("Most Read", most_read), and values are kept apart.
  const markOf = (el: Element) =>
    [el.getAttribute("class"), el.getAttribute("id"), el.getAttribute("data-testid"), el.getAttribute("aria-label")]
      .filter((value): value is string => !!value)
      .map((value) => value.toLowerCase().replace(/[\s_]+/g, "-"))
      .join("|");
  const marked: Element[] = [];
  for (const el of body.querySelectorAll("*")) {
    if (marked.some((outer) => outer.contains(el))) continue;
    const mark = markOf(el);
    if (!mark || !marks.some((word) => mark.includes(word))) continue;
    if (el.matches("article, main") || (el.matches("figure") && el.querySelector("figcaption"))) continue;
    if (el.querySelector("h1") || wordsOf(el) > wordsBefore / 2) continue;
    marked.push(el);
  }

  // (b) an image named after another article on this site.
  let here: URL | null = null;
  try {
    here = new URL(pageUrl);
  } catch {
    here = null;
  }
  const otherArticles = new Set<string>();
  if (here) {
    for (const link of body.querySelectorAll("a[href]")) {
      let target: URL;
      try {
        target = new URL(link.getAttribute("href") ?? "", pageUrl);
      } catch {
        continue;
      }
      if (target.hostname !== here.hostname || target.pathname === here.pathname || target.pathname.length < 2) continue;
      const text = norm(link.textContent);
      if (text.split(" ").length >= 3) otherArticles.add(text);
    }
  }
  const promoImages: Element[] = [];
  for (const img of body.querySelectorAll("img")) {
    const alt = norm(img.getAttribute("alt"));
    if (!alt || !otherArticles.has(alt) || marked.some((outer) => outer.contains(img))) continue;
    const wrapper = img.closest("a, picture") ?? img;
    const figure = wrapper.closest("figure");
    promoImages.push(figure && !figure.querySelector("figcaption") ? figure : wrapper);
  }

  // (c) a heading with nothing after it before the next heading of its level or higher.
  const emptyHeadings = findEmptyHeadings(doc, body, [...marked, ...promoImages]);

  const removing = [...marked, ...promoImages, ...emptyHeadings];
  const words = removing.reduce((sum, el) => sum + wordsOf(el), 0);
  if (wordsBefore > 0 && words / wordsBefore > maxShare) return { ...none, skipped: words / wordsBefore };
  for (const el of removing) el.remove();
  return {
    marked: marked.length,
    images: promoImages.length,
    headings: emptyHeadings.length,
    wordsBefore,
    wordsAfter: wordsOf(body),
    imagesBefore,
    imagesAfter: body.querySelectorAll("img").length,
    skipped: null,
  };
}

/** The `via.reader` detail for a prune: "N promo block(s) pruned", or why nothing was. */
export function describePrune(prune: PruneResult | undefined): string {
  if (!prune) return "";
  if (prune.skipped !== null) return `; promo prune skipped: it would have removed ${Math.round(prune.skipped * 100)}% of the words`;
  const blocks = prune.marked + prune.images + prune.headings + (prune.emptyAfter ?? 0);
  return `; ${blocks} promo block(s) pruned`;
}

let librarySource: string | null = null;

/** Readability's two files, read once from the installed package. */
function library(): string {
  if (librarySource === null) {
    const require = createRequire(import.meta.url);
    const readerable = readFileSync(require.resolve("@mozilla/readability/Readability-readerable.js"), "utf8");
    const readability = readFileSync(require.resolve("@mozilla/readability/Readability.js"), "utf8");
    librarySource = `${readerable}\n${readability}`;
  }
  return librarySource;
}

/**
 * The expression a page evaluates to extract its article. The library is
 * declared inside the function, so nothing reaches the page's own globals, and
 * Readability parses a clone, because it rewrites the document it is given.
 */
export function readerExpression(): string {
  return `(() => {
${library()}
  const readerable = isProbablyReaderable(document);
  const pageTextLength = document.body ? document.body.innerText.replace(/\\s+/g, " ").trim().length : 0;
  // M39: promo blocks pruned from the copy Readability reads; see prunePromos.
  const findEmptyHeadings = ${findEmptyHeadings.toString()};
  const copy = document.cloneNode(true);
  const prune = (${prunePromos.toString()})(copy, location.href, ${JSON.stringify(PROMO_MARKS)}, ${PRUNE_MAX_SHARE}, findEmptyHeadings);
  const parsed = new Readability(copy).parse();
  // And rule (c) once more on Readability's output, where a heading's promo cards are gone.
  if (parsed && parsed.content && prune.skipped === null) {
    const out = new DOMParser().parseFromString(parsed.content, "text/html");
    const empty = findEmptyHeadings(out, out.body, []);
    for (const heading of empty) heading.remove();
    prune.emptyAfter = empty.length;
    if (empty.length > 0) parsed.content = out.body.innerHTML;
  }
  const article = parsed
    ? {
        title: parsed.title || null,
        byline: parsed.byline || null,
        siteName: parsed.siteName || null,
        publishedTime: parsed.publishedTime || null,
        excerpt: parsed.excerpt || null,
        content: parsed.content || "",
        textLength: (parsed.textContent || "").replace(/\\s+/g, " ").trim().length,
      }
    : null;
  return { readerable, pageTextLength, article, prune };
})()`;
}

/** Whether an extraction is worth serving, and if not, the line the mirror says instead. */
export function readerVerdict(extraction: ReaderExtraction): { serve: true } | { serve: false; note: string } {
  const article = extraction.article;
  const thin = "the reader view found too little on this page, so this is the full page";
  if (!article || !article.content.trim()) return { serve: false, note: thin };
  if (!extraction.readerable) return { serve: false, note: thin };
  if (article.textLength < READER_MIN_CHARS) return { serve: false, note: thin };
  if (extraction.pageTextLength > 0 && article.textLength < READER_MIN_SHARE * extraction.pageTextLength) {
    return { serve: false, note: thin };
  }
  return { serve: true };
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A date as a person reads it, or the site's own string when it is not one. */
function readableDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

/**
 * The reader document: the publication, the title, the byline and date, and
 * the article, in one column. The article's HTML is the page's own and is not
 * trusted here: the caller puts the whole document through rewriteDocument,
 * which strips scripts and handlers and routes every URL, before it is served.
 */
export function readerDocument(article: ReaderArticle, pageUrl: string): string {
  let site = article.siteName;
  if (!site) {
    try {
      site = new URL(pageUrl).hostname.replace(/^www\./, "");
    } catch {
      site = "";
    }
  }
  const date = readableDate(article.publishedTime);
  const meta = [article.byline, date].filter((part): part is string => !!part).map(escape).join(" · ");
  const title = article.title ?? "";
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escape(title)}</title>` +
    `<style>` +
    `body{margin:0;background:#fbfaf7;color:#1d1d1f;font:19px/1.65 Charter,Georgia,"Iowan Old Style",serif}` +
    `main{max-width:38rem;margin:0 auto;padding:24px 18px 64px}` +
    `.onebrowser-reader-site{font:600 13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:.04em;text-transform:uppercase;color:#6e6e73;margin:8px 0 4px}` +
    `h1{font-size:1.9rem;line-height:1.2;margin:.2rem 0 .6rem}` +
    `.onebrowser-reader-meta{font:15px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#6e6e73;margin:0 0 1.6rem}` +
    `img,video,figure,picture{max-width:100%;height:auto}` +
    `figure{margin:1.4rem 0}figcaption{font-size:.85rem;color:#6e6e73}` +
    `a{color:#0b57d0}pre,code{white-space:pre-wrap;font-size:.9em}` +
    `blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid #d2d2d7;color:#3a3a3c}` +
    `@media (prefers-color-scheme:dark){body{background:#1c1c1e;color:#e5e5ea}a{color:#8ab4f8}` +
    `.onebrowser-reader-site,.onebrowser-reader-meta,figcaption{color:#98989d}}` +
    `</style></head><body><main>` +
    `<p class="onebrowser-reader-site">${escape(site ?? "")}</p>` +
    `<h1>${escape(title)}</h1>` +
    (meta ? `<p class="onebrowser-reader-meta">${meta}</p>` : "") +
    `<article>${article.content}</article>` +
    `</main></body></html>`
  );
}
