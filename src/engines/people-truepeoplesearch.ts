import { nameKeyedRecipe, queryForName } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const text = document.body ? (document.body.textContent || "") : "";

  /**
   * Can a person see this card? Chrome answers from the layout; an engine
   * without checkVisibility (jsdom) has none, so the declared ways of hiding
   * are read instead — which is how the captured trap card is hidden.
   */
  const shown = (el) => {
    if (el.closest('.d-none, [hidden], [style*="display: none"], [style*="display:none"]')) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true })) return false;
    return true;
  };

  const cards = [...document.querySelectorAll("div.card-summary[data-detail-link]")].filter(shown);
  if (cards.length === 0) {
    const said = /We could not find any records/i.test(text) || /\\b0\\s+records\\s+found\\b/i.test(text);
    return { sawContainer: said, results: [], candidates: 0 };
  }

  /**
   * The card's labelled lines. Two layouts were seen: "Age N • City, ST" on one
   * line, and "Lives in" as a label of its own. Both are read, the label winning.
   */
  const cut = (part) => /(\\u2026|\\.\\.\\.)$/.test(part);
  const list = (value) =>
    (value || "").split(",").map((p) => p.trim()).filter((p) => p.length > 0 && !cut(p));

  const results = [];
  for (const card of cards) {
    const link = card.getAttribute("data-detail-link") || "";
    let url = null;
    try { url = new URL(link, location.href).toString(); } catch { url = null; }
    if (!url) continue;
    const recordId = link.slice(link.lastIndexOf("/") + 1) || null;

    const name = clean(card.querySelector(".content-header"));
    if (!name) continue;

    const fields = new Map();
    for (const label of card.querySelectorAll(".content-label")) {
      const key = clean(label).toLowerCase();
      const value = label.nextElementSibling;
      if (key && value && !fields.has(key)) fields.set(key, clean(value));
    }

    // "Age 82 • Knoxville, TN": the age and the place are the first two values
    // on the line that opens with the word Age.
    let age = null;
    let place = null;
    for (const line of card.querySelectorAll("div")) {
      if (!/^Age\\b/.test(clean(line))) continue;
      const values = [...line.querySelectorAll(".content-value")].map(clean);
      if (/^\\d{1,3}$/.test(values[0] || "")) age = Number(values[0]);
      if (values[1]) place = values[1];
      break;
    }

    const related = fields.get("related to") || "";
    results.push({
      position: results.length + 1,
      // The card's own detail link. Not navigated to; see this file's header.
      url,
      title: name,
      snippet: clean(card.querySelector(".col-md-8") || card),
      publishedDate: null,
      extra: {
        recordId,
        // Not on the card.
        recordType: null,
        // The card gives an age, not a birth month.
        bornMonthYear: null,
        age,
        livesIn: fields.get("lives in") || place,
        livedIn: list(fields.get("used to live in")),
        relatives: list(related),
        relativesTruncated: /(\\u2026|\\.\\.\\.)\\s*$/.test(related.trim()),
        // The page does not say whether it widened the search.
        exactMatch: null,
      },
    });
  }

  return { sawContainer: true, results, candidates: cards.length };
})()`;

export const truepeoplesearch = nameKeyedRecipe({
  id: "people_truepeoplesearch",
  engine: "people_search",
  describe: "truepeoplesearch.com people search by name, optionally a place",
  // The tier list's aggregator numbers; perDay as accepted for familytreenow.
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },
  place: "optional",

  url(name) {
    const url = new URL("https://www.truepeoplesearch.com/results");
    // One field for the whole name, as the site's form has it.
    url.searchParams.set("name", queryForName({ first: name.first, last: name.last }));
    if (name.place) url.searchParams.set("citystatezip", name.place);
    return url.toString();
  },

  /** The site's search form: on the results page and the zero page alike. */
  shell: 'form[action="/results"]',
  parser: PARSER,
  probe: { first: "Warren", last: "Buffett", place: "Omaha, NE" },
});

registerEngine(truepeoplesearch);
