/**
 * The Tapesearch parser, against the page the daemon actually received.
 *
 * The fixture is a signed-in search for "bach cantata", captured 6 September
 * 2026 from the tapesearch profile after the owner signed in by hand. It has
 * been stripped of their name and address; what is left is a public results
 * page.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it, beforeAll } from "vitest";
import { loadEngines, engineFor } from "../src/engines/index.ts";
import { EPISODE_PARSER, TEXT_CAP } from "../src/engines/tapesearch-episode.ts";
import { exactly, tapesearch } from "../src/engines/tapesearch.ts";

let parse: () => { sawContainer: boolean; results: Record<string, unknown>[] };

function runParserOn(file: string) {
  const dom = new JSDOM(readFileSync(file, "utf8"), {
    url: "https://www.tapesearch.com/search?query=bach+vozunub&toggle=111",
    runScripts: "outside-only",
  });
  const recipe = engineFor("tapesearch")!;
  return dom.window.eval(recipe.parser) as {
    sawContainer: boolean;
    results: Record<string, unknown>[];
  };
}

beforeAll(async () => {
  await loadEngines();
  parse = () => runParserOn("test/fixtures/tapesearch/search-signed-in.html");
});

describe("the results page the daemon received", () => {
  it("recognises it, which is the difference between empty and broken", () => {
    expect(parse().sawContainer).toBe(true);
  });

  it("finds a full page of results", () => {
    // 25 on the page; the fixture is one page of a much larger answer.
    expect(parse().results.length).toBe(25);
  });

  it("reads the fields section 4.4 asks for", () => {
    const first = parse().results[0]!;
    expect(first).toMatchObject({
      position: 1,
      url: "https://www.tapesearch.com/episode/2093-pazazeke-setesonu-and-music-dr-pon-supiz-7-28-23/4fesut62Natevafam6Rov9",
      episodeId: "4fesut62Natevafam6Rov9",
      show: "Issues, Etc.",
      publishedDate: "2023-07-28",
      // Not on the card. Section 4.4 says null rather than a guess, and
      // googlong reads duration from the episode route when it needs it.
      matchTimestampSec: null,
      durationSec: null,
      audioUrl: null,
    });
    expect(String(first["title"])).toContain("Pazazeke Setesonu and Music");
  });

  it("takes the snippet from the transcript, not the description", () => {
    // With transcripts on, the snippet is the matched passage. That is the
    // whole point of the source: the description would say nothing about Bach.
    const first = parse().results[0]!;
    const snippet = String(first["snippet"]);
    expect(snippet).toContain("vozunub");
    expect(snippet).not.toContain("Published:");
    expect(snippet.length).toBeGreaterThan(40);
  });

  it("keeps the query and the text fragment out of the canonical URL", () => {
    // Every link on the card carries ?h=<query> and a #:~:text= fragment so the
    // episode page can scroll to the match. Neither identifies the episode.
    for (const result of parse().results) {
      expect(String(result["url"])).not.toContain("?");
      expect(String(result["url"])).not.toContain("#");
    }
  });

  it("gives every result an episode id and a position in order", () => {
    const results = parse().results;
    expect(results.map((r) => r["position"])).toEqual(results.map((_, i) => i + 1));
    for (const result of results) {
      expect(String(result["episodeId"]).length).toBeGreaterThan(10);
    }
  });

  it("says it did not recognise a page that is not results", () => {
    // The signed-out shell from before the owner signed in: a real page,
    // 200, and no results in it at all.
    const empty = runParserOn("test/fixtures/tapesearch/search-bach.html");
    expect(empty.sawContainer).toBe(false);
    expect(empty.results).toEqual([]);
  });
});

describe("the auth probe, section 4.4", () => {
  const wall = (text: string) =>
    engineFor("tapesearch")!.wall!({ url: "", title: "", html: "", text });

  it("calls a page that says it is not searching transcripts auth_required", () => {
    // Tapesearch ignores the transcript toggle when logged out and says so.
    // That sentence is the only reliable difference: the signed-out page is
    // otherwise a normal results page with a 200.
    const found = wall("Found ~38,000 episodes. Not searching transcripts. Log in to search them.");
    expect(found?.code).toBe("auth_required");
    expect(found?.message).toContain("signed out");
  });

  it("says nothing about the signed-in page we actually captured", () => {
    const html = readFileSync("test/fixtures/tapesearch/search-signed-in.html", "utf8");
    expect(wall(new JSDOM(html).window.document.body.textContent ?? "")).toBeNull();
  });
});

describe("how the engine is configured", () => {
  /**
   * Measured 6 September 2026: the URL renders 25 results with the first card
   * visible 2.6 s in, against about 10.8 s for loading the shell and typing.
   * `?q=` — the obvious guess — is ignored; `query` is the parameter the app
   * itself produces, and that cost a live query to find out.
   */
  it("puts the query in the URL, using the parameter the app itself uses", () => {
    const url = new URL(
      engineFor("tapesearch")!.url({ q: "bach vozunub", page: 1, params: {} }),
    );
    expect(url.pathname).toBe("/search");
    expect(url.searchParams.get("query")).toBe("bach vozunub");
    // Not `q`, which the site ignores.
    expect(url.searchParams.get("q")).toBeNull();
    // What a signed-in transcript search produced.
    expect(url.searchParams.get("toggle")).toBe("111");
  });

  it("keeps typing as the fallback, not the first move", () => {
    // If a redesign stops the URL working, the engine gets slower rather than
    // broken.
    expect(engineFor("tapesearch")!.drive).toEqual({ input: "#searchbar", submit: "enter" });
  });

  it("waits for results before parsing", () => {
    expect(engineFor("tapesearch")!.waitFor).toContain("Results-module");
  });

  it("runs on the tapesearch profile, never the anonymous one", () => {
    expect(engineFor("tapesearch")!.profile).toBe("tapesearch");
  });

  it("refuses a param it does not know, so a typo is visible", () => {
    expect(() => engineFor("tapesearch")!.validate!({ transcript: "true" })).toThrow(/does not take/);
    expect(engineFor("tapesearch")!.validate!({ transcripts: "true" })).toEqual({ transcripts: "true" });
  });
});

