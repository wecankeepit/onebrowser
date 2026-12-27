/**
 * The Google parser, against real pages saved from this daemon's own searches.
 *
 * The parser runs inside the page in production; here it runs inside jsdom
 * against the same fixtures, which is how the page-signals expression is tested
 * too. What is being pinned is the contract's rule: ads, related questions,
 * knowledge panels and sitelinks are not results, and an empty list must mean
 * Google showed nothing rather than that the parser did not recognise the page.
 */
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { SEARCH_PARSER, type ParsedSearch } from "../src/consumers/googlong/parse.ts";

const FIXTURES = "test/fixtures/google";

function parse(file: string): ParsedSearch {
  const dom = new JSDOM(readFileSync(`${FIXTURES}/${file}`, "utf8"), {
    url: "https://www.google.com/search?q=test",
    runScripts: "outside-only",
  });
  return dom.window.eval(SEARCH_PARSER) as ParsedSearch;
}

/**
 * Every page this parser is expected to read.
 *
 * The `web-` prefix is the list, and `regression-*.html` is deliberately not in
 * it: those are pages the parser *cannot* read, kept as evidence of what a site
 * changed. Including one would make this suite fail for a reason that is not
 * the parser's fault, and excluding it by name later would look like somebody
 * silencing a failure. See README-2026-09-12.md, and `scripts/refresh-fixtures.mjs`,
 * which is what keeps this list from going stale — the reason this suite did
 * not catch Google dropping result destinations for four days is that nothing
 * ever refreshed a fixture, so it never saw the page that had changed.
 */
const pages = readdirSync(FIXTURES).filter((f) => f.startsWith("web-") && f.endsWith(".html"));

/** The headings the page shows, and how many of them are not results. */
function countHeadings(file: string): { headings: number; excluded: number } {
  const dom = new JSDOM(readFileSync(`${FIXTURES}/${file}`, "utf8"), {
    url: "https://www.google.com/search?q=test",
    runScripts: "outside-only",
  });
  return dom.window.eval(`(() => {
    const all = Array.from(document.querySelectorAll("#rso h3"));
    const notResults = "#tads,[data-text-ad],.related-question-pair,g-scrolling-carousel,.kp-wholepage,#rhs";
    return { headings: all.length, excluded: all.filter((h) => h.closest(notResults)).length };
  })()`) as { headings: number; excluded: number };
}

