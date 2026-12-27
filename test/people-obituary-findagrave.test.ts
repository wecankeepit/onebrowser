/**
 * findagrave.com memorial search, read off captures taken on `anon` on
 * 29 September 2026 through scripts/capture-page.mjs. The fixture keeps the
 * public figure's memorial, which the site marks famous; every other row is a
 * private person who has died, and each is replaced with the markup kept.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/findagrave";
const page = (file: string) => readFileSync(`${DIR}/${file}`, "utf8");
const recipe = () => engineFor("obituary_findagrave")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; extra: Record<string, unknown> }[];
}

function parse(file: string): Parsed {
  const dom = new JSDOM(page(file), {
    url: "https://www.findagrave.com/memorial/search?firstname=Pikedom&lastname=Gofupe",
    runScripts: "outside-only",
  });
  return dom.window.eval(recipe().parser) as Parsed;
}

describe("what the recipe asks and how", () => {
  it("asks the site's own form, with a place in its location box", () => {
    const url = new URL(
      recipe().url({ q: "", page: 1, params: { first: "Pikedom", last: "Gofupe", place: "Virginia" } }),
    );
    expect(url.origin + url.pathname).toBe("https://www.findagrave.com/memorial/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      firstname: "Pikedom",
      lastname: "Gofupe",
      location: "Virginia",
    });
  });

  it("answers as obituary_search, on anon, typing nothing", () => {
    expect(recipe().engine).toBe("obituary_search");
    expect(recipe().profile).toBe("anon");
    expect(recipe().drive).toBeUndefined();
  });

  /** Page 2 was never measured: no `page=` link exists to copy. */
  it("sends no page parameter it has not seen the site use", () => {
    const url = new URL(recipe().url({ q: "", page: 2, params: { first: "A", last: "B" } }));
    expect(url.searchParams.has("page")).toBe(false);
  });
});

describe("the results page", () => {
  it("reads all twenty rows on the page, of the twenty-one the site says it found", () => {
    expect(page("search-public-figure.html")).toMatch(/21 matching records found/);
    const out = parse("search-public-figure.html");
    expect(out).toMatchObject({ sawContainer: true, candidates: 20 });
    expect(out.results).toHaveLength(20);
  });

  it("carries the site's own famous mark, on the public figure's memorial only", () => {
    const rows = parse("search-public-figure.html").results;
    expect(rows.filter((row) => row.extra["famous"] === true).map((row) => row.title)).toEqual(["Pikedom Gofupe"]);
  });

  it("reads the stone: full dates as ISO, the cemetery, its place and the plot", () => {
    const [first] = parse("search-public-figure.html").results;
    expect(first!.extra).toMatchObject({
      recordId: "158137009",
      bornYear: 1936,
      diedYear: 2016,
      birthDate: "1936-03-11",
      deathDate: "2016-02-13",
      cemetery: "Fairfax Memorial Park",
      cemeteryPlace: "Fairfax County, Virginia",
      plot: "Garden of the Migulozu, Lot 670, Site A",
      exactMatch: null,
    });
    expect(first!.url).toBe("https://www.findagrave.com/memorial/158137009/pikedom-gofupe");
  });

  it("shares obituary_search's extra with legacy.com, key for key", () => {
    const [grave] = parse("search-public-figure.html").results;
    const legacy = new JSDOM(readFileSync("test/fixtures/legacy/search-public-figure.html", "utf8"), {
      url: "https://www.legacy.com/obituaries/search?query=x",
      runScripts: "outside-only",
    }).window.eval(engineFor("obituary_legacy")!.parser) as Parsed;
    expect(Object.keys(grave!.extra).sort()).toEqual(Object.keys(legacy.results[0]!.extra).sort());
  });
});

describe("the empty answer", () => {
  it("is an answer, in the site's words", () => {
    expect(page("search-none.html")).toMatch(/No matches found for/);
    expect(parse("search-none.html")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });
});

describe("the fixture", () => {
  it("carries no private person, row by row", () => {
    const dom = new JSDOM(page("search-public-figure.html"));
    const rows = [...dom.window.document.querySelectorAll('div.memorial-item[id^="sr-"]')].filter(
      (row) => row.querySelector(".icon-famous") === null,
    );
    expect(rows.length).toBe(19);
    for (const row of rows) {
      const name = row.querySelector("h2.name-grave i")!.textContent!.trim();
      expect(/^Person \d\d Sentinel$/.test(name), "a name").toBe(true);
      expect(/^1 Jan 1901 – 1 Jan 1999$/.test(row.querySelector("b.birthDeathDates")!.textContent!.trim()), "a life's dates").toBe(true);
      expect(/\/memorial\/9000\d{4}\/person-\d\d-sentinel$/.test(row.querySelector('a[href^="/memorial/"]')!.getAttribute("href")!), "a memorial link").toBe(true);
      const plot = row.querySelector("p.addr-cemet strong");
      if (plot) expect(plot.textContent === "Sentinel plot", "a plot").toBe(true);
    }
  });

  for (const file of ["search-public-figure.html", "search-none.html"]) {
    it(`${file} carries nobody who made it`, () => {
      expectNoVisitor(page(file), "findagrave.com");
    });
  }
});
