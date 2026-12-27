/**
 * Google image results (`udm=2`), M29.
 *
 * **What this yields, and it is not the pictures.** node2bio asked for this row
 * to find *the pages carrying a subject's photos* — archives, wedding notices,
 * conference decks — so the result's `url` is the page the image sits on, read
 * from `data-lpage`, and the picture itself is a thumbnail in `extra`. An
 * images search used as a page-discovery search is a different thing from an
 * images search used to collect images, and this recipe is the first.
 *
 * **Measured, not assumed.** Captured 2026-09-29 through `fetch` on `anon`:
 * `https://www.google.com/search?q=Smithsonian+Institution+Building&udm=2`
 * answered **200** with no consent wall and no interstitial, title
 * *"Smithsonian Institution Building - Google Search"*, 52 result blocks in
 * the captured document (see below for why not 53). Each block is
 * `div[data-attrid="images universal"][data-lpage]`, and everything this
 * parser reads was read off that capture:
 *
 * ```html
 * <div class="offbPb …" data-attrid="images universal" data-docid="iEq-…"
 *      data-lpage="https://en.wikipedia.org/wiki/Smithsonian_Institution_Building">
 *   … <img alt="Smithsonian Institution Building - Wikipedia"
 *          src="https://encrypted-tbn0.gstatic.com/images?q=tbn:…"> …
 *   <div>Wikipedia</div>
 * ```
 *
 * **The original image URL is not there.** The served document carries the
 * `encrypted-tbn0.gstatic.com` thumbnail and nothing else: no `data-ou`, no
 * `imgres?` link, no `AF_initDataCallback` blob, and — the direct check — no
 * `upload.wikimedia.org` string anywhere, on a page whose first result is a
 * Wikipedia photograph. So `extra.imageUrl` is `null` and says why, rather than
 * being reconstructed from something that would rot. A caller that needs the
 * full-size image has to open `url`.
 *
 * That matters beyond this recipe: `reverse_image` takes `params.imageUrl`, and
 * this row cannot supply one. The two do not chain on their own.
 *
 * **52, and the first count said 53 — and the first explanation was wrong.**
 * `grep -o data-lpage` on the bytes finds 53; the parsed document holds 52. The
 * capture is cut off at `RESPONSE_CEILING_BYTES` (900,000), and the cut falls
 * *inside* the 53rd tile's start tag — the attribute is in the bytes, the `>`
 * never arrives, and an unfinished tag at end of input is no element. So 52 is
 * a fact about the fixture, not about Google's page, which may carry more tiles
 * than the capture reached; the recipe's parser runs in the live page and is
 * not truncated. Counting attributes in text and counting elements in a DOM
 * are two measurements, and the difference between them was the ceiling.
 */
import { googleSearchUrl, googleWall } from "./google.ts";
import { registerEngine, type EngineRecipe } from "./index.ts";

const PARSER = String.raw`(() => {
  const container = document.querySelector("#rso") || document.querySelector("#search");
  if (!container) return { sawContainer: false, results: [], candidates: 0 };

  function clean(text) { return (text || "").replace(/\s+/g, " ").trim(); }

  const results = [];
  const seen = {};
  /**
   * A candidate is a block that carries a host page, because that is what this
   * recipe returns. Counting every tile instead would report candidates for
   * decorations that were never going to become results.
   */
  const blocks = Array.from(container.querySelectorAll("[data-lpage]"));
  let candidates = 0;

  blocks.forEach(function (node) {
    candidates += 1;
    const pageUrl = node.getAttribute("data-lpage") || "";
    if (!pageUrl || seen[pageUrl]) return;

    const img = node.querySelector("img[alt]");
    const title = clean(img && img.getAttribute("alt"));
    if (!title) return;

    const thumb = img ? img.getAttribute("src") || img.getAttribute("data-src") : null;
    // Only a real address. A lazy tile holds a 1x1 data: URI until it scrolls
    // into view, and reporting that as the thumbnail would be a picture of
    // nothing wearing the name of one.
    const thumbnail = thumb && /^https?:/.test(thumb) ? thumb : null;

    /**
     * The source label — "Wikipedia" — is the one text node in the block that
     * is not the title. Read that way rather than by selector: the class names
     * here are generated and change without notice, and the block's whole text
     * content on the captured page is exactly [title, source].
     */
    let source = null;
    Array.from(node.querySelectorAll("div, span, cite")).some(function (n) {
      if (n.children.length > 0) return false;
      const text = clean(n.textContent);
      if (!text || text === title) return false;
      source = text;
      return true;
    });

    seen[pageUrl] = true;
    results.push({
      position: results.length + 1,
      url: pageUrl,
      title: title,
      snippet: "",
      publishedDate: null,
      extra: {
        thumbnail: thumbnail,
        source: source,
        // Not published in the document; see the note at the top of this file.
        imageUrl: null,
        docId: node.getAttribute("data-docid") || null,
      },
    });
  });

  return { sawContainer: true, results: results, candidates: candidates };
})()`;

export const googleImages: EngineRecipe = {
  id: "google_images",
  engine: "google_images",
  profile: "anon",
  describe: "Google image results, returning the pages that carry the images",
  /**
   * **Declared with the per-domain lever in view, because it is the third
   * recipe on one domain.**
   *
   * `anon`'s `per_domain` for google.com is 2 s apart, **60 an hour**, 400 a
   * day, counted on every top-level navigation whoever caused it — so
   * `google` (40/h), `google_videos` (40/h) and this one all spend from the
   * same 60. Twenty here makes this recipe's ceiling the smallest of the
   * three, which matches its use: node2bio asks it per lead, not per query in
   * a batch.
   *
   * The three ceilings still sum to 100 against a lever of 60, and that is not
   * an oversight to be arithmetic'd away. The config says so in its own words
   * — a recipe ceiling is *"a runaway guard, and only that, since M16; per-site
   * politeness lives in per_domain"* — so the lever is the budget and these are
   * the guards. A number here that pretended to close the sum would be a
   * politeness claim made in the place that does not enforce politeness.
   */
  cadence: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  /**
   * The capture this parser was written against, so the weekly probe re-asks
   * the page that is known to have answered and any drift shows up as drift.
   */
  probe: "Smithsonian Institution Building",
  url: (request) => {
    const url = new URL(googleSearchUrl("https://www.google.com/search", request));
    // The images tab.
    url.searchParams.set("udm", "2");
    return url.toString();
  },
  params: [],
  parser: PARSER,
  /**
   * This waits for the results container rather than for a result. Waiting for `[data-lpage]` would turn a query that honestly
   * has no images into a timeout, which is the shape of failure this codebase
   * keeps having to undo.
   */
  waitFor: "#rso, #search",
  shell: "#search",
  wall: googleWall,
  validate(params) {
    const allowed = new Set<string>([]);
    for (const key of Object.keys(params)) {
      if (!allowed.has(key)) {
        throw new Error(
          `google_images does not take a "${key}" param; it takes q, page, gl and hl in the body`,
        );
      }
    }
    return {};
  },
};

registerEngine(googleImages);