describe("the search parser, on every saved page", () => {
  it("has pages to work on", () => {
    expect(pages.length).toBeGreaterThan(0);
  });

  for (const page of pages) {
    describe(page, () => {
      const parsed = parse(page);

      it("recognises the results container", () => {
        expect(parsed.sawContainer).toBe(true);
      });

      /**
       * What the M9 blocker turned out to be, kept as a test because it is the
       * fragile part of this parser.
       *
       * Google gives this daemon `/goto?url=<encrypted payload>` for every
       * result and keeps the destination in a JavaScript blob, where the
       * payload appears immediately before it. The payload occurs several times
       * in that blob — once for the link, once for the "about this result"
       * panel — and only one occurrence is followed by the destination array.
       * Matching the first occurrence finds nothing, which is what made this
       * look unsolvable for an afternoon.
       */
      it("resolves every redirect to a real destination", () => {
        expect(parsed.results.length).toBeGreaterThanOrEqual(3);
        expect(parsed.results.length).toBeLessThanOrEqual(20);

        // Every anchor on the page is a redirect, so every one of these came
        // out of the blob rather than out of an href.
        const html = readFileSync(`${FIXTURES}/${page}`, "utf8");
        expect(html).toContain('href="/goto?url=');
        for (const result of parsed.results) {
          expect(result.url).not.toContain("/goto");
        }
      });

      it("finds every heading that is a result, and no others", () => {
        // Not "most": exactly the organic ones. What is left out is left out on
        // purpose — carousels and related questions — and the arithmetic says
        // so, which is a stronger claim than a tolerance would be.
        const { headings, excluded } = countHeadings(page);
        expect(parsed.results.length).toBe(headings - excluded);
      });

      /**
       * These fixtures are pages from before 8 September 2026, when Google
       * still published destinations, so every result on them has one. A
       * linkless result is not wrong any more — the parser reports what the
       * page has — but a page that *did* publish links must still yield them.
       */
      it("gives every result a destination that is not Google", () => {
        for (const result of parsed.results) {
          expect(result.url).toMatch(/^https?:\/\//);
          expect(new URL(result.url!).hostname).not.toMatch(/(^|\.)google\./);
        }
      });

      it("carries no tracking parameters", () => {
        for (const result of parsed.results) {
          const params = new URL(result.url!).searchParams;
          for (const key of params.keys()) {
            expect(key).not.toMatch(/^(utm_|fbclid|gclid|msclkid)/i);
          }
        }
      });

      it("numbers them from one, in order, with no repeats", () => {
        expect(parsed.results.map((r) => r.position)).toEqual(
          parsed.results.map((_, index) => index + 1),
        );
        expect(new Set(parsed.results.map((r) => r.url)).size).toBe(parsed.results.length);
      });

      it("gives every result a title", () => {
        for (const result of parsed.results) expect(result.title.length).toBeGreaterThan(0);
      });

      it("dates what it can, in ISO, and says null rather than guessing", () => {
        for (const result of parsed.results) {
          if (result.publishedDate === null) continue;
          expect(result.publishedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(Number.isNaN(Date.parse(result.publishedDate))).toBe(false);
        }
      });
    });
  }
});

describe("what a snippet is and is not", () => {
  it("leaves out the controls Google appends to it", () => {
    // "Read more" is a button. A snippet that ends with the name of a button
    // is a snippet that reads wrong wherever googlong shows it.
    for (const page of pages) {
      for (const result of parse(page).results) {
        expect(result.snippet).not.toMatch(/Read more$/i);
      }
    }
  });
});

describe("what the parser refuses to call a result", () => {
  it("says it did not see a container rather than returning an empty success", () => {
    // The distinction the contract cares about most: a page it cannot read is
    // parse_failed, never an empty list of results.
    const dom = new JSDOM("<html><body><p>nothing here</p></body></html>", {
      url: "https://www.google.com/search?q=test",
      runScripts: "outside-only",
    });
    const parsed = dom.window.eval(SEARCH_PARSER) as ParsedSearch;

    expect(parsed.sawContainer).toBe(false);
    expect(parsed.results).toEqual([]);
  });

  it("skips ads, related questions and carousels", () => {
    const dom = new JSDOM(
      `<html><body><div id="rso">
         <div id="tads"><a href="https://ad.example/x"><h3>An advertisement</h3></a></div>
         <div class="related-question-pair"><a href="https://paa.example/y"><h3>A question</h3></a></div>
         <g-scrolling-carousel><a href="https://video.example/z"><h3>A video</h3></a></g-scrolling-carousel>
         <div data-hveid="1"><a href="https://real.example/page"><h3>A real result</h3></a>
           <div class="VwiC3b">The snippet.</div><cite>real.example › page</cite></div>
       </div></body></html>`,
      { url: "https://www.google.com/search?q=test", runScripts: "outside-only" },
    );
    const parsed = dom.window.eval(SEARCH_PARSER) as ParsedSearch;

    expect(parsed.results.map((r) => r.title)).toEqual(["A real result"]);
    expect(parsed.results[0]!.snippet).toBe("The snippet.");
    expect(parsed.results[0]!.displayedUrl).toBe("real.example › page");
  });

  it("unwraps a Google redirect and strips its tracking", () => {
    const dom = new JSDOM(
      `<html><body><div id="rso"><div data-hveid="1">
         <a href="/url?q=https%3A%2F%2Freal.example%2Fpage%3Futm_source%3Dgoogle%26id%3D7"><h3>Wrapped</h3></a>
       </div></div></body></html>`,
      { url: "https://www.google.com/search?q=test", runScripts: "outside-only" },
    );
    const parsed = dom.window.eval(SEARCH_PARSER) as ParsedSearch;

    expect(parsed.results[0]!.url).toBe("https://real.example/page?id=7");
  });

  it("reads the two date shapes Google prints, and no others", () => {
    const dom = new JSDOM(
      `<html><body><div id="rso">
         <div data-hveid="1"><a href="https://a.example/1"><h3>One</h3></a>
           <div class="VwiC3b">29 Jul 2019 — a thing happened</div></div>
         <div data-hveid="2"><a href="https://b.example/2"><h3>Two</h3></a>
           <div class="VwiC3b">Jul 29, 2019 — another thing</div></div>
         <div data-hveid="3"><a href="https://c.example/3"><h3>Three</h3></a>
           <div class="VwiC3b">no date at all here</div></div>
       </div></body></html>`,
      { url: "https://www.google.com/search?q=test", runScripts: "outside-only" },
    );
    const parsed = dom.window.eval(SEARCH_PARSER) as ParsedSearch;

    expect(parsed.results.map((r) => r.publishedDate)).toEqual(["2019-07-29", "2019-07-29", null]);
  });
});

/**
 * The terms Google dropped, contract 1.2.9 §4.2.
 *
 * googlong's keyword-first rule hides any hit Google would not have surfaced
 * for the full query, and Google is the only place that says so — Serper does
 * not pass the line through. The fixture is one live navigation on anon for
 * googlong's own test query.
 */
describe("what Google left out of a relaxed result", () => {
  const page = readFileSync(`${FIXTURES}/missing-terms.html`, "utf8");

  it("reads the struck-through term, not the sentence around it", () => {
    const parsed = parse("missing-terms.html");
    const relaxed = parsed.results.filter((r) => r.missingTerms.length > 0);
    expect(relaxed.length).toBeGreaterThan(0);
    expect(relaxed[0]!.missingTerms).toEqual(["Chen"]);
  });

  /**
   * The contract describes the line as "Missing: <term> ‎| Must include:".
   * Google printed "Show results with:" on the day the fixture was captured,
   * so a parser that split on the wording would already be broken.
   */
  it("does not depend on the wording after the separator", () => {
    expect(page).toContain("Show results with");
    expect(page).not.toContain("Must include");
    expect(parse("missing-terms.html").results.some((r) => r.missingTerms.length > 0)).toBe(true);
  });

  it("gives every other entry an empty list rather than null", () => {
    for (const result of parse("missing-terms.html").results) {
      expect(Array.isArray(result.missingTerms), result.url ?? result.title).toBe(true);
    }
  });

  it("says nothing was dropped on a page that has no such line", () => {
    const ordinary = parse("web-headless-chrome-cdp.html");
    expect(ordinary.results.length).toBeGreaterThan(0);
    for (const result of ordinary.results) expect(result.missingTerms).toEqual([]);
  });
});
