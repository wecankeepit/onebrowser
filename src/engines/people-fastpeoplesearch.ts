import { nameKeyedRecipe, type NameKey } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

/** The site's slug function, from /js/app.js, as it was on 29 September 2026. */
export function fastPeopleSlug(fields: readonly string[]): string {
  return fields
    .map((field) =>
      encodeURIComponent(
        field
          .trim()
          .replace(/-+/g, "~")
          .replace(/,/g, " ")
          .trim()
          .replace(/\s+/g, "-")
          .replace(/-+/g, "-")
          .replace(/[^A-Za-z0-9-~']/g, ""),
      ),
    )
    .join("_")
    .toLowerCase();
}

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const text = document.body ? (document.body.textContent || "") : "";

  const cards = [...document.querySelectorAll('div.card[id][data-link]')];
  if (cards.length === 0) {
    const said = /No results found for/i.test(text) || /could not find any results/i.test(text);
    return { sawContainer: said, results: [], candidates: 0 };
  }

  // "Showing the top 1 results for W Buffett in Omaha, NE": what the site searched.
  const searched = /results for\\s+(.+?)\\s+in\\s+.+?\\s*\\.\\s*$/i.exec(
    (text.match(/Showing the top \\d+ results for[^.]*\\./i) || [""])[0]
  );
  // "Warren Buffett in Omaha, NE": what it says it was asked.
  const heading = /^(.*?)\\s+in\\s+/.exec(clean(document.querySelector("h1")));
  const widened = searched && heading
    ? searched[1].toLowerCase() !== heading[1].toLowerCase()
    : false;

  const section = (card, label) => {
    for (const h4 of card.querySelectorAll("h4")) {
      if (clean(h4).replace(/:$/, "").toLowerCase() === label) return h4.parentElement;
    }
    return null;
  };
  const links = (block) => (block ? [...block.querySelectorAll("a")].map(clean).filter(Boolean) : []);

  const results = [];
  for (const card of cards) {
    let url = null;
    try { url = new URL(card.getAttribute("data-link") || "", location.href).toString(); } catch { url = null; }
    if (!url) continue;
    const name = clean(card.querySelector(".card-title .larger"));
    if (!name) continue;

    // "Age 93 • Arlington, MA"
    const line = clean(card.querySelector(".card-title .grey"));
    const age = /Age\\s+(\\d{1,3})/.exec(line);
    const place = line.includes("\\u2022") ? line.slice(line.indexOf("\\u2022") + 1).trim() : null;

    results.push({
      position: results.length + 1,
      // The card's own detail link. Not navigated to.
      url,
      title: name,
      snippet: [line, ...links(section(card, "past addresses"))].filter(Boolean).join(" · "),
      publishedDate: null,
      extra: {
        recordId: card.getAttribute("id"),
        recordType: null,
        bornMonthYear: null,
        age: age ? Number(age[1]) : null,
        livesIn: place || null,
        // The card shows a city and state for each; the street is only in a tooltip, and is not taken.
        livedIn: links(section(card, "past addresses")),
        relatives: links(section(card, "relatives")),
        relativesTruncated: false,
        // False when the site says it searched for something other than the name asked.
        exactMatch: widened ? false : null,
      },
    });
  }

  return { sawContainer: true, results, candidates: cards.length };
})()`;

export const fastpeoplesearch = nameKeyedRecipe({
  id: "people_fastpeoplesearch",
  engine: "people_search",
  describe: "fastpeoplesearch.com people search by name, optionally a place",
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },
  place: "optional",

  url(name: NameKey) {
    const fields = [`${name.first} ${name.last}`, ...(name.place ? [name.place] : [])];
    return `https://www.fastpeoplesearch.com/name/${fastPeopleSlug(fields)}`;
  },

  /** "No results found for …" arrives with a 404; see EngineRecipe.answersStatus. */
  answersStatus: [404],

  /** The name search box, on the results page and the empty one alike. */
  shell: "form#form-search-name",
  parser: PARSER,
  probe: { first: "Warren", last: "Buffett", place: "Omaha, NE" },
});

registerEngine(fastpeoplesearch);
