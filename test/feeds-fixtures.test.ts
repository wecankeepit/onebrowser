import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFeed } from "../src/feeds/parse.ts";

/**
 * M23: the seven feeds as they actually arrived, parsed.
 *
 * `test/feeds-parse.test.ts` pins behaviour on the smallest input that shows
 * it. This file does the other job: it holds the owner's seven real feeds,
 * captured 16 September 2026, and asserts the numbers reported in
 * `docs/feeds/findings.md` — so that the survey is something anyone can retake
 * rather than a reading one session took once.
 *
 * **The bodies in these fixtures are a sentinel, not prose.** Committing the
 * article text would have written the owner's paid reading into git history
 * permanently, in the same week the project made "the store never holds the
 * body of a paid article" a rule. We had asked whether sqlite holds the body;
 * nobody had asked whether the repository does. Markup inside the bodies is
 * kept, because The Verge's only image carrier is an `<img>` in there.
 */

const SENTINEL = "ZZ-PAID-ARTICLE-BODY-REMOVED-ZZ";

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

/** Measured on 16 September 2026 and recorded in docs/feeds/findings.md. */
const SEVEN: { file: string; profile: string; items: number; withImage: number }[] = [
  { file: "nyt-homepage.xml", profile: "pgcmls", items: 18, withImage: 14 },
  { file: "wired-rss.xml", profile: "wired", items: 50, withImage: 50 },
  { file: "theverge-index.xml", profile: "theverge", items: 10, withImage: 10 },
  { file: "theatlantic-all.xml", profile: "theatlantic", items: 25, withImage: 25 },
  { file: "washingtonpost-politics.xml", profile: "washingtonpost", items: 42, withImage: 0 },
  // 49 and not 50: one item's media:thumbnail is an .mp4. See below.
  { file: "newyorker-everything.xml", profile: "newyorker", items: 50, withImage: 49 },
  { file: "baltimorebanner-public.xml", profile: "baltimorebanner", items: 10, withImage: 10 },
];

describe("the seven feeds, as captured", () => {
  for (const { file, profile, items, withImage } of SEVEN) {
    it(`${profile}: ${items} items, ${withImage} with a picture`, () => {
      const feed = parseFeed(fixture(file));
      expect(feed.items).toHaveLength(items);
      expect(feed.items.filter((i) => i.imageUrl !== null)).toHaveLength(withImage);
      expect(feed.lastBuilt, "every one of them dates its own build").not.toBeNull();
    });
  }

  it("gives every item a link, a title and a summary", () => {
    for (const { file, profile } of SEVEN) {
      const feed = parseFeed(fixture(file));
      for (const item of feed.items) {
        expect(item.link, `${profile} item with no link`).not.toBe("");
        expect(item.title, `${profile} item with no title`).not.toBe("");
        expect(item.summary, `${profile} item with no summary`).not.toBe("");
        expect(item.published, `${profile} item with no date`).not.toBeNull();
      }
    }
  });

  /**
   * The rule is about what is stored. These two feeds carry article bodies —
   * the Atlantic's ran to a median of 10,452 characters — and the sentinel is
   * in the fixture precisely so that its absence here is an assertion about a
   * known string rather than about prose.
   */
  it("carries no body text out of a feed that contained one", () => {
    for (const file of ["theatlantic-all.xml", "theverge-index.xml", "baltimorebanner-public.xml"]) {
      const raw = fixture(file);
      expect(raw, `${file} should contain the sentinel to be worth testing`).toContain(SENTINEL);
      const parsed = JSON.stringify(parseFeed(raw));
      expect(parsed.includes(SENTINEL), `${file} nupoke a body into the parsed item`).toBe(false);
    }
  });

  it("discards almost all of a feed that is mostly article text", () => {
    const raw = fixture("theatlantic-all.xml");
    const parsed = JSON.stringify(parseFeed(raw));
    // 406 KB in, and what a front page needs out of it.
    expect(parsed.length).toBeLessThan(raw.length / 10);
  });
});

