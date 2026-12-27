import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ImageCache,
  imageForToken,
  IMAGE_RESPONSE_HEADERS,
  MAX_IMAGE_BYTES,
} from "../src/feeds/images.ts";
import { parseFeed } from "../src/feeds/parse.ts";
import { forClient, upsertFeedItems } from "../src/feeds/store.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

/**
 * M23: the picture, which the daemon fetches so the tablet never asks a
 * publisher for anything.
 *
 * Everything here is a refusal except the happy path, and the refusals all end
 * the same way: **no picture, and not an error.** A card without one is still
 * a card; an error is something the page has to handle.
 */

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration.sql);
});

afterEach(() => db.close());

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

/** Loads The Verge, whose pictures are the ones that need resizing. */
function loadVerge(): string {
  const feed = parseFeed(fixture("theverge-index.xml"));
  upsertFeedItems(db, {
    profile: "theverge",
    feedUrl: "https://www.theverge.com/rss/index.xml",
    items: feed.items,
  });
  return forClient(db)[0]!.token;
}

function png(bytes = 64): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new ArrayBuffer(bytes)).fill(7);
}

interface Answer {
  status?: number;
  type?: string;
  body?: Uint8Array<ArrayBuffer>;
  location?: string;
}

function serving(byUrl: (url: string) => Answer) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const answer = byUrl(url);
    const headers: Record<string, string> = {};
    if (answer.type) headers["content-type"] = answer.type;
    if (answer.location) headers["location"] = answer.location;
    const body = answer.body === undefined ? null : new Blob([answer.body]);
    return new Response(body, { status: answer.status ?? 200, headers });
  };
  return { fetch, asked };
}

describe("a token, never a URL", () => {
  it("serves the picture the feed named for that item", async () => {
    const token = loadVerge();
    const publisher = serving(() => ({ type: "image/jpeg", body: png(128) }));
    const image = await imageForToken(db, token, { fetch: publisher.fetch });

    expect(image?.contentType).toBe("image/jpeg");
    expect(image?.bytes.byteLength).toBe(128);
    expect(publisher.asked[0], "the address came from the row, not from a caller").toContain(
      "platform.theverge.com",
    );
  });

  it("resolves a token nobody issued to nothing", async () => {
    const publisher = serving(() => ({ type: "image/jpeg", body: png() }));
    expect(await imageForToken(db, "not-a-token", { fetch: publisher.fetch })).toBeNull();
    expect(publisher.asked, "and asks no publisher about it").toEqual([]);
  });

  it("has nothing to serve for an item that had no picture", async () => {
    const feed = parseFeed(fixture("washingtonpost-politics.xml"));
    upsertFeedItems(db, {
      profile: "washingtonpost",
      feedUrl: "https://feeds.washingtonpost.com/rss/politics",
      items: feed.items,
    });
    const token = forClient(db)[0]!.token;
    const publisher = serving(() => ({ type: "image/jpeg", body: png() }));
    expect(await imageForToken(db, token, { fetch: publisher.fetch })).toBeNull();
    expect(publisher.asked).toEqual([]);
  });
});

