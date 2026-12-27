/**
 * The reader view on /via, M36: the thresholds, the template, the toolbar, and
 * Readability on fixture HTML. The page-side path (the library evaluated in
 * the profile's page, the rewrite, the fallback) is in via.e2e.test.ts.
 */
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { banner, rewriteDocument, type RewriteOptions } from "../src/via/rewrite.ts";
import {
  describePrune,
  findEmptyHeadings,
  PROMO_MARKS,
  PRUNE_MAX_SHARE,
  prunePromos,
  READER_MIN_CHARS,
  readerDocument,
  readerExpression,
  readerVerdict,
  type ReaderArticle,
  type ReaderExtraction,
} from "../src/via/reader.ts";

const require = createRequire(import.meta.url);
const { Readability, isProbablyReaderable } = require("@mozilla/readability") as {
  Readability: new (doc: Document) => { parse(): { title: string; byline: string | null; content: string; textContent: string } | null };
  isProbablyReaderable: (doc: Document) => boolean;
};

const PAGE = "https://www.example.com/news/a-story";
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

const article = (over: Partial<ReaderArticle> = {}): ReaderArticle => ({
  title: "A story",
  byline: "By A. Writer",
  siteName: "The Example",
  publishedTime: "2026-10-08T12:00:00Z",
  excerpt: null,
  content: "<p>Body.</p>",
  textLength: 2000,
  ...over,
});

describe("when the reader view is served", () => {
  it("serves a readerable extraction with enough text", () => {
    expect(readerVerdict({ readerable: true, pageTextLength: 4000, article: article() })).toEqual({ serve: true });
  });

  it("falls back, with a line saying why, when it is thin, unreaderable or a small share of the page", () => {
    for (const extraction of [
      { readerable: true, pageTextLength: 4000, article: null },
      { readerable: false, pageTextLength: 4000, article: article() },
      { readerable: true, pageTextLength: 1000, article: article({ textLength: READER_MIN_CHARS - 1 }) },
      { readerable: true, pageTextLength: 10_000, article: article({ textLength: 2999 }) },
      { readerable: true, pageTextLength: 4000, article: article({ content: "  " }) },
    ]) {
      const verdict = readerVerdict(extraction);
      expect(verdict.serve, JSON.stringify(extraction)).toBe(false);
      if (!verdict.serve) expect(verdict.note).toContain("found too little");
    }
  });
});

describe("the reader template", () => {
  it("puts the publication, the title, the byline and the date above the article", () => {
    const html = readerDocument(article({ content: "<p>The body.</p>" }), PAGE);
    expect(html).toContain('<p class="onebrowser-reader-site">The Example</p>');
    expect(html).toContain("<h1>A story</h1>");
    expect(html).toContain("By A. Writer · October 8, 2026");
    expect(html).toContain("<article><p>The body.</p></article>");
  });

  it("escapes what the page wrote in its title and byline, and names the host when there is no site name", () => {
    const html = readerDocument(article({ title: "<script>x</script>", byline: '"quoted" & <b>', siteName: null }), PAGE);
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("&quot;quoted&quot; &amp; &lt;b&gt;");
    expect(html).toContain('<p class="onebrowser-reader-site">example.com</p>');
  });
});

describe("the toolbar and the links", () => {
  const options: RewriteOptions = { base: PAGE, profile: "anon", viaPrefix: "/via/anon", fetchedAt: "2026-10-09T00:00:00Z" };

  it("offers the reader view on the mirror, and the full page on the reader", () => {
    const mirror = banner(options, PAGE);
    expect(mirror).toContain(`href="/via/anon?url=${encodeURIComponent(PAGE)}&amp;view=reader">reader view</a>`);
    const reader = banner({ ...options, view: "reader" }, PAGE);
    expect(reader).toContain(`href="/via/anon?url=${encodeURIComponent(PAGE)}">full page</a>`);
    expect(reader).not.toContain("reader view</a>");
  });

  it("says why a reader view came back as the full page", () => {
    expect(banner({ ...options, note: "the reader view found too little on this page" }, PAGE)).toContain(
      "the reader view found too little on this page",
    );
  });

  it("keeps reading in reader: links carry view=reader, assets do not", () => {
    const dom = new JSDOM(`<a id="a" href="/next">next</a><img id="i" src="/pic.jpg">`, { url: PAGE });
    rewriteDocument(dom.window.document, { ...options, view: "reader" });
    expect(dom.window.document.getElementById("a")!.getAttribute("href")).toMatch(/&view=reader$/);
    expect(dom.window.document.getElementById("i")!.getAttribute("src")).toMatch(/&as=asset$/);
  });
});

