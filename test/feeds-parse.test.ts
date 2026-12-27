import { describe, expect, it } from "vitest";
import { parseFeed, resizedCandidate } from "../src/feeds/parse.ts";
import { decodeEntities, parseXml } from "../src/feeds/xml.ts";

/**
 * M23: what the seven feeds actually contain, asserted.
 *
 * Every fixture below is the shape of a real feed measured on 16 September
 * 2026 and recorded in docs/feeds/findings.md, reduced to the one property it
 * is here to pin. Where a publisher is named, that publisher produced that
 * shape.
 */

function rss(items: string, channelExtra = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel><title>A publisher</title>${channelExtra}${items}</channel>
</rss>`;
}

describe("is there an image anywhere", () => {
  /**
   * **The catch this suite exists for.** Wired and The New Yorker emit a
   * completely empty <media:content/> and put the picture on media:thumbnail.
   * A parser that reads the first mechanism and takes its url answers "no
   * image" for two of seven publishers while looking straight at one.
   */
  it("finds the thumbnail when media:content is present but empty", () => {
    const feed = parseFeed(
      rss(`<item>
        <title>MacOS 27 Golden Gate</title>
        <link>https://publisher.invalid/a</link>
        <media:content/>
        <media:thumbnail url="https://cdn.invalid/pic.jpg" width="1200" height="800"/>
      </item>`),
    );
    expect(feed.items[0]!.imageUrl).toBe("https://cdn.invalid/pic.jpg");
  });

  /** The Verge carries no media:* and no enclosure at all. */
  it("finds an img inside the body when no media element exists", () => {
    const feed = parseFeed(
      rss(`<item>
        <title>Resident Evil</title>
        <link>https://publisher.invalid/b</link>
        <description>&lt;img src="https://cdn.invalid/verge.jpg" /&gt; A review.</description>
      </item>`),
    );
    expect(feed.items[0]!.imageUrl).toBe("https://cdn.invalid/verge.jpg");
  });

  /**
   * Every Washington Post item in every section, and four of the NYT's
   * eighteen. No image is a value, not a failure.
   */
  it("reports no image as a value rather than as an error", () => {
    const feed = parseFeed(
      rss(`<item>
        <title>House holds billionaire in contempt</title>
        <link>https://publisher.invalid/c</link>
        <dc:creator>A Reporter</dc:creator>
        <description>A summary with no picture anywhere.</description>
      </item>`),
    );
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]!.imageUrl).toBeNull();
    expect(feed.items[0]!.title).toBe("House holds billionaire in contempt");
  });

  it("passes over a carrier that yields nothing and keeps looking", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title>
        <link>https://publisher.invalid/d</link>
        <media:content url=""/>
        <enclosure url="https://cdn.invalid/episode.mp3" type="audio/mpeg"/>
        <media:thumbnail url="https://cdn.invalid/last.jpg"/>
      </item>`),
    );
    expect(
      feed.items[0]!.imageUrl,
      "an empty url and an audio enclosure are both non-answers",
    ).toBe("https://cdn.invalid/last.jpg");
  });

  it("refuses an image that is not absolute https", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title>
        <link>https://publisher.invalid/e</link>
        <media:content url="http://cdn.invalid/insecure.jpg"/>
        <media:thumbnail url="/relative.jpg"/>
      </item>`),
    );
    expect(feed.items[0]!.imageUrl).toBeNull();
  });
});

describe("the body of a paid article", () => {
  /**
   * The Atlantic's public feed carries complete article text, median 7,857
   * characters, /magazine/ pieces included. The rule is that the store never
   * holds it; the guarantee is that FeedItem has nowhere to put one.
   */
  it("is nowhere in a parsed item, whatever the feed sent", () => {
    const sentinel = "ZZQQ-the-full-article-body-ZZQQ";
    const feed = parseFeed(
      rss(`<item>
        <title>The Knives Are Out</title>
        <link>https://publisher.invalid/f</link>
        <description>An editorial standfirst.</description>
        <content:encoded>${sentinel} and several thousand more characters.</content:encoded>
      </item>`),
    );
    const item = feed.items[0]!;
    expect(item.summary).toBe("An editorial standfirst.");
    expect(
      JSON.stringify(item).includes(sentinel),
      "no field of a parsed item carries the body",
    ).toBe(false);
  });

  it("keeps the summary when the feed carries both", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title>
        <link>https://publisher.invalid/g</link>
        <description>The dek.</description>
        <content:encoded>The body.</content:encoded>
      </item>`),
    );
    expect(feed.items[0]!.summary, "the fix must not be 'store nothing'").toBe("The dek.");
  });
});

