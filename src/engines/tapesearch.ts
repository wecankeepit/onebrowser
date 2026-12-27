/**
 * Tapesearch transcript search, contract section 4.4.
 *
 * Two things about this site shaped the recipe, and both were learned the hard
 * way on 6 September 2026.
 *
 * It renders on the client. The document that arrives is a shell; `?q=` in the
 * URL does nothing, and a parser reading the delivered HTML sees no results and
 * reports `parse_failed`. So this is the first engine to use `drive` and
 * `waitFor`: the query is typed into the search box and submitted the way a
 * person would, and nothing is parsed until the results container exists.
 *
 * And its class names are CSS-module hashes — `Results-module__sCYYqG__result`.
 * The hash changes whenever the site is rebuilt, so matching it exactly would
 * work until the next deploy and then quietly return nothing. The selectors
 * here match the stable halves either side of the hash.
 *
 * The profile is signed in by hand: Tapesearch's login sits behind a Cloudflare
 * check the daemon's Chrome could not clear, so the owner signs in through a
 * plain Chrome on the profile directory and the daemon inherits the session. It
 * never types that password. See docs/operations.md.
 */
import { registerEngine, type EngineRecipe, type EngineSnapshot, type EngineWall } from "./index.ts";

/** The stable halves of the CSS-module class, either side of the build hash. */
const RESULT = 'div[class*="Results-module"][class*="result"]';

const PARSER = `(() => {
  const items = [...document.querySelectorAll('${RESULT}')];
  if (items.length === 0) {
    /**
     * No cards. Either the markup moved, or the search genuinely found nothing
     * — and Tapesearch says which, in words, on the page: "Found 0 episodes in
     * 0 podcasts". Reading that is how an empty answer stops being reported as
     * a broken parser.
     *
     * It matters because the exact-phrase mode produces empty answers on
     * purpose. Asking for quokka zaragoza as a quoted phrase came back
     * parse_failed on 8 September 2026, which would have had googlong alerting
     * on markup drift for a search that worked perfectly and found nothing.
     */
    // textContent, not innerText: jsdom does not implement innerText, so a
    // parser written against it cannot be tested against a saved page — and a
    // parser nobody can test on a fixture is one nobody checks.
    const summary = document.body ? (document.body.textContent || "") : "";
    const said = /Found\\s+0\\s+episodes/i.test(summary);
    // No cards at all: either the site said zero, or this did not recognise
    // the page. Neither case has candidates to speak of.
    return { sawContainer: said, results: [], candidates: 0 };
  }

  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const absolute = (href) => {
    try { return new URL(href, location.href).toString(); } catch { return null; }
  };

  const results = [];
  for (const item of items) {
    // Several anchors on a card point at the same episode, and the first in
    // document order is an empty wrapper — it has the href and no text. The
    // heading is the first one that actually says something.
    const links = [...item.querySelectorAll('a[href*="/episode/"]')];
    if (links.length === 0) continue;
    const link = links.find((a) => clean(a).length > 0) || links[0];

    // The card's links carry the query and a text fragment so the episode page
    // can scroll to the match. Neither belongs in the canonical URL.
    const raw = absolute(link.getAttribute("href") || "");
    if (!raw) continue;
    const url = raw.split("#")[0].split("?")[0];

    // /episode/<slug>/<id>
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const episodeId = parts.length >= 3 ? parts[parts.length - 1] : null;

    // The heading reads "<show> - <episode title>", which is the contract's
    // title; the show is the part before the first separator.
    const heading = clean(link);
    if (!heading) continue;
    const dash = heading.indexOf(" - ");
    const show = dash > 0 ? heading.slice(0, dash) : null;

    // The transcript passages are the block the site marks with a speaker
    // emoji. Without transcripts on, this is the episode description instead.
    const whole = clean(item);
    const speaker = whole.indexOf("\\u{1F50A}");
    const published = /Published:\\s*([0-9]{1,2}\\s+[A-Za-z]+\\s+[0-9]{4})/.exec(whole);
    let snippet = "";
    if (speaker >= 0) {
      snippet = whole.slice(speaker + 2, published ? whole.indexOf("Published:") : undefined).trim();
    } else {
      const description = item.querySelectorAll('span[class*="Results-module"]')[0];
      snippet = clean(description);
    }

    let publishedDate = null;
    if (published) {
      const parsed = new Date(published[1] + " UTC");
      if (!Number.isNaN(parsed.getTime())) publishedDate = parsed.toISOString().slice(0, 10);
    }

    results.push({
      position: results.length + 1,
      url,
      episodeId,
      title: heading,
      show,
      snippet,
      // The results cards carry no timings — the passages link by text
      // fragment, not by time — and the contract says null rather than a guess.
      matchTimestampSec: null,
      publishedDate,
      // Not on the card either; section 4.4 says googlong reads it from the
      // episode route when it needs it.
      durationSec: null,
      audioUrl: null,
    });
  }

  // Every card was one this meant to read.
  return { sawContainer: true, results, candidates: items.length };
})()`;

