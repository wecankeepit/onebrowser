/**
 * Reading Google's results page, contract sections 4.2 and 4.3.
 *
 * This runs INSIDE the page, the way the section 9 page signals do, for two
 * reasons the contract names: the page never leaves the mini unless `raw` was
 * asked for, and parsing lives in one place so markup drift is fixed once.
 *
 * The selectors are structural first and cosmetic second. Google's class names
 * — MjjYud, yuRUbf, VwiC3b — are generated and change without notice; an h3
 * inside a link inside the results container has been the shape of an organic
 * result for twenty years. The classes find a snippet when they are there and
 * are ignored when they are not.
 *
 * THE DESTINATION IS NOT IN THE ANCHOR. Google gives this daemon
 * `/goto?url=<encrypted payload>` and keeps the real URL in a JavaScript blob,
 * where the payload appears immediately before it:
 *
 *     ..."/goto?url=CAEShgEB...SIQ"],["https://developer.chrome.com/docs/...","title",...
 *
 * So the payload is the key, and looking it up is exact — no title matching, no
 * guessing. This is the only way to honour "url is the destination, not a
 * Google redirect" without following the redirect, and following ten redirects
 * per search would be ten clicks Google never saw a person make, which is a
 * worse signal for the home IP than anything else this daemon does.
 *
 * What is deliberately NOT a result: ads, "People also ask", knowledge panels,
 * video carousels, and the sitelinks hanging off a result. An empty list means
 * Google showed nothing; it must never mean the parser did not recognise the
 * page. That is `parse_failed`, decided by the caller from `sawContainer`.
 */

