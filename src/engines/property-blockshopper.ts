/**
 * `property_search` on BlockShopper, M29: who owns what, by name or by address.
 *
 * node2bio's row: `blockshopper.com`, `params: { q }`, "owner and sale
 * history", with the note that the list renders by script. Agreed shape: `q`
 * in the body and `params: { by?: "owner" | "address" }`, owner by default —
 * the row is a people-research row, and a person is looked up by name.
 *
 * **No `drive`.** The search is a plain GET form: `/search?q=…&type=names` for
 * homeowners, `type=locations` for addresses, `page=N` for more. A recipe that
 * types when the address already runs the query is doing something nobody
 * reviewed.
 *
 * ## Measured 2026-09-29, two navigations on `anon`, background tabs
 *
 * - 12:07, `q=Chicago Title Land Trust` with no `type`: the site searched
 *   **Locations**, found nothing, and said so — `section.properties-list`
 *   holding `.error-content`, "Sorry, we couldn't find any matches for …".
 *   The honest empty answer, captured before any parser existed.
 * - 13:08, the same with `type=names`: 200, `section.properties-list` holding
 *   one `table.table`, 49 rows on page one, each a link to an owner's page
 *   (`/names/<id>-<slug>`) and a property count; a state facet, "Illinois (359)".
 *
 * Chosen as an institutional owner so the rows are trusts, not people; every
 * row on the page is one.
 *
 * **What a row is, and what it is not.** A row is an owner page and how many
 * properties the site attributes to that name. The **sale history** node2bio
 * asked for is on that owner page, one navigation further — this recipe does
 * not follow it, because following every row is N navigations per request and
 * a crawl, not a search. The caller fetches the owner pages it wants through
 * `fetch`, one each, with its own `requireMarkers`.
 *
 * Addresses (`by: "address"`) have only been seen empty. Their rows are read
 * the same way — a link and what sits beside it — and `extra.kind` says which
 * kind of search produced them, so a caller can tell the two apart without
 * guessing from a URL.
 */
import { BadEngineRequest, registerEngine, type EngineRecipe } from "./index.ts";

const BY = ["owner", "address"] as const;
type By = (typeof BY)[number];

function byFrom(params: Readonly<Record<string, string>>): By {
  return (params["by"] as By | undefined) ?? "owner";
}

const PARSER = String.raw`(() => {
  const list = document.querySelector("section.properties-list");
  if (!list) return { sawContainer: false, results: [], candidates: 0 };
  // The site's own "none": a success with no rows, never a parse failure.
  if (list.querySelector(".error-content")) return { sawContainer: true, results: [], candidates: 0 };

  function clean(text) { return (text || "").replace(/\s+/g, " ").trim(); }
  const kind = new URL(location.href).searchParams.get("type") === "locations" ? "address" : "owner";

  const rows = Array.from(list.querySelectorAll("table tr")).filter(function (row) {
    return row.querySelector("td a[href]");
  });
  const results = [];
  const seen = {};
  rows.forEach(function (row) {
    const link = row.querySelector("td a[href]");
    let url = null;
    try { url = new URL(link.getAttribute("href"), location.href).toString(); } catch (e) { return; }
    const title = clean(link.textContent);
    if (!title || seen[url]) return;
    const cells = row.querySelectorAll("td");
    const count = cells.length > 1 ? parseInt(clean(cells[cells.length - 1].textContent), 10) : NaN;
    seen[url] = true;
    results.push({
      position: results.length + 1,
      url: url,
      title: title,
      snippet: "",
      publishedDate: null,
      extra: { kind: kind, properties: isFinite(count) ? count : null },
    });
  });
  return { sawContainer: true, results: results, candidates: rows.length };
})()`;

export const propertyBlockshopper: EngineRecipe = {
  id: "property_blockshopper",
  engine: "property_search",
  profile: "anon",
  describe: "BlockShopper: owners by name (default) or homes by address, with each owner's property count",
  /**
   * Slower than node2bio's Tier 1 default. A small site answering one lead at a
   * time, and every row it returns invites a further owner-page fetch against
   * the same per-domain budget — so the search itself asks for less of it.
   */
  cadence: { minGapMs: 8000, jitterMs: 4000, perHour: 12, perDay: 100 },
  probe: "Chicago Title Land Trust",
  params: ["by"],
  url(request) {
    const url = new URL("https://blockshopper.com/search");
    url.searchParams.set("q", request.q);
    url.searchParams.set("type", byFrom(request.params) === "address" ? "locations" : "names");
    if (request.page > 1) url.searchParams.set("page", String(request.page));
    return url.toString();
  },
  parser: PARSER,
  waitFor: "section.properties-list",
  shell: "body",
  validate(params) {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (key !== "by") {
        throw new BadEngineRequest(`property_blockshopper does not take a "${key}" param; it takes by`);
      }
      const by = String(value).trim();
      if (!(BY as readonly string[]).includes(by)) {
        throw new BadEngineRequest(`property_blockshopper's "by" is "owner" or "address", not "${by}"`);
      }
      out["by"] = by;
    }
    return out;
  },
};

registerEngine(propertyBlockshopper);
