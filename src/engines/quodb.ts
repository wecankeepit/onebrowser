/**
 * quodb.com, dialogue search across film and television subtitles.
 * Contract 1.2.7, section 4.7.
 *
 * **What the site says about being read this way.** `robots.txt` is a
 * `User-agent: *` block with no `Disallow` lines at all — an explicit allow
 * rather than silence — and the rendered site carries no terms of service, no
 * legal or DMCA link, and no mention of scraping, crawling or automation.
 * Checked 7 September 2026 before this was written.
 *
 * **What is returned, and the line that is not crossed.** The content here is
 * film and television dialogue, which belongs to studios rather than to quodb.
 * This returns exactly what the site puts on its own result card: one matched
 * line, the film, the year, and a timestamp, attributed and linking back — the
 * same search-snippet posture every other recipe here takes. It never fetches
 * more than the card shows and never stitches lines from separate results into
 * a longer passage.
 *
 * That last rule turned out to cost nothing: the card does **not** display
 * context. The "Context" control is `data-trigger="hover"` with an onclick, so
 * the surrounding lines are fetched on demand and are not in the page. `context`
 * is therefore empty, and filling it would mean a second request per result —
 * which is the thing not to do, arrived at from two directions at once.
 *
 * The cadence is deliberately slow until the site's tolerance is known.
 */
import { registerEngine, type EngineRecipe } from "./index.ts";

/** A results row is a `tr` carrying the matched line. */
const ROW = "tr:has(a.phrase)";

/**
 * **There is no positive empty state on this page, and it was looked for.**
 *
 * An empty quodb answer costs the full fourteen second results wait, where a
 * successful one takes about 2.4 s. The good fix would be Tapesearch's: its
 * empty page says "Found 0 episodes in 0 podcasts", so the daemon believes the
 * site rather than inferring from silence, and answers the moment it appears.
 * Widening the early "the shell rendered and no rows came" exit is the bad fix —
 * it turns absence into evidence, and a site that renders rows at six seconds
 * would start answering empty, which is worse than a slow correct answer.
 *
 * So the page was checked, on 13 September 2026, against both saved fixtures —
 * one that matched and one that did not:
 *
 *   `#num_found`      an empty `<p>` on **both**, including the page with five
 *                     results. Nothing in the page's own scripts writes to it.
 *   `#suggestion`     empty on both.
 *   `.progress`       `display:none` on both, and inline in the served HTML, so
 *                     it starts hidden and is hidden again when done. It cannot
 *                     tell "not started" from "finished".
 *   text              no leaf node on either page says "no results", "0", "not
 *                     found", "nothing" or anything of the kind.
 *   markup            the only elements unique to the empty page are ad frames;
 *                     the only ones unique to the matched page are per-quote
 *                     ids. `.search_result_section` and its table render either
 *                     way, with the rows as the only difference.
 *
 * Nothing here says "the search finished and found nothing". **Do not re-open
 * this hoping** — it wants the site to change, not another look.
 *
 * Which leaves what `sawContainer` now rests on, stated plainly rather than
 * left implicit: the container being present says the page rendered, and no
 * rows *after the full results wait* is read as the site's answer. That is
 * still an inference from absence, and a better-grounded one than the parser
 * had before — but it is not certainty, and if quodb ever starts hanging rather
 * than answering, this will call it empty.
 */