/**
 * Quote the query when the caller asked for an exact phrase.
 *
 * Tapesearch matches any term by default, which is what googlong measured on
 * 7 September 2026: `quokka zaragoza` returned 25 episodes, none containing
 * both words. The site does support phrase search, and says so itself — its
 * search box carries the label "Surround multiple words in double quotes, e.g.
 * \"Pacific Crest Trail\" to search for that exact phrase." The quotes travel
 * through the `query` URL parameter untouched, with no extra toggle: one
 * navigation with `?query="quokka zaragoza"` came back "Found 0 episodes in 0
 * podcasts", which is the right answer for a phrase nobody has said and the
 * proof that the unquoted 25 were any-term matches.
 *
 * A query that is already quoted is left alone, so a caller can pass its own
 * phrasing through without it being double-wrapped into nonsense.
 */
export function exactly(query: string, exact: boolean): string {
  const trimmed = query.trim();
  if (!exact || trimmed.length === 0) return query;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 1) return trimmed;
  return `"${trimmed}"`;
}

export const tapesearch: EngineRecipe = {
  id: "tapesearch",
  engine: "tapesearch",
  profile: "tapesearch",
  describe: "Tapesearch full-text search over podcast transcripts",
  cadence: {
    // A signed-in subscriber account on a small site. Slower than Google.
    minGapMs: 8_000,
    jitterMs: 3_000,
    perHour: 30,
    perDay: 200,
  },

  /**
   * The app does run the search from the URL, measured 6 September 2026: one
   * navigation to `?query=…&toggle=111` rendered 25 results, first card visible
   * **2.6 s** after the request, against about 10.8 s for loading the shell and
   * typing into the box.
   *
   * That was not obvious and cost a live query to settle. `?q=` — the obvious
   * guess — is ignored, which is what sent this recipe down the typing path in
   * the first place; `query` is the parameter the app itself produces.
   *
   * `toggle=111` is what a signed-in transcript search produced. The encoding
   * is not documented and this recipe does not pretend to know it: if the
   * toggles ever mean something else, the page says "Not searching transcripts"
   * and `wall()` turns that into `auth_required` rather than quietly returning
   * description matches.
   */
  queryFor(request) {
    return exactly(request.q, request.params["exact"] === "true");
  },

  probe: "bach",

  url(request) {
    const url = new URL("https://www.tapesearch.com/search");
    url.searchParams.set("query", exactly(request.q, request.params["exact"] === "true"));
    url.searchParams.set("toggle", "111");
    return url.toString();
  },

  /**
   * Contract §1.2, tapesearch 20 s. An uncached transcript search is a typed
   * query, a submit, and a wait for results over five and a half million
   * transcripts; googlong measured about 10.8 s three times. googlong's client
   * timeout for this engine is 24 s, so the margin holds.
   */
  budgetMs: 20_000,

  /**
   * Kept as the fallback. The URL is tried first and answers in a couple of
   * seconds; typing is what happens if a redesign stops the URL working, and
   * costs a slower request rather than a broken engine.
   */
  drive: { input: "#searchbar", submit: "enter" },
  waitFor: RESULT,

  /**
   * The app's own search box. It is on the page signed in or out, with results
   * or without, so its presence means the application rendered and its absence
   * means nothing arrived. That is the line between "Tapesearch is having a
   * bad day" and "this parser no longer matches the page".
   */
  shell: "#searchbar",
  params: ["transcripts", "exact"],
  parser: PARSER,

  /**
   * Section 4.4's auth probe, and it is the site's own words rather than ours.
   * Tapesearch silently ignores the transcript toggle when logged out and says
   * so on the page; that sentence is the only reliable difference between a
   * signed-in search and a signed-out one, because the signed-out page is
   * otherwise a normal results page with a 200.
   */
  wall(snapshot: EngineSnapshot): EngineWall | null {
    if (/not searching transcripts/i.test(snapshot.text)) {
      return {
        code: "auth_required",
        message:
          "Tapesearch says it is not searching transcripts, which means the profile is signed out",
      };
    }
    return null;
  },

  validate(params) {
    const allowed = new Set(["transcripts", "exact"]);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!allowed.has(key)) {
        throw new Error(`tapesearch does not take a "${key}" param; it takes ${[...allowed].join(", ")}`);
      }
      out[key] = String(value);
    }
    return out;
  },
};

registerEngine(tapesearch);
