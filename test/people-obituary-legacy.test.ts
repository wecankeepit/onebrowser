/**
 * legacy.com obituary search, read off captures taken on `anon` on
 * 29 September 2026 through scripts/capture-page.mjs. The fixture keeps the
 * public figure's featured card as it was; every suggested card is a private
 * person who has died, and each is replaced, with the site's markup kept.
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

const DIR = "test/fixtures/legacy";
const PAGE = "https://www.legacy.com/obituaries/search?query=Pikedom%20Gofupe";
const page = (file: string) => readFileSync(`${DIR}/${file}`, "utf8");
const recipe = () => engineFor("obituary_legacy")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; snippet: string; extra: Record<string, unknown> }[];
}

function parse(file: string): Parsed {
  const dom = new JSDOM(page(file), { url: PAGE, runScripts: "outside-only" });
  return dom.window.eval(recipe().parser) as Parsed;
}

describe("what the recipe asks and how", () => {
  it("asks the site's own search with the full name, as its homepage script does", () => {
    const url = new URL(recipe().url({ q: "", page: 1, params: { first: "Pikedom", last: "Gofupe" } }));
    expect(url.origin + url.pathname).toBe("https://www.legacy.com/obituaries/search");
    expect(url.searchParams.get("query")).toBe("Pikedom Gofupe");
  });

  it("refuses a place, because the site's search has nowhere to put one", () => {
    const parsed = engineRequestFrom("engine", {
      engine: "obituary_legacy",
      params: { first: "Pikedom", last: "Gofupe", place: "Virginia" },
    });
    expect(parsed).toMatchObject({ error: { code: "bad_request" } });
  });

  it("answers as obituary_search, on anon, typing nothing", () => {
    expect(recipe().engine).toBe("obituary_search");
    expect(recipe().profile).toBe("anon");
    expect(recipe().drive).toBeUndefined();
  });
});

describe("the results page", () => {
  it("reads every card: one exact and forty-nine suggested", () => {
    const out = parse("search-public-figure.html");
    expect(out.sawContainer).toBe(true);
    expect(out.candidates).toBe(50);
    expect(out.results).toHaveLength(50);
    expect(out.results.filter((row) => row.extra["exactMatch"] === true)).toHaveLength(1);
  });

  /**
   * The site's own split: its app state renders `results_exact` as a featured
   * card and `results` as PersonCardContainer cards. On the capture the two
   * readings agreed exactly — one id, the public figure's.
   */
  it("marks the featured card exact and every suggestion not", () => {
    const [first, ...rest] = parse("search-public-figure.html").results;
    expect(first!.title).toBe("PIKEDOM GOFUPE");
    expect(first!.extra["exactMatch"]).toBe(true);
    expect(rest.every((row) => row.extra["exactMatch"] === false)).toBe(true);
  });

  it("reads the years, the publishers and the count off the card", () => {
    const [first] = parse("search-public-figure.html").results;
    expect(first!.extra).toMatchObject({
      recordId: "69973445",
      bornYear: 1936,
      diedYear: 2016,
      obituaryCount: 3,
    });
    expect(first!.extra["publishers"]).toContain("New York Times");
    expect(first!.url).toBe("https://www.legacy.com/person/pikedom-gofupe-69973445");
  });
});

describe("the empty answer", () => {
  it("is an answer, in the site's words", () => {
    expect(page("search-none.html")).toMatch(/couldn.t find any results for your search/);
    expect(parse("search-none.html")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });
});

describe("the fixture", () => {
  /**
   * Structure, not a list: every suggested card's name, years, excerpt,
   * labels, photo and links are sentinels. Booleans throughout, so a failure
   * names what kind of thing survived and never who.
   */
  it("carries no private person, card by card", () => {
    const dom = new JSDOM(page("search-public-figure.html"));
    const cards = [...dom.window.document.querySelectorAll('article[data-component="PersonCardContainer"]')];
    expect(cards.length).toBe(49);
    for (const card of cards) {
      const link = card.querySelector('a[href*="/person/"]')!;
      expect(/^Person \d\d Sentinel$/.test(link.querySelector("div > div")!.textContent!.trim()), "a name").toBe(true);
      // Twenty-four of the forty-nine cards carry no years at all: an empty span.
      const years = link.querySelector("span")?.textContent?.trim() ?? "";
      expect(years === "" || years === "1901 - 1999", "a life's years").toBe(true);
      expect(/^Sentinel obituary excerpt \d\d\.$/.test(link.querySelector("p")!.textContent!.trim()), "an excerpt").toBe(true);
      for (const el of card.querySelectorAll("[aria-label], [title], img")) {
        for (const attr of ["aria-label", "title", "alt"]) {
          const value = el.getAttribute(attr);
          if (value !== null) expect(/Sentinel/.test(value), `an ${attr}`).toBe(true);
        }
      }
      for (const a of card.querySelectorAll("a[href]")) {
        expect(/sentinel/.test(a.getAttribute("href")!), "a link").toBe(true);
      }
    }
  });

  it("carries none of the page's own data about them, because every script is empty", () => {
    const html = page("search-public-figure.html");
    expect(html.includes("results_exact"), "the app state").toBe(false);
    expect(html.includes('"@type":"ListItem"'), "the JSON-LD result list").toBe(false);
  });

  for (const file of ["search-public-figure.html", "search-none.html"]) {
    it(`${file} carries nobody who made it`, () => {
      expectNoVisitor(page(file), "legacy.com");
    });
  }
});
