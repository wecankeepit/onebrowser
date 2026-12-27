/**
 * Tribute Archive's obituary search, read off captures taken on `anon` on 29
 * September 2026 through the site's own form, a public figure as the query.
 * The home page's recent obituaries — strangers — are cut from the form
 * fixture; the search pages hold only the public figure, and Angular's
 * transfer-state script, which named seventeen strangers, is emptied by the
 * visitor pass.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { engineRequestFrom } from "../src/consumers/googlong/routes.ts";
import { SEARCH_API, TRIBUTE_PLACES } from "../src/engines/people-obituary-tributearchive.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadEngines();
});

const DIR = "test/fixtures/tributearchive";
const SEARCH = "https://www.tributearchive.com/obituaries/search";
const page = (file: string) => readFileSync(`${DIR}/${file}.html`, "utf8");
const doc = (file: string) => new JSDOM(page(file)).window.document;
const recipe = () => engineFor("obituary_tributearchive")!;

interface Parsed {
  sawContainer: boolean;
  candidates: number;
  refused?: string;
  results: { url: string; title: string; snippet: string; extra: Record<string, unknown> }[];
}
const parse = (file: string, url: string, edit?: (d: Document) => void) => {
  const dom = new JSDOM(page(file), { url, runScripts: "outside-only" });
  edit?.(dom.window.document);
  return dom.window.eval(recipe().parser) as Parsed;
};
const LONG = `${SEARCH}?firstname=Roli&lastname=Long&state=Ohio`;
const SCALIA = `${SEARCH}?firstname=Pikedom&lastname=Gofupe&state=Virginia`;

describe("what a caller may ask", () => {
  const ask = (params: Record<string, string>) => engineRequestFrom("engine", { engine: "obituary_tributearchive", params });

  it("needs a place, one of the site's own 81, and passes it on in the site's spelling", () => {
    expect(TRIBUTE_PLACES).toHaveLength(81);
    expect(new Set(TRIBUTE_PLACES).size).toBe(81);
    expect(ask({ first: "Roli", last: "Long" })).toMatchObject({ error: { code: "bad_request" } });
    const ok = ask({ first: "Roli", last: "Long", place: "ohio" }) as unknown as { request: { q: string; params: { place: string } } };
    expect(ok.request.params.place).toBe("Ohio");
    expect(ok.request.q).toBe("Roli Long, Ohio");
    const refused = ask({ first: "Roli", last: "Long", place: "OH" }) as unknown as { error: { code: string; message: string } };
    expect(refused.error.code).toBe("bad_request");
    expect(refused.error.message).toMatch(/not one of the 81 places/);
  });

  it("answers as obituary_search, on anon, at the obituary hosts' cadence, settled, and is never probed", () => {
    expect(recipe()).toMatchObject({ engine: "obituary_search", profile: "anon", settleMs: 1_500 });
    expect(recipe().cadence).toMatchObject({ minGapMs: 10_000, perHour: 12, perDay: 100 });
    expect(recipe().probe).toBeUndefined();
  });
});

describe("the form, with its state picker open", () => {
  it("has each step's element exactly once, and the picker's 81 places in the order the recipe keeps", () => {
    const d = doc("form");
    for (const step of recipe().drive!.steps!) {
      const selector = "click" in step ? step.click : "fill" in step ? step.fill : "choose" in step ? step.choose : step.select;
      const expected = "choose" in step ? TRIBUTE_PLACES.length : 1;
      expect(d.querySelectorAll(selector), selector).toHaveLength(expected);
    }
    const shown = [...d.querySelectorAll("app-select .dropdown-menu .dropdown-item")].map((b) => (b.textContent ?? "").replace(/\s+/g, " ").trim());
    expect(shown).toEqual([...TRIBUTE_PLACES]);
  });

  it("presses Advanced search, not the primary button that stays on the home page", () => {
    const d = doc("form");
    const last = recipe().drive!.steps!.at(-1)!;
    expect(last).toMatchObject({ click: "form button.btn-outline-primary", response: SEARCH_API, waitFor: recipe().waitFor });
    expect(d.querySelector("form button.btn-outline-primary")!.textContent!.trim()).toBe("Advanced search");
  });

  it("chooses the place by a param, and types both names from params", () => {
    const steps = recipe().drive!.steps!;
    expect(steps.filter((s) => "choose" in s)).toEqual([{ choose: "app-select .dropdown-menu .dropdown-item", param: "place" }]);
    expect(steps.filter((s) => "fill" in s).map((s) => ("fill" in s ? s.param : ""))).toEqual(["first", "last"]);
  });
});

describe("the answers", () => {
  it("reads the public figure's two records, one per funeral home", () => {
    const out = parse("results-public-figure", LONG);
    expect(out).toMatchObject({ sawContainer: true, candidates: 2 });
    expect(out.refused).toBeUndefined();
    expect(out.results.map((r) => r.extra["recordId"]).sort()).toEqual(["2455532", "67629561"]);
    const walker = out.results.find((r) => r.extra["recordId"] === "2455532")!;
    expect(walker).toMatchObject({
      url: "https://www.tributearchive.com/obituaries/2455532/roli-tunubo-long-jr",
      title: "Roli Tunubo Long Jr.",
      snippet: "09/10/1935 · Walker Funeral Home",
      extra: { diedYear: 1935, deathDate: "1935-09-10", publishers: ["Walker Funeral Home"], famous: null, exactMatch: null },
    });
  });

  it("shares obituary_search's extra with the other two hosts, key for key", () => {
    const [ours] = parse("results-public-figure", LONG).results;
    const legacy = new JSDOM(readFileSync("test/fixtures/legacy/search-public-figure.html", "utf8"), {
      url: "https://www.legacy.com/obituaries/search?query=x",
      runScripts: "outside-only",
    }).window.eval(engineFor("obituary_legacy")!.parser) as Parsed;
    expect(Object.keys(ours!.extra).sort()).toEqual(Object.keys(legacy.results[0]!.extra).sort());
  });

  it("reads 'Search No Result' on the search page as an empty answer", () => {
    expect(parse("results-none", SCALIA)).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });

  it("never reads the home page, where the primary button draws its results among strangers", () => {
    expect(doc("home-search-none").querySelector(recipe().waitFor!)).toBeNull();
    expect(parse("home-search-none", "https://www.tributearchive.com/?firstname=Pikedom&lastname=Gofupe&state=Virginia").sawContainer).toBe(false);
    expect(parse("form", "https://www.tributearchive.com/").sawContainer).toBe(false);
  });

  /** Measured: the search page shows the home page's 18 recent obituaries for ~560 ms before its answer. */
  it("refuses a list with a card that lacks the last name searched, as a stale list, naming no one", () => {
    const out = parse("results-public-figure", LONG, (d) => {
      d.querySelector('app-obituary-list-item span[itemprop="name"]')!.textContent = "Somebody Else";
    });
    expect(out.results).toEqual([]);
    expect(out.refused).toBe("stale list: 1 of 2 cards do not carry the last name searched");
    // The same page asked for another name is stale in full.
    expect(parse("results-public-figure", SCALIA).refused).toBe("stale list: 2 of 2 cards do not carry the last name searched");
    expect(parse("results-public-figure", SEARCH).refused).toMatch(/does not say which last name/);
  });
});

describe("the fixtures", () => {
  it("carry nobody who made them, and no stranger's obituary", () => {
    for (const file of ["form", "home-search-none", "results-none", "results-public-figure"]) {
      expectNoVisitor(page(file), "tributearchive.com");
      const ids = new Set([...page(file).matchAll(/\/[Oo]bituaries\/(\d{5,})/g)].map((m) => m[1]));
      expect([...ids].every((id) => id === "2455532" || id === "67629561"), file).toBe(true);
      expect(doc(file).querySelectorAll("script:not([src])").length === 0 ||
        [...doc(file).querySelectorAll("script:not([src])")].every((s) => (s.textContent ?? "").trim() === ""), file).toBe(true);
    }
    expect(page("form")).toContain("recent obituaries removed from this fixture: private people");
  });
});
