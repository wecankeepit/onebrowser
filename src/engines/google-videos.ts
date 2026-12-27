/**
 * Google video results, contract section 4.3.
 *
 * A pleasant surprise after the web results: the video tab hangs the useful
 * facts off the block as data attributes — `data-curl` is the canonical
 * destination, `data-vid` the YouTube id, `data-pubr` the platform label — so
 * this parser reads them rather than reconstructing anything. No encrypted
 * redirect, no blob lookup.
 *
 * `durationSec` is parsed here from `durationRaw` because the contract says
 * googlong trusts it: "32:11" becomes 1931, and a live stream, which has no
 * duration, becomes null rather than zero.
 */
import { googleSearchUrl, googleWall } from "./google.ts";
import { registerEngine, type EngineRecipe } from "./index.ts";

const PARSER = String.raw`(() => {
  const container = document.querySelector("#rso") || document.querySelector("#search");
  if (!container) return { sawContainer: false, results: [], candidates: 0 };

  function clean(text) { return (text || "").replace(/\s+/g, " ").trim(); }

  /** "32:11" -> 1931. "1:02:03" -> 3723. Anything else, including LIVE, null. */
  /**
   * The terms Google dropped for this entry, contract 1.2.9 §4.3.
   *
   * The same "Missing:" line as the web tab, on the video tab. Read from the
   * struck-through terms rather than by splitting the sentence: the trailing
   * wording varies — the contract says "Must include:", Google printed "Show
   * results with:" on 7 September 2026 — and the separator is an invisible
   * left-to-right mark, which is no basis for a parser.
   */
  function missingTerms(block) {
    const nodes = block.querySelectorAll("div, span");
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!/^\s*Missing:/.test(node.textContent || "")) continue;
      const struck = node.querySelectorAll("s");
      if (struck.length === 0) continue;
      const terms = [];
      for (let j = 0; j < struck.length; j++) {
        const term = (struck[j].textContent || "").replace(/\s+/g, " ").trim();
        if (term && terms.indexOf(term) < 0) terms.push(term);
      }
      if (terms.length > 0) return terms;
    }
    return [];
  }

  function seconds(raw) {
    if (!raw || !/^\d{1,2}(:\d{2}){1,2}$/.test(raw)) return null;
    return raw.split(":").reduce(function (total, part) { return total * 60 + Number(part); }, 0);
  }

  const results = [];
  const seen = {};
  // Blocks that carry a destination, which is what a video result is here.
  let candidates = 0;

  Array.from(container.querySelectorAll("[data-curl]")).forEach(function (node) {
    candidates += 1;
    const url = node.getAttribute("data-curl") || "";
    if (!url || seen[url]) return;

    const block = node.closest("div[data-hveid]") || node.parentElement || node;
    const heading = block.querySelector("h3");
    const title = clean(heading && heading.textContent);
    if (!title) return;

    // The duration is printed on the thumbnail, as m:ss or h:mm:ss.
    let durationRaw = null;
    Array.from(block.querySelectorAll("div, span")).some(function (n) {
      const text = clean(n.textContent);
      if (/^\d{1,2}(:\d{2}){1,2}$/.test(text)) { durationRaw = text; return true; }
      return false;
    });

    // "YouTube · Google Play Books · Feb 17, 2024" — platform, channel, date.
    let channel = null;
    let publishedDate = null;
    Array.from(block.querySelectorAll("div, span")).some(function (n) {
      const text = clean(n.textContent);
      const parts = text.split("·").map(function (p) { return p.trim(); });
      if (parts.length < 2) return false;
      const date = Date.parse(parts[parts.length - 1]);
      if (!Number.isFinite(date)) return false;
      publishedDate = new Date(date).toISOString().slice(0, 10);
      if (parts.length >= 3) channel = parts[1];
      return true;
    });

    let thumbnail = null;
    Array.from(block.querySelectorAll("img")).some(function (img) {
      const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
      // Product logos are not thumbnails.
      if (/^https?:/.test(src) && !/fonts\.gstatic\.com|productlogos/.test(src)) {
        thumbnail = src;
        return true;
      }
      return false;
    });

    seen[url] = true;
    results.push({
      position: results.length + 1,
      url: url,
      title: title,
      snippet: "",
      thumbnail: thumbnail,
      durationRaw: durationRaw,
      durationSec: seconds(durationRaw),
      platform: node.getAttribute("data-pubr") || null,
      channel: channel,
      publishedDate: publishedDate,
      missingTerms: missingTerms(block),
    });
  });

  return { sawContainer: true, results: results, candidates: candidates };
})()`;

export const googleVideos: EngineRecipe = {
  id: "google_videos",
  engine: "google_videos",
  profile: "anon",
  describe: "Google video results",
  cadence: { minGapMs: 4000, jitterMs: 3000, perHour: 40, perDay: 300 },
  probe: "history of the semicolon",
  url: (request) => {
    const url = new URL(googleSearchUrl("https://www.google.com/search", request));
    // The video tab.
    url.searchParams.set("udm", "7");
    return url.toString();
  },
  params: ["accept_unlinked"],
  parser: PARSER,
  wall: googleWall,
  validate(params) {
    /**
     * One option, and it is about the shape of the answer rather than about
     * the search: `accept_unlinked` says the caller will take results the page
     * published no destination for. Off unless asked for, so nothing a
     * consumer sends today behaves differently.
     */
    const allowed = new Set(["accept_unlinked"]);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!allowed.has(key)) {
        throw new Error(
          `google_videos does not take a "${key}" param; it takes accept_unlinked, and q, page, gl and hl in the body`,
        );
      }
      out[key] = String(value);
    }
    return out;
  },
};

registerEngine(googleVideos);