describe("what the publishers do that a parser has to survive", () => {
  /** Every Banner title arrived with leading whitespace. */
  it("trims the padding the Banner puts on every title", () => {
    const feed = parseFeed(fixture("baltimorebanner-public.xml"));
    for (const item of feed.items) expect(item.title).toBe(item.title.trim());
    expect(feed.items[0]!.title.startsWith("Baltimore")).toBe(true);
  });

  /**
   * **Not an edge case.** Every Washington Post item in every section has no
   * image of any kind, and four of the NYT's eighteen have none either. A
   * design in which absence is exceptional would be wrong about a quarter of
   * the corpus.
   */
  it("reports no image across a whole publisher without failing", () => {
    const wapo = parseFeed(fixture("washingtonpost-politics.xml"));
    expect(wapo.items).toHaveLength(42);
    expect(wapo.items.every((i) => i.imageUrl === null)).toBe(true);
    expect(wapo.items.every((i) => i.title !== "" && i.summary !== "")).toBe(true);

    const nyt = parseFeed(fixture("nyt-homepage.xml"));
    expect(nyt.items.filter((i) => i.imageUrl === null)).toHaveLength(4);
  });

  /**
   * Wired and The New Yorker emit an empty `<media:content/>` and put the
   * picture on `media:thumbnail`. This is that catch at full scale: a hundred
   * items which a first-mechanism parser would call pictureless.
   */
  it("finds the picture on both Condé feeds, where the first carrier is empty", () => {
    for (const file of ["wired-rss.xml", "newyorker-everything.xml"]) {
      const feed = parseFeed(fixture(file));
      const found = feed.items.filter((i) => i.imageUrl?.startsWith("https://media."));
      expect(found.length, file).toBeGreaterThanOrEqual(feed.items.length - 1);
    }
  });

  /**
   * **One New Yorker "thumbnail" is a video**, 1080×1080, `.mp4`, with no
   * `type` attribute to declare it — and nothing else on that item offers a
   * picture. Skipping it costs that card nothing it would have had: the proxy
   * refuses a non-image at the far end anyway. What it saves is fetching up to
   * 2 MB of video in order to throw it away.
   *
   * This is also why the count above is 49 and not 50. The feed offers fifty
   * thumbnails; forty-nine of them are pictures.
   */
  it("skips a thumbnail that is plainly a video", () => {
    const raw = fixture("newyorker-everything.xml");
    expect(raw, "the fixture must still contain the case").toContain(".mp4");
    const feed = parseFeed(raw);
    expect(feed.items.filter((i) => i.imageUrl === null)).toHaveLength(1);
    expect(feed.items.every((i) => !i.imageUrl?.endsWith(".mp4"))).toBe(true);
  });

  /** The Verge has no media element at all; its picture is inside the body. */
  it("finds The Verge's picture inside the entry body", () => {
    const feed = parseFeed(fixture("theverge-index.xml"));
    expect(
      feed.items.every((i) => i.imageUrl?.startsWith("https://platform.theverge.com/")),
    ).toBe(true);
  });
});

describe("two names on one Washington Post feed", () => {
  /**
   * `/rss/politics` and `/rss/rss_election-2012` were byte-identical when
   * captured. **A 200 is not evidence that a name means what it says**, and
   * every Post URL in the config is a guess that answered 200. A merged stream
   * polling both would double one section's weight with nothing to show it.
   */
  it("parses the legacy name to exactly the current one's items", () => {
    const current = parseFeed(fixture("washingtonpost-politics.xml"));
    const legacy = parseFeed(fixture("washingtonpost-election2012.xml"));
    expect(legacy.title).toBe(current.title);
    expect(legacy.items.map((i) => i.id)).toEqual(current.items.map((i) => i.id));
  });

  it("is detectable by comparing what two feeds parsed to", () => {
    const a = parseFeed(fixture("washingtonpost-politics.xml"));
    const b = parseFeed(fixture("washingtonpost-election2012.xml"));
    const overlap = new Set(a.items.map((i) => i.id));
    const shared = b.items.filter((i) => overlap.has(i.id)).length;
    expect(shared / b.items.length, "wholly one feed under two names").toBe(1);
  });
});