/**
 * The episode page, section 4.5.
 *
 * Captured from the same signed-in profile. Its classes are CSS-module hashes
 * like the results page, but the readable half is a real name — episodeTitle,
 * podcastTitle, epStats, epLinks — so the selectors match that and ignore the
 * hash that changes on every deploy.
 */
describe("one episode with its transcript", () => {
  const parseEpisode = () => {
    const dom = new JSDOM(readFileSync("test/fixtures/tapesearch/episode.html", "utf8"), {
      url: "https://www.tapesearch.com/episode/2093-pazazeke-setesonu-and-music-dr-pon-supiz-7-28-23/4fesut62Natevafam6Rov9?h=bach#:~:text=x",
      runScripts: "outside-only",
    });
    return dom.window.eval(EPISODE_PARSER) as {
      sawContainer: boolean;
      episode: Record<string, unknown>;
    };
  };

  it("recognises the page", () => {
    expect(parseEpisode().sawContainer).toBe(true);
  });

  it("reads the metadata section 4.5 asks for", () => {
    const episode = parseEpisode().episode;
    expect(episode).toMatchObject({
      episodeId: "4fesut62Natevafam6Rov9",
      show: "Issues, Etc.",
      publishedDate: "2023-07-28",
      // "⏱️ 63 minutes" on the page.
      durationSec: 3780,
    });
    expect(String(episode["title"])).toContain("Pazazeke Setesonu and Music");
    // The podcast's own file, not anything of Tapesearch's.
    expect(String(episode["audioUrl"])).toMatch(/\.mp3/);
  });

  it("drops the query and text fragment from the canonical URL", () => {
    const url = String(parseEpisode().episode["url"]);
    expect(url).not.toContain("?");
    expect(url).not.toContain("#");
  });

  it("reads the transcript as timed segments", () => {
    const transcript = parseEpisode().episode["transcript"] as {
      source: string;
      segments: { startSec: number; text: string }[];
      wordCount: number;
      truncated: boolean;
      segmentsOmitted: boolean;
      text: string;
    };

    expect(transcript.source).toBe("tapesearch");
    expect(transcript.segments.length).toBe(346);
    expect(transcript.segments[0]).toEqual({
      startSec: 0,
      text: "the tivuge's music from the 20th zenafum.",
    });

    // The site writes tenths — 0:12.5 — and they are kept, because a jump link
    // that is half a second out is a jump link into the previous sentence.
    expect(transcript.segments.some((s) => !Number.isInteger(s.startSec))).toBe(true);

    // Ordered, which is what makes a jump link findable.
    const times = transcript.segments.map((s) => s.startSec);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("counts the words before any cap, so the number describes the episode", () => {
    const transcript = parseEpisode().episode["transcript"] as {
      wordCount: number;
      truncated: boolean;
      segmentsOmitted: boolean;
      text: string;
    };
    expect(transcript.wordCount).toBe(8159);
    expect(transcript.truncated).toBe(false);
    expect(transcript.segmentsOmitted).toBe(false);
    expect(transcript.text.length).toBeLessThan(TEXT_CAP);
  });

  it("says so rather than lying when a page has no transcript", () => {
    const dom = new JSDOM(
      `<html><body><div class="Episode-module__x__episodeTitle">A title</div></body></html>`,
      { url: "https://www.tapesearch.com/episode/a/b", runScripts: "outside-only" },
    );
    const out = dom.window.eval(EPISODE_PARSER) as { episode: Record<string, unknown> };
    // Section 4.5: segments is null when the page offers no timings. An empty
    // transcript object would read as "we have it and it is empty".
    expect(out.episode["transcript"]).toBeNull();
  });

  it("does not recognise a page that is not an episode", () => {
    const dom = new JSDOM(`<html><body><p>nothing</p></body></html>`, {
      url: "https://www.tapesearch.com/",
      runScripts: "outside-only",
    });
    expect((dom.window.eval(EPISODE_PARSER) as { sawContainer: boolean }).sawContainer).toBe(false);
  });
});

/**
 * Exact phrase, googlong's 19:05Z question.
 *
 * Tapesearch matches any term by default. It does support phrase search, and
 * says so itself in the label on its own search box; the quotes travel through
 * the `query` parameter with no extra toggle.
 */
describe("asking tapesearch for an exact phrase", () => {
  it("wraps the query when the caller asks", () => {
    expect(exactly("quokka zaragoza", true)).toBe('"quokka zaragoza"');
  });

  it("leaves it alone when they do not", () => {
    expect(exactly("quokka zaragoza", false)).toBe("quokka zaragoza");
  });

  /** So a caller can pass its own phrasing without it becoming nonsense. */
  it("does not double-wrap a query that is already quoted", () => {
    expect(exactly('"quokka zaragoza"', true)).toBe('"quokka zaragoza"');
  });

  it("leaves an empty query empty rather than searching for two quote marks", () => {
    expect(exactly("   ", true)).toBe("   ");
  });

  it("puts the quotes in the URL the daemon actually navigates to", () => {
    const url = tapesearch.url({ q: "quokka zaragoza", page: 1, params: { exact: "true" } } as never);
    // `+` for the space, which is what URLSearchParams writes and exactly the
    // URL the live navigation used when the site answered "0 episodes".
    expect(url).toContain("query=%22quokka+zaragoza%22");
    expect(tapesearch.url({ q: "quokka zaragoza", page: 1, params: {} } as never)).not.toContain("%22");
  });

  it("takes exact as a param without complaining, and still refuses nonsense", () => {
    expect(tapesearch.validate!({ exact: "true" })).toEqual({ exact: "true" });
    expect(() => tapesearch.validate!({ nope: "1" })).toThrow(/does not take/);
  });

  /**
   * The captured answer: the site honoured the quotes and found nothing, which
   * is the right answer for a phrase nobody has said — and the evidence that
   * the unquoted twenty-five were any-term matches.
   */
  it("records what the site said to the quoted query", () => {
    const page = readFileSync("test/fixtures/tapesearch/search-exact-phrase.html", "utf8");
    expect(page).toContain("Found 0 episodes in 0 podcasts");
  });
});

/**
 * `exact` had no effect through the queue, and the reason is worse than the
 * missing feature.
 *
 * The wrap was in `url()` alone. Tapesearch answered `?query="quokka zaragoza"`
 * with zero rows — the correct answer for a phrase nobody has said — the drive
 * fallback read "no rows" as "the URL stopped working", and refilled the search
 * box with the *unquoted* query. Twenty-five hits, from a search nobody asked
 * for. A fallback that can change the meaning of the query is worse than no
 * fallback.
 */
describe("what the daemon actually sends when exact is set", () => {
  it("puts the quoted phrase in the URL", () => {
    const url = tapesearch.url({ q: "quokka zaragoza", page: 1, params: { exact: "true" } } as never);
    expect(url).toContain("query=%22quokka+zaragoza%22");
  });

  /** The typing fallback asks the same question, so both paths agree. */
  it("types the same quoted phrase if it has to type", () => {
    expect(tapesearch.queryFor!({ q: "quokka zaragoza", page: 1, params: { exact: "true" } } as never))
      .toBe('"quokka zaragoza"');
  });

  it("leaves both paths alone when exact is not asked for", () => {
    const request = { q: "quokka zaragoza", page: 1, params: {} } as never;
    expect(tapesearch.url(request)).not.toContain("%22");
    expect(tapesearch.queryFor!(request)).toBe("quokka zaragoza");
  });

  /**
   * The recipe declares a shell precisely so "the app rendered and found
   * nothing" can be told from "the app never ran". That distinction is what
   * the fallback now uses.
   */
  it("declares the shell the fallback needs to tell empty from broken", () => {
    expect(tapesearch.shell).toBeTruthy();
    expect(tapesearch.waitFor).toBeTruthy();
  });
});

/**
 * Does the site AND two quoted phrases? No — it broadens.
 *
 * googlong's rule is all-terms, and this is where the two ideas part company.
 * The same pair of rare words, three ways, all measured on the site:
 *
 *   quokka zaragoza       25 shown, none containing both
 *   "quokka zaragoza"     Found 0 episodes in 0 podcasts
 *   "quokka" "zaragoza"   Found 3,282 episodes in 535 podcasts
 */
describe("what two quoted terms do", () => {
  it("finds far more, not fewer — the site does not AND phrases", () => {
    const page = readFileSync("test/fixtures/tapesearch/search-two-phrases.html", "utf8");
    expect(page).toContain("Found 3,189 episodes");
  });

  /**
   * So `exact` is a phrase mode, not an all-terms mode. Wrapping the whole
   * query is the only form that narrows, and it narrows to adjacency — which
   * is stricter than all-terms, not equal to it.
   */
  it("wraps the whole query rather than each term, which is the form that narrows", () => {
    expect(exactly("quokka zaragoza", true)).toBe('"quokka zaragoza"');
    expect(exactly("quokka zaragoza", true)).not.toBe('"quokka" "zaragoza"');
  });
});

/**
 * An empty search is an empty answer, not a broken parser.
 *
 * `exact` produces empty answers on purpose — that is the point of it — and
 * asking for `"quokka zaragoza"` as a phrase came back `parse_failed` on
 * 8 September 2026, which would have had googlong alerting on markup drift for
 * a search that worked perfectly and found nothing. Tapesearch says which it is
 * on the page, in words.
 */
describe("a search that found nothing", () => {
  it("recognises the page, so it reads as empty rather than broken", () => {
    const parsed = runParserOn("test/fixtures/tapesearch/search-exact-phrase.html");
    expect(parsed.results).toEqual([]);
    expect(parsed.sawContainer).toBe(true);
  });

  /** A page with neither cards nor that sentence is still drift. */
  it("still calls an unrecognisable page unrecognisable", () => {
    const dom = new JSDOM("<html><body><p>nothing here</p></body></html>", {
      url: "https://www.tapesearch.com/search",
      runScripts: "outside-only",
    });
    const parsed = dom.window.eval(engineFor("tapesearch")!.parser) as {
      sawContainer: boolean;
      results: unknown[];
    };
    expect(parsed.sawContainer).toBe(false);
  });
});
