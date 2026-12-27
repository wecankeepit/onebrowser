/**
 * `google_images` against the page it was written from, M29.
 *
 * The recipe's job is not to collect pictures. node2bio asked for it to find
 * *the pages carrying a subject's photos*, so what is pinned here is that the
 * result's `url` is the host page and the picture is a thumbnail beside it —
 * and that the fields Google does not publish are reported as `null` with a
 * reason rather than reconstructed.
 *
 * The fixture is the real capture of 2026-09-29, stripped as
 * `test/fixtures/google/README.md` describes.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { googleImages } from "../src/engines/google-images.ts";

const FIXTURE = "test/fixtures/google/images-smithsonian-institution-building.html";

interface Item {
  position: number;
  url: string;
  title: string;
  snippet: string;
  publishedDate: string | null;
  extra: { thumbnail: string | null; source: string | null; imageUrl: null; docId: string | null };
}

function parse(html: string): { sawContainer: boolean; results: Item[]; candidates: number } {
  const dom = new JSDOM(html, {
    url: "https://www.google.com/search?q=test&udm=2",
    runScripts: "outside-only",
  });
  return dom.window.eval(googleImages.parser) as {
    sawContainer: boolean;
    results: Item[];
    candidates: number;
  };
}

describe("the images tab, read as page discovery", () => {
  const parsed = parse(readFileSync(FIXTURE, "utf8"));

  it("recognises the page and reads every block it believed was a result", () => {
    expect(parsed.sawContainer).toBe(true);
    /**
     * 52 in the parsed document, where `grep -o data-lpage` on the bytes says
     * 53: the capture stops at the 900,000-byte response ceiling, inside the
     * 53rd tile's start tag, and an unfinished tag is no element. The parser
     * sees elements, so elements are what this asserts.
     */
    expect(parsed.candidates).toBe(52);
    expect(parsed.results.length).toBeGreaterThan(40);
  });

  it("returns the page carrying the image, not the image", () => {
    const first = parsed.results[0]!;
    expect(first.url).toBe("https://en.wikipedia.org/kuzi/Smithsonian_Institution_Building");
    expect(first.title).toBe("Smithsonian Institution Building - Wikipedia");
    expect(first.extra.source).toBe("Wikipedia");
    // Every row is a page somewhere, not a gstatic thumbnail wearing `url`.
    for (const item of parsed.results) {
      expect(item.url, item.title).toMatch(/^https?:\/\//);
      expect(item.url, "a thumbnail was returned as the result's url").not.toContain("gstatic.com");
    }
  });

  it("carries the thumbnail it does have", () => {
    const withThumbs = parsed.results.filter((r) => r.extra.thumbnail !== null);
    expect(withThumbs.length).toBeGreaterThan(0);
    for (const item of withThumbs) {
      expect(item.extra.thumbnail).toMatch(/^https?:\/\//);
    }
  });

  /**
   * **The honest null, and the reason it is a test.**
   *
   * Google publishes no original image URL in this document — checked on the
   * capture: no `data-ou`, no `imgres?`, no `AF_initDataCallback`, and no
   * `upload.wikimedia.org` on a page whose first result is a Wikipedia
   * photograph. A future parser that starts inventing one from a JS blob would
   * be guessing, and this fails when it does.
   *
   * It also says why `google_images` and `reverse_image` do not chain: the
   * second takes `params.imageUrl`, and this row has none to give.
   */
  it("says it has no original image URL rather than inventing one", () => {
    for (const item of parsed.results) expect(item.extra.imageUrl).toBeNull();

    const html = readFileSync(FIXTURE, "utf8");
    expect(html).not.toContain("data-ou=");
    expect(html).not.toContain("AF_initDataCallback");
    expect(
      html,
      "the document now carries full-size image URLs, so extra.imageUrl can stop being null",
    ).not.toContain("upload.wikimedia.org");
  });

  it("answers the whole shape for a page with nothing on it", () => {
    const empty = parse("<html><body></body></html>");
    expect(empty).toEqual({ sawContainer: false, results: [], candidates: 0 });
  });

  /**
   * A container with no image blocks is a search that found nothing, which is a
   * success with no results — never a parse failure. This is the distinction
   * `candidates` exists for, and the reason `waitFor` waits for the container
   * rather than for a result.
   */
  it("tells an empty result set from a page it could not read", () => {
    const none = parse('<html><body><div id="rso"></div></body></html>');
    expect(none.sawContainer).toBe(true);
    expect(none.candidates).toBe(0);
    expect(none.results).toEqual([]);
  });
});

describe("what the recipe declares", () => {
  /**
   * `anon`'s per-domain lever for google.com is 60 an hour, counted on every
   * navigation whoever caused it, and `google` and `google_videos` already
   * spend from it. This asserts the intent — that images is declared as the
   * smallest of the three — rather than the number for its own sake.
   */
  it("declares a ceiling below the other two Google recipes", () => {
    expect(googleImages.profile).toBe("anon");
    expect(googleImages.cadence.perHour).toBeLessThan(40);
    expect(googleImages.cadence.minGapMs).toBeGreaterThanOrEqual(4000);
  });

  it("sends the browser to the images tab", () => {
    const url = googleImages.url({ q: "a query", page: 1 } as never);
    expect(new URL(url).searchParams.get("udm")).toBe("2");
    expect(new URL(url).searchParams.get("q")).toBe("a query");
  });

  it("refuses a param it does not take, so a typo is not silently ignored", () => {
    expect(() => googleImages.validate!({ imageUrl: "https://example.org/x.jpg" })).toThrow(
      /does not take a "imageUrl" param/,
    );
    expect(googleImages.validate!({})).toEqual({});
  });
});
