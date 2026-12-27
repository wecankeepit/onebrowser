/**
 * The quodb parser, against the page the daemon received.
 *
 * The fixture is one public search results page captured 7 September 2026 from
 * the anonymous profile — the same thing any visitor sees, and the only live
 * fetch this recipe cost beyond checking what the site says about being read.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngines, engineFor } from "../src/engines/index.ts";

const FIXTURE = "test/fixtures/quodb/search-rain-in-spain.html";

function parse(file = FIXTURE) {
  const dom = new JSDOM(readFileSync(file, "utf8"), {
    url: "https://www.quodb.com/search/the%20rain%20in%20spain",
    runScripts: "outside-only",
  });
  return dom.window.eval(engineFor("quodb")!.parser) as {
    sawContainer: boolean;
    results: Record<string, unknown>[];
    candidates: number;
  };
}

beforeAll(async () => {
  await loadEngines();
});

describe("the results page", () => {
  it("recognises it, which is the difference between empty and broken", () => {
    expect(parse().sawContainer).toBe(true);
  });

  it("finds the rows that are results and not the ones that are furniture", () => {
    // Ten `tr` on the page; five carry a matched line. The rest are layout.
    expect(parse().results.length).toBe(5);
  });

  it("links to the quote rather than to the search that found it", () => {
    for (const result of parse().results) {
      expect(String(result["url"])).toMatch(
        /^https:\/\/www\.quodb\.com\/details\/index\.php\?phrase_id=\d+$/,
      );
    }
  });

  it("reads the timestamp from what the card records, not what it renders", () => {
    // The card writes milliseconds in a data attribute beside the HH:mm:ss it
    // displays; reparsing the rendered string would be a second source of truth.
    const first = parse().results[0]!;
    const extra = first["extra"] as { timestampSec: number };
    expect(extra.timestampSec).toBeCloseTo(4276.1, 1);
  });

  it("splits the film from its year", () => {
    const extra = parse().results[0]!["extra"] as { film: string; year: number };
    expect(extra.film).toBe("My Fair Lady");
    expect(extra.year).toBe(1964);
    // Every result should manage both, or the split is fragile.
    for (const result of parse().results) {
      const e = result["extra"] as { film: string | null; year: number | null };
      expect(e.film, JSON.stringify(result["title"])).toBeTruthy();
      expect(typeof e.year === "number" || e.year === null).toBe(true);
    }
  });

  /**
   * The safeguard, and it costs nothing because the site agrees with it: the
   * Context control fetches on hover, so the surrounding lines are not in the
   * page. Filling this would mean a second request per result.
   */
  it("returns no context, because the card does not show any", () => {
    for (const result of parse().results) {
      expect((result["extra"] as { context: string[] }).context).toEqual([]);
    }
  });

  it("says null rather than empty string for what the page does not carry", () => {
    // data-imdb is present and blank on every row; character and a clip link
    // are not in the results markup at all. A consumer can tell "absent" from
    // "blank" only if we bother to.
    const extra = parse().results[0]!["extra"] as Record<string, unknown>;
    expect(extra["imdbId"]).toBeNull();
    expect(extra["character"]).toBeNull();
    expect(extra["clipUrl"]).toBeNull();
    expect(extra["publishedDate"]).toBeUndefined();
    expect(parse().results[0]!["publishedDate"]).toBeNull();
  });

  it("numbers the results in order", () => {
    const results = parse().results;
    expect(results.map((r) => r["position"])).toEqual(results.map((_, i) => i + 1));
  });

  it("does not recognise a page that is not results", () => {
    const dom = new JSDOM(`<html><body><table><tr><td>nothing</td></tr></table></body></html>`, {
      url: "https://www.quodb.com/",
      runScripts: "outside-only",
    });
    const out = dom.window.eval(engineFor("quodb")!.parser) as { sawContainer: boolean };
    expect(out.sawContainer).toBe(false);
  });
});

