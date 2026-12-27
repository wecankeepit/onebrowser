/**
 * `reverse_image` against the page it was written from, M29.
 *
 * What is pinned is the distinction the Bing capture forced: the page Bing
 * redirects to holds **pages carrying this image** and, below them, **a web
 * search for the name Bing guessed**. Only the first are matches. The second,
 * for a person's photo, would be rows about whoever Bing thought it was.
 *
 * The fixture is the real capture of 2026-09-29, stripped as
 * `test/fixtures/bing/README.md` describes.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  REVERSE_IMAGE_PROBE,
  reverseImageBing,
  reverseImageYandex,
  validateImageParams,
  yandexWall,
} from "../src/engines/reverse-image.ts";

const BING = "test/fixtures/bing/reverse-nasa-logo.html";
/** Card BI1: Bing's newer layout, as served on 15 December 2026 (the heading and the block only, stripped). */
const BING_NEW = "test/fixtures/bing/reverse-nasa-logo-2026-12-15.html";
/** Where Bing sent the browser, which the parser reads its guess from. */
const BING_LANDED = "https://www.bing.com/search?q=Nasa&FORM=BONUSE&hq=1";

interface Item {
  position: number;
  url: string;
  title: string;
  extra: {
    domain: string | null;
    imageUrl: string | null;
    thumbnail: string | null;
    width: number | null;
    height: number | null;
    bingGuess: string | null;
  };
}

function parse(html: string, url = BING_LANDED): { sawContainer: boolean; results: Item[]; candidates: number } {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  return dom.window.eval(reverseImageBing.parser) as { sawContainer: boolean; results: Item[]; candidates: number };
}

describe("Bing's answer, read as pages carrying the image", () => {
  const parsed = parse(readFileSync(BING, "utf8"));

  it("reads every page in the block", () => {
    expect(parsed.sawContainer).toBe(true);
    expect(parsed.candidates).toBe(8);
    expect(parsed.results).toHaveLength(8);
  });

  it("returns the page, with the image as that page hosts it", () => {
    const first = parsed.results[0]!;
    expect(first.url).toBe("https://sivuf.fub.test/about/");
    expect(first.title).toBe("About SIVUF | IT Vendor Ginusizite Rofepo");
    expect(first.extra.domain).toBe("sivuf.fub.test");
    // Bing, unlike Google's images tab, publishes the original: `mediaurl`.
    expect(first.extra.imageUrl).toBe("https://sivuf.fub.test/assets/images/logos/nasa-logo.png");
    expect(first.extra.width).toBe(1790);
    expect(first.extra.height).toBe(1549);
  });

  /**
   * The ten web results for "Nasa" on the same page are Bing's guess at a
   * name, not pages carrying the picture. nasa.gov is the first of them and is
   * not among the matches — so if it ever appears in the results, the parser
   * has started reading the guess as an answer.
   */
  it("never returns the web search for the name Bing guessed", () => {
    const urls = parsed.results.map((r) => r.url);
    expect(urls).not.toContain("https://www.nasa.gov/");
    for (const url of urls) expect(url).not.toContain("bing.com");
  });

  it("keeps the guess, labelled as a guess, on every row", () => {
    for (const item of parsed.results) expect(item.extra.bingGuess).toBe("Nasa");
  });

  it("carries the redaction rather than the seller's handle", () => {
    expect(readFileSync(BING, "utf8")).not.toContain("vuba2023");
    expect(parsed.results.map((r) => r.url)).toContain("https://vutozu.tw/a-private-girovo");
  });

  /**
   * The visitor is the owner. Bing writes where it thinks the visitor is
   * into `#g_EfLoc` — a place name and coordinates from the owner's
   * address. Asserted by the redacted values rather than by the absence of the
   * real ones, because a test that names the real place publishes it.
   */
  it("carries no location for the visitor", () => {
    const dom = new JSDOM(readFileSync(BING, "utf8"));
    const loc = dom.window.document.querySelector("#g_EfLoc")!;
    expect(loc.getAttribute("data-disp")).toBe("REDACTED");
    expect(loc.getAttribute("data-lat")).toBe("0");
    expect(loc.getAttribute("data-lon")).toBe("0");
  });

  it("answers the whole shape for a page without the block", () => {
    expect(parse("<html><body><div id='b_content'></div></body></html>")).toEqual({
      sawContainer: false,
      results: [],
      candidates: 0,
    });
  });
});

