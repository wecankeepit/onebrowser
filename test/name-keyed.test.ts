import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { engineRequestFrom } from "../src/consumers/googlong/routes.ts";
import { nameKeyedRecipe, queryForName, NAME_KEYED_PARAMS } from "../src/engines/name-keyed.ts";
import { probeParams } from "../src/schedule/engine-probe.ts";
import type { SearchResult } from "../src/consumers/googlong/parse.ts";
import { expectNoVisitor, expectScrubbed } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const FIXTURES = "test/fixtures/familytreenow";

interface Parsed {
  sawContainer: boolean;
  results: (SearchResult & { extra?: Record<string, unknown> })[];
  candidates: number;
}

function parse(parser: string, file: string): Parsed {
  const dom = new JSDOM(readFileSync(`${FIXTURES}/${file}`, "utf8"), {
    url: "https://www.familytreenow.com/search/genealogy/results",
    runScripts: "outside-only",
  });
  return dom.window.eval(parser) as Parsed;
}

/** A body as node2bio will send it: the parts, and no `q`. */
function body(params: Record<string, unknown>): Record<string, unknown> {
  return { engine: "people_familytreenow", params };
}

describe("a name arrives in parts and the daemon joins it", () => {
  it("accepts a body with no q at all, which is the shape the handshake promised", () => {
    const parsed = engineRequestFrom("engine", body({ first: "Sidemi", last: "Fenodad" }));
    expect("error" in parsed, JSON.stringify(parsed)).toBe(false);
    const { request } = parsed as { request: { q: string; params: Record<string, string> } };
    expect(request.q).toBe("Sidemi Fenodad");
    expect(request.params).toEqual({ first: "Sidemi", last: "Fenodad" });
  });

  it("carries a place into the derived query when one is given", () => {
    const parsed = engineRequestFrom(
      "engine",
      body({ first: "Sidemi", last: "Fenodad", place: "Omaha, NE" }),
    );
    expect((parsed as { request: { q: string } }).request.q).toBe("Sidemi Fenodad, Omaha, NE");
  });

  /**
   * The other half of the seam, and the one that fails if either side moves:
   * an engine that does **not** derive its query must still be refused without
   * one. Reordering the check is what made the first test pass; this is the
   * assertion that the reorder did not quietly widen the route for everyone.
   */
  it("still refuses an ordinary engine that was sent no q", () => {
    const parsed = engineRequestFrom("engine", { engine: "quodb" });
    expect(parsed).toMatchObject({
      error: { code: "bad_request", message: 'the body must carry a non-empty "q"' },
    });
  });

  it("refuses a name with a missing half, naming which half", () => {
    const parsed = engineRequestFrom("engine", body({ first: "Sidemi" }));
    expect(parsed).toMatchObject({ error: { code: "bad_request" } });
    expect(JSON.stringify(parsed)).toContain("last");
  });

  it("refuses an unknown param rather than searching without it", () => {
    const parsed = engineRequestFrom(
      "engine",
      body({ first: "Sidemi", last: "Fenodad", middle: "E" }),
    );
    expect(parsed).toMatchObject({ error: { code: "bad_request" } });
    expect(JSON.stringify(parsed)).toContain("middle");
  });

  it("refuses a param that is present and empty", () => {
    const parsed = engineRequestFrom("engine", body({ first: "  ", last: "Fenodad" }));
    expect(parsed).toMatchObject({ error: { code: "bad_request" } });
  });

  it("takes the three params §4.7's table will name, and no others", () => {
    expect([...NAME_KEYED_PARAMS]).toEqual(["first", "last", "place"]);
  });
});

