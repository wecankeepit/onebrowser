import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerFeedRoutes, MAX_ITEMS } from "../src/api/feeds.ts";
import { ImageCache, imageForToken, IMAGE_RESPONSE_HEADERS } from "../src/feeds/images.ts";
import { parseFeed } from "../src/feeds/parse.ts";
import { forClient, upsertFeedItems } from "../src/feeds/store.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

/**
 * M23: what the two routes hand a client.
 *
 * Wired to a real sqlite and the real store functions rather than to fakes,
 * because the property under test is what actually leaves the daemon.
 */

let db: DatabaseSync;
let app: FastifyInstance;
let served: { type: string; body: Uint8Array<ArrayBuffer> } | null;
let askedFor: string[];

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

function load(file: string, profile: string, feedUrl: string): void {
  upsertFeedItems(db, { profile, feedUrl, items: parseFeed(fixture(file)).items });
}

beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration.sql);
  served = { type: "image/jpeg", body: new Uint8Array(new ArrayBuffer(48)).fill(9) };
  askedFor = [];

  const cache = new ImageCache();
  app = Fastify();
  registerFeedRoutes(app, {
    stream: (args) => forClient(db, args),
    image: (token) =>
      imageForToken(db, token, {
        cache,
        fetch: async (url) => {
          askedFor.push(url);
          if (served === null) return new Response(null, { status: 404 });
          return new Response(new Blob([served.body]), {
            status: 200,
            headers: { "content-type": served.type },
          });
        },
      }),
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe("the merged stream", () => {
  beforeEach(() => {
    load("wired-rss.xml", "wired", "https://www.wired.com/feed/rss");
    load("theverge-index.xml", "theverge", "https://www.theverge.com/rss/index.xml");
    load("washingtonpost-politics.xml", "washingtonpost", "https://feeds.washingtonpost.com/rss/politics");
  });

  it("returns cards newest first", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed" });
    expect(reply.statusCode).toBe(200);
    const { items } = reply.json() as { items: { published: string | null }[] };
    expect(items).toHaveLength(100);
    for (let i = 1; i < items.length; i++) {
      expect(items[i - 1]!.published! >= items[i]!.published!).toBe(true);
    }
  });

  /**
   * **The door.** A card carries a token and whether a picture exists. It does
   * not carry the publisher's address, and cannot: `forClient` has nowhere to
   * put one. So this holds because there is no address to leak rather than
   * because the handler remembered to drop it.
   */
  it("carries no publisher address anywhere in the reply", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed?limit=300" });
    const body = reply.body;
    for (const host of ["media.wired.com", "platform.theverge.com", "cdn.theatlantic.com"]) {
      expect(body.includes(host), `${host} reached a client`).toBe(false);
    }
    const { items } = reply.json() as { items: Record<string, unknown>[] };
    expect(Object.keys(items[0]!)).not.toContain("imageUrl");
    expect(items.some((i) => i.hasImage === true)).toBe(true);
    expect(items.some((i) => i.hasImage === false), "the Post's, which have none").toBe(true);
  });

  it("filters to the sources the owner asked for", async () => {
    const one = await app.inject({ method: "GET", url: "/api/feed?profiles=theverge&limit=300" });
    const items = (one.json() as { items: { profile: string }[] }).items;
    expect(items).toHaveLength(10);
    expect(items.every((i) => i.profile === "theverge")).toBe(true);

    const two = await app.inject({
      method: "GET",
      url: "/api/feed?profiles=theverge,washingtonpost&limit=300",
    });
    expect((two.json() as { items: unknown[] }).items).toHaveLength(52);
  });

  /** An empty result is a fact about the question, not about the world. */
  it("answers a filter for a publisher it has never heard of with nothing", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed?profiles=nosuchpaper" });
    expect(reply.statusCode).toBe(200);
    expect((reply.json() as { items: unknown[] }).items).toEqual([]);
  });

  it("bounds what one request may ask for", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed?limit=99999" });
    const { items } = reply.json() as { items: unknown[] };
    expect(items.length).toBeLessThanOrEqual(MAX_ITEMS);
    expect(items).toHaveLength(102);

    for (const bad of ["0", "-5", "med", ""]) {
      const fallback = await app.inject({ method: "GET", url: `/api/feed?limit=${bad}` });
      expect(fallback.statusCode, bad).toBe(200);
      expect((fallback.json() as { items: unknown[] }).items).toHaveLength(100);
    }
  });
});

