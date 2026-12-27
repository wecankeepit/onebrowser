/**
 * Results the page published no link for, and the flag that accepts them.
 *
 * Google stopped publishing result destinations on 8 September 2026: the
 * redirect payload pairs with the title and snippet, and the destination is
 * resolved server-side on click. Every Google result is linkless now, and
 * `search` has been unusable to googlong for four days as a result.
 *
 * Opt-in, so their silence costs them nothing and adoption costs one field.
 * Without it the behaviour is exactly what it is today — `parse_failed`, which
 * is the truth for a caller that needs links. With it they get what the page
 * actually has.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  acceptsUnlinked,
  isUsableUnlinked,
  SEARCH_PARSER,
  type SearchResult,
} from "../src/consumers/googlong/parse.ts";
import { google } from "../src/engines/google.ts";
import { droppedForLinksOnly, emptyAnswer } from "../src/consumers/googlong/fetch.ts";

const LINKLESS = "test/fixtures/google/regression-2026-09-12-goto-without-destination.html";

function parse(file: string) {
  const dom = new JSDOM(readFileSync(file, "utf8"), {
    url: "https://www.google.com/search?q=test",
    runScripts: "outside-only",
  });
  return dom.window.eval(SEARCH_PARSER) as {
    sawContainer: boolean;
    results: SearchResult[];
    candidates: number;
  };
}

describe("reading the flag", () => {
  it("is off unless the caller asked for it", () => {
    expect(acceptsUnlinked({})).toBe(false);
    expect(acceptsUnlinked({ accept_unlinked: "false" })).toBe(false);
    // The contract puts every param value through String(), which is how
    // `params.exact` has always worked, so the true value is the string.
    expect(acceptsUnlinked({ accept_unlinked: "true" })).toBe(true);
  });

  it("is a param google will accept, and the only one", () => {
    expect(google.validate!({ accept_unlinked: true as never })).toEqual({ accept_unlinked: "true" });
    expect(() => google.validate!({ safe: "off" as never })).toThrow(/does not take a "safe" param/);
  });
});

describe("what a linkless result carries", () => {
  const results = parse(LINKLESS).results;

  it("is the whole of what the page showed, not a stub", () => {
    for (const result of results) {
      expect(result.url).toBeNull();
      expect(result.title.length).toBeGreaterThan(0);
      expect(result.displayedUrl).toBeTruthy();
      expect(Array.isArray(result.missingTerms)).toBe(true);
    }
  });

  /**
   * The breadcrumb is not a URL and must never be promoted to one.
   *
   * Google elides path segments as `…`, localises the separator, and shows a
   * readable host rather than the one that would be fetched. Anything that
   * turns it back into a link invents a destination and attributes it to the
   * page — in a citation that is worse than having no link at all.
   */
  it("puts the breadcrumb in displayedUrl and nowhere else", () => {
    for (const result of results) {
      expect(result.url).toBeNull();
      // It is not parseable as a URL, which is the shortest proof it is not one.
      expect(() => new URL(result.displayedUrl!)).toThrow();
    }
  });

  it("shows the breadcrumb in the form Google printed, separators and all", () => {
    const withPath = results.find((r) => (r.displayedUrl ?? "").includes("›"));
    expect(withPath, "no breadcrumb carried a path separator").toBeDefined();
    // Elisions are Google's; keeping them is what stops anybody reconstructing
    // a path that was never published.
    expect(withPath!.displayedUrl).toMatch(/›/);
  });

  it("does not collapse into one result for want of distinct urls", () => {
    // Every url is null, so a dedupe keyed on the url alone would leave one.
    expect(results).toHaveLength(7);
    expect(new Set(results.map((r) => r.title)).size).toBe(7);
  });
});

describe("what counts as usable when there is no link", () => {
  it("needs a title and a snippet, because that is all the caller gets", () => {
    expect(isUsableUnlinked({ title: "A paper", snippet: "About the paper." })).toBe(true);
  });

  it("rejects a stub, which is a row this failed to read rather than a linkless one", () => {
    expect(isUsableUnlinked({ title: "A paper", snippet: "" })).toBe(false);
    expect(isUsableUnlinked({ title: "", snippet: "Something" })).toBe(false);
    expect(isUsableUnlinked({ title: "   ", snippet: "   " })).toBe(false);
  });

  /**
   * The real page passes, which is the thing worth knowing: today's Google
   * results are complete records that happen to have no link, not fragments.
   */
  it("accepts every row on the page that started this", () => {
    for (const result of parse(LINKLESS).results) {
      expect(isUsableUnlinked(result), result.title).toBe(true);
    }
  });
});

