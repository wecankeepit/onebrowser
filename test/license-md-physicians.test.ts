/**
 * Maryland Board of Physicians practitioner search, read off captures taken on
 * `anon` on 29 September 2026 with a public figure as the query.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { engineRequestFrom } from "../src/consumers/googlong/routes.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/mbp";
const PORTAL = "https://www.mbp.state.md.us/bpqapp/";
const page = (file: string) => readFileSync(`${DIR}/${file}.html`, "utf8");
const doc = (file: string) => new JSDOM(page(file)).window.document;
const recipe = () => engineFor("license_search_md_physicians")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; extra: Record<string, unknown> }[];
}
const parse = (file: string) =>
  new JSDOM(page(file), { url: PORTAL, runScripts: "outside-only" }).window.eval(recipe().parser) as Parsed;

describe("what a caller may ask", () => {
  it("takes a name in parts, and refuses a place the Board's form has nowhere to put", () => {
    const ok = engineRequestFrom("engine", { engine: "license_search_md_physicians", params: { first: "Someone", last: "Fauci" } });
    expect((ok as { request: { q: string } }).request.q).toBe("Someone Fauci");
    expect(
      engineRequestFrom("engine", { engine: "license_search_md_physicians", params: { first: "A", last: "B", place: "MD" } }),
    ).toMatchObject({ error: { code: "bad_request" } });
  });

  it("answers as license_search, on anon, by the recipe's own two steps, and is never probed", () => {
    expect(recipe().engine).toBe("license_search");
    expect(recipe().probe).toBeUndefined();
    expect(recipe().profile).toBe("anon");
    expect(recipe().drive!.steps).toEqual([
      { fill: 'input[name="LastName"]', param: "last" },
      { click: '[name="btnLastName"]', waitFor: "postback" },
    ]);
  });

  /** The first name is carried, never typed: the site has no box for it. */
  it("types only the last name", () => {
    const typed = recipe().drive!.steps!.filter((step) => "fill" in step).map((step) => ("fill" in step ? step.param : ""));
    expect(typed).toEqual(["last"]);
  });
});

describe("the pages", () => {
  it("finds the form's box and button on the captured search page", () => {
    const d = doc("search");
    expect(d.querySelectorAll('input[name="LastName"]')).toHaveLength(1);
    expect(d.querySelectorAll('[name="btnLastName"]')).toHaveLength(1);
    expect(d.querySelector(recipe().waitFor!)).toBeNull();
  });

  it("reads the list: the licence number and the name as the Board writes them", () => {
    const out = parse("results-public-figure");
    expect(out).toMatchObject({ sawContainer: true, candidates: 1 });
    expect(out.results[0]).toMatchObject({
      title: "Someone S Fauci",
      url: PORTAL,
      extra: { licenseNumber: "D0004034", board: "Maryland Board of Physicians", state: "MD", exactMatch: null },
    });
  });

  it("reads 'Practitioner name not found!' as an empty answer", () => {
    expect(page("results-none")).toMatch(/Practitioner name not found!/);
    expect(parse("results-none")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });

  it("does not take the search page for an answer", () => {
    expect(parse("search").sawContainer).toBe(false);
  });
});

describe("the fixtures", () => {
  it("carry no server state and nobody who made them", () => {
    for (const file of ["search", "results-public-figure", "results-none"]) {
      const values = [...doc(file).querySelectorAll('input[type="hidden"]')].map((el) => el.getAttribute("value") ?? "");
      expect(values.every((v) => v === "" || v === "REDACTED"), file).toBe(true);
      expectNoVisitor(page(file), "md.us");
    }
  });

  it("had the Board's footer address removed, and say so", () => {
    for (const file of ["search", "results-public-figure", "results-none"]) {
      expect(page(file), file).toContain("[rofepo address removed from this fixture]");
    }
  });
});
