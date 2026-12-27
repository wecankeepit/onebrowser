/**
 * Maryland Board of Physicians practitioner search — `license_search`, M29 Tier 3.
 *
 * The first name-keyed Tier 3 portal in the owner's state. Captured on
 * `anon` on 29 September 2026 in background tabs, a public figure as the query (a made-up
 * name stands for them below; no focus row, challenge or notification for any of the three):
 *
 *   /bpqapp/                        the form: last name or licence number; no disclaimer
 *   last name "Sample"              a list to choose from: "D0000000-Alex B Sample"
 *   a last name belonging to nobody "Practitioner name not found!"
 *
 * **The site takes a last name only**, partial allowed ("Smi" finds Smith), and
 * no first name. The template's `first` is still required — it is how node2bio
 * names a person — and goes into the derived query and back to the caller, but
 * is never typed, and nothing here compares it to the rows: `exactMatch` is
 * null, since the site does not say.
 *
 * **One request, one list.** Each practitioner's profile is a further "Get
 * Profile" postback per person, which one request does not make; a row carries
 * what the list shows, the licence number and the name as the Board writes it.
 *
 * The Board's own office address in the page footer is removed from the
 * fixtures: its postal code is in the owner's marker file, and a postal code
 * is never allowed in a fixture however public its source. The parser never
 * reads the footer.
 */
import { nameKeyedRecipe } from "./name-keyed.ts";
import { registerEngine } from "./index.ts";

/** A list of practitioners, or the site's own "not found". */
const ANSWERED = 'select#listbox_Names, span#msgName:not(:empty)';

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const portal = "https://www.mbp.state.md.us/bpqapp/";
  const list = document.querySelector("select#listbox_Names");
  if (list) {
    const options = [...list.options];
    const results = [];
    for (const option of options) {
      // "D0000000-Alex B Sample": the licence number, a hyphen, the name.
      const licence = (option.value || "").trim();
      const text = clean(option);
      const name = text.startsWith(licence + "-") ? text.slice(licence.length + 1).trim() : text;
      if (!licence || !name) continue;
      results.push({
        position: results.length + 1,
        // A profile opens by postback; the search page is the only address.
        url: portal,
        title: name,
        snippet: "Maryland Board of Physicians, licence " + licence,
        publishedDate: null,
        extra: {
          licenseNumber: licence,
          board: "Maryland Board of Physicians",
          state: "MD",
          // The site does not say; the caller has the first name it asked with.
          exactMatch: null,
        },
      });
    }
    return { sawContainer: true, results, candidates: options.length };
  }
  if (/not found/i.test(clean(document.querySelector("span#msgName")))) {
    return { sawContainer: true, results: [], candidates: 0 };
  }
  return { sawContainer: false, results: [], candidates: 0 };
})()`;

export const mdPhysicians = nameKeyedRecipe({
  id: "license_search_md_physicians",
  engine: "license_search",
  describe: "Maryland Board of Physicians practitioner search by last name (the first name is carried, not typed)",
  // A state board's own system: the same gentle cadence as SDAT.
  cadence: { minGapMs: 15_000, jitterMs: 3_000, perHour: 12, perDay: 100 },
  place: "unused",
  url: () => "https://www.mbp.state.md.us/bpqapp/",
  drive: {
    submit: "enter",
    steps: [
      { fill: 'input[name="LastName"]', param: "last" },
      // A full postback, measured: the page reloads with the list or the message.
      { click: '[name="btnLastName"]', waitFor: "postback" },
    ],
  },
  waitFor: ANSWERED,
  shell: "form#form1",
  parser: PARSER,
  budgetMs: 30_000,
  // No probe: Tier 3 never runs on its own, and a weekly search for a public
  // figure on a licensing board would be exactly that. Ruled 29 September 2026.
});

registerEngine(mdPhysicians);
