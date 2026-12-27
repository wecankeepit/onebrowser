/**
 * Maryland's real-property record, by address — `assessor_lookup`, M29 Tier 3.
 *
 * node2bio's `assessor_search { last, first, county }` has no instance on the
 * state's own portal: SDAT's Real Property Data Search offers Street Address,
 * Property Account Identifier, Map/Parcel and Property Sales, and no owner name.
 * Ruled 29 September 2026: `assessor_lookup { street, county, number? }` by
 * address instead, which fits Tier 3's rule that a jurisdiction recipe runs only
 * once the graph already holds a residence there — the address comes from a
 * people-search row.
 *
 * Measured with government addresses only, through the portal's own wizard, on
 * `anon` in a background tab (no focus row, challenge or notification):
 *
 *   100 STATE, ANNE ARUNDEL COUNTY (the State House)   "There are no records that match your criteria…"
 *   100 HOLLIDAY, BALTIMORE CITY (City Hall)           one match: straight to the property's detail page
 *   ROWE, ANNE ARUNDEL COUNTY (the capitol complex)     37 matches: a list, no paging
 *
 * **The wizard, as the site builds it.** Pick a county and a search type, press
 * Continue, and page 2 appears by a partial postback (an ASP.NET UpdatePanel):
 * no page load and the same URL, so the step waits for the street box rather
 * than for a navigation. The street-number box is `txtStreenNumber` and the
 * detail list `dlstDetaisSearch`, both misspelled by the site and used as it
 * has them; so is the list's `txParcel`. There is no disclaimer to accept, only
 * an informational notice with nothing to click.
 *
 * **"Do not enter street name suffixes (Avenue, Street, Lane, etc.)"** — the
 * site's instruction, enforced in `validate` rather than passed through: a
 * suffixed name is `bad_request` telling the caller so, instead of a search the
 * site will answer with nothing.
 *
 * **A record has no address of its own.** Each list row opens by postback, so
 * every result's `url` is the portal and the account identifier is the key.
 */
import { BadEngineRequest, registerEngine, type EngineRecipe, type EngineRequest } from "./index.ts";

/** The portal's own county list, read from the captured page. */
export const SDAT_COUNTIES = [
  "ALLEGANY COUNTY", "ANNE ARUNDEL COUNTY", "BALTIMORE CITY", "BALTIMORE COUNTY", "CALVERT COUNTY",
  "CAROLINE COUNTY", "CARROLL COUNTY", "CECIL COUNTY", "CHARLES COUNTY", "DORCHESTER COUNTY",
  "FREDERICK COUNTY", "GARRETT COUNTY", "HARFORD COUNTY", "HOWARD COUNTY", "KENT COUNTY",
  "MONTGOMERY COUNTY", "PRINCE GEORGE'S COUNTY", "QUEEN ANNE'S COUNTY", "ST. MARY'S COUNTY",
  "SOMERSET COUNTY", "TALBOT COUNTY", "WASHINGTON COUNTY", "WICOMICO COUNTY", "WORCESTER COUNTY",
] as const;

/** The suffixes SDAT's page tells a searcher not to type, spelled and abbreviated. */
const SUFFIXES = new Set([
  "AVENUE", "AVE", "STREET", "ST", "LANE", "LN", "ROAD", "RD", "BOULEVARD", "BLVD", "BLV", "DRIVE", "DR",
  "CIRCLE", "CIR", "COURT", "CT", "PLACE", "PL", "WAY", "TERRACE", "TER", "PARKWAY", "PKWY", "HIGHWAY",
  "HWY", "SQUARE", "SQ", "TRAIL", "TRL",
]);

export const ASSESSOR_MD_PARAMS = ["street", "county", "number"] as const;

/** Every answer's marker: a list, a detail page, or the site's own "no records". */
const ANSWERED = [
  '[id$="ucSearchResult_gv_SearchResult"]',
  '[id$="ucDetailsSearch_dlstDetaisSearch"]',
  'span[id$="ucSearchType_lblErr"]:not(:empty)',
].join(", ");

const PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\u00a0/g, " ").replace(/\\s+/g, " ").trim() : "");
  const portal = "https://sdat.dat.maryland.gov/RealProperty/Pages/default.aspx";
  const text = document.body ? (document.body.textContent || "").replace(/\\s+/g, " ") : "";
  const county = (/Search Result for\\s+([A-Z.' ]+?(?:COUNTY|CITY))\\b/.exec(text) || [])[1] || null;
  const row = (kind, n) => document.querySelector('[id$="gv_SearchResult_' + kind + '_' + n + '"]');

  const grid = document.querySelector('[id$="ucSearchResult_gv_SearchResult"]');
  if (grid) {
    const owners = [...grid.querySelectorAll('[id*="gv_SearchResult_txtOwnerName_"]')];
    const results = [];
    for (const ownerSpan of owners) {
      const n = /_(\\d+)$/.exec(ownerSpan.id)[1];
      const owner = clean(ownerSpan);
      if (!owner) continue;
      const street = clean(row("txtStreet", n)).replace(/\\s+/g, " ");
      results.push({
        position: results.length + 1,
        url: portal,
        title: owner,
        snippet: [street, county].filter(Boolean).join(", "),
        publishedDate: null,
        extra: {
          account: clean(row("txtAccount", n)) || null,
          premisesAddress: street || null,
          mailingAddress: null,
          county,
          ownerOccupied: clean(row("txtOWNOCC", n)) || null,
          principalResidence: null,
          use: null,
          map: clean(row("txtMap", n)) || null,
          // The site spells this one "txParcel".
          parcel: clean(row("txParcel", n)) || null,
          assessedTotal: null,
          detail: false,
        },
      });
    }
    return { sawContainer: true, results, candidates: owners.length };
  }

  const detail = document.querySelector('[id$="ucDetailsSearch_dlstDetaisSearch"]');
  if (detail) {
    const field = (name) => clean(detail.querySelector('[id$="dlstDetaisSearch_' + name + '_0"]'));
    const lines = (name) => {
      const el = detail.querySelector('[id$="dlstDetaisSearch_' + name + '_0"]');
      if (!el) return null;
      const parts = el.innerHTML.split(/<br\\s*\\/?>/i).map((p) => p.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\\s+/g, " ").trim()).filter(Boolean);
      return parts.length ? parts.join(", ") : null;
    };
    const owner = field("lblOwnerName");
    if (!owner) return { sawContainer: true, results: [], candidates: 1 };
    const residence = field("lblPrinResidence").toUpperCase();
    const assessed = field("lblBaseTotalNow").replace(/[^\\d]/g, "");
    const premises = lines("lblPremisesAddress");
    return {
      sawContainer: true,
      candidates: 1,
      results: [{
        position: 1,
        url: portal,
        title: owner,
        snippet: [premises, county].filter(Boolean).join(", "),
        publishedDate: null,
        extra: {
          // "Ward - 04 Section - 12 Block - 1302 Lot - 001" in Baltimore City; the county's own form elsewhere.
          account: field("lblDetailsStreetHeader") || null,
          premisesAddress: premises,
          mailingAddress: lines("lblMailingAddress"),
          county,
          ownerOccupied: null,
          principalResidence: residence === "YES" ? true : residence === "NO" ? false : null,
          use: field("lblUse") || null,
          // Unnamed on the detail page (Label5, Label7), so not guessed at.
          map: null,
          parcel: null,
          assessedTotal: assessed ? Number(assessed) : null,
          detail: true,
        },
      }],
    };
  }

  const said = clean(document.querySelector('span[id$="ucSearchType_lblErr"]'));
  if (/no records that match/i.test(said)) return { sawContainer: true, results: [], candidates: 0 };
  return { sawContainer: false, results: [], candidates: 0 };
})()`;

function lookupFrom(params: Readonly<Record<string, string>>): { street: string; county: string; number?: string } {
  const out: { street: string; county: string; number?: string } = { street: params["street"]!, county: params["county"]! };
  if (params["number"]) out.number = params["number"];
  return out;
}

export const assessorMd: EngineRecipe = {
  id: "assessor_lookup_md",
  engine: "assessor_lookup",
  profile: "anon",
  describe: "Maryland SDAT real-property record by premises address: county, street name, optional number",
  // A state agency's own system, asked once per lead: gentler than the aggregators.
  cadence: { minGapMs: 15_000, jitterMs: 3_000, perHour: 12, perDay: 100 },
  params: ASSESSOR_MD_PARAMS,
  derivesQuery: true,
  budgetMs: 30_000,

  queryFor(request: EngineRequest) {
    const l = lookupFrom(request.params);
    return `${l.number ? `${l.number} ` : ""}${l.street}, ${l.county}`;
  },

  url() {
    return "https://sdat.dat.maryland.gov/RealProperty/Pages/default.aspx";
  },

  drive: {
    submit: "enter",
    steps: [
      { select: 'select[id$="ddlCounty"]', param: "county" },
      { select: 'select[id$="ddlSearchType"]', value: "STREET ADDRESS" },
      // A partial postback: wait for the box it draws, not for a navigation.
      { click: 'input[id$="btnContinue"]', waitFor: 'input[id$="txtStreetName"]' },
      { fill: 'input[id$="txtStreenNumber"]', param: "number" },
      { fill: 'input[id$="txtStreetName"]', param: "street" },
      { click: 'input[id$="btnStepNextButton"]', waitFor: ANSWERED },
    ],
  },
  waitFor: ANSWERED,
  shell: "form#form1",
  parser: PARSER,

  validate(params) {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!(ASSESSOR_MD_PARAMS as readonly string[]).includes(key)) {
        throw new BadEngineRequest(`assessor_lookup_md does not take a "${key}" param; it takes ${ASSESSOR_MD_PARAMS.join(", ")}`);
      }
      const text = String(value).trim().toUpperCase().replace(/\s+/g, " ");
      if (text !== "") out[key] = text;
    }
    const county = out["county"];
    if (!county) throw new BadEngineRequest('assessor_lookup_md needs a "county"');
    if (!(SDAT_COUNTIES as readonly string[]).includes(county)) {
      throw new BadEngineRequest(`"${county}" is not one of SDAT's 24 jurisdictions; it takes ${SDAT_COUNTIES.join(", ")}`);
    }
    const street = out["street"];
    if (!street) throw new BadEngineRequest('assessor_lookup_md needs a "street" name');
    const last = street.split(" ").at(-1)!;
    if (SUFFIXES.has(last.replace(/\.$/, ""))) {
      throw new BadEngineRequest(
        `SDAT asks for the street name without its suffix: send "${street.split(" ").slice(0, -1).join(" ")}", not "${street}"`,
      );
    }
    if (out["number"] !== undefined && !/^\d+[A-Z]?$/.test(out["number"])) {
      throw new BadEngineRequest('"number" is a house number, digits and at most one letter');
    }
    return out;
  },
};

registerEngine(assessorMd);
