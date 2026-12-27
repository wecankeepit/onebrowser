/**
 * `property_search` on BlockShopper against the two pages it was written from.
 *
 * The owners page is the answer; the "Sorry, we couldn't find any matches"
 * page is the honest empty one, captured first. What is pinned is that the two
 * are told apart — no rows is a success with none, not a parse failure — and
 * that a row is an owner page with a count, not the sale history behind it.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { propertyBlockshopper } from "../src/engines/property-blockshopper.ts";

interface Item {
  position: number;
  url: string;
  title: string;
  extra: { kind: "owner" | "address"; properties: number | null };
}

function parse(file: string, url: string): { sawContainer: boolean; results: Item[]; candidates: number } {
  const dom = new JSDOM(readFileSync(file, "utf8"), { url, runScripts: "outside-only" });
  return dom.window.eval(propertyBlockshopper.parser) as { sawContainer: boolean; results: Item[]; candidates: number };
}

const OWNERS = "test/fixtures/blockshopper/owners-chicago-title-land-trust.html";
const NONE = "test/fixtures/blockshopper/none.html";

describe("owners by name", () => {
  const parsed = parse(OWNERS, "https://blockshopper.com/search?q=Chicago+Title+Land+Trust&type=names");

  it("reads every owner row on the page", () => {
    expect(parsed.sawContainer).toBe(true);
    expect(parsed.candidates).toBe(49);
    expect(parsed.results.length).toBeGreaterThan(40);
  });

  it("returns the owner's page and the site's count, labelled as an owner search", () => {
    const first = parsed.results[0]!;
    expect(first.url).toBe("https://blockshopper.com/names/8582110-chicago-title-and-land-trust");
    expect(first.title).toBe("Chicago Title & Land Trust");
    expect(first.extra).toEqual({ kind: "owner", properties: 2 });
    for (const item of parsed.results) expect(item.url).toMatch(/^https:\/\/blockshopper\.com\/names\//);
  });
});

describe("the site's own none", () => {
  it("is a success with no rows, not a page the parser could not read", () => {
    expect(parse(NONE, "https://blockshopper.com/search?q=Chicago+Title+Land+Trust")).toEqual({
      sawContainer: true,
      results: [],
      candidates: 0,
    });
  });

  it("and a page without the list at all is one it could not read", () => {
    const dom = new JSDOM("<html><body><p>something else</p></body></html>", {
      url: "https://blockshopper.com/search?q=x&type=names",
      runScripts: "outside-only",
    });
    expect(dom.window.eval(propertyBlockshopper.parser)).toEqual({ sawContainer: false, results: [], candidates: 0 });
  });
});

describe("the visitor, scrubbed", () => {
  /**
   * The ad widget named the visitor's state, and two cookie-sync pixels
   * carried the visitor's ad id (as `puid`, `ssp_user_id` and inside
   * `exchange_uid`) and a hashed email (`hme`) — the same values in both
   * captures an hour apart, which is what made them the visitor's rather than
   * the page's.
   */
  it("carries no ad-sync id, hashed email, screen size or state", () => {
    // Booleans, so a failure cannot print the page, which is where the visitor was.
    for (const file of [OWNERS, NONE]) {
      const html = readFileSync(file, "utf8");
      expect(/[?&;]sevi=(?!0{32})[0-9a-f]{32}/.test(html), `${file}: an ad-sync id`).toBe(false);
      expect(/bol_user_id=(?!REDACTED)[0-9a-f]/.test(html), `${file}: an bol_user_id`).toBe(false);
      expect(/lur=(?!0{64})[0-9a-f]{64}/.test(html), `${file}: a hashed email`).toBe(false);
      expect(/[;&?](?:sw|sh)=\d/.test(html), `${file}: a screen size`).toBe(false);
    }
    expect(readFileSync(NONE, "utf8").includes("Moratovisop In REDACTED"), "the ad's state").toBe(true);
  });
});

describe("what it asks for", () => {
  const request = (params: Record<string, string>, page = 1) => ({ q: "Jane Q Example", page, params });

  it("searches owners by default, addresses when asked, and pages by number", () => {
    const owner = new URL(propertyBlockshopper.url(request({})));
    expect(owner.searchParams.get("type")).toBe("names");
    expect(owner.searchParams.get("q")).toBe("Jane Q Example");
    expect(new URL(propertyBlockshopper.url(request({ by: "address" }))).searchParams.get("type")).toBe("locations");
    expect(new URL(propertyBlockshopper.url(request({}, 3))).searchParams.get("page")).toBe("3");
    expect(propertyBlockshopper.drive).toBeUndefined();
  });

  it("takes by, and only owner or address", () => {
    expect(propertyBlockshopper.validate!({ by: "address" })).toEqual({ by: "address" });
    expect(propertyBlockshopper.validate!({})).toEqual({});
    expect(() => propertyBlockshopper.validate!({ by: "parcel" })).toThrow(/"owner" or "address"/);
    expect(() => propertyBlockshopper.validate!({ state: "IL" })).toThrow(/does not take a "state"/);
  });
});