describe("the fallback chain", () => {
  /**
   * Approved with three conditions, and this is the third: **fall back to the
   * original before falling back to no image.** A resize that 404s must not
   * cost the reader the picture — which is why the row stores what the
   * publisher wrote rather than what we intend to ask for.
   */
  it("falls back to the feed's own URL when the resize fails", async () => {
    const token = loadVerge();
    const publisher = serving((url) =>
      url.includes("w=800") ? { status: 404 } : { type: "image/jpeg", body: png(96) },
    );
    const image = await imageForToken(db, token, {
      fetch: publisher.fetch,
      imageQueryFor: () => "w=800",
    });

    expect(image?.bytes.byteLength).toBe(96);
    expect(publisher.asked).toHaveLength(2);
    expect(publisher.asked[0]).toContain("w=800");
    expect(publisher.asked[1], "the URL the feed gave, unchanged").not.toContain("w=800");
  });

  /**
   * The resolver is asked about **the feed this item came from**, not about the
   * item — the setting is per feed and only The Verge has one. A resolver that
   * ignored its argument would pass every other test in this file.
   */
  it("asks the resolver about the feed the item came from", async () => {
    const token = loadVerge();
    const asked: string[] = [];
    const publisher = serving(() => ({ type: "image/jpeg", body: png(32) }));
    await imageForToken(db, token, {
      fetch: publisher.fetch,
      imageQueryFor: (feedUrl) => {
        asked.push(feedUrl);
        return undefined;
      },
    });
    expect(asked).toEqual(["https://www.theverge.com/rss/index.xml"]);
  });

  it("asks for the resize first when one is configured", async () => {
    const token = loadVerge();
    const publisher = serving(() => ({ type: "image/jpeg", body: png(32) }));
    await imageForToken(db, token, { fetch: publisher.fetch, imageQueryFor: () => "w=800" });
    expect(publisher.asked, "and stops as soon as one works").toHaveLength(1);
    expect(new URL(publisher.asked[0]!).searchParams.get("w")).toBe("800");
  });
});