describe("what the feeds actually do to their text", () => {
  /** The Banner's titles arrive with leading whitespace, every one of them. */
  it("trims a title the publisher padded", () => {
    const feed = parseFeed(
      rss(`<item><title>  Baltimore mayor must restore access</title>
        <link>https://publisher.invalid/h</link></item>`),
    );
    expect(feed.items[0]!.title).toBe("Baltimore mayor must restore access");
  });

  /**
   * **Two layers of encoding, and the reader undoes one.** The Verge wraps its
   * summaries in CDATA, which is literal by definition, so the HTML entity
   * inside it reaches the parser as six characters. This is the exact shape in
   * the live feed, CDATA and all.
   */
  it("decodes the ellipsis entity The Verge truncates with", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/i</link>
        <description><![CDATA[The growing demand for compute power as the AI industry [&#8230;]]]></description></item>`),
    );
    expect(feed.items[0]!.summary.endsWith("[…]")).toBe(true);
  });

  /**
   * Decoding after stripping would leave markup in a string the rest of the
   * daemon believes is plain text. The order is the guard.
   */
  it("strips markup that was hiding behind an entity", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/i2</link>
        <description><![CDATA[before &lt;script&gt;alert(1)&lt;/script&gt; after]]></description></item>`),
    );
    const summary = feed.items[0]!.summary;
    expect(summary.includes("<"), "no markup survives into plain text").toBe(false);
    expect(summary.includes("script"), "nor its contents as a tag").toBe(false);
  });

  /**
   * CDATA is literal **at the XML layer**, which is the only layer that
   * promises anything about it. What is inside is HTML, so its entities are
   * HTML entities and are decoded by the layer that owns them. Getting this
   * backwards is what left "&#8230;" showing in a summary.
   */
  it("takes CDATA literally as XML and then reads it as the HTML it is", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/j</link>
        <description><![CDATA[Fish &amp; chips <b>bold</b>]]></description></item>`),
    );
    expect(feed.items[0]!.summary).toBe("Fish & chips bold");
  });

  it("strips markup out of a summary", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/k</link>
        <description>&lt;p&gt;A dek with &lt;em&gt;emphasis&lt;/em&gt;.&lt;/p&gt;</description></item>`),
    );
    expect(feed.items[0]!.summary).toBe("A dek with emphasis .");
  });
});

describe("dates, and the one we refuse to invent", () => {
  it("reads RSS's RFC 822 and Atom's ISO alike", () => {
    const fromRss = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/l</link>
        <pubDate>Wed, 16 Sep 2026 19:12:46 +0000</pubDate></item>`),
    );
    expect(fromRss.items[0]!.published).toBe("2026-09-16T19:12:46.000Z");

    const fromAtom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom">
      <title>The Verge</title>
      <entry><title>A post</title>
        <link rel="alternate" href="https://publisher.invalid/m"/>
        <published>2026-09-16T14:45:35-04:00</published></entry>
    </feed>`);
    expect(fromAtom.items[0]!.published).toBe("2026-09-16T18:45:35.000Z");
    expect(fromAtom.items[0]!.link).toBe("https://publisher.invalid/m");
  });

  /**
   * The front page is ordered by this. A date we could not read must be null
   * and never `now`, which would sort an item into a place it did not earn.
   */
  it("yields null for a date it cannot read, never the current time", () => {
    const feed = parseFeed(
      rss(`<item><title>A headline</title><link>https://publisher.invalid/n</link>
        <pubDate>sometime last Tuesday</pubDate></item>`),
    );
    expect(feed.items[0]!.published).toBeNull();
  });
});

describe("the feed's own last-built date", () => {
  /**
   * The NYT and the Post advertise no validator and answer 304 to
   * If-Modified-Since anyway, so the poller has to supply a timestamp of its
   * own. This is the safe one, and both of those feeds carry it.
   */
  it("is read from the channel so the poller can send it back", () => {
    const feed = parseFeed(
      rss("<item><title>A headline</title><link>https://publisher.invalid/o</link></item>",
        "<lastBuildDate>Wed, 16 Sep 2026 19:30:32 +0000</lastBuildDate>"),
    );
    expect(feed.lastBuilt).toBe("2026-09-16T19:30:32.000Z");
  });
});

describe("a reader that cannot be made to expand anything", () => {
  /**
   * A feed is XML from a publisher, fetched with no browser in front of it.
   * This reader skips DOCTYPE unread, so a declared entity has no table to be
   * looked up in — the defence is absence rather than a setting.
   */
  it("never expands an entity a DOCTYPE declared", () => {
    const hostile = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY lol "haha"> <!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>
<rss version="2.0"><channel><title>t</title>
  <item><title>&lol2;</title><link>https://publisher.invalid/p</link></item>
</channel></rss>`;
    const feed = parseFeed(hostile);
    expect(feed.items[0]!.title, "left as written rather than expanded").toBe("&lol2;");
  });

  it("leaves an unknown entity written rather than deleting characters", () => {
    expect(decodeEntities("a &nosuch; b")).toBe("a &nosuch; b");
    expect(decodeEntities("&amp;&lt;&gt;&quot;&apos;&#65;&#x42;")).toBe("&<>\"'AB");
  });

  it("gives back the items it could read when the XML is not well formed", () => {
    const sloppy = `<rss version="2.0"><channel><title>t</title>
      <item><title>One</title><link>https://publisher.invalid/q</link>
        <description>An unclosed <br> tag mid-description</description></item>
      <item><title>Two</title><link>https://publisher.invalid/r</link></item>
    </channel></rss>`;
    const feed = parseFeed(sloppy);
    expect(feed.items.map((i) => i.title)).toEqual(["One", "Two"]);
  });

  it("returns an empty feed for something that is not a feed at all", () => {
    expect(parseFeed("<html><body>Please enable JS</body></html>").items).toEqual([]);
    expect(parseFeed("").items).toEqual([]);
    expect(parseXml("")).toBeNull();
  });
});

describe("the resize parameter, which is ours and not the publisher's", () => {
  /**
   * Approved 16 September on three conditions. Two of ten Verge images
   * exceeded the 2 MB proxy cap, the largest at 5.59 MB; w=800 returned 93 KB.
   */
  it("adds a parameter to the URL the feed gave us, changing nothing else", () => {
    const fromFeed =
      "https://platform.theverge.com/wp-content/uploads/sites/2/2026/09/DF.jpg?quality=90&strip=all";
    const resized = resizedCandidate(fromFeed, "w=800")!;
    const url = new URL(resized);
    expect(url.host, "never a host of our choosing").toBe("platform.theverge.com");
    expect(url.pathname, "never a path of our choosing").toBe(
      "/wp-content/uploads/sites/2/2026/09/DF.jpg",
    );
    expect(url.searchParams.get("quality"), "the feed's own parameters survive").toBe("90");
    expect(url.searchParams.get("w")).toBe("800");
  });

  it("refuses to build a candidate from anything but an https URL", () => {
    expect(resizedCandidate("http://cdn.invalid/a.jpg", "w=800")).toBeNull();
    expect(resizedCandidate("not a url", "w=800")).toBeNull();
  });
});