describe("the template holds what every instance shares", () => {
  const base = {
    describe: "a test instance",
    cadence: { minGapMs: 1_000, jitterMs: 0, perHour: 1, perDay: 1 },
    parser: "(() => ({ sawContainer: false, results: [], candidates: 0 }))()",
    probe: { first: "Ada", last: "Lovelace" },
    url: (name: { first: string; last: string; place?: string }) =>
      `https://example.test/?n=${name.first}+${name.last}`,
  } as const;

  it("refuses a place where the host has no field for one", () => {
    const recipe = nameKeyedRecipe({ ...base, id: "no_place", place: "unused" });
    expect(() => recipe.validate!({ first: "Ada", last: "Lovelace", place: "London" })).toThrow(
      /place/,
    );
  });

  it("insists on a place where the host's form does", () => {
    const recipe = nameKeyedRecipe({ ...base, id: "needs_place", place: "required" });
    expect(() => recipe.validate!({ first: "Ada", last: "Lovelace" })).toThrow(/place/);
  });

  it("joins a name in exactly one place, so nothing can spell it twice", () => {
    expect(queryForName({ first: "Ada", last: "Lovelace" })).toBe("Ada Lovelace");
    expect(queryForName({ first: "Ada", last: "Lovelace", place: "London" })).toBe(
      "Ada Lovelace, London",
    );
  });

  /**
   * The weekly prober builds its request with `probeParams`, which hands
   * `validate` a sentinel key, catches the refusal and passes `{}`. A template
   * that then read `params.first` would throw inside the scheduler. It does not,
   * because empty params mean the prober and the prober gets the declared
   * public figure — asserted here against the real helper rather than against a
   * hand-written `{}`, since the helper is the thing that would change.
   */
  /** Tier 3: no probe declared, so nothing to ask weekly, and an empty request searches for nobody. */
  it("lets an instance declare no probe, and then refuses to search with no name", () => {
    const { probe: _unused, ...unprobed } = base;
    const recipe = nameKeyedRecipe({ ...unprobed, id: "unprobed", place: "unused" });
    expect(recipe.probe).toBeUndefined();
    expect(() => recipe.url({ q: "", page: 1, params: {} })).toThrow(/declares no probe/);
  });

  it("survives the weekly probe, which validates nothing and passes no params", () => {
    const recipe = nameKeyedRecipe({ ...base, id: "probed", place: "optional" });
    expect(probeParams(recipe)).toEqual({});
    expect(recipe.url({ q: recipe.probe!, page: 1, params: probeParams(recipe) })).toBe(
      "https://example.test/?n=Ada+Lovelace",
    );
    expect(recipe.probe).toBe("Ada Lovelace");
  });
});

