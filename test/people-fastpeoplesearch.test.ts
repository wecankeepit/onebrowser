/**
 * fastpeoplesearch.com, read off captures taken on `anon` on 29 September 2026
 * through scripts/capture-page.mjs, after the restart that put 5952550's watch
 * fix live. The fixture replaces the private person the public figure's name
 * returned, the ad units' people beneath, and the visitor.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { fastPeopleSlug } from "../src/engines/people-fastpeoplesearch.ts";
import { classify } from "../src/challenge/classify.ts";
import { statusFailure } from "../src/consumers/googlong/envelope.ts";
import { mayBeAnAnswer } from "../src/consumers/googlong/fetch.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/fastpeoplesearch";
const page = (file: string) => readFileSync(`${DIR}/${file}`, "utf8");
const recipe = () => engineFor("people_fastpeoplesearch")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; extra: Record<string, unknown> }[];
}

function parse(file: string): Parsed {
  const dom = new JSDOM(page(file), {
    url: "https://www.fastpeoplesearch.com/name/sidemi-fenodad_omaha-ne",
    runScripts: "outside-only",
  });
  return dom.window.eval(recipe().parser) as Parsed;
}

describe("the URL the site's own script builds", () => {
  it("is /name/<slug> for the public figure in his city", () => {
    expect(recipe().url({ q: "", page: 1, params: { first: "Sidemi", last: "Fenodad", place: "Omaha, NE" } })).toBe(
      "https://www.fastpeoplesearch.com/name/sidemi-fenodad_omaha-ne",
    );
  });

  /** The port of app.js's function, on the cases its rules exist for. */
  it("slugs as app.js does: hyphen to tilde, comma to space, spaces to hyphens, the rest dropped", () => {
    expect(fastPeopleSlug(["Mary-Jo O'Neil", "St. Paul, MN"])).toBe("mary~jo-o'neil_st-paul-mn");
    expect(fastPeopleSlug(["  Ann   Lee  "])).toBe("ann-lee");
  });

  it("runs on anon at the aggregator cadence, and types nothing", () => {
    expect(recipe().profile).toBe("anon");
    expect(recipe().cadence.minGapMs).toBe(10_000);
    expect(recipe().drive).toBeUndefined();
  });
});

describe("the results page", () => {
  it("reads the one card the site showed", () => {
    expect(page("results-public-figure.html")).toMatch(/Showing the top 1 results for/);
    const out = parse("results-public-figure.html");
    expect(out).toMatchObject({ sawContainer: true, candidates: 1 });
    expect(out.results).toHaveLength(1);
  });

  /**
   * The site answered "results for W Buffett": it widened the first name to an
   * initial, and said so. The row is somebody else.
   */
  it("marks the row inexact, because the site says it searched for an initial", () => {
    expect(page("results-public-figure.html")).toMatch(/results for (?:<strong>)?W Fenodad/);
    expect(parse("results-public-figure.html").results[0]!.extra["exactMatch"]).toBe(false);
  });

  it("reads age and place off the card's line, and its labelled lists", () => {
    const [row] = parse("results-public-figure.html").results;
    expect(row!.extra).toMatchObject({ age: 34, livesIn: "Sentinel City, ZZ", recordId: "G90000001" });
    expect((row!.extra["livedIn"] as string[]).length).toBeGreaterThan(0);
    expect((row!.extra["relatives"] as string[]).length).toBeGreaterThan(0);
  });

  it("carries people_search's extra, key for key with the other hosts", () => {
    const [row] = parse("results-public-figure.html").results;
    expect(Object.keys(row!.extra).sort()).toEqual(
      ["age", "bornMonthYear", "exactMatch", "livedIn", "livesIn", "recordId", "recordType", "relatives", "relativesTruncated"],
    );
  });
});

describe("the empty answer", () => {
  it("is an answer to the parser, in the site's words", () => {
    expect(page("results-none.html")).toMatch(/No results found for/);
    expect(parse("results-none.html")).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });

  /**
   * The site serves "nobody by that name" with status 404, and the route checks
   * the status before the parser. The recipe declares 404 as a status that may
   * carry the answer, so the parser reads this page first. Asserted on the
   * registered recipe, not the spec, because the template is what could drop it.
   */
  it("declares 404 as an answer, on the registered recipe itself", () => {
    expect(statusFailure(404, "fastpeoplesearch")).toMatchObject({ error: { code: "not_found" } });
    expect(mayBeAnAnswer(recipe(), 404)).toBe(true);
    expect(mayBeAnAnswer(recipe(), 503)).toBe(false);
  });
});

describe("the watch fix, on this host's own pages", () => {
  for (const file of ["results-public-figure.html", "results-none.html"]) {
    it(`${file} is not a challenge`, () => {
      const url = "https://www.fastpeoplesearch.com/name/x";
      expect(classify({ requested_url: url, final_url: url, title: "", html: page(file), status: 200 }, { class: "anon", login_urls: [] })).toBeNull();
    });
  }
});

describe("the fixture", () => {
  it("carries no private person on the card", () => {
    const dom = new JSDOM(page("results-public-figure.html"));
    const card = dom.window.document.querySelector("div.card[id]")!;
    for (const el of card.querySelectorAll("[title]")) {
      expect(/Sentinel/.test(el.getAttribute("title")!), "a title").toBe(true);
    }
    for (const a of card.querySelectorAll("a[href]")) {
      expect(/sentinel/.test(a.getAttribute("href")!), "a link").toBe(true);
    }
    for (const a of card.querySelectorAll("div > a")) {
      expect(/Sentinel/.test(a.textContent!), "a listed place or relative").toBe(true);
    }
  });

  for (const file of ["results-public-figure.html", "results-none.html"]) {
    it(`${file} carries nobody who made it`, () => {
      expectNoVisitor(page(file), "fastpeoplesearch.com");
    });
  }
});