describe("what it will not fetch", () => {
  it("refuses a redirect off https", async () => {
    const token = loadVerge();
    const publisher = serving((url) =>
      url.startsWith("https://platform.")
        ? { status: 302, location: "http://cdn.invalid/pic.jpg" }
        : { type: "image/jpeg", body: png() },
    );
    expect(await imageForToken(db, token, { fetch: publisher.fetch })).toBeNull();
    expect(publisher.asked, "and does not make the downgraded request").toHaveLength(1);
  });

  it("refuses something that is not an image, whatever its address ends in", async () => {
    const token = loadVerge();
    const publisher = serving(() => ({ type: "text/html", body: png(1000) }));
    expect(await imageForToken(db, token, { fetch: publisher.fetch })).toBeNull();
  });

  /**
   * **An extension is not evidence in either direction.** 158 of the 159 image
   * addresses across the seven feeds end in `.jpg` or the like — an earlier
   * draft of this suite claimed the NYT's had none, read off truncated output,
   * and that was simply false. The case that matters is the one that lies: a
   * New Yorker `media:thumbnail` pointing at an `.mp4` with no `type` to say
   * so. So the response decides, and a URL that says `.jpg` while serving HTML
   * is refused all the same.
   */
  it("takes the type from the response even when the URL promised otherwise", async () => {
    const feed = parseFeed(fixture("nyt-homepage.xml"));
    upsertFeedItems(db, {
      profile: "pgcmls",
      feedUrl: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml",
      items: feed.items,
    });
    const withPicture = forClient(db, { limit: 50 }).find((r) => r.hasImage)!;
    // The address is read from sqlite, because no exported reader will hand
    // one over — which is the point of ClientItem, asserted in feeds-store.
    const stored = db
      .prepare("SELECT image_url FROM feed_items WHERE token = ?")
      .get(withPicture.token) as { image_url: string };
    expect(stored.image_url, "which does end in .jpg").toMatch(/\.jpg$/);

    const lying = serving(() => ({ type: "text/html", body: png(40) }));
    expect(
      await imageForToken(db, withPicture.token, { fetch: lying.fetch }),
      "an address ending .jpg proves nothing",
    ).toBeNull();

    const honest = serving(() => ({ type: "image/jpeg", body: png(40) }));
    const image = await imageForToken(db, withPicture.token, { fetch: honest.fetch });
    expect(image?.contentType).toBe("image/jpeg");
  });

  it("stops reading at the cap rather than serving a partial picture", async () => {
    const token = loadVerge();
    const publisher = serving(() => ({ type: "image/jpeg", body: png(MAX_IMAGE_BYTES + 1) }));
    expect(
      await imageForToken(db, token, { fetch: publisher.fetch }),
      "half an image is worse than none",
    ).toBeNull();
  });

  it("gives up rather than following a redirect loop", async () => {
    const token = loadVerge();
    const publisher = serving((url) => ({ status: 302, location: `${url}&again=1` }));
    expect(await imageForToken(db, token, { fetch: publisher.fetch })).toBeNull();
    expect(publisher.asked.length).toBeLessThanOrEqual(3);
  });

  it("sends no referrer and no cookie", async () => {
    const token = loadVerge();
    const seen: Record<string, string>[] = [];
    const fetcher = async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response(new Blob([png()]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    };
    await imageForToken(db, token, { fetch: fetcher });
    expect(seen[0]!["referrer-policy"]).toBe("no-referrer");
    expect(Object.keys(seen[0]!).map((k) => k.toLowerCase())).not.toContain("cookie");
  });
});

describe("what the route is not allowed to forget", () => {
  /**
   * **A content type is a claim the origin makes.** Requiring `image/*` is an
   * allow-list on the permissive side and is right, but HTML labelled
   * `image/png` passes it — so the guarantee cannot be the check. Nothing
   * served from here may execute as us, whatever it turns out to be.
   *
   * These are M27's asset-route headers, character for character. **The
   * difference between the two proxies should be what they serve and never
   * how much they trust a header**, and a test is what keeps that true after
   * somebody edits one of them.
   */
  it("hands the route its headers rather than trusting it to add them", async () => {
    const token = loadVerge();
    const publisher = serving(() => ({ type: "image/png", body: png(32) }));
    const image = await imageForToken(db, token, { fetch: publisher.fetch });

    expect(image!.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(image!.headers["x-content-type-options"]).toBe("nosniff");
    expect(image!.headers["referrer-policy"]).toBe("no-referrer");
    expect(image!.headers["content-type"], "the origin's own label, echoed").toBe("image/png");
  });

  it("carries the same headers for a picture that came from the cache", async () => {
    const token = loadVerge();
    const cache = new ImageCache();
    const publisher = serving(() => ({ type: "image/jpeg", body: png(32) }));
    await imageForToken(db, token, { fetch: publisher.fetch, cache });
    const second = await imageForToken(db, token, { fetch: publisher.fetch, cache });
    expect(second!.headers).toEqual({ ...IMAGE_RESPONSE_HEADERS, "content-type": "image/jpeg" });
  });
});

describe("the cache, which is small on purpose", () => {
  it("asks a publisher once for a picture two readers want", async () => {
    const token = loadVerge();
    const cache = new ImageCache();
    const publisher = serving(() => ({ type: "image/jpeg", body: png(64) }));
    await imageForToken(db, token, { fetch: publisher.fetch, cache });
    await imageForToken(db, token, { fetch: publisher.fetch, cache });
    expect(publisher.asked).toHaveLength(1);
  });

  /**
   * The mini has 16 GB and swaps. A front page of 250 pictures at the sizes
   * measured would hold some 75 MB for a page nobody may be looking at, and a
   * miss costs one fetch the publisher was going to serve anyway.
   */
  it("drops the least recently wanted rather than growing", () => {
    const cache = new ImageCache(300);
    cache.put("a", { bytes: png(100), contentType: "image/png", headers: IMAGE_RESPONSE_HEADERS });
    cache.put("b", { bytes: png(100), contentType: "image/png", headers: IMAGE_RESPONSE_HEADERS });
    cache.get("a"); // a is wanted again, so b is now the oldest
    cache.put("c", { bytes: png(150), contentType: "image/png", headers: IMAGE_RESPONSE_HEADERS });

    expect(cache.get("b"), "the least recently wanted went first").toBeUndefined();
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("c")).toBeDefined();
    expect(cache.size).toBeLessThanOrEqual(300);
  });

  it("does not hold a picture larger than the whole cache", () => {
    const cache = new ImageCache(100);
    cache.put("big", { bytes: png(500), contentType: "image/png", headers: IMAGE_RESPONSE_HEADERS });
    expect(cache.get("big")).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});
