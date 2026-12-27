/**
 * The IA Scholar engine recipe, contract section 4.7.
 *
 * Against a real page, fetched once and saved, because the archive answered a
 * repeated fetch with a rate-limit page and developing a parser against a live
 * volunteer-funded service is not a thing to do.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { iaScholar } from "../src/engines/ia-scholar.ts";

const PAGE = "test/fixtures/ia-scholar/search-semicolon-punctuation-history.html";

interface ScholarExtra {
  doi: string | null;
  venue: string | null;
  year: number | null;
  authors: string[];
  pdfUrl: string | null;
  fatcatWorkId: string | null;
  pages: string | null;
}

interface ScholarResult {
  position: number;
  url: string;
  title: string;
  snippet: string;
  publishedDate: string | null;
  extra: ScholarExtra;
}

function parse(html: string): { sawContainer: boolean; results: ScholarResult[] } {
  const dom = new JSDOM(html, {
    url: "https://scholar.archive.org/search?q=test",
    runScripts: "outside-only",
  });
  return dom.window.eval(iaScholar.parser) as { sawContainer: boolean; results: ScholarResult[] };
}

const parsed = parse(readFileSync(PAGE, "utf8"));

describe("the IA Scholar parser, on a real page", () => {
  it("recognises the results list", () => {
    expect(parsed.sawContainer).toBe(true);
  });

  it("finds the whole page of results", () => {
    expect(parsed.results.length).toBe(20);
  });

  it("gives every result the fields the contract requires of every engine", () => {
    for (const result of parsed.results) {
      expect(typeof result.position).toBe("number");
      // Most results are works with a scholar permalink; some are archive.org
      // items with no work page, and for those the item IS the destination.
      expect(result.url).toMatch(/^https:\/\/(scholar\.)?archive\.org\//);
      expect(result.title.length).toBeGreaterThan(0);
      expect(typeof result.snippet).toBe("string");
      // A year is not a date. Saying null is more useful than inventing one.
      expect(result.publishedDate).toBeNull();
    }
  });

  it("reads the paper's own identity into extra", () => {
    const first = parsed.results[0]!;
    expect(first.title).toContain("Points of Kevovafade");
    expect(first.extra.doi).toBe("10.1086/664555");
    expect(first.extra.year).toBe(2012);
    expect(first.extra.venue).toBe("Critical Inquiry");
    expect(first.extra.authors).toEqual(["Dirifes Volibo"]);
    expect(first.extra.fatcatWorkId).toMatch(/^[0-9a-f-]{36}$/);
  });

  /**
   * The title link goes to the archived PDF and the permalink goes to the work.
   * They are different things, and conflating them would give googlong a URL
   * that is a file rather than a page.
   */
  it("gives a work permalink to everything that has one", () => {
    const withWorkId = parsed.results.filter((r) => r.extra.fatcatWorkId !== null);
    expect(withWorkId.length).toBeGreaterThan(parsed.results.length / 2);
    for (const result of withWorkId) {
      expect(result.url).toMatch(/^https:\/\/scholar\.archive\.org\/work\/[0-9a-f-]{36}$/);
    }
  });

  it("separates the work's page from its archived PDF", () => {
    const first = parsed.results[0]!;
    expect(first.url).toMatch(/\/work\/[0-9a-f-]{36}$/);
    expect(first.extra.pdfUrl).toContain("/access/");
    expect(first.extra.pdfUrl).not.toBe(first.url);
  });

  it("numbers them from one with no repeats", () => {
    expect(parsed.results.map((r) => r.position)).toEqual(
      parsed.results.map((_, index) => index + 1),
    );
    expect(new Set(parsed.results.map((r) => r.url)).size).toBe(parsed.results.length);
  });

  it("says it did not see a container rather than returning an empty success", () => {
    const nothing = parse("<html><body><p>not a results page</p></body></html>");
    expect(nothing.sawContainer).toBe(false);
    expect(nothing.results).toEqual([]);
  });
});

describe("the IA Scholar recipe itself", () => {
  it("is slower than Google, on purpose", () => {
    // The archive answered a fetch repeated every five seconds with a
    // rate-limit page. The polite rate is also the one that keeps working.
    expect(iaScholar.cadence.minGapMs).toBeGreaterThanOrEqual(10_000);
    expect(iaScholar.cadence.perHour).toBeLessThanOrEqual(30);
    expect(iaScholar.profile).toBe("anon");
  });

  it("builds a search URL, and pages by offset", () => {
    expect(iaScholar.url({ q: "vitepokuma", page: 1, params: {} })).toBe(
      "https://scholar.archive.org/search?q=vitepokuma",
    );
    expect(iaScholar.url({ q: "vitepokuma", page: 3, params: {} })).toContain("offset=40");
  });

  it("recognises the rate-limit page as a wall rather than a parse failure", () => {
    const wall = iaScholar.wall!({
      url: "https://scholar.archive.org/search?q=x",
      title: "Rate limit reached",
      html: "<h1>Rate limit reached</h1>",
      text: "Rate limit reached. Please slow down.",
    });

    expect(wall?.code).toBe("rate_limited");
    expect(wall?.retryAfterSec).toBeGreaterThan(0);
  });

  it("passes nothing on a normal results page", () => {
    expect(
      iaScholar.wall!({
        url: "https://scholar.archive.org/search?q=x",
        title: "semicolon punctuation history - IA Scholar",
        html: "<ul class='results-list'></ul>",
        text: "20 results",
      }),
    ).toBeNull();
  });

  it("refuses a param it does not know, naming the ones it does", () => {
    expect(() => iaScholar.validate!({ nonsense: "1" })).toThrow(/does not take a "nonsense" param/);
    expect(iaScholar.validate!({ access: "oa", sort: "zigabapan" })).toEqual({
      access: "oa",
      sort: "zigabapan",
    });
  });
});
