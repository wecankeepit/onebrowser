/**
 * findagrave.com memorial search — `obituary_search` on the name-keyed
 * template, contract §4.7, M29 Tier 1.
 *
 * Read off captures taken on `anon` on 29 September 2026 with
 * scripts/capture-page.mjs (background tab; no focus row, challenge or
 * notification for any of them):
 *
 *   `/`                                                  200, Cloudflare, no challenge
 *   `/memorial/search?firstname=…&lastname=…` (public)    200, "21 matching records found", 20 on the page
 *   the same, for a name belonging to nobody               200, "No matches found for …"
 *
 * **The URL is the site's own form.** `#memorialNewSearchForm` is a GET with no
 * action whose fields are `firstname`, `lastname`, `location` and thirty more;
 * the page's schema.org `SearchAction` names `/memorial/search` as the target.
 * A caller's `place` goes in as `location`, the form's free-text place box, and
 * was not itself captured: the capture searched by name alone.
 *
 * **The site marks public figures.** A memorial it calls famous carries
 * `.icon-famous` ("Famous Memorial"), and the capture's first row, the public
 * figure searched for, is one. `extra.famous` is that mark, the site's word; the
 * other nineteen rows were private people, some dead a century, and the fixture
 * replaces every one of them.
 *
 * **Dates are what the stone says, in eight shapes.** Measured on the capture:
 * full dates on either side, a month and year, a bare year, "unknown", and a day
 * and month with no year. A full date becomes ISO; a year stands as a year;
 * anything less is null rather than a guess.
 *
 * **Only the first page.** The results page carries no `page=` link — further
 * rows load by script — so page 2 was not measured and this recipe sends no
 * page parameter rather than one it guessed.
 *
 * The site does not say, per row, whether a match is exact (the capture's rows
 * include "Antonina" for "Antonin"), so `exactMatch` is null.
 */
import { nameKeyedRecipe } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

const CARD = 'div.memorial-item[id^="sr-"]';

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const text = document.body ? (document.body.textContent || "") : "";

  const cards = [...document.querySelectorAll('${CARD}')];
  if (cards.length === 0) {
    const said = /No matches found for/i.test(text) || /\\b0 matching records found\\b/i.test(text);
    return { sawContainer: said, results: [], candidates: 0 };
  }

  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  /** One side of "11 Mar 1936 – 13 Feb 2016": a date, a year, or nothing. */
  const side = (value) => {
    const v = (value || "").trim();
    let m = /^(\\d{1,2}) ([A-Z][a-z]{2}) (\\d{4})$/.exec(v);
    if (m && MONTHS[m[2]]) {
      return { year: Number(m[3]), date: m[3] + "-" + String(MONTHS[m[2]]).padStart(2, "0") + "-" + m[1].padStart(2, "0") };
    }
    m = /(?:^|\\s)(\\d{4})$/.exec(v);
    return { year: m ? Number(m[1]) : null, date: null };
  };

  const results = [];
  for (const card of cards) {
    const link = card.querySelector('a[href^="/memorial/"]');
    if (!link) continue;
    let url = null;
    try { url = new URL(link.getAttribute("href") || "", location.href).toString(); } catch { url = null; }
    if (!url) continue;
    const id = /\\/memorial\\/(\\d+)\\//.exec(new URL(url).pathname);

    const name = clean(card.querySelector("h2.name-grave i"));
    if (!name) continue;
    const span = clean(card.querySelector("b.birthDeathDates")).split(/\\s+[\\u2013-]\\s+/);
    const born = side(span[0]);
    const died = side(span[1]);

    const cemetery = clean(card.querySelector('form[action^="/cemetery/"] button')) || null;
    const places = [...card.querySelectorAll("p.addr-cemet")];
    const plotLine = places.find((p) => /Plot info:/.test(clean(p)));
    const place = places.find((p) => p !== plotLine);

    results.push({
      position: results.length + 1,
      // The memorial page. Not navigated to.
      url,
      title: name,
      snippet: [clean(card.querySelector("b.birthDeathDates")), cemetery, clean(place)].filter(Boolean).join(" · "),
      publishedDate: null,
      extra: {
        recordId: id ? id[1] : null,
        bornYear: born.year,
        diedYear: died.year,
        birthDate: born.date,
        deathDate: died.date,
        publishers: [],
        obituaryCount: null,
        cemetery,
        // "Fairfax County,Virginia" as the card writes it; commas given their space.
        cemeteryPlace: place ? clean(place).replace(/,(?=\\S)/g, ", ") : null,
        plot: plotLine ? clean(plotLine.querySelector("strong")) || null : null,
        // The site's own mark for a public figure's memorial.
        famous: card.querySelector(".icon-famous") !== null,
        // Not stated per row by the site.
        exactMatch: null,
      },
    });
  }

  return { sawContainer: true, results, candidates: cards.length };
})()`;

export const findagrave = nameKeyedRecipe({
  id: "obituary_findagrave",
  engine: "obituary_search",
  describe: "findagrave.com memorial search by name, optionally a place",
  // As for legacy.com: the aggregators' 10 s and 12 an hour until ruled otherwise.
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },
  place: "optional",

  url(name) {
    const url = new URL("https://www.findagrave.com/memorial/search");
    url.searchParams.set("firstname", name.first);
    url.searchParams.set("lastname", name.last);
    if (name.place) url.searchParams.set("location", name.place);
    return url.toString();
  },

  /** Server-rendered: the rows are in the document that arrives. */
  shell: "form#memorialNewSearchForm",
  parser: PARSER,
  probe: { first: "Antonin", last: "Scalia" },
});

registerEngine(findagrave);