describe("how the engine is configured", () => {
  it("puts the query in the path, which is what the site reads", () => {
    expect(engineFor("quodb")!.url({ q: "the rain in spain", page: 1, params: {} })).toBe(
      "https://www.quodb.com/search/the%20rain%20in%20spain",
    );
  });

  it("runs on the anonymous profile", () => {
    expect(engineFor("quodb")!.profile).toBe("anon");
  });

  it("asks slowly, because the site's tolerance is not known", () => {
    const cadence = engineFor("quodb")!.cadence;
    expect(cadence.minGapMs).toBe(15_000);
    expect(cadence.perHour).toBe(12);
    expect(cadence.perDay).toBe(100);
    // Slower than Google, which is the point of a per-recipe cadence.
    expect(cadence.minGapMs).toBeGreaterThan(engineFor("google")!.cadence.minGapMs);
  });

  it("can tell a page that never rendered from one it cannot parse", () => {
    expect(engineFor("quodb")!.shell).toBe("#search_box");
  });

  it("refuses a param, because it takes none", () => {
    expect(() => engineFor("quodb")!.validate!({ year: "1964" })).toThrow(/takes no params/);
    expect(engineFor("quodb")!.validate!({})).toEqual({});
  });
});

/**
 * A search that matched nothing, which quodb reported as markup drift for as
 * long as it existed.
 *
 * The parser read "no rows" as "we did not recognise the page", so an empty
 * dialogue search and a broken parser were the same answer — and googlong
 * alerts on `parse_failed` as drift. Nine of their eleven quodb requests
 * between 7 and 13 September 2026 answered `parse_failed` after a fourteen
 * second wait; the two that answered took 2.5 seconds. Bimodal, because the
 * slow ones were queries with no match.
 *
 * The saved page is a real one: `zqxjkv quokka zaragoza nonsense`, fetched on
 * 13 September through the daemon's own run route.
 */
describe("a search that found nothing", () => {
  const NOTHING = "test/fixtures/quodb/search-no-matches.html";

  it("recognises the page, which is the difference between empty and broken", () => {
    expect(parse(NOTHING).sawContainer).toBe(true);
  });

  it("is an empty answer rather than a parser failure", () => {
    const page = parse(NOTHING);
    expect(page.results).toEqual([]);
    expect(page.candidates).toBe(0);
  });

  /**
   * The distinction the `candidates` rule turns on: rows the parser believed
   * were results and could not read is drift; no such rows is the site's own
   * answer. A page with no matches has none of either.
   */
  it("claims no candidates, so the caller reads it as an empty search", () => {
    const page = parse(NOTHING);
    expect(page.candidates).toBe(0);
    expect(page.sawContainer && page.candidates === 0).toBe(true);
  });

  /**
   * Checked on 13 September 2026 and recorded so nobody re-opens it hoping: the
   * page carries no marker that says the search finished and found nothing.
   * Tapesearch's empty page says "Found 0 episodes in 0 podcasts" and the
   * daemon believes it; quodb's says nothing at all, so an empty answer costs
   * the full results wait.
   */
  it("carries no positive empty state, which is why the wait cannot be shortened", () => {
    const dom = new JSDOM(readFileSync("test/fixtures/quodb/search-no-matches.html", "utf8"), {
      url: "https://www.quodb.com/search/x",
    });
    const d = dom.window.document;

    // The count element the site would fill is empty — on the page that
    // matched nothing *and* on the page that matched five.
    expect((d.querySelector("#num_found")?.textContent ?? "").trim()).toBe("");
    const matched = new JSDOM(readFileSync(FIXTURE, "utf8"), { url: "https://www.quodb.com/search/x" });
    expect((matched.window.document.querySelector("#num_found")?.textContent ?? "").trim()).toBe("");

    // And nothing on the page says so in words.
    const says = [...d.querySelectorAll("body *")].some(
      (el) => el.children.length === 0 && /no result|not found|0 result|no match/i.test(el.textContent ?? ""),
    );
    expect(says).toBe(false);
  });

  it("still reads a page that did match, unchanged", () => {
    const found = parse("test/fixtures/quodb/search-rain-in-spain.html");
    expect(found.sawContainer).toBe(true);
    expect(found.results.length).toBeGreaterThan(0);
  });
});