describe("Readability on a page shaped like a news article", () => {
  const html = `<!doctype html><html><head><title>A story - The Example</title></head><body>
    <nav><a href="/">Home</a> <a href="/news">News</a> Menu navigation links</nav>
    <article><h1>A story</h1><p class="byline">By A. Writer</p>
      <p>${words(120)}</p><figure><img src="https://www.example.com/photo.jpg" alt="a photo"></figure>
      <p>${words(120)}</p><p>${words(80)}</p></article>
    <footer>Footer copyright and subscribe links</footer></body></html>`;

  it("keeps the body and the image, and leaves the navigation and the footer behind", () => {
    const doc = new JSDOM(html, { url: PAGE }).window.document;
    expect(isProbablyReaderable(doc)).toBe(true);
    const parsed = new Readability(doc.cloneNode(true) as Document).parse()!;
    expect(parsed.textContent.length).toBeGreaterThan(READER_MIN_CHARS);
    expect(parsed.content).toContain("photo.jpg");
    expect(parsed.content).not.toContain("Menu navigation links");
    expect(parsed.content).not.toContain("Footer copyright");
  });
});

/**
 * Promo blocks pruned before Readability, 16 October 2026. bitsin's first
 * HTML-path article (a Banner brief) carried one image, an inline related-story
 * promo whose alt was another Banner headline, and Readability kept two empty
 * trailing section headings. Measured on the two Banner articles' live pages:
 * the promo image and both headings gone from the first, the second's
 * extraction unchanged (1,368 words, 3 subheadings).
 */
