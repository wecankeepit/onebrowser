/**
 * Tribute Archive (formerly ObitTree) obituary search — `obituary_search`, M29.
 *
 * The third obituary host, and the one the step list and `choose` were built
 * for. Measured on `anon` on 29 September 2026 in background tabs (no focus
 * row, challenge or notification for any of them):
 *
 *   /                                   the form: first, last, and a state picked from a list
 *   Huey Long, Ohio, Advanced search    /obituaries/search: 2 cards, both the public figure
 *   Antonin Scalia, Virginia            /obituaries/search: "Search No Result"
 *   /obituaries/search?…&state=… typed  404, with or without the state: the form is the only way in
 *
 * **The form.** The state is an app-select dropdown, 81 buttons (Canada's
 * provinces, the US states and territories, Australia's), no filter box and no
 * `<select>`, and the form will not search without one. So `place` is
 * required, is one of those 81 in the site's spelling, and is pressed with
 * `choose`. Both name boxes take typed input (ng-dirty); an earlier capture's
 * "pristine" last name was the capture script's value setter, not the site.
 *
 * **Advanced search, never the primary button.** The primary "Search obituary"
 * stays on `/` and draws into the home page's "Recent Obituaries" list, which
 * before a search holds strangers. "Advanced search" routes to the search page,
 * `app-obituaries-filter`, which the parser requires.
 *
 * **The stale list, and why this recipe settles and checks.** A 20 ms timeline
 * after submit: at 84 ms the search page is up, titled for the state, holding
 * the home page's 18 recent obituaries — strangers; at 646 ms the 2 real results
 * replace them. The spinner stays hidden throughout, and nothing measured tells
 * the two apart. So the last step waits for the search's own data request
 * (`SEARCH_API`, 860 ms in the live run), the recipe waits for the parser's
 * answer to hold still (`settleMs`), and the parser refuses any list with a
 * card whose name lacks the last name searched, read from the page's own
 * address: "stale list" is `parse_failed`, never an answer. The same check
 * guards "no result", which the stale list precedes too. Live, with all three:
 * the parser refused 18 of 18 at 175 ms, read the 2 records at 903 ms, and the
 * answer had held still by 2 458 ms.
 *
 * **No probe.** The public figure's obituary is a funeral home's page on a
 * stranger's behalf, not a site's own record; nothing checks it weekly.
 */
import { nameKeyedRecipe } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

/** The site's own state list, in its order and spelling, read from the open picker. */
export const TRIBUTE_PLACES = [
  "Alberta", "British Columbia", "Manitoba", "New Brunswick", "Newfoundland and Labrador", "Northwest Territories",
  "Nova Scotia", "Nunavut", "Ontario", "Prince Edward Island", "Quebec", "Saskatchewan",
  "Yukon", "Alabama", "Alaska", "Arizona", "Arkansas", "American Samoa",
  "California", "Colorado", "Connecticut", "Delaware", "Florida", "Georgia",
  "Guam", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa",
  "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts",
  "Michigan", "Minnesota", "Missouri", "Northern Mariana Islands", "Mississippi", "Montana",
  "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico", "New York",
  "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon", "Pennsylvania",
  "Puerto Rico", "Palau", "Rhode Island", "South Carolina", "South Dakota", "Tennessee",
  "Texas", "Utah", "Virginia", "Virgin Islands", "Vermont", "Washington DC",
  "Washington", "West Virginia", "Wisconsin", "Wyoming", "Australian Capital Territory", "New South Wales",
  "Queensland", "South Australia", "Western Australia", "Tasmania", "Northern Territory", "Norfolk Island",
  "Christmas Island", "Victoria", "Cocos Island",
] as const;

/** The site's search API, as the live run's network log showed it (29 September 2026). */
export const SEARCH_API = "https://api.secure.tributecenteronline.com/archiveapi/obituarysearch/";