describe("familytreenow, read off two captures taken on 29 September 2026", () => {
  const recipe = () => engineFor("people_familytreenow")!;

  it("asks the site's own form, with the site's own field names", () => {
    const url = recipe().url({
      q: "",
      page: 1,
      params: { first: "Sidemi", last: "Fenodad", place: "Omaha, NE" },
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      "https://www.familytreenow.com/search/genealogy/results",
    );
    expect(parsed.searchParams.get("first")).toBe("Sidemi");
    expect(parsed.searchParams.get("last")).toBe("Fenodad");
    expect(parsed.searchParams.get("citystatezip")).toBe("Omaha, NE");
  });

  it("runs on anon and nowhere else", () => {
    expect(recipe().profile).toBe("anon");
  });

  it("is paced at the tier list's ten seconds and twelve an hour", () => {
    expect(recipe().cadence.minGapMs).toBe(10_000);
    expect(recipe().cadence.perHour).toBe(12);
  });

  /**
   * There is no `drive` and there is no click: this host runs its search from
   * the URL, so the recipe types nothing at all. Asserted rather than assumed,
   * because "a recipe types only under its own drive" is a rail and a rail that
   * nothing checks is a sentence.
   */
  it("types nothing, because the URL runs the search", () => {
    expect(recipe().drive).toBeUndefined();
  });

  it("reads all eight rows of the captured page", () => {
    const out = parse(recipe().parser, "results-public-figure.html");
    expect(out.sawContainer).toBe(true);
    expect(out.candidates).toBe(8);
    expect(out.results).toHaveLength(8);
  });

  it("marks every row inexact, because the page says the matches were widened", () => {
    const out = parse(recipe().parser, "results-public-figure.html");
    expect(out.results.every((row) => row.extra!["exactMatch"] === false)).toBe(true);
  });

  it("publishes the card's own permalink and the record id behind it", () => {
    const [first] = parse(recipe().parser, "results-public-figure.html").results;
    expect(first!.url).toMatch(/^https:\/\/www\.familytreenow\.com\/record\/[\w-]+$/);
    expect(first!.extra!["recordId"]).toBe(first!.url!.slice(first!.url!.lastIndexOf("/") + 1));
  });

  it("reads the fields the card labels, and lists the ones that are lists", () => {
    const [first] = parse(recipe().parser, "results-public-figure.html").results;
    expect(first!.extra!["bornMonthYear"]).toMatch(/^[A-Z][a-z]{2} \d{4}$/);
    expect(typeof first!.extra!["age"]).toBe("number");
    expect(Array.isArray(first!.extra!["livedIn"])).toBe(true);
    expect((first!.extra!["livedIn"] as string[]).length).toBeGreaterThan(0);
  });

  /**
   * The card ends its relatives list with an ellipsis. Half a name is not a
   * name, so the fragment is dropped and the fact that it was cut is reported —
   * the one assertion here that found a defect while being written, because the
   * first version of the filter had `...` unescaped inside a template literal
   * and was therefore "any three characters", which dropped every entry.
   */
  it("drops the fragment the card truncated and says the list was cut", () => {
    const [first] = parse(recipe().parser, "results-public-figure.html").results;
    const relatives = first!.extra!["relatives"] as string[];
    expect(relatives.length).toBeGreaterThan(0);
    expect(relatives.every((name) => !name.endsWith("..."))).toBe(true);
    expect(first!.extra!["relativesTruncated"]).toBe(true);
  });

  /**
   * The defect this repo has already paid for twice, on quodb and on
   * Tapesearch: a site with no results renders no results container, and a
   * parser that reads "no container" as "I did not recognise this page" reports
   * every name the database has never heard of as markup drift. The captured
   * zero page carries no `#summaryResults` at all — so this is not a
   * hypothetical, it is the second capture.
   */
  it("reads a genuinely empty search as an answer, not as a broken parser", () => {
    const out = parse(recipe().parser, "results-none.html");
    expect(out.sawContainer).toBe(true);
    expect(out.candidates).toBe(0);
    expect(out.results).toHaveLength(0);
  });

  it("the captured zero page really has no results table, which is why that matters", () => {
    const html = readFileSync(`${FIXTURES}/results-none.html`, "utf8");
    expect(html).not.toContain('id="summaryResults"');
    expect(html).toMatch(/No\s+records\s+found/i);
  });

  /**
   * The fixture is a real page with the living people taken out of it, held to
   * the structural check in test/people-fixtures.ts. The first version of this
   * test was a list of four remembered strings and passed while `Longboat+Key`
   * and three other private towns sat in affiliate URLs in the committed file.
   */
  it("carries no personal data out of the capture but the public name searched for", () => {
    const html = readFileSync(`${FIXTURES}/results-public-figure.html`, "utf8");
    const cards = [
      ...html.matchAll(
        /<td class="text-right small text-uppercase"[^>]*>([^<]*)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/g,
      ),
    ]
      .filter((m) => !/^Name:/.test(m[1]!.trim()))
      .map((m) => m[2]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
    expectScrubbed(html, cards);
  });
});

/**
 * **What these two captured pages did to the challenge classifier**, recorded
 * here because the evidence is in the repository and the pages it was taken
 * from are not.
 *
 * Until the fix that followed `5e4200a`, `classify()` on the zero page returned
 * `{ kind: "captcha", reason: "a bot check outside a login form (reCAPTCHA)" }`
 * and on the results page returned null. The difference was not the search: the
 * ad stack had injected a 0×0 hidden `recaptcha/api2/aframe` into one load and
 * not the other. M22's whole-page guard could not fire, because
 * `looksLikeAWholePage` requires `<nav>`, `<header>` or a landmark role and this
 * site is Bootstrap 3, whose navigation is a `div.navbar`. And
 * `src/consumers/googlong/fetch.ts` acts on that verdict before the recipe's own
 * `wall()`, so a recipe could not correct it.
 *
 * The ruling was that a frame nobody can see is not a check; the rule and its
 * tests are in `test/hidden-frame.test.ts`. These two assertions stay because
 * they are the facts that ruling rests on, and a fixture refresh should say
 * whether they still hold.
 */
describe("the evidence behind the classifier finding of 29 September 2026", () => {
  const page = (file: string) => readFileSync(`${FIXTURES}/${file}`, "utf8");

  it("neither page carries a landmark, so the whole-page guard cannot apply", () => {
    for (const file of ["results-public-figure.html", "results-none.html"]) {
      const html = page(file);
      expect(/<(?:nav|header)\b|role\s*=\s*["']?(?:navigation|banner)\b/i.test(html), file).toBe(
        false,
      );
      // Not for want of a page: a hundred links and seventy-five respectively.
      expect((html.match(/<a\b[^>]*\bhref\s*=/gi) ?? []).length).toBeGreaterThan(50);
    }
  });

  it("the zero page carries a hidden reCAPTCHA frame the ad stack put there", () => {
    expect(page("results-none.html")).toMatch(
      /<iframe[^>]+google\.com\/recaptcha\/api2\/aframe[^>]*>/i,
    );
    // And the results page, captured two minutes earlier, does not — which is
    // why this is intermittent rather than a property of the host.
    expect(page("results-public-figure.html")).not.toMatch(/google\.com\/recaptcha/i);
  });
});

/** The visitor, not the people: see expectNoVisitor. Every fixture, the empty ones included. */
describe("the fixtures carry nobody who made them", () => {
  for (const file of ["results-public-figure.html", "results-none.html"]) {
    it(`${file} holds no address, blob or identifier of the visitor`, () => {
      expectNoVisitor(readFileSync(`${FIXTURES}/${file}`, "utf8"), "familytreenow.com");
    });
  }
});
