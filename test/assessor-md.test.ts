/**
 * Maryland's real-property record by address, read off SDAT's own wizard on
 * 29 September 2026 with government addresses only. The list page's rows,
 * private owners among them, are replaced in the fixture.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines, type DriveStep } from "../src/engines/index.ts";
import { engineRequestFrom } from "../src/consumers/googlong/routes.ts";
import { SDAT_COUNTIES } from "../src/engines/assessor-md.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/sdat";
const PORTAL = "https://sdat.dat.maryland.gov/RealProperty/Pages/default.aspx";
const page = (file: string) => readFileSync(`${DIR}/${file}.html`, "utf8");
const doc = (file: string) => new JSDOM(page(file)).window.document;
const recipe = () => engineFor("assessor_lookup_md")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; extra: Record<string, unknown> }[];
}
const parse = (file: string) =>
  new JSDOM(page(file), { url: PORTAL, runScripts: "outside-only" }).window.eval(recipe().parser) as Parsed;

describe("what a caller may ask", () => {
  const ask = (params: Record<string, unknown>) => engineRequestFrom("engine", { engine: "assessor_lookup_md", params });

  it("derives the query from the address, in SDAT's own spelling", () => {
    const parsed = ask({ number: "100", street: "Zeforubo", county: "Baltimore City" });
    expect((parsed as { request: { q: string; params: Record<string, string> } }).request).toMatchObject({
      q: "100 ZEFORUBO, BALTIMORE CITY",
      params: { number: "100", street: "ZEFORUBO", county: "BALTIMORE CITY" },
    });
  });

  it("takes the county only as one of the portal's 24", () => {
    expect(SDAT_COUNTIES).toHaveLength(24);
    expect(ask({ street: "POZI", county: "Annapolis" })).toMatchObject({ error: { code: "bad_request" } });
  });

  /** The site's instruction, enforced rather than passed through, with the fix in the message. */
  it("refuses a street name with its suffix, and says what to send instead", () => {
    const refused = ask({ street: "Pozi Blvd", county: "Anne Arundel County" }) as { error: { code: string; message: string } };
    expect(refused.error.code).toBe("bad_request");
    expect(refused.error.message).toContain('send "POZI"');
  });

  it("refuses an unknown param and a house number that is not one", () => {
    expect(ask({ street: "POZI", county: "Anne Arundel County", owner: "x" })).toMatchObject({ error: { code: "bad_request" } });
    expect(ask({ street: "POZI", county: "Anne Arundel County", number: "12 1/2" })).toMatchObject({ error: { code: "bad_request" } });
  });
});

describe("the wizard's steps, against the pages they act on", () => {
  const steps = () => recipe().drive!.steps!;
  const selectorOf = (step: DriveStep) => ("select" in step ? step.select : "fill" in step ? step.fill : "choose" in step ? step.choose : step.click);

  it("finds the county and the search type on the first page, with the options the steps choose", () => {
    const d = doc("home");
    const [county, type, go] = steps();
    expect([...d.querySelector<HTMLSelectElement>(selectorOf(county!))!.options].map((o) => o.text.trim())).toContain("ANNE ARUNDEL COUNTY");
    expect([...d.querySelector<HTMLSelectElement>(selectorOf(type!))!.options].map((o) => o.text.trim())).toContain("STREET ADDRESS");
    expect(d.querySelectorAll(selectorOf(go!))).toHaveLength(1);
  });

  /** The site's own misspelling, "txtStreenNumber", used as it has it. */
  it("finds page 2's boxes and its Next, the misspelled box included", () => {
    const d = doc("address-form");
    for (const step of steps().slice(3)) expect(d.querySelectorAll(selectorOf(step)).length, selectorOf(step)).toBe(1);
    expect(steps()[3]).toMatchObject({ fill: 'input[id$="txtStreenNumber"]' });
  });

  it("waits after Continue for the box a partial postback draws, not for a navigation", () => {
    expect(steps()[2]!.waitFor).toBe('input[id$="txtStreetName"]');
  });

  it("recognises each of the three answers by its own marker, and page 2 by none", () => {
    for (const file of ["result-list", "result-detail", "result-none"]) {
      expect(doc(file).querySelector(recipe().waitFor!), file).not.toBeNull();
    }
    expect(doc("address-form").querySelector(recipe().waitFor!)).toBeNull();
  });
});

describe("the three answers", () => {
  it("reads the list: every row, with the portal as each record's only address", () => {
    const out = parse("result-list");
    expect(out.sawContainer).toBe(true);
    expect(out.results).toHaveLength(out.candidates);
    expect(out.results.length).toBeGreaterThan(30);
    expect(out.results[0]!.url).toBe(PORTAL);
    expect(out.results[0]!.extra).toMatchObject({ county: "ANNE ARUNDEL COUNTY", detail: false });
    expect(new Set(out.results.map((r) => r.extra["ownerOccupied"]))).toEqual(new Set(["H", "N"]));
  });

  it("reads a single match's detail page, as City Hall's was", () => {
    const [row] = parse("result-detail").results;
    expect(row!.title).toBe("BOVEK & CITY COUNCIL");
    expect(row!.extra).toMatchObject({
      county: "BALTIMORE CITY",
      use: "KETOKE DETEZEZALI",
      principalResidence: false,
      assessedTotal: 21656700,
      detail: true,
    });
  });

  it("reads 'no records' as an empty answer", () => {
    expect(page("result-none")).toMatch(/There are no records that match your mavonulu/);
    expect(parse("result-none")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });

  it("does not take page 2 for an answer", () => {
    expect(parse("address-form").sawContainer).toBe(false);
  });

  it("carries one extra shape for both kinds of answer", () => {
    const list = parse("result-list").results[0]!;
    const detail = parse("result-detail").results[0]!;
    expect(Object.keys(list.extra).sort()).toEqual(Object.keys(detail.extra).sort());
  });
});

describe("the fixtures", () => {
  it("carry no private owner, account, street number, map or parcel from the list", () => {
    const d = doc("result-list");
    const cell = (kind: string) => [...d.querySelectorAll(`[id*="gv_SearchResult_${kind}_"]`)].map((el) => el.textContent!.trim());
    expect(cell("txtOwnerName").every((v) => /^OWNER \d\d SENTINEL$/.test(v)), "an owner").toBe(true);
    expect(cell("txtAccount").every((v) => /^00 000 9000\d{4}$/.test(v)), "an account").toBe(true);
    expect(cell("txtStreet").every((v) => !/^\d/.test(v) || /^9\d\d /.test(v)), "a house number").toBe(true);
    expect(cell("txtMap").every((v) => v === "000A") && cell("txParcel").every((v) => v === "0000"), "a map or parcel").toBe(true);
  });

  it("carry no server state, which can hold the rows again", () => {
    for (const file of ["home", "address-form", "result-list", "result-detail", "result-none"]) {
      const values = [...doc(file).querySelectorAll('input[type="hidden"]')].map((el) => el.getAttribute("value") ?? "");
      expect(values.every((v) => v === "" || v === "REDACTED"), file).toBe(true);
    }
  });

  for (const file of ["home", "address-form", "result-list", "result-detail", "result-none"]) {
    it(`${file} carries nobody who made it`, () => {
      expectNoVisitor(page(file), "maryland.gov");
    });
  }
});