describe("what the poller has been doing", () => {
  it("is absent rather than empty when nothing reports it", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed/status" });
    expect(reply.statusCode, "no status source wired is not an empty status").toBe(404);
  });

  it("serves what it is given", async () => {
    const withStatus = Fastify();
    registerFeedRoutes(withStatus, {
      stream: (args) => forClient(db, args),
      image: async () => null,
      status: () => ({
        lastTickAt: "2026-09-16T20:00:00.000Z",
        feeds: [
          {
            url: "https://www.wired.com/feed/rss",
            profile: "wired",
            lastAt: null,
            lastStatus: null,
            nextAt: "2026-09-16T20:00:30.000Z",
            failures: 0,
            items: 0,
          },
        ],
      }),
    });
    await withStatus.ready();
    const reply = await withStatus.inject({ method: "GET", url: "/api/feed/status" });
    expect(reply.statusCode).toBe(200);
    const body = reply.json() as { feeds: { url: string; items: number }[] };
    expect(body.feeds[0]!.url).toBe("https://www.wired.com/feed/rss");
    expect(body.feeds[0]!.items, "never polled is a row, not an absence").toBe(0);
    await withStatus.close();
  });
});

describe("the picture", () => {
  beforeEach(() => load("theverge-index.xml", "theverge", "https://www.theverge.com/rss/index.xml"));

  function aToken(): string {
    return forClient(db).find((r) => r.hasImage)!.token;
  }

  it("serves the bytes with the headers the image brought", async () => {
    const reply = await app.inject({ method: "GET", url: `/api/feed/image/${aToken()}` });
    expect(reply.statusCode).toBe(200);
    expect(reply.rawPayload.byteLength).toBe(48);
    for (const [name, value] of Object.entries(IMAGE_RESPONSE_HEADERS)) {
      expect(reply.headers[name], name).toBe(value);
    }
    expect(reply.headers["content-type"]).toBe("image/jpeg");
  });

  /**
   * **Absent is 404 and never 502.** Every Post item has no picture and four of
   * the NYT's eighteen have none; a publisher's CDN may simply refuse. None of
   * that is the daemon failing, and a page that must distinguish "no picture"
   * from "something went wrong" will get it wrong.
   */
  it("says 404 for a card that has no picture", async () => {
    load("washingtonpost-politics.xml", "washingtonpost", "https://feeds.washingtonpost.com/rss/politics");
    const without = forClient(db, { limit: 300 }).find((r) => !r.hasImage)!;
    const reply = await app.inject({ method: "GET", url: `/api/feed/image/${without.token}` });
    expect(reply.statusCode).toBe(404);
    expect(askedFor, "and asks no publisher about it").toEqual([]);
  });

  it("says 404 when the publisher would not serve it", async () => {
    served = null;
    const reply = await app.inject({ method: "GET", url: `/api/feed/image/${aToken()}` });
    expect(reply.statusCode).toBe(404);
  });

  /**
   * **Two layers, and the outer one is not mine.** The handler checks the token
   * shape, but Fastify's router refuses a parameter over its length limit with
   * a 414 before any handler runs — so an over-long token is rejected by the
   * framework and a malformed one by the route. Asserting "refused" rather than
   * a particular code keeps this true if either layer changes; **asserting that
   * no publisher was contacted is the part that matters.**
   */
  it("refuses a token that could never have been issued, without a query", async () => {
    for (const token of ["../../etc/passwd", "https://evil.invalid/x.png", "a".repeat(200)]) {
      const reply = await app.inject({
        method: "GET",
        url: `/api/feed/image/${encodeURIComponent(token)}`,
      });
      expect(reply.statusCode, token).toBeGreaterThanOrEqual(400);
      expect(reply.statusCode, token).toBeLessThan(500);
    }
    expect(askedFor, "none of them reached a publisher").toEqual([]);
  });

  it("refuses a well-formed token nobody was issued, and asks nobody", async () => {
    const reply = await app.inject({ method: "GET", url: "/api/feed/image/AAAAAAAAAAAA" });
    expect(reply.statusCode).toBe(404);
    expect(askedFor).toEqual([]);
  });

  /**
   * A client naming a URL is the thing the token exists to prevent. It cannot:
   * the path parameter is matched against a token shape, and the address comes
   * from the row.
   */
  it("fetches the address on the row and never one from the request", async () => {
    await app.inject({ method: "GET", url: `/api/feed/image/${aToken()}` });
    expect(askedFor).toHaveLength(1);
    expect(askedFor[0]).toContain("platform.theverge.com");
  });

  it("asks a publisher once for a picture two readers want", async () => {
    const token = aToken();
    await app.inject({ method: "GET", url: `/api/feed/image/${token}` });
    await app.inject({ method: "GET", url: `/api/feed/image/${token}` });
    expect(askedFor).toHaveLength(1);
  });
});
