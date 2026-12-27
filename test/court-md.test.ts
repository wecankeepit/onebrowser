/**
 * Maryland Judiciary Case Search, read off captures taken on `anon` on 29
 * September 2026 with a public figure as the query, after the owner accepted
 * the portal's agreement. Every party, case number, birth month, caption and
 * filing date in the results is made up, and the two court names that carried
 * a place of the owner's are the appellate court's instead (found by the
 * guard's own markers, and not printed).
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { engineRequestFrom } from "../src/consumers/googlong/routes.ts";
import { AGREEMENT } from "../src/engines/court-md.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/mdcourts";
const PORTAL = "https://casesearch.courts.state.md.us/casesearch/";
const RESULTS = "https://casesearch.courts.state.md.us/casesearch/inquiry-search-results";
const page = (file: string) => readFileSync(`${DIR}/${file}.html`, "utf8");
const doc = (file: string) => new JSDOM(page(file)).window.document;
const recipe = () => engineFor("court_search_md")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; snippet: string; publishedDate: string | null; extra: Record<string, unknown> }[];
}
const parse = (file: string, edit?: (d: Document) => void) => {
  const dom = new JSDOM(page(file), { url: RESULTS, runScripts: "outside-only" });
  edit?.(dom.window.document);
  return dom.window.eval(recipe().parser) as Parsed;
};

describe("what a caller may ask", () => {
  it("takes a name in parts, and refuses a place the form has nowhere to put", () => {
    const ok = engineRequestFrom("engine", { engine: "court_search_md", params: { first: "Gobozofa", last: "Lipok" } });
    expect((ok as { request: { q: string } }).request.q).toBe("Gobozofa Lipok");
    expect(
      engineRequestFrom("engine", { engine: "court_search_md", params: { first: "A", last: "B", place: "MD" } }),
    ).toMatchObject({ error: { code: "bad_request" } });
  });

  it("answers as court_search, on anon, at the state's cadence, and is never probed", () => {
    expect(recipe().engine).toBe("court_search");
    expect(recipe().profile).toBe("anon");
    expect(recipe().probe).toBeUndefined();
    expect(recipe().cadence).toMatchObject({ minGapMs: 15_000, perHour: 12, perDay: 100 });
    expect(recipe().url({ q: "Gobozofa Lipok", params: { first: "Gobozofa", last: "Lipok" } } as never)).toBe(PORTAL);
  });
});

describe("the agreement", () => {
  it("is the first step, and is the owner's acceptance and nothing wider", () => {
    const [first] = recipe().drive!.steps!;
    expect(first).toEqual({ click: AGREEMENT.control, waitFor: "#inquiry-search-tab-1" });
    expect(AGREEMENT).toMatchObject({ portal: PORTAL, accepted: "2026-09-29" });
    expect(AGREEMENT.by).toMatch(/^the owner, directly/);
    // Exactly one click on an agreement, and it is that one.
    const clicks = recipe().drive!.steps!.filter((step) => "click" in step).map((step) => ("click" in step ? step.click : ""));
    expect(clicks.filter((c) => /agree/i.test(c))).toEqual([AGREEMENT.control]);
  });

  it("is the page the owner accepted: its words, and one control that says I Agree", () => {
    const d = doc("agreement");
    expect(d.body.textContent).toContain("Maryland Rules on Access to Court Records");
    expect(d.body.textContent).toMatch(/By clicking "I Agree" you indicate that you understand and accept the conditions stated above\./);
    // The control's own text, which is what `button:has-text("I Agree")` finds.
    const agree = [...d.querySelectorAll("button")].filter((b) => /I Agree/i.test(b.textContent ?? ""));
    expect(agree).toHaveLength(1);
    // Nothing else to accept on it: no checkbox, no second agreement.
    expect(d.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });
});

describe("the form", () => {
  it("has the tab, the two boxes and one search button where the steps look for them", () => {
    const d = doc("search");
    const steps = recipe().drive!.steps!;
    expect(steps.slice(1)).toEqual([
      { click: "#inquiry-search-tab-1", waitFor: "#lastName" },
      { fill: "#firstName", param: "first" },
      { fill: "#lastName", param: "last" },
      { click: '[role="tabpanel"]:not([hidden]) form button[type="submit"]', waitFor: recipe().waitFor },
    ]);
    for (const step of steps.slice(1)) {
      const selector = "click" in step ? step.click : "fill" in step ? step.fill : "";
      expect(d.querySelectorAll(selector), selector).toHaveLength(1);
    }
    // The person party type is the one the form starts on.
    expect(d.querySelector<HTMLInputElement>('input[name="partyType"][value="Person"]')!.hasAttribute("checked")).toBe(true);
    expect(d.querySelector(recipe().waitFor!)).toBeNull();
  });
});

describe("the answers", () => {
  it("reads the grid: a party in a case, per row, and the count the site states", () => {
    const out = parse("results-public-figure");
    expect(out).toMatchObject({ sawContainer: true, candidates: 58 });
    expect(out.results).toHaveLength(25);
    expect(out.results[0]).toMatchObject({
      title: "LIPOK, GOBOZOFA",
      url: "https://casesearch.courts.state.md.us/casesearch/case-detail-page?deredu=0Z00000001",
      publishedDate: "2000-01-01",
      extra: { caseNumber: "0Z00000001", filingDate: "2000-01-01", exactMatch: null },
    });
    for (const result of out.results) {
      expect(result.extra).toHaveProperty("partyType");
      expect(typeof result.extra["court"]).toBe("string");
      expect(typeof result.extra["caseType"]).toBe("string");
    }
    // Birth month where the court shows one, as year and month; captions where it has them.
    expect(out.results.filter((r) => r.extra["bornMonthYear"] === "1900-01").length).toBeGreaterThan(0);
    expect(out.results.every((r) => r.extra["bornMonthYear"] === null || r.extra["bornMonthYear"] === "1900-01")).toBe(true);
    expect(out.results.filter((r) => r.extra["caption"] === "PARTY ONE VS. PARTY TWO").length).toBeGreaterThan(0);
  });

  it("does not read a grid that is still drawing", () => {
    // Measured: the first rows arrive before the rest, with their captions empty.
    const d = doc("results-drawing");
    expect(d.querySelectorAll('div[role="row"][data-rowindex]').length).toBeGreaterThan(0);
    expect(d.querySelector(recipe().waitFor!)).toBeNull();
    expect(parse("results-drawing").sawContainer).toBe(false);
  });

  it("waits for the last row, or the site's own none", () => {
    expect(doc("results-public-figure").querySelectorAll(recipe().waitFor!)).toHaveLength(1);
    expect(doc("results-none").querySelectorAll(recipe().waitFor!)).toHaveLength(1);
  });

  it("reads 'Data not found' with the site's own message as an empty answer", () => {
    expect(page("results-none")).toMatch(/will only display results for cases that exist/);
    expect(parse("results-none")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });

  it("does not read the same alert with another message as an empty answer", () => {
    const out = parse("results-none", (d) => {
      const alert = d.querySelector('div[role="alert"][aria-label="Data not found"] .MuiAlert-message')!;
      alert.textContent = "Data not found: The service is unavailable.";
    });
    expect(out.sawContainer).toBe(false);
  });

  it("does not take the form or the agreement for an answer", () => {
    expect(parse("search").sawContainer).toBe(false);
    expect(parse("agreement").sawContainer).toBe(false);
  });
});

describe("the fixtures", () => {
  it("carry nobody who made them, and no request's reference", () => {
    for (const file of ["agreement", "search", "results-public-figure", "results-drawing", "results-none"]) {
      expectNoVisitor(page(file), "md.us");
    }
    const refs = page("results-none").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
    expect(refs.every((r) => r === "00000000-0000-0000-0000-000000000000")).toBe(true);
  });

  it("have every row made up: the query's own name, no real case number, date or caption", () => {
    for (const file of ["results-public-figure", "results-drawing"]) {
      const d = doc(file);
      const cells = (field: string) =>
        [...d.querySelectorAll(`div[role="row"][data-rowindex] [data-field="${field}"]`)].map((c) => (c.textContent ?? "").trim());
      expect(cells("fullName").every((v) => v === "LIPOK, GOBOZOFA"), file).toBe(true);
      expect(cells("caseNumber").every((v) => /^0Z\d{8}$/.test(v)), file).toBe(true);
      expect(cells("dateOfBirthStr").every((v) => v === "" || v === "01/1900"), file).toBe(true);
      expect(cells("title").every((v) => v === "" || v === "PARTY ONE VS. PARTY TWO"), file).toBe(true);
      expect(cells("filingDate").every((v) => /^1\/\d{1,2}\/2000$/.test(v)), file).toBe(true);
      const titles = [...d.querySelectorAll('div[role="row"][data-rowindex] [title]')].map((c) => c.getAttribute("title") ?? "");
      expect(titles.every((t) => ["LIPOK, GOBOZOFA", "01/1900", "PARTY ONE VS. PARTY TWO"].includes(t) || /^1\/\d{1,2}\/2000$/.test(t) || !/\d|,/.test(t)), file).toBe(true);
    }
  });
});