describe("the promo prune", () => {
  const SITE = "https://www.thebanner.com/news/the-story-ABC";
  const doc = (body: string) => new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url: SITE }).window.document;
  const prune = (d: Document, share = PRUNE_MAX_SHARE) => prunePromos(d, SITE, PROMO_MARKS, share, findEmptyHeadings);
  const story = `<article><h1>The story</h1><p>${words(200)}</p><p>${words(150)}</p></article>`;

  it("removes an element marked as a promo by class, id, data-testid or aria-label", () => {
    const d = doc(
      story +
        `<div id="a" class="related-stories">r</div><aside id="newsletter-signup">n</aside>` +
        `<section id="c" data-testid="outbrain-widget">o</section><nav id="d" aria-label="Most Read">m</nav>` +
        `<div id="e" class="RelatedContent">x</div>`,
    );
    const result = prune(d);
    for (const id of ["a", "newsletter-signup", "c", "d", "e"]) expect(d.getElementById(id), id).toBeNull();
    expect(result.marked).toBe(5);
    expect(result.skipped).toBeNull();
  });

  it("never removes a captioned figure, the article, main, the h1's container, or most of the page", () => {
    const d = doc(
      `<main class="promo-layout"><article class="teaser-article"><h1>T</h1>` +
        `<figure id="f" class="promo-image"><img src="/p.jpg" alt="the photo"><figcaption>A caption.</figcaption></figure>` +
        `<p>${words(300)}</p></article></main><div id="big" class="related">${words(400)}</div>`,
    );
    const result = prune(d, 1);
    expect(d.querySelector("main")).not.toBeNull();
    expect(d.querySelector("article")).not.toBeNull();
    expect(d.getElementById("f")).not.toBeNull();
    expect(d.getElementById("big"), "more than half the words").not.toBeNull();
    expect(result.marked).toBe(0);
  });

  it("removes an image named after another article on the same site, with its link", () => {
    const d = doc(
      story +
        `<p><a id="card" href="/community/a-fight-over-a-parking-spot-XYZ"><img id="i" src="/p.jpg" alt="A fight over a parking spot"></a></p>` +
        `<p><a href="/community/a-fight-over-a-parking-spot-XYZ">A fight over a parking spot</a></p>` +
        `<p><img id="self" src="/s.jpg" alt="The story itself today"><a href="/news/the-story-ABC">The story itself today</a></p>` +
        `<p><img id="away" src="/x.jpg" alt="Somebody else's headline here"><a href="https://elsewhere.example/a">Somebody else's headline here</a></p>` +
        `<p><img id="short" src="/y.jpg" alt="Read more"><a href="/other-DEF">Read more</a></p>`,
    );
    const result = prune(d);
    expect(d.getElementById("card")).toBeNull();
    expect(d.getElementById("i")).toBeNull();
    for (const id of ["self", "away", "short"]) expect(d.getElementById(id), id).not.toBeNull();
    expect(result.images).toBe(1);
    expect(result.imagesAfter).toBe(result.imagesBefore - 1);
  });

  it("removes a heading with nothing after it before the next of its level, and keeps the rest", () => {
    const d = doc(
      `<article><h1>T</h1><p>${words(200)}</p>` +
        `<h2 id="kept">Section</h2><p>Body.</p>` +
        `<h2 id="empty">Recommended for you</h2>` +
        `<h2 id="pic">Pictures</h2><img src="/p.jpg" alt="">` +
        `<h2 id="outer">Outer</h2><h3 id="inner">Inner, empty</h3>` +
        `<h2 id="last">More from the site</h2></article>`,
    );
    const result = prune(d);
    for (const id of ["empty", "inner", "outer", "last"]) expect(d.getElementById(id), id).toBeNull();
    for (const id of ["kept", "pic"]) expect(d.getElementById(id), id).not.toBeNull();
    expect(d.querySelector("h1")).not.toBeNull();
    expect(result.headings).toBe(4);
  });

  it("removes nothing, and says so, when it would take more than its share of the words", () => {
    const d = doc(`<article><h1>T</h1><p>${words(100)}</p></article><div class="related">${words(30)}</div>`);
    const result = prune(d);
    expect(result.skipped).toBeCloseTo(30 / result.wordsBefore, 5);
    expect(d.querySelector(".related")).not.toBeNull();
    expect(describePrune(result)).toBe("; promo prune skipped: it would have removed 23% of the words");
  });

  it("says how many blocks went, for the via.reader line", () => {
    expect(describePrune({ marked: 1, images: 1, headings: 2, wordsBefore: 10, wordsAfter: 8, imagesBefore: 2, imagesAfter: 1, skipped: null, emptyAfter: 2 })).toBe(
      "; 6 promo block(s) pruned",
    );
    expect(describePrune(undefined)).toBe("");
  });

  it("leaves the reader view without the promo image and the empty trailing headings, end to end in the expression", () => {
    const html =
      `<!doctype html><html><head><title>The story</title></head><body><article><h1>The story</h1>` +
      `<p>${words(120)}</p>` +
      // An inline promo card: the other story's picture, named after it, and its headline link.
      `<p><a href="/community/a-fight-over-a-parking-spot-XYZ"><img src="https://www.thebanner.com/p.jpg" alt="A fight over a parking spot"></a>` +
      `<a href="/community/a-fight-over-a-parking-spot-XYZ">A fight over a parking spot</a></p>` +
      `<p>${words(120)}</p><p>${words(80)}</p>` +
      // Section headings whose cards are gone. On the Banner's live page the cards were still there and
      // Readability dropped them, so the same rule runs again on its output (measured: 2 removed there).
      `<h2>Recommended for you</h2><h2>More from the Banner</h2>` +
      `</article></body></html>`;
    const window = new JSDOM(html, { url: SITE, runScripts: "outside-only" }).window;
    // jsdom has no innerText, which the expression reads for the page's length.
    Object.defineProperty(window.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
    const extraction = window.eval(readerExpression()) as ReaderExtraction;
    expect(extraction.article).not.toBeNull();
    expect(extraction.article!.content).not.toContain("<img");
    expect(extraction.article!.content).not.toMatch(/<h2/i);
    expect(extraction.article!.content).toContain("word119");
    expect(extraction.prune).toMatchObject({ images: 1, headings: 2, skipped: null });
    // The page itself is untouched: the prune worked on a copy.
    expect(window.document.querySelectorAll("img")).toHaveLength(1);
  });
});
