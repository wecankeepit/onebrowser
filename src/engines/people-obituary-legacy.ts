import { nameKeyedRecipe, queryForName } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

const CARD = 'article[data-sentry-component="ResultCard"], article[data-component="PersonCardContainer"]';

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const text = document.body ? (document.body.textContent || "") : "";

  const cards = [...new Set(document.querySelectorAll('${CARD}'))];
  if (cards.length === 0) {
    const said = /couldn.t find any results for your search/i.test(text) || /No results found/i.test(text);
    return { sawContainer: said, results: [], candidates: 0 };
  }

  const results = [];
  for (const card of cards) {
    const link = card.querySelector('a[href*="/person/"]');
    if (!link) continue;
    let url = null;
    try { url = new URL(link.getAttribute("href") || "", location.href).toString(); } catch { url = null; }
    if (!url) continue;
    const id = /-(\\d+)\\/?$/.exec(new URL(url).pathname);

    // The link holds the name, then "1936 - 2016", then the excerpt.
    const heading = link.querySelector("div > div");
    const name = clean(heading);
    if (!name) continue;
    const years = /(\\d{4})\\s*-\\s*(\\d{4})/.exec(clean(link.querySelector("span")));
    const excerpt = link.querySelector("p");

    const publishers = [...card.querySelectorAll('[role="region"] a span')].map(clean).filter(Boolean);
    const count = /(\\d+)\\s+Obituar(?:y|ies)/i.exec(clean(card.querySelector("button")));

    results.push({
      position: results.length + 1,
      // The site's person page. Not navigated to.
      url,
      title: name,
      snippet: clean(excerpt),
      // An obituary's publication date is not on the card; the years are a life.
      publishedDate: null,
      extra: {
        recordId: id ? id[1] : null,
        bornYear: years ? Number(years[1]) : null,
        diedYear: years ? Number(years[2]) : null,
        // The card gives years only.
        birthDate: null,
        deathDate: null,
        // Who published an obituary: newspapers and funeral homes, by name.
        publishers: [...new Set(publishers)],
        obituaryCount: count ? Number(count[1]) : null,
        // Not on the card: a grave is findagrave's subject, not legacy's.
        cemetery: null,
        cemeteryPlace: null,
        plot: null,
        famous: null,
        // The site's own split: its featured results_exact card, or a suggestion.
        exactMatch: !card.matches('[data-component="PersonCardContainer"]'),
      },
    });
  }

  return { sawContainer: true, results, candidates: cards.length };
})()`;

export const legacyObituaries = nameKeyedRecipe({
  id: "obituary_legacy",
  engine: "obituary_search",
  describe: "legacy.com obituary search by name",
  // The tier list gives obituary hosts no aggregator figure; Tier 1's default is
  // 4 s and 20 an hour. Held to the aggregators' 10 s and 12 until the manager
  // rules, since these are people records all the same.
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },
  place: "unused",

  url(name) {
    const url = new URL("https://www.legacy.com/obituaries/search");
    url.searchParams.set("query", queryForName({ first: name.first, last: name.last }));
    return url.toString();
  },

  /**
   * The results region renders on both captures, with cards and without. The
   * page is server-rendered with the app's state, so its cards are in the
   * document; this waits for the region either way.
   */
  waitFor: '[data-sentry-component="ResultsPanel"]',
  /** The page's own search box, on both captures. */
  shell: 'input[name="keyword"]',
  parser: PARSER,
  budgetMs: 20_000,
  probe: { first: "Antonin", last: "Scalia" },
});

registerEngine(legacyObituaries);