/** Serialised into the page. Kept as one self-contained function on purpose. */
export const SEARCH_PARSER = String.raw`(() => {
  const NOT_RESULTS = [
    "#tads", "#tadsb", "#bottomads", "[data-text-ad]",
    ".related-question-pair", "[jsname='yEVEwb']",
    "g-scrolling-carousel", ".kp-wholepage", "#rhs",
  ].join(",");

  const container =
    document.querySelector("#rso") || document.querySelector("#search") || null;
  if (!container) return { sawContainer: false, results: [], candidates: 0 };

  // Every script on the page as one haystack. The blob is not JSON we can
  // parse — it is a JavaScript literal with its own escaping — so this looks
  // for a known needle rather than pretending to understand the structure.
  const blob = Array.from(document.querySelectorAll("script"))
    .map(function (s) { return s.textContent || ""; })
    .join("\n");

  function unescapeUrl(text) {
    return text
      .split("\\u0026").join("&")
      .split("\\u003d").join("=")
      .split("\\u003f").join("?")
      .split("\\/").join("/");
  }

  /**
   * The destination Google paired with this redirect payload, or null.
   *
   * A payload appears several times in the blob — once for the link, once for
   * the "about this result" panel, and so on. Only one of them is immediately
   * followed by the destination array, so every occurrence is tried rather than
   * the first, which is a distinction that cost an hour to notice.
   */
  function destinationFor(payload) {
    if (!payload || payload.length < 12) return null;
    let at = blob.indexOf(payload);
    while (at >= 0) {
      const after = blob.slice(at + payload.length, at + payload.length + 400);
      const found = /^"\s*\]\s*,\s*\[\s*"(https?:(?:\\\/|\/)[^"]{5,})"/.exec(after);
      if (found) return unescapeUrl(found[1]);
      at = blob.indexOf(payload, at + 1);
    }
    return null;
  }

  function clean(raw) {
    try {
      const url = new URL(raw, location.href);
      // A /url?q= wrapper carries the destination in plain sight.
      if (/(^|\.)google\./i.test(url.hostname) && (url.pathname === "/url" || url.pathname === "/imgres")) {
        const inner = url.searchParams.get("q") || url.searchParams.get("url");
        return inner ? clean(inner) : null;
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      if (/(^|\.)google\.[a-z.]+$/i.test(url.hostname)) return null;
      Array.from(url.searchParams.keys()).forEach(function (key) {
        if (/^(utm_|fbclid$|gclid$|gbraid$|wbraid$|msclkid$|mc_[ce]id$|igshid$|ref_src$)/i.test(key)) {
          url.searchParams.delete(key);
        }
      });
      url.hash = "";
      return url.toString();
    } catch (e) {
      return null;
    }
  }

  /** The date Google prints before a snippet, as YYYY-MM-DD or null. */
  /**
   * The terms Google dropped for this entry, contract 1.2.9 §4.2.
   *
   * Google relaxes a scarce query and prints, under the entry, a line like
   *   <span>Missing:</span> <s>Chen</s> ‎| Show results with: <a>Chen</a>
   * and the search client hides any hit with a non-empty list, because a hit Google
   * would not surface for the full query is not a hit for the full query.
   *
   * The dropped terms are the struck-through ones. Read them from <s> rather
   * than by splitting the sentence: the trailing wording is not stable — the
   * contract calls it "Must include:" and on 7 September 2026 Google printed
   * "Show results with:" — and the separator is a left-to-right mark, which is
   * invisible, easy to lose in an editor, and no basis for a parser.
   */
  function missingTerms(block) {
    const nodes = block.querySelectorAll("div, span");
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!/^\s*Missing:/.test(node.textContent || "")) continue;
      const struck = node.querySelectorAll("s");
      if (struck.length === 0) continue;
      const terms = [];
      for (let j = 0; j < struck.length; j++) {
        const term = (struck[j].textContent || "").replace(/\s+/g, " ").trim();
        if (term && terms.indexOf(term) < 0) terms.push(term);
      }
      if (terms.length > 0) return terms;
    }
    return [];
  }

  function publishedFrom(text) {
    const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
                     jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    function iso(y, m, d) {
      return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
    }
    let m = /^\s*(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(text);
    if (m && months[m[2].toLowerCase()]) return iso(m[3], months[m[2].toLowerCase()], m[1]);
    m = /^\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(text);
    if (m && months[m[1].toLowerCase()]) return iso(m[3], months[m[1].toLowerCase()], m[2]);
    return null;
  }

  const results = [];
  const seen = {};
  /**
   * Rows this parser believed were results and tried to turn into one.
   *
   * Counted after the ads-and-related-questions filter and after the anchor
   * check, so it is headings that genuinely look like results. When it is
   * greater than zero and nothing came out, the page had results and this
   * could not read them, which the caller reports as parse_failed.
   */
  let candidates = 0;

  Array.from(container.querySelectorAll("h3")).forEach(function (heading) {
    if (heading.closest(NOT_RESULTS)) return;

    const anchor = heading.closest("a[href]");
    if (!anchor) return;
    candidates += 1;

    const href = anchor.getAttribute("href") || "";
    const redirect = /^\/goto\?url=(.+)$/.exec(href);
    const resolved = redirect ? destinationFor(redirect[1]) : href;
    /**
     * Null when Google published no destination for this entry.
     *
     * Since 8 September 2026 that is every entry: the redirect payload pairs
     * with the title and snippet rather than with a URL, and the destination is
     * resolved server-side on click. The parser reports what the page has and
     * the caller decides what to do about it — dropping a row here would make
     * "there were results and none had links" indistinguishable from "there
     * were no results", which is the distinction the whole route turns on.
     */
    const url = resolved ? clean(resolved) : null;

    /**
     * And, when there is no destination, the redirect that would find one.
     *
     * Absolute, because it leaves the page here and is exchanged for a Location
     * later by code that has no SERP to resolve it against. Kept only when the
     * page published no URL: a result that already has one has nothing to
     * resolve, and minting a token for it would be a second way to say the same
     * thing. The caller strips this field and puts a resolveToken in its place
     * — it is an internal detail of the parse, not part of section 4.2.
     */
    const redirectHref =
      !url && redirect ? new URL(href, location.href).toString() : null;

    const title = (heading.textContent || "").trim();
    if (!title) return;

    const block =
      anchor.closest("div[data-hveid]") ||
      (anchor.parentElement && anchor.parentElement.parentElement) ||
      anchor;

    let snippet = "";
    const known = block.querySelector(".VwiC3b, [data-sncf], .IsZvec");
    if (known) {
      snippet = (known.textContent || "").replace(/\s+/g, " ").trim();
    } else {
      let best = "";
      Array.from(block.querySelectorAll("div, span")).forEach(function (node) {
        const text = (node.textContent || "").replace(/\s+/g, " ").trim();
        if (text.length > best.length && text !== title && text.length < 600) best = text;
      });
      snippet = best;
    }

    // Google appends its own controls to the snippet text. "Read more" is a
    // button, not part of what the page said.
    snippet = snippet.replace(/\s*(Read more|More results|Show more)\s*$/i, "").trim();

    const cite = block.querySelector("cite");
    const displayedUrl = cite ? (cite.textContent || "").replace(/\s+/g, " ").trim() : null;

    /**
     * Deduplicated on the destination when there is one, and on what the page
     * showed otherwise. Keying only on the URL would collapse every linkless
     * entry into one, since they all have the same null.
     */
    const key = url || "shown:" + title + "|" + (displayedUrl || "");
    if (seen[key]) return;
    seen[key] = true;

    results.push({
      position: results.length + 1,
      url: url,
      title: title,
      snippet: snippet,
      publishedDate: publishedFrom(snippet),
      displayedUrl: displayedUrl,
      missingTerms: missingTerms(block),
      redirect: redirectHref,
    });
  });

  return { sawContainer: true, results: results, candidates: candidates };
})()`;

