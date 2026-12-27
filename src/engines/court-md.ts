/**
 * Maryland Judiciary Case Search by party name — `court_search`, M29 Tier 3.
 *
 * node2bio's `court_search { last, first, state }` for the state the record
 * names; this is Maryland's instance, on the judiciary's own portal. Captured
 * on `anon` on 29 September 2026 in background tabs (no focus row, challenge or
 * notification for any of them), a public figure as the query:
 *
 *   /casesearch/                       the agreement, "I Agree" its only control
 *   Party Name Search, Lawrence Hogan  "58 items found, displaying 1 to 25."
 *   a name belonging to nobody         the API answers 400; the page shows "Data not found"
 *
 * **The agreement, accepted by the owner.** The portal shows the Maryland
 * Rules on Access to Court Records and a disclaimer, and "By clicking 'I Agree'
 * you indicate that you understand and accept the conditions stated above."
 * Accepting terms is the owner's, so the court search stopped there; on 29
 * September 2026 it was accepted, by name. The
 * recipe's first step is that click, on every run, under that acceptance and
 * no other: `AGREEMENT` records it, and a test holds the step to it. A second
 * agreement, a captcha, or a per-session token a run would have to keep is not
 * covered and stops the recipe (a step that does not find its control fails).
 *
 * **A single-page app.** The agreement, the form and the results are one React
 * page, and the address changes without a navigation, so every step waits for
 * the control the next one needs rather than for a postback. The site loads
 * DataDome's script; no DataDome check was shown to any of the captures, and
 * the daemon's own classification is what would see one.
 *
 * **One request, one page.** The grid shows 25 rows; the count the site states
 * is `candidates`, and later pages are further clicks one request does not make.
 * A row is a party in a case: its case number, the name as the court records it,
 * the party's role, the court, the case type and status, the filing date and
 * the caption. Each case number links to the case's own page, which is the
 * row's `url` and is not opened.
 *
 * **The site's own "none".** A search with no answer is an HTTP 400 from the
 * portal's API and an alert on the form, "Data not found: CaseSearch will only
 * display results for cases that exist and for which the case's existence or a
 * person's identity is not protected information…". The alert serves every
 * error, so only that message is read as an empty answer; any other is not an
 * answer at all.
 *
 * The site matches the first name as given and says nothing about how, so
 * `exactMatch` is null.
 */
import { nameKeyedRecipe } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

/** Whose acceptance the first step clicks under, and of what. */
export const AGREEMENT = {
  portal: "https://casesearch.courts.state.md.us/casesearch/",
  control: 'button:has-text("I Agree")',
  accepted: "2026-09-29",
  by: "the owner, directly to worker two: \"yes, accept it\"",
  terms:
    "the Maryland Rules on Access to Court Records and the Judiciary's disclaimer: " +
    "\"By clicking 'I Agree' you indicate that you understand and accept the conditions stated above.\"",
} as const;

/** The site's words for "nobody by that name", inside its "Data not found" alert. */
const NONE_MESSAGE = "will only display results for cases that exist";

/**
 * The grid's last row, or the "Data not found" alert.
 *
 * Not the first row: the grid draws its rows over a few hundred milliseconds,
 * and a parser run on the first one read 3 of 25, with every caption still
 * empty (measured, 29 September 2026). The grid marks the page's last row
 * `MuiDataGrid-row--lastVisible` once it is drawn, as it did on row 25 of 25.
 */
const LAST_ROW = 'div[role="row"].MuiDataGrid-row--lastVisible';
const ANSWERED = `${LAST_ROW}, div[role="alert"][aria-label="Data not found"]`;

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\u00a0/g, " ").replace(/\\s+/g, " ").trim() : "");
  // "9/28/2026" -> "2026-09-28"; anything less than a whole date is left as it was.
  const iso = (text) => {
    const m = /^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})$/.exec(text);
    return m ? m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0") : null;
  };
  const text = document.body ? (document.body.textContent || "").replace(/\\s+/g, " ") : "";

  const rows = [...document.querySelectorAll('div[role="row"][data-rowindex]')];
  // A grid still drawing is not an answer: a part of it would read as all of it.
  if (rows.length > 0 && !document.querySelector(${JSON.stringify(LAST_ROW)})) {
    return { sawContainer: false, results: [], candidates: rows.length };
  }
  if (rows.length > 0) {
    // "58 items found, displaying 1 to 25." or "One item found."
    const stated = /(\\d[\\d,]*) items found/.exec(text);
    const total = stated ? Number(stated[1].replace(/,/g, "")) : /One item found/.test(text) ? 1 : rows.length;
    const results = [];
    for (const row of rows) {
      const cell = (field) => row.querySelector('[data-field="' + field + '"]');
      const link = cell("caseNumber") && cell("caseNumber").querySelector("a[href]");
      const caseNumber = clean(cell("caseNumber"));
      const name = clean(cell("fullName"));
      if (!caseNumber || !name) continue;
      let url = null;
      try { url = link ? new URL(link.getAttribute("href"), location.href).toString() : null; } catch { url = null; }
      const caption = clean(cell("title")) || null;
      const court = clean(cell("locationName")) || null;
      const caseType = clean(cell("caseType")) || null;
      const filed = clean(cell("filingDate"));
      const born = /^(\\d{2})\\/(\\d{4})$/.exec(clean(cell("dateOfBirthStr")));
      results.push({
        position: results.length + 1,
        // The case's own page. Not navigated to.
        url: url || location.href,
        title: name,
        snippet: [caption, caseType, court, filed].filter(Boolean).join(" · "),
        publishedDate: iso(filed),
        extra: {
          caseNumber,
          partyType: clean(cell("partyTypeDisplay")) || null,
          court,
          caseType,
          caseStatus: clean(cell("caseStatus")) || null,
          filingDate: iso(filed) || filed || null,
          caption,
          // "MM/YYYY", as the court shows it, as year and month.
          bornMonthYear: born ? born[2] + "-" + born[1] : null,
          // The site does not say how it matched the first name.
          exactMatch: null,
        },
      });
    }
    return { sawContainer: true, results, candidates: total };
  }

  const alert = document.querySelector('div[role="alert"][aria-label="Data not found"]');
  if (alert && clean(alert).includes(${JSON.stringify(NONE_MESSAGE)})) {
    return { sawContainer: true, results: [], candidates: 0 };
  }
  return { sawContainer: false, results: [], candidates: 0 };
})()`;

export const courtMd = nameKeyedRecipe({
  id: "court_search_md",
  engine: "court_search",
  describe: "Maryland Judiciary Case Search by party name (a person), the agreement accepted by the owner",
  // The judiciary's own system: the same gentle cadence as SDAT and the Board.
  cadence: { minGapMs: 15_000, jitterMs: 3_000, perHour: 12, perDay: 100 },
  place: "unused",
  url: () => AGREEMENT.portal,
  drive: {
    submit: "enter",
    steps: [
      // The owner's acceptance, 29 September 2026; see AGREEMENT.
      { click: AGREEMENT.control, waitFor: "#inquiry-search-tab-1" },
      { click: "#inquiry-search-tab-1", waitFor: "#lastName" },
      { fill: "#firstName", param: "first" },
      { fill: "#lastName", param: "last" },
      { click: '[role="tabpanel"]:not([hidden]) form button[type="submit"]', waitFor: ANSWERED },
    ],
  },
  waitFor: ANSWERED,
  parser: PARSER,
  budgetMs: 30_000,
  // No probe: Tier 3 never runs on its own. Ruled 29 September 2026.
});

registerEngine(courtMd);
