/**
 * The video engine, contract section 4.3, against a real video-tab page.
 *
 * Unlike the web results, this tab hangs its facts off the block as data
 * attributes, so the parser reads them rather than reconstructing anything.
 * What is worth pinning is the arithmetic the contract says googlong trusts:
 * durationSec parsed from durationRaw, and null rather than zero when there is
 * no duration to parse.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { googleVideos } from "../src/engines/google-videos.ts";

const PAGE = "test/fixtures/google/videos-history-of-the-semicolon.html";

interface VideoResult {
  position: number;
  url: string;
  title: string;
  thumbnail: string | null;
  durationRaw: string | null;
  durationSec: number | null;
  platform: string | null;
  channel: string | null;
  publishedDate: string | null;
}

function parse(html: string): { sawContainer: boolean; results: VideoResult[] } {
  const dom = new JSDOM(html, {
    url: "https://www.google.com/search?q=x&udm=7",
    runScripts: "outside-only",
  });
  return dom.window.eval(googleVideos.parser) as { sawContainer: boolean; results: VideoResult[] };
}

const parsed = parse(readFileSync(PAGE, "utf8"));

describe("the video parser, on a real page", () => {
  it("recognises the container and finds results", () => {
    expect(parsed.sawContainer).toBe(true);
    expect(parsed.results.length).toBeGreaterThanOrEqual(5);
  });

  it("gives a canonical destination, not a Google redirect", () => {
    for (const result of parsed.results) {
      expect(result.url).toMatch(/^https?:\/\//);
      expect(result.url).not.toContain("/goto");
      expect(new URL(result.url).hostname).not.toMatch(/(^|\.)google\./);
    }
  });

  it("uses YouTube's watch URL for YouTube videos", () => {
    const youtube = parsed.results.filter((r) => r.url.includes("youtube.com"));
    expect(youtube.length).toBeGreaterThan(0);
    for (const result of youtube) expect(result.url).toMatch(/youtube\.com\/watch\?v=/);
  });

  it("parses the duration into seconds, which the contract says googlong trusts", () => {
    const timed = parsed.results.filter((r) => r.durationRaw !== null);
    expect(timed.length).toBeGreaterThan(0);
    for (const result of timed) {
      expect(result.durationRaw).toMatch(/^\d{1,2}(:\d{2}){1,2}$/);
      const parts = result.durationRaw!.split(":").map(Number);
      const expected = parts.reduce((total, part) => total * 60 + part, 0);
      expect(result.durationSec).toBe(expected);
    }
  });

  it("names the platform and titles everything", () => {
    for (const result of parsed.results) {
      expect(result.title.length).toBeGreaterThan(0);
      expect(result.platform).toBeTruthy();
    }
  });

  it("numbers them from one with no repeats", () => {
    expect(parsed.results.map((r) => r.position)).toEqual(
      parsed.results.map((_, index) => index + 1),
    );
    expect(new Set(parsed.results.map((r) => r.url)).size).toBe(parsed.results.length);
  });

  it("says it did not see a container rather than returning an empty success", () => {
    const nothing = parse("<html><body><p>not a results page</p></body></html>");
    expect(nothing.sawContainer).toBe(false);
    expect(nothing.results).toEqual([]);
  });
});

describe("durations the parser must not guess at", () => {
  const withDuration = (text: string) =>
    parse(
      `<html><body><div id="rso"><div data-hveid="1">
         <div data-curl="https://www.youtube.com/watch?v=med" data-vid="med" data-pubr="YouTube">
           <h3>A video</h3><span>${text}</span>
         </div></div></div></body></html>`,
    ).results[0]!;

  it("reads minutes and hours", () => {
    expect(withDuration("32:11").durationSec).toBe(1931);
    expect(withDuration("1:02:03").durationSec).toBe(3723);
  });

  /**
   * The contract is explicit: durationSec is null when absent or LIVE. Zero
   * would be a number googlong could sort by, and it would be wrong.
   */
  it("says null for a live stream rather than zero", () => {
    expect(withDuration("LIVE").durationRaw).toBeNull();
    expect(withDuration("LIVE").durationSec).toBeNull();
  });
});

describe("the video engine itself", () => {
  it("asks for the video tab", () => {
    const url = new URL(googleVideos.url({ q: "vitepokuma", page: 1, params: {} }));
    expect(url.searchParams.get("udm")).toBe("7");
    expect(url.searchParams.get("q")).toBe("vitepokuma");
  });

  it("pages by ten, as section 4.2 says", () => {
    const url = new URL(googleVideos.url({ q: "x", page: 3, params: {} }));
    expect(url.searchParams.get("start")).toBe("20");
  });

  it("is the anonymous profile's, and takes one param and no others", () => {
    expect(googleVideos.profile).toBe("anon");
    expect(() => googleVideos.validate!({ nonsense: "1" })).toThrow(/does not take a "nonsense" param/);
    // `accept_unlinked` is about the shape of the answer, not the search, and
    // it changes nothing here today: a video result's destination is on the
    // block as `data-curl`, so this engine has never had a linkless result.
    expect(googleVideos.validate!({ accept_unlinked: true as never })).toEqual({ accept_unlinked: "true" });
  });
});