const PARSER = `(() => {
  /**
   * The page, before the rows on it.
   *
   * This used to read "no rows means we did not recognise the page", which made
   * **an empty search indistinguishable from markup drift** — and quodb
   * reported the first as the second for as long as it has existed. Nine of
   * googlong's eleven quodb requests between 7 and 13 September 2026 answered
   * parse_failed after a fourteen second wait; the two that answered took 2.5
   * seconds. Bimodal, because the slow ones were queries that matched nothing.
   *
   * googlong alerts on parse_failed as markup drift, so every dialogue search
   * with no match was reported to them as this daemon's parser breaking.
   *
   * #results is the container the site renders whether or not it found
   * anything — confirmed against both a page with matches and a page without.
   * With it, no rows is an answer: ok, zero results, and the warning the caller
   * already gets. Section 2's rule runs both ways, and this was the other way.
   */
  const container = document.querySelector("#results");
  if (!container) return { sawContainer: false, results: [], candidates: 0 };

  const rows = [...container.querySelectorAll("tr")].filter((r) => r.querySelector("a.phrase"));
  if (rows.length === 0) return { sawContainer: true, results: [], candidates: 0 };

  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");

  const results = [];
  for (const row of rows) {
    const phrase = row.querySelector("a.phrase");
    const line = clean(phrase);
    if (!line) continue;

    // data-pk is "M<movieId>-<quoteId>"; the quote id is what a link needs.
    const pk = phrase.getAttribute("data-pk") || "";
    const quoteId = pk.includes("-") ? pk.slice(pk.lastIndexOf("-") + 1) : null;
    if (!quoteId) continue;

    // The card writes its own timestamp in milliseconds, which is better than
    // reparsing the HH:mm:ss it renders beside it.
    const params = phrase.getAttribute("data-params") || "";
    const ms = /(\\d+)/.exec(params);
    const timestampSec = ms ? Math.round(Number(ms[1]) / 100) / 10 : null;

    // "My Fair Lady (1964)" — the site's own heading for the result.
    const heading = clean(row.querySelector("small.title"));
    const yearMatch = /\\((\\d{4})\\)\\s*$/.exec(heading);
    const year = yearMatch ? Number(yearMatch[1]) : null;
    const film = row.getAttribute("data-title") || (yearMatch ? heading.slice(0, yearMatch.index).trim() : heading);

    // Present in the markup but empty on every row seen so far, so this says
    // null rather than "" and a consumer can tell "absent" from "blank".
    const imdb = (row.getAttribute("data-imdb") || "").trim();

    results.push({
      position: results.length + 1,
      url: "https://www.quodb.com/details/index.php?phrase_id=" + encodeURIComponent(quoteId),
      title: heading || film,
      snippet: line,
      // A year is not a date, and inventing the first of January would be
      // worse than saying nothing.
      publishedDate: null,
      extra: {
        film: film || null,
        year,
        imdbId: imdb || null,
        timestampSec,
        line,
        // Not on the card: the Context control fetches on hover. Filling this
        // would mean a second request per result, which this recipe does not do.
        context: [],
        // Neither of these is in the results markup.
        character: null,
        clipUrl: null,
      },
    });
  }

  // Every row carrying a phrase was a row this meant to read.
  return { sawContainer: true, results, candidates: rows.length };
})()`;

export const quodb: EngineRecipe = {
  id: "quodb",
  engine: "quodb",
  profile: "anon",
  describe: "quodb.com dialogue search across film and television subtitles",
  /**
   * quodb was the other half of the eleven timeouts on 7 September 2026. It
   * does declare a shell, so with room to finish its wait it can tell markup
   * drift from the site being down — which is the distinction googlong acts on,
   * and which a ten-second budget made unreachable.
   */
  budgetMs: 20_000,
  cadence: {
    /**
     * Slow on purpose. The site's tolerance is unknown, it is a small service,
     * and twelve searches an hour is far below what a person browsing it would
     * do. Worth revisiting only with evidence, and only downward in frequency
     * if there is any sign of strain.
     */
    minGapMs: 15_000,
    jitterMs: 3_000,
    perHour: 12,
    perDay: 100,
  },

  /** The query goes in the path, and the site renders results from it. */
  probe: "the rain in spain",

  url(request) {
    return `https://www.quodb.com/search/${encodeURIComponent(request.q)}`;
  },

  waitFor: ROW,
  /**
   * The search box: on the page whether or not a search found anything, so its
   * presence means the app rendered and its absence means nothing arrived.
   */
  shell: "#search_box",
  params: [],
  parser: PARSER,

  validate(params) {
    const allowed = new Set<string>();
    for (const key of Object.keys(params)) {
      throw new Error(
        `quodb takes no params; it does not know "${key}"` +
          (allowed.size ? ` (it takes ${[...allowed].join(", ")})` : ""),
      );
    }
    return {};
  },
};

registerEngine(quodb);
