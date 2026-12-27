import { nameKeyedRecipe } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

/**
 * The parser.
 *
 * Label-keyed rather than position-keyed: the card is a two-column nested
 * table whose left cell is the site's own word for the field. Rows arrive more
 * than once per card — the markup carries a second copy inside a
 * `hidden-xs hidden-sm hidden-md hidden-lg` block for print — so the first
 * value for a label wins and the duplicate is ignored rather than counted.
 */
const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const text = document.body ? (document.body.textContent || "") : "";

  const table = document.querySelector("#summaryResults");
  if (!table) {
    /**
     * The site's own zero, in its own words, in two places. Either is enough;
     * both are checked because a redesign is more likely to change one.
     */
    const said = /\\b0\\s+Records\\s+for\\b/i.test(text) || /No\\s+records\\s+found/i.test(text);
    return { sawContainer: said, results: [], candidates: 0 };
  }

  /**
   * Page-level, and true of every row beneath it. The site prints this when it
   * has widened the search, which on the capture it did for a name in its own
   * city.
   */
  const expanded = /couldn['\\u2019]?t find any exact matches/i.test(text);

  const rows = [...table.querySelectorAll(":scope > tbody > tr")];
  const results = [];
  for (const row of rows) {
    const link = row.querySelector("a.summary-detail-link[data-perma-link]");
    if (!link) continue;
    const perma = link.getAttribute("data-perma-link") || "";
    if (!perma) continue;

    let url = null;
    try { url = new URL(perma, location.href).toString(); } catch { url = null; }
    if (!url) continue;
    const recordId = perma.slice(perma.lastIndexOf("/") + 1) || null;

    const card = row.querySelector("table.table-nested");
    const fields = new Map();
    if (card) {
      for (const line of card.querySelectorAll("tr")) {
        const cells = line.querySelectorAll("td");
        if (cells.length < 2) continue;
        const label = clean(cells[0]).replace(/:\\s*$/, "").toLowerCase();
        if (!label || fields.has(label)) continue;   // first copy wins
        fields.set(label, clean(cells[1]));
      }
    }

    const name = fields.get("name") || "";
    if (!name) continue;

    /**
     * "Prosper TX, Dallas TX, Sarasota FL" and "Joyous Buffett, Karin Buffett, …".
     *
     * A trailing entry the site cut short — "Marcus Buff..." — is dropped
     * rather than published: half a name is not a name, and a consumer that
     * matched on it would match the wrong person. That the list was cut is
     * reported separately, so nothing is lost but the fragment.
     */
    const cut = (part) => /(\\u2026|\\.\\.\\.)$/.test(part);
    const list = (value) =>
      (value || "")
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && !cut(part));

    const related = fields.get("related") || "";
    const ageText = fields.get("age") || "";
    const age = /^\\d{1,3}$/.test(ageText) ? Number(ageText) : null;

    results.push({
      position: results.length + 1,
      // The card's own permalink. Not navigated to; see this file's header.
      url,
      title: name,
      // The card as it reads, whitespace collapsed. The structured version of
      // the same thing is in extra; this is what the site put on the page.
      snippet: clean(card),
      // A public record has no publication date, and inventing one would be
      // worse than saying nothing.
      publishedDate: null,
      extra: {
        recordId,
        // "People Records" on every row of the capture; kept because the same
        // results page serves census, death and marriage rows on other filters.
        recordType: clean(link) || null,
        // "Apr 1997" — a month and a year, which is what the site publishes.
        // Not turned into a date: the day is not there to know.
        bornMonthYear: fields.get("born") || null,
        age,
        livesIn: fields.get("lives in") || null,
        livedIn: list(fields.get("lived")),
        relatives: list(related),
        // The markup itself ends the list with an ellipsis; the rest is behind
        // a detail page this recipe does not fetch.
        relativesTruncated: /(\\u2026|\\.\\.\\.)\\s*$/.test(related.trim()),
        // Page-level, repeated per row on purpose: false means this row is a
        // person with the name asked for, not the person asked for.
        exactMatch: !expanded,
      },
    });
  }

  // Every top-level row was one this meant to read, whether or not it read.
  return { sawContainer: true, results, candidates: rows.length };
})()`;

export const familytreenow = nameKeyedRecipe({
  id: "people_familytreenow",
  engine: "people_search",
  describe: "familytreenow.com people search by first and last name, optionally a place",

  /**
   * The tier list's number for the aggregators: a ten second gap and twelve an
   * hour, against four seconds and twenty for the rest of Tier 1. `perDay` is
   * **not** in the tier list and is this side's proposal — twelve an hour would
   * permit 288, and a hundred is well under what the gap already allows while
   * being more than a day of lead work would ask for.
   */
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },

  place: "optional",

  url(name) {
    const url = new URL("https://www.familytreenow.com/search/genealogy/results");
    // The names the site's own form submits, capitalised as it capitalises them.
    url.searchParams.set("first", name.first);
    url.searchParams.set("last", name.last);
    if (name.place) url.searchParams.set("citystatezip", name.place);
    return url.toString();
  },

  /**
   * The search form, which is on the results page and on the zero page alike —
   * measured on both captures. Its presence means the site rendered; its
   * absence means something else arrived.
   */
  shell: 'form[action="/search/genealogy/results"]',

  /**
   * Server-rendered: the results are in the document that arrives, so there is
   * nothing to wait for and no box to type in. No `waitFor`, no `drive`.
   */
  parser: PARSER,

  /**
   * The weekly probe's name, and the one both captures were taken under: a
   * public figure, in the city he is publicly associated with. §7's rule and
   * the owner's rail agree — never the owner, never a private person.
   */
  probe: { first: "Warren", last: "Buffett", place: "Omaha, NE" },
});

registerEngine(familytreenow);
