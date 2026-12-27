/**
 * truepeoplesearch.com, read off three captures taken on `anon` on
 * 29 September 2026. The fixtures are the real pages with every value the cards
 * carried about the people found replaced by a sentinel; the public name
 * searched for stays.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { classify } from "../src/challenge/classify.ts";
import { expectNoVisitor, expectScrubbed } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/truepeoplesearch";
const PAGE_URL = "https://www.truepeoplesearch.com/results";
const page = (file: string) => readFileSync(`${DIR}/${file}`, "utf8");
const recipe = () => engineFor("people_truepeoplesearch")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  results: { url: string; title: string; extra: Record<string, unknown> }[];
}

function parse(file: string): Parsed {
  const dom = new JSDOM(page(file), { url: PAGE_URL, runScripts: "outside-only" });
  return dom.window.eval(recipe().parser) as Parsed;
}

describe("what the recipe asks and how", () => {
  it("asks the site's own form, with the whole name in its one name field", () => {
    const url = new URL(
      recipe().url({ q: "", page: 1, params: { first: "Sidemi", last: "Fenodad", place: "Omaha, NE" } }),
    );
    expect(url.origin + url.pathname).toBe(PAGE_URL);
    expect(url.searchParams.get("name")).toBe("Sidemi Fenodad");
    expect(url.searchParams.get("citystatezip")).toBe("Omaha, NE");
  });

  it("runs on anon at the aggregator cadence, and types nothing", () => {
    expect(recipe().profile).toBe("anon");
    expect(recipe().cadence.minGapMs).toBe(10_000);
    expect(recipe().cadence.perHour).toBe(12);
    expect(recipe().drive).toBeUndefined();
  });

  it("answers as people_search, the engine every people-search host shares", () => {
    expect(recipe().engine).toBe("people_search");
  });
});

describe("the results page", () => {
  it("reads the eight cards the page says it found", () => {
    const out = parse("results-public-figure.html");
    expect(page("results-public-figure.html")).toMatch(/8 records found/);
    expect(out.sawContainer).toBe(true);
    expect(out.candidates).toBe(8);
    expect(out.results).toHaveLength(8);
  });

  /**
   * The ninth card: `d-none`, a repeat of the first person, a detail id in a
   * different alphabet. The fixture keeps it — with its id replaced, but still
   * marked as the odd one — so this test is about a card that is really there.
   */
  it("skips the card nobody can see, and publishes nothing that points at it", () => {
    const html = page("results-public-figure.html");
    expect(html).toMatch(/card-summary[^"]*d-none" data-detail-link="\/find\/person\/ptrapsentinel/);
    const out = parse("results-public-figure.html");
    expect(out.results.some((row) => row.url.includes("trap"))).toBe(false);
  });

  it("publishes the card's own detail link and the id behind it", () => {
    const [first] = parse("results-public-figure.html").results;
    expect(first!.url).toMatch(/^https:\/\/www\.truepeoplesearch\.com\/find\/person\/psentinel\d+$/);
    expect(first!.extra["recordId"]).toBe(first!.url.slice(first!.url.lastIndexOf("/") + 1));
  });

  it("reads age and place off the one line that carries both", () => {
    const [first] = parse("results-public-figure.html").results;
    expect(first!.extra["age"]).toBe(34);
    expect(first!.extra["livesIn"]).toMatch(/^Sentinel City/);
  });

  it("drops the relative the card cut short, and says it was cut", () => {
    const [first] = parse("results-public-figure.html").results;
    const relatives = first!.extra["relatives"] as string[];
    expect(relatives.length).toBeGreaterThan(0);
    expect(relatives.every((name) => !name.endsWith("..."))).toBe(true);
    expect(first!.extra["relativesTruncated"]).toBe(true);
  });

  it("says nothing about exactness, because the page says nothing", () => {
    const out = parse("results-public-figure.html");
    expect(out.results.every((row) => row.extra["exactMatch"] === null)).toBe(true);
    expect(page("results-public-figure.html")).not.toMatch(/exact match/i);
  });

  it("carries the fields the template fixes, with null where the card is silent", () => {
    const [first] = parse("results-public-figure.html").results;
    expect(Object.keys(first!.extra).sort()).toEqual(
      [
        "age",
        "bornMonthYear",
        "exactMatch",
        "livedIn",
        "livesIn",
        "recordId",
        "recordType",
        "relatives",
        "relativesTruncated",
      ].sort(),
    );
    expect(first!.extra["bornMonthYear"]).toBeNull();
    expect(first!.extra["recordType"]).toBeNull();
  });
});

describe("the empty answer", () => {
  it("is read as an answer, in the site's own words", () => {
    const out = parse("results-none.html");
    expect(page("results-none.html")).toMatch(/We could not find any records/);
    expect(out).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });
});

/**
 * Both result pages carry a 0×0 `display: none` reCAPTCHA aframe from the ad
 * stack — on every search, not intermittently as on familytreenow. Before
 * `81785f5` every search on this host would have come back `challenge`.
 */
describe("the classifier", () => {
  for (const file of ["results-public-figure.html", "results-none.html"]) {
    it(`carries the hidden aframe on ${file}, and is not walled by it`, () => {
      const html = page(file);
      expect(html).toMatch(/<iframe[^>]+recaptcha\/api2\/aframe[^>]+width="0"/);
      const snapshot = { requested_url: PAGE_URL, final_url: PAGE_URL, title: "", html, status: 200 };
      expect(classify(snapshot, { class: "anon", login_urls: [] })).toBeNull();
    });
  }
});

describe("the fixture", () => {
  it("carries no personal value out of the capture", () => {
    const html = page("results-public-figure.html");
    const cards = [...html.matchAll(/<span class="content-value">([\s\S]*?)<\/span>/g)].map((m) =>
      m[1]!.replace(/\s+/g, " ").trim(),
    );
    expectScrubbed(html, cards);
    expect(html).not.toMatch(/\/find\/person\/p(?!sentinel|trapsentinel)[a-z0-9]{10,}/);
  });
});

/** The visitor, not the people: see expectNoVisitor. Every fixture, the empty ones included. */
describe("the fixtures carry nobody who made them", () => {
  for (const file of ["results-public-figure.html", "results-none.html"]) {
    it(`${file} holds no address, blob or identifier of the visitor`, () => {
      expectNoVisitor(readFileSync(`${DIR}/${file}`, "utf8"), "truepeoplesearch.com");
    });
  }
});