export interface SearchResult {
  position: number;
  /**
   * The destination, or **null when the page did not publish one**.
   *
   * A consumer sees null only if it asked for it with
   * `params.accept_unlinked`; without that a linkless result is dropped and a
   * page of nothing but linkless results is `parse_failed`, which is what a
   * caller needing links should hear.
   */
  url: string | null;
  title: string;
  snippet: string;
  publishedDate: string | null;
  /**
   * The breadcrumb Google prints under the title — `example.com › docs › page`.
   *
   * **This is not a URL and must never be promoted to one.** It is lossy by
   * construction: Google elides path segments as `…`, localises the separator,
   * and shows a human-readable host rather than the one that would be fetched.
   * Anything that turns it back into a link is inventing a destination and
   * attributing it to the page, which in a citation is worse than having no
   * link at all. It exists so a person can see where a result came from.
   */
  displayedUrl: string | null;
  /**
   * Contract 1.2.9 §4.2: the query terms Google dropped for this entry, as it
   * printed them, or `[]` when it printed no "Missing:" line. googlong hides
   * any hit whose list is non-empty.
   */
  missingTerms: string[];
  /**
   * §4.9: an opaque name for this result's destination, present only when
   * `url` is null, and exchangeable at `resolve` for the real one.
   *
   * It is not a URL, it is not derived from one, and it says nothing about
   * where the result goes — two tokens for the same destination are different
   * strings. It is valid for as long as the answer that carried it stays in
   * this daemon's cache, which is twenty-four hours, and it resolves only in
   * the profile that minted it.
   *
   * Absent when `url` is a string: there is nothing to resolve.
   */
  resolveToken?: string;
}

/**
 * What the in-page parser hands back, which is §4.2's shape plus one field the
 * consumer never sees.
 *
 * `redirect` is the `/goto?url=` the page carried for a linkless row. The
 * caller exchanges it for a `resolveToken` and deletes it, because a consumer
 * holding the redirect directly could ask Google for any destination it liked
 * on this daemon's address, which is the thing the token exists to prevent.
 */
export interface ParsedResult extends SearchResult {
  redirect?: string | null;
}

/**
 * Did the caller ask for results the page did not publish a link for?
 *
 * Spelled once, because `params["accept_unlinked"] === "true"` written at two
 * call sites is two chances to write `=== true` at one of them and have the
 * flag silently never fire. The string comparison is the contract's own style
 * for a boolean param — `validate` puts every value through `String()`, which
 * is how `params.exact` has always worked.
 */
export function acceptsUnlinked(params: Readonly<Record<string, string>>): boolean {
  return params["accept_unlinked"] === "true";
}

/**
 * Is this a result worth handing to a caller that accepted linkless ones?
 *
 * A record with no link has to earn its place by being complete: a title *and*
 * a snippet, so the caller has something to show and something to judge it by.
 * A row with no link and no snippet is not a linkless result, it is a row this
 * failed to read — and dropping it here leaves it counted in `candidates`, so a
 * page of nothing but those is `parse_failed` rather than a page of stubs.
 */
export function isUsableUnlinked(result: Pick<SearchResult, "title" | "snippet">): boolean {
  return result.title.trim().length > 0 && result.snippet.trim().length > 0;
}

/**
 * The tracking parameters both cleaners strip. One list, so they cannot drift.
 *
 * Spelled as a source string rather than a RegExp because the in-page copy is
 * serialised into a page and cannot close over anything from here — see
 * `cleanDestination`. The test that keeps them honest runs the parser in jsdom
 * and asserts it produces exactly what this file's function produces.
 */
export const TRACKING_PARAMS =
  "^(utm_|fbclid$|gclid$|gbraid$|wbraid$|msclkid$|mc_[ce]id$|igshid$|ref_src$)";

/**
 * A destination, tidied the way the in-page parser tidies one, or null if it is
 * not a destination at all.
 *
 * §4.9 needs this outside a page: `resolve` reads a Location header in Node,
 * where the parser's own `clean` — a function inside a string that is evaluated
 * in the browser — cannot be called. So there are two copies, deliberately, and
 * the honest thing is to say so rather than to let them drift quietly: the
 * rules are the same four, in the same order, and `resolve-token.test.ts` runs
 * both against the same inputs and requires the same answers.
 *
 * Null for a Google host, because a redirect that lands back on Google has not
 * resolved to anything — that is a consent page, a sorry page, or the wall.
 */
export function cleanDestination(raw: string, base?: string): string | null {
  try {
    const url = base ? new URL(raw, base) : new URL(raw);
    if (/(^|\.)google\./i.test(url.hostname) && (url.pathname === "/url" || url.pathname === "/imgres")) {
      const inner = url.searchParams.get("q") ?? url.searchParams.get("url");
      return inner ? cleanDestination(inner) : null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (/(^|\.)google\.[a-z.]+$/i.test(url.hostname)) return null;
    const tracking = new RegExp(TRACKING_PARAMS, "i");
    for (const key of [...url.searchParams.keys()]) {
      if (tracking.test(key)) url.searchParams.delete(key);
    }
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export interface ParsedSearch {
  sawContainer: boolean;
  results: ParsedResult[];
  /** Rows the parser believed were results; see EngineRecipe.parser. */
  candidates: number;
}
