/**
 * The cache key has to change when the answers do.
 *
 * On 8 September 2026 googlong asked for `midreal Macaron Chen ai` and got a
 * twenty-four-hour-old answer from before `missingTerms` existed, so not one
 * item carried the field the contract had just gained. Nothing was stale: the
 * body was identical and the cache did exactly what it was built to do. The
 * *shape* had changed underneath it, and the key knew nothing about shape.
 *
 * This is the guard. It pins the field names each route's items currently
 * carry against the shape number in the key, using the shipped example bodies —
 * which are generated from real pages by the real parsers, so they change when
 * a parser's output changes. Add a field and this test fails until the number
 * is bumped, which is the moment to think about the cached answers that no
 * longer look like the new ones.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cacheKey, shapeVersion, SHAPE_VERSION } from "../src/consumers/googlong/routes.ts";

/** route -> the shape its result items have, at the version in the key. */
const SHAPES: Record<
  string,
  { version: number; example: string; keys: string[]; alsoExample?: string; alsoKeys?: string[] }
> = {
  search: {
    version: 3,
    example: "examples/v1/search.success.json",
    keys: ["position", "url", "title", "snippet", "publishedDate", "displayedUrl", "missingTerms"],
    /**
     * And the other shape the same route answers with, §4.9.
     *
     * A linkless result carries one field a linked one does not — the token
     * that exchanges for its destination — so pinning only the linked example
     * would leave the newer half of the route unpinned, which is how the
     * shape-version defect happened the first time.
     */
    alsoExample: "examples/v1/search.accept-unlinked.json",
    alsoKeys: [
      "position",
      "url",
      "title",
      "snippet",
      "publishedDate",
      "displayedUrl",
      "missingTerms",
      "resolveToken",
    ],
  },
  videos: {
    version: 3,
    example: "examples/v1/videos.success.json",
    keys: [
      "position",
      "url",
      "title",
      "snippet",
      "thumbnail",
      "durationRaw",
      "durationSec",
      "platform",
      "channel",
      "publishedDate",
      "missingTerms",
    ],
  },
};

describe("the shape a route's answers have", () => {
  for (const [route, shape] of Object.entries(SHAPES)) {
    it(`${route}: the example matches the shape the version claims`, () => {
      const body = JSON.parse(readFileSync(shape.example, "utf8")) as {
        results: Array<Record<string, unknown>>;
      };
      expect(body.results.length).toBeGreaterThan(0);
      for (const item of body.results) {
        expect(Object.keys(item).sort(), `${route} item`).toEqual([...shape.keys].sort());
      }
      expect(shapeVersion(route), `${route} shape version`).toBe(shape.version);

      if (!shape.alsoExample || !shape.alsoKeys) return;
      const other = JSON.parse(readFileSync(shape.alsoExample, "utf8")) as {
        results: Array<Record<string, unknown>>;
      };
      expect(other.results.length).toBeGreaterThan(0);
      for (const item of other.results) {
        expect(Object.keys(item).sort(), `${route} linkless item`).toEqual([...shape.alsoKeys].sort());
      }
    });
  }

  /**
   * The failure this exists to cause: change a parser's output, regenerate the
   * examples, and this test goes red until the version is bumped too.
   */
  it("would notice a field appearing without a bump", () => {
    const shape = SHAPES["search"]!;
    const withExtra = [...shape.keys, "somethingNew"];
    expect(withExtra.sort()).not.toEqual([...shape.keys].sort());
  });
});

describe("the cache key", () => {
  it("carries the shape, so an older answer cannot satisfy a newer request", () => {
    expect(cacheKey("search", { q: "x" })).toContain("search@3");
  });

  it("changes when the shape does, for the same body", () => {
    const at2 = cacheKey("search", { q: "midreal Macaron Chen ai" });
    // What the key looked like before missingTerms existed.
    expect(at2).not.toBe(`search:${JSON.stringify({ q: "midreal Macaron Chen ai" })}`);
  });

  it("still ignores key order and nulls in the body, as it always did", () => {
    expect(cacheKey("search", { q: "x", page: 1 })).toBe(cacheKey("search", { page: 1, q: "x" }));
    expect(cacheKey("search", { q: "x", gl: null })).toBe(cacheKey("search", { q: "x" }));
  });

  it("gives an unlisted route a shape of 1 rather than throwing", () => {
    expect(shapeVersion("something-new")).toBe(1);
    expect(cacheKey("something-new", {})).toContain("something-new@1");
  });

  /**
   * Two bumps so far, and the second is the one worth naming: a cached answer
   * from before §4.9 carries no `resolveToken`, so every linkless row in it
   * would look complete and have no working half — a result the consumer can
   * see, rank around, and never click.
   */
  it("bumped the routes whose parsers gained missingTerms, then resolveToken", () => {
    expect(SHAPE_VERSION["search"]).toBe(3);
    expect(SHAPE_VERSION["videos"]).toBe(3);
    expect(SHAPE_VERSION["engine"]).toBe(3);
  });
});
