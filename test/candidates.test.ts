/**
 * Telling "the site found nothing" from "we could not read what it found".
 *
 * `google/search` answered `ok` with zero results for four days in September
 * 2026 — from the 8th, when Google stopped publishing result destinations, to
 * the 12th, when somebody happened to look. Every row was dropped for want of a
 * URL. The container was there, so `sawContainer` was true, so the answer was
 * an empty success with a warning nobody was watching.
 *
 * The number that would have said otherwise on the first request is how many
 * rows the parser *believed were results* and could not turn into one. It comes
 * from the parser because only the parser knows what it considered; a selector
 * in the caller would be a second definition of "what a result looks like",
 * free to drift from the parser's own, and that is a rule that rots without
 * ever failing.
 */
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  acceptsUnlinked,
  isUsableUnlinked,
  SEARCH_PARSER,
  type SearchResult,
} from "../src/consumers/googlong/parse.ts";
import { engineFor, engineIds, loadEngines } from "../src/engines/index.ts";

await loadEngines();

const FIXTURES = "test/fixtures/google";

function parse(parser: string, file: string): { sawContainer: boolean; results: SearchResult[]; candidates: number } {
  const dom = new JSDOM(readFileSync(file, "utf8"), {
    url: "https://www.google.com/search?q=test",
    runScripts: "outside-only",
  });
  return dom.window.eval(parser) as { sawContainer: boolean; results: SearchResult[]; candidates: number };
}

describe("every engine's parser reports what it considered", () => {
  for (const id of engineIds()) {
    it(`${id} declares candidates`, () => {
      // Not a fixture test: an empty document exercises the "nothing here"
      // path, where every parser must still answer with the whole shape.
      const dom = new JSDOM("<html><body></body></html>", {
        url: "https://example.com/",
        runScripts: "outside-only",
      });
      const out = dom.window.eval(engineFor(id)!.parser) as Record<string, unknown>;
      expect(out).toHaveProperty("candidates");
      expect(typeof out["candidates"]).toBe("number");
    });
  }
});

describe("a page whose results can be read", () => {
  const pages = readdirSync(FIXTURES).filter((f) => f.startsWith("web-") && f.endsWith(".html"));

  for (const page of pages) {
    it(`${page} counts at least as many candidates as results`, () => {
      const out = parse(SEARCH_PARSER, `${FIXTURES}/${page}`);
      expect(out.candidates).toBeGreaterThanOrEqual(out.results.length);
      expect(out.results.length).toBeGreaterThan(0);
    });
  }
});

/**
 * The page itself, captured on 12 September 2026. Seven headings that look
 * exactly like results, and not one of them can be turned into one, because the
 * destination is no longer anywhere in the document.
 */
describe("the page that answered ok for four days", () => {
  const file = `${FIXTURES}/regression-2026-09-12-goto-without-destination.html`;

  it("is recognised, which is why it was reported as an empty success", () => {
    expect(parse(SEARCH_PARSER, file).sawContainer).toBe(true);
  });

  /**
   * The parser reports the rows; it stopped dropping them on 12 September when
   * `accept_unlinked` arrived, because a row dropped in the page is a row the
   * caller cannot choose to accept. Every one of the seven has a title and a
   * breadcrumb and no destination, which is exactly the state of the page.
   */
  it("yields seven rows, none of which carry a link", () => {
    const out = parse(SEARCH_PARSER, file);
    expect(out.candidates).toBe(7);
    expect(out.results).toHaveLength(7);
    expect(out.results.every((r) => r.url === null)).toBe(true);
    expect(out.results.every((r) => r.title.length > 0)).toBe(true);
    expect(out.results.every((r) => (r.displayedUrl ?? "").length > 0)).toBe(true);
  });

  /**
   * The rule `runEngine` applies, exercised through the functions it actually
   * calls rather than restated here — a test that restates a rule agrees with
   * itself no matter what the rule does.
   */
  const verdict = (out: ReturnType<typeof parse>, params: Record<string, string>) => {
    if (!out.sawContainer) return "parse_failed";
    const kept = out.results.filter((r) =>
      r.url ? true : acceptsUnlinked(params) && isUsableUnlinked(r),
    );
    return kept.length === 0 && out.candidates > 0 ? "parse_failed" : "ok";
  };

  it("is parse_failed for a caller that needs links, which is the default", () => {
    expect(verdict(parse(SEARCH_PARSER, file), {})).toBe("parse_failed");
  });

  it("is an answer for a caller that asked to accept unlinked results", () => {
    expect(verdict(parse(SEARCH_PARSER, file), { accept_unlinked: "true" })).toBe("ok");
  });

  it("is still parse_failed for a caller that opted in, if the rows are unusable", () => {
    // Accepting linkless results is not accepting stubs: a row with no link
    // and no snippet is a row this failed to read.
    const stubs = {
      sawContainer: true,
      candidates: 3,
      results: [{ title: "A title", snippet: "" }],
    };
    const kept = stubs.results.filter((r) => acceptsUnlinked({ accept_unlinked: "true" }) && isUsableUnlinked(r));
    expect(kept).toHaveLength(0);
  });

  it("still calls a genuinely empty page an empty success", () => {
    // A recognised container with nothing in it is the site's answer, and
    // turning that into parse_failed would be the opposite mistake.
    const dom = new JSDOM(`<html><body><div id="rso"></div></body></html>`, {
      url: "https://www.google.com/search?q=test",
      runScripts: "outside-only",
    });
    const out = dom.window.eval(SEARCH_PARSER) as ReturnType<typeof parse>;
    expect(out.sawContainer).toBe(true);
    expect(out.candidates).toBe(0);
    expect(verdict(out, {})).toBe("ok");
  });
});