/** A card on the search page, or its "no result". Both only under the search page's filter. */
const ANSWERED = [
  "app-obituaries-filter app-obituary-list-item a.card[href]",
  "app-obituaries-filter app-obituaries-list .no-result",
].join(", ");

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const page = document.querySelector("app-obituaries-filter");
  // The home page draws results into its recent list too; that page is never read.
  if (!page) return { sawContainer: false, results: [], candidates: 0 };
  const list = page.querySelector("app-obituaries-list");
  const cards = [...page.querySelectorAll("app-obituary-list-item a.card[href]")];
  if (cards.length === 0) {
    return { sawContainer: !!(list && list.querySelector(".no-result")), results: [], candidates: 0 };
  }

  // The last name the site searched, from its own address.
  const searched = (new URLSearchParams(location.search).get("lastname") || "").replace(/\\s+/g, " ").trim().toLowerCase();
  if (!searched) {
    return { sawContainer: true, results: [], candidates: cards.length, refused: "stale list: the page does not say which last name it searched" };
  }
  const strangers = cards.filter((card) => !clean(card.querySelector('span[itemprop="name"]')).toLowerCase().includes(searched));
  if (strangers.length > 0) {
    return { sawContainer: true, results: [], candidates: cards.length,
      refused: "stale list: " + strangers.length + " of " + cards.length + " cards do not carry the last name searched" };
  }

  const results = [];
  for (const card of cards) {
    let url = null;
    try { url = new URL(card.getAttribute("href"), location.href).toString(); } catch { url = null; }
    const name = clean(card.querySelector('span[itemprop="name"]'));
    if (!url || !name) continue;
    const id = /\\/obituaries\\/(\\d+)\\//.exec(new URL(url).pathname + "/");
    // "09/10/1935", month first.
    const died = /^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/.exec((card.querySelector('time[itemprop="deathDate"]') || { getAttribute: () => "" }).getAttribute("datetime") || "");
    const home = clean(card.querySelector("p.fhName")) || null;
    results.push({
      position: results.length + 1,
      // The obituary's own page. Not navigated to.
      url,
      title: name,
      snippet: [clean(card.querySelector('time[itemprop="deathDate"]')), home].filter(Boolean).join(" · "),
      publishedDate: null,
      extra: {
        recordId: id ? id[1] : null,
        bornYear: null,
        diedYear: died ? Number(died[3]) : null,
        birthDate: null,
        deathDate: died ? died[3] + "-" + died[1] + "-" + died[2] : null,
        // The funeral home that published it.
        publishers: home ? [home] : [],
        obituaryCount: null,
        cemetery: null,
        cemeteryPlace: null,
        plot: null,
        // The site marks no one as a public figure.
        famous: null,
        // Not stated by the site.
        exactMatch: null,
      },
    });
  }
  return { sawContainer: true, results, candidates: cards.length };
})()`;

export const tributearchive = nameKeyedRecipe({
  id: "obituary_tributearchive",
  engine: "obituary_search",
  describe: "tributearchive.com obituary search by name and a state, province or territory from its list",
  // The obituary hosts' 10 s and 12 an hour.
  cadence: { minGapMs: 10_000, jitterMs: 2_000, perHour: 12, perDay: 100 },
  place: "required",
  places: TRIBUTE_PLACES,
  url: () => "https://www.tributearchive.com/",
  drive: {
    submit: "enter",
    steps: [
      { click: "app-select button.select-elemetn-btn", waitFor: "app-select .dropdown-menu .dropdown-item" },
      { choose: "app-select .dropdown-menu .dropdown-item", param: "place" },
      { fill: 'input[formcontrolname="firstname"]', param: "first" },
      { fill: 'input[formcontrolname="lastname"]', param: "last" },
      // "Advanced search"; the primary button draws into the home page's recent list.
      // The search's own data request, measured at 860 ms; the page is redrawn after it.
      { click: "form button.btn-outline-primary", response: SEARCH_API, waitFor: ANSWERED },
    ],
  },
  waitFor: ANSWERED,
  // The stale list held for about 560 ms; three times that, then the parser's own check.
  settleMs: 1_500,
  parser: PARSER,
  budgetMs: 30_000,
});

registerEngine(tributearchive);