describe("a page that still publishes links", () => {
  const results = parse("test/fixtures/google/web-tailscale-mac-mini.html").results;

  it("is unaffected by any of this", () => {
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) expect(result.url).toMatch(/^https?:\/\//);
  });

  it("needs no flag, since nothing is dropped for want of a link", () => {
    const kept = results.filter((r) => (r.url ? true : acceptsUnlinked({}) && isUsableUnlinked(r)));
    expect(kept).toHaveLength(results.length);
  });
});

/**
 * Card g1 (25 November): vtour's first search answered `parse_failed` and kept a drift page, "decided by the parser",
 * when the parser had read all six rows and only the link filter dropped them: the caller had not sent
 * `params.accept_unlinked`. Still `parse_failed`, so nothing a caller branches on changes, but named for what it is,
 * with no drift page; a row that truly failed to read keeps the parser's words and the drift save.
 */
describe("a page whose rows were dropped only for want of a link (card g1)", () => {
  const page = parse(LINKLESS);
  const n = page.candidates;
  const stub = { url: null, title: "A title", snippet: "" };
  const row = { url: null, title: "A title", snippet: "A snippet." };

  it("is the link filter's, with no drift page, in words that say what to send", () => {
    expect(n).toBeGreaterThan(1);
    expect(page.results).toHaveLength(n);
    expect(droppedForLinksOnly(google, page, false)).toBe(true);
    expect(emptyAnswer(google, page, false, 0)).toEqual({
      step: "link filter",
      drift: false,
      words: `google: the page showed ${n} results, none with a link; send params.accept_unlinked to take them (and resolve for destinations)`,
    });
    expect(emptyAnswer(google, { results: [row], candidates: 1 }, false, 0)!.words).toBe(
      "google: the page showed 1 result, none with a link; send params.accept_unlinked to take them (and resolve for destinations)",
    );
  });

  it("keeps the parser's words and the drift save where a counted row did not come out whole", () => {
    const parser = (words: string) => ({ step: "parser", drift: true, words });
    // One row counted but not read (a heading with no title): candidates outnumber results.
    expect(emptyAnswer(google, { results: page.results, candidates: n + 1 }, false, 0)).toEqual(parser(`google: the page showed ${n + 1} results and none could be read`));
    // A stub, which is a row this failed to read rather than a linkless one.
    expect(emptyAnswer(google, { results: [row, stub], candidates: 2 }, false, 0)).toEqual(parser("google: the page showed 2 results and none could be read"));
    expect(emptyAnswer(google, { results: [], candidates: 3 }, false, 0)).toEqual(parser("google: the page showed 3 results and none could be read"));
    // The caller accepted linkless rows and still got none: those rows were stubs, which is drift.
    expect(emptyAnswer(google, { results: [stub], candidates: 1 }, true, 0)).toEqual(parser("google: the page showed 1 result and none could be read"));
    // A recipe that takes no accept_unlinked cannot be told to send it.
    expect(emptyAnswer({ id: "quodb", params: [] }, { results: [row], candidates: 1 }, false, 0)).toEqual(parser("quodb: the page showed 1 result and none could be read"));
    expect(emptyAnswer({ id: "quodb" }, { results: [row], candidates: 1 }, false, 0)).toEqual(parser("quodb: the page showed 1 result and none could be read"));
  });

  it("is not the empty answer at all where something was kept or nothing was counted", () => {
    expect(emptyAnswer(google, page, true, n)).toBeNull();
    expect(emptyAnswer(google, { results: [], candidates: 0 }, false, 0)).toBeNull();
    expect(emptyAnswer(google, { results: [] }, false, 0)).toBeNull();
  });

  it("reads a row's fields by their types, whatever a parser handed back", () => {
    for (const odd of [null, 5, "row", { url: null, title: 5, snippet: "s" }, { url: "https://example.test/", title: "t", snippet: "s" }]) {
      expect(droppedForLinksOnly(google, { results: [odd], candidates: 1 }, false)).toBe(false);
    }
    // A caller that sent the flag was not refused for want of it; and no rows at all is no linkless page.
    expect(droppedForLinksOnly(google, page, true)).toBe(false);
    expect(droppedForLinksOnly(google, { results: [], candidates: 0 }, false)).toBe(false);
  });
});