// Card BI1: Bing's newer layout. The block keeps its id; the anchors' JSON holds only ns, k, istk and url, so title, page and domain come from each item.
describe("Bing's newer layout, read from each item of the block (card BI1)", () => {
  const html = readFileSync(BING_NEW, "utf8");
  const parsed = parse(html);

  it("reads every item: the title, the page decoded from Bing's own redirect, the domain from its link", () => {
    expect(parsed.sawContainer).toBe(true);
    expect(parsed.candidates).toBe(18);
    // Two items carry the same page (two addresses twice): one row each.
    expect(parsed.results).toHaveLength(16);
    const first = parsed.results[0]!;
    expect(first.url).toBe("https://sivuf.example.com/about/");
    expect(first.title).toBe("About SIVUF | IT Vendor Ginusizite Rofepo");
    expect(first.extra.domain).toBe("sivuf.example.com");
    expect(parsed.results.map((r) => r.position)).toEqual(parsed.results.map((_, i) => i + 1));
    expect(parsed.results.map((r) => r.url)).toContain("https://1000logos.example.com/nasa-logo/");
    // A title in another script, and one with an emoji, are read whole.
    expect(parsed.results.some((r) => r.title.startsWith("NASA - Kidazef zudekit"))).toBe(true);
  });

  it("gives null for what the page does not give, never a guess, and keeps the guess as one", () => {
    for (const item of parsed.results) {
      expect(item.extra.imageUrl).toBeNull();
      expect(item.extra.width).toBeNull();
      expect(item.extra.height).toBeNull();
      expect(item.extra.bingGuess).toBe("Nasa");
    }
  });

  it("reads the thumbnail as an http address, never the placeholder's data URI", () => {
    const thumbs = parsed.results.map((r) => r.extra.thumbnail);
    expect(thumbs.some((t) => t?.startsWith("https://www.bing.com/th/id/"))).toBe(true);
    for (const t of thumbs) expect(t === null || /^https?:\/\//.test(t)).toBe(true);
  });

  it("never returns Bing's own address, and drops a value that is not http(s)", () => {
    for (const r of parsed.results) expect(new URL(r.url).hostname).not.toMatch(/(^|\.)bing\.com$/);
    const item = (u: string) => `<div class="iacfmit"><div class="iacf_info"><div class="iacf_tt"><a title="T">T</a></div><a class="iacf_dm" href="https://www.bing.com/ck/a?x=1&u=a1${Buffer.from(u).toString("base64url")}">d.example</a></div></div>`;
    const page = (items: string[]) => `<div id="b_content"><div class="vs_tab"><span>Pages with this image</span></div><div id="mmwebvsi">${items.join("")}</div></div>`;
    const read = parse(page([item("https://www.bing.com/images/search?q=x"), item("/images/search?q=x"), item("javascript:alert(1)"), item("ftp://example.org/a"), item("https://ok.example/a?b=c")]));
    expect(read.results.map((r) => r.url)).toEqual(["https://ok.example/a?b=c"]);
    expect(read.candidates).toBe(5);
  });

  it("reads the old layout as today where the anchors give a page, whatever else the block holds", () => {
    const old = parse(readFileSync(BING, "utf8"));
    expect(old.results).toHaveLength(8);
    expect(old.results[0]!.extra.imageUrl).toBe("https://sivuf.fub.test/assets/images/logos/nasa-logo.png");
  });

  it("fails loudly where the block's id is there and the heading is not: nothing is read", () => {
    const without = html.replace("Pages with this image", "Something else entirely");
    expect(parse(without)).toEqual({ sawContainer: false, results: [], candidates: 0 });
    // And a block with the id but no items of either kind is the same answer as before: a container with nothing in it.
    expect(parse("<div id='b_content'><div id='mmwebvsi'></div></div>")).toEqual({ sawContainer: true, results: [], candidates: 0 });
  });

  it("carries no location for the visitor, no private handle and no 12-digit id", () => {
    expect(html).not.toContain("g_EfLoc");
    expect(html).not.toMatch(/data-(lat|lon)/);
    expect(html.toLowerCase()).not.toContain("earlyadopter");
    expect(html.toLowerCase()).not.toContain("coinbureau");
    const decoded = Array.from(html.matchAll(/&amp;u=a1([A-Za-z0-9_-]+)/g), (m) => Buffer.from(m[1]!, "base64url").toString());
    expect(decoded.length).toBeGreaterThan(30);
    expect(decoded.some((d) => d.includes("a-private-user"))).toBe(true);
    for (const d of decoded) expect(d).not.toMatch(/[1-9]\d{11,}/);
  });
});

describe("what the recipe asks and accepts", () => {
  const request = (params: Record<string, string>) => ({ q: "", page: 1, params });

  it("sends the image address in the query string and types nothing", () => {
    const url = new URL(reverseImageBing.url(request({ imageUrl: "https://example.org/a b.jpg" })));
    expect(url.host).toBe("www.bing.com");
    expect(url.searchParams.get("q")).toBe("imgurl:https://example.org/a%20b.jpg");
    expect(reverseImageBing.drive).toBeUndefined();
  });

  it("derives its query, so a body with no q is not refused", () => {
    expect(reverseImageBing.derivesQuery).toBe(true);
    expect(reverseImageBing.queryFor!(request({ imageUrl: "https://example.org/x.jpg" }))).toBe(
      "https://example.org/x.jpg",
    );
  });

  it("asks the prober's picture when it is given no params", () => {
    expect(reverseImageBing.queryFor!(request({}))).toBe(REVERSE_IMAGE_PROBE);
    expect(reverseImageBing.probe).toBe(REVERSE_IMAGE_PROBE);
  });

  it("takes an http(s) image address and nothing else", () => {
    const v = (params: Record<string, unknown>) => validateImageParams("reverse_image_bing", params);
    expect(v({ imageUrl: " https://example.org/x.jpg " })).toEqual({ imageUrl: "https://example.org/x.jpg" });
    expect(() => v({})).toThrow(/needs an "imageUrl"/);
    expect(() => v({ imageUrl: "" })).toThrow(/empty/);
    expect(() => v({ imageUrl: "x.jpg" })).toThrow(/not an absolute URL/);
    expect(() => v({ imageUrl: "file:///etc/passwd" })).toThrow(/http or https/);
    expect(() => v({ imageUrl: "https://user:xxxxgl@example.org/x.jpg" })).toThrow(/credentials/);
    expect(() => v({ imageUrl: "https://example.org/" + "a".repeat(2100) })).toThrow(/longer than/);
    expect(() => v({ imageUrl: "https://example.org/x.jpg", q: "nasa" })).toThrow(/does not take a "q"/);
  });

  it("is declared on anon, at the proposed Tier 1 cadence", () => {
    expect(reverseImageBing.profile).toBe("anon");
    expect(reverseImageBing.engine).toBe("reverse_image");
    expect(reverseImageBing.cadence.minGapMs).toBeGreaterThanOrEqual(4000);
    expect(reverseImageBing.cadence.perHour).toBeLessThanOrEqual(20);
  });
});

describe("Yandex's answer, read as sites carrying the image", () => {
  const YANDEX = "test/fixtures/yandex/reverse-nasa-logo.html";
  const parseYandex = (html: string) => {
    const dom = new JSDOM(html, {
      url: "https://yandex.com/images/search?rpt=imageview&url=x&saru_id=0",
      runScripts: "outside-only",
    });
    return dom.window.eval(reverseImageYandex.parser) as { sawContainer: boolean; results: Item[]; candidates: number; };
  };
  const parsed = parseYandex(readFileSync(YANDEX, "utf8"));

  it("reads the four sites and none of the similar images", () => {
    expect(parsed.sawContainer).toBe(true);
    expect(parsed.candidates).toBe(4);
    expect(parsed.results.map((r) => r.extra.domain)).toEqual([
      "ruvorosezito.ru",
      "news.digulaga.test",
      "ru.korizogos.test",
      "nasa.gov",
    ]);
  });

  it("returns the page without Yandex's referral tags, and the image that page hosts", () => {
    const first = parsed.results[0]!;
    expect(first.url).toBe("https://www.ruvorosezito.ru/culture/articles/96796?sort=first");
    expect(first.extra.imageUrl).toBe("https://www.ruvorosezito.ru/img/content/i195/195677_titozi.jpg");
    expect(first.extra.width).toBe(753);
    expect(first.extra.height).toBe(562);
    for (const item of parsed.results) expect(item.url).not.toMatch(/utm_/);
  });

  it("carries the redaction rather than the board owner's handle", () => {
    expect(parsed.results[2]!.url).toContain("/a-private-person/");
  });

  /**
   * Yandex writes where it placed the visitor into the page — a region name
   * and a region id, the nearest city to the owner — and a visitor id. None
   * of those is a value the fixture guard knows, so this checks the fields.
   */
  it("carries no region or visitor id for the visitor", () => {
    const html = readFileSync(YANDEX, "utf8");
    expect(html).toContain('"region":"REDACTED"');
    expect(html).not.toMatch(/"region":"(?!REDACTED)[A-Z][a-z]/);
    expect(html).not.toMatch(/[";]lr[=":]+[1-9]\d{2,}/);
    expect(html).not.toMatch(/yandexuid":"[1-9]/);
  });

  it("calls SmartCaptcha a challenge", () => {
    expect(yandexWall({ url: "https://yandex.com/showcaptcha?cc=1", title: "", html: "", text: "" })?.code).toBe("challenge");
    expect(yandexWall({ url: "https://yandex.com/images/search?rpt=imageview", title: "Yandex Images", html: "", text: "" })).toBeNull();
  });

  it("is declared like Bing: no drive, the image in the address, the same param", () => {
    expect(reverseImageYandex.drive).toBeUndefined();
    expect(reverseImageYandex.engine).toBe("reverse_image");
    expect(reverseImageYandex.params).toEqual(["imageUrl"]);
    const url = new URL(reverseImageYandex.url({ q: "", page: 1, params: { imageUrl: "https://example.org/x.jpg" } }));
    expect(url.host).toBe("yandex.com");
    expect(url.searchParams.get("url")).toBe("https://example.org/x.jpg");
  });
});
