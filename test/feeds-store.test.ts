import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFeed } from "../src/feeds/parse.ts";
import {
  aliasedFeeds,
  bodyDigest,
  forClient,
  recordPoll,
  upsertFeedItems,
} from "../src/feeds/store.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

/**
 * M23: what must be true of sqlite.
 *
 * **These assert the database, never the parser's return value.** The rule
 * they exist for — the store never holds the body of a paid article — is a
 * property of what is on disk, and a test that checks what a function returned
 * passes happily while the body reaches sqlite by some other route. The return
 * value is a reconstruction; the database is the artefact.
 */

const SENTINEL = "ZZ-PAID-ARTICLE-BODY-REMOVED-ZZ";

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration.sql);
});

afterEach(() => {
  db.close();
});

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

/**
 * Every text column of every table, read out of the schema at runtime.
 *
 * **Not a named column.** A test asserting `feed_items.body IS NULL` passes the
 * day a migration adds `feed_items.raw`, which is exactly the failure mode a
 * body-discard rule has. Reading `sqlite_master` means tables that do not exist
 * yet are covered by a test written before them.
 */
function everyStoredString(): string[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const out: string[] = [];
  for (const { name } of tables) {
    const columns = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[];
    if (columns.length === 0) continue;
    const rows = db.prepare(`SELECT * FROM ${name}`).all() as Record<string, unknown>[];
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (typeof value === "string") out.push(value);
      }
    }
  }
  return out;
}

describe("the store never holds the body of a paid article", () => {
  it("writes no article text anywhere in the database, under any column", () => {
    const raw = fixture("theatlantic-all.xml");
    expect(raw, "the fixture must carry the sentinel to be worth testing").toContain(SENTINEL);

    const feed = parseFeed(raw);
    upsertFeedItems(db, {
      profile: "theatlantic",
      feedUrl: "https://www.theatlantic.com/feed/all/",
      items: feed.items,
    });
    recordPoll(db, {
      feedUrl: "https://www.theatlantic.com/feed/all/",
      profile: "theatlantic",
      status: 200,
      digest: bodyDigest(raw),
      lastBuilt: feed.lastBuilt,
      itemCount: feed.items.length,
    });

    const stored = everyStoredString();
    expect(stored.length, "something must have been written for this to mean anything")
      .toBeGreaterThan(0);
    const leaked = stored.filter((value) => value.includes(SENTINEL));
    expect(leaked, `${leaked.length} stored values contain article text`).toEqual([]);
  });

  it("stores the summary, so that discarding everything cannot pass", () => {
    const feed = parseFeed(fixture("theatlantic-all.xml"));
    upsertFeedItems(db, {
      profile: "theatlantic",
      feedUrl: "https://www.theatlantic.com/feed/all/",
      items: feed.items,
    });
    const rows = forClient(db);
    expect(rows).toHaveLength(25);
    for (const row of rows) {
      expect(row.summary, "a card with no summary is not the fix").not.toBe("");
      expect(row.title).not.toBe("");
    }
    expect(rows.some((r) => r.summary.length > 80)).toBe(true);
  });

  /**
   * **Does the assertion have teeth?** A test that has never failed is a claim
   * about a test, not about the code. This one proves the enumeration catches
   * what a named-column assertion would miss: a body reaching a table that did
   * not exist when the rule was written, which is exactly how a body-discard
   * rule regresses — someone adds a raw-response cache, and the assertion that
   * `feed_items.summary` is clean stays green while the article sits in the
   * new table.
   */
  it("catches a body in a table invented after this test was written", () => {
    db.exec("CREATE TABLE feed_raw_cache (feed_url TEXT PRIMARY KEY, raw TEXT)");
    db.prepare("INSERT INTO feed_raw_cache VALUES ('u', ?)").run(`<content>${SENTINEL}</content>`);

    expect(
      everyStoredString().filter((v) => v.includes(SENTINEL)),
      "the runtime enumeration sees a table it was never told about",
    ).toHaveLength(1);

    const named = db
      .prepare(`SELECT COUNT(*) AS c FROM feed_items WHERE summary LIKE '%' || ? || '%'`)
      .get(SENTINEL) as { c: number };
    expect(named.c, "and a named-column assertion would have reported green").toBe(0);
  });

  /**
   * The digest exists so that "did this feed change" can be answered for the
   * two feeds that ignore conditional requests **without keeping the body they
   * came in**. If the body were kept for that bookkeeping it would sit in the
   * very table meant to police it.
   */
  it("keeps a digest of the response and not the response", () => {
    const raw = fixture("theatlantic-all.xml");
    recordPoll(db, {
      feedUrl: "https://www.theatlantic.com/feed/all/",
      profile: "theatlantic",
      status: 200,
      digest: bodyDigest(raw),
      itemCount: 25,
    });
    const row = db.prepare("SELECT * FROM feed_poll_state").get() as Record<string, unknown>;
    expect(String(row.body_sha256)).toHaveLength(64);
    for (const value of Object.values(row)) {
      if (typeof value === "string") expect(value.includes(SENTINEL)).toBe(false);
    }
  });
});

describe("a token that survives the next poll", () => {
  /**
   * **The failure this prevents does not look like a failure.** An upsert that
   * replaced the row would mint a new token every poll: every picture the
   * tablet had cached would miss and the front page would churn, which reads
   * as a slow front page rather than as a bug.
   */
  it("gives the same item the same token when the feed is polled again", () => {
    const feed = parseFeed(fixture("wired-rss.xml"));
    const url = "https://www.wired.com/feed/rss";
    upsertFeedItems(db, { profile: "wired", feedUrl: url, items: feed.items, at: "2026-09-16T10:00:00.000Z" });
    const first = forClient(db, { limit: 100 });

    upsertFeedItems(db, { profile: "wired", feedUrl: url, items: feed.items, at: "2026-09-16T12:00:00.000Z" });
    const second = forClient(db, { limit: 100 });

    expect(second).toHaveLength(first.length);
    const tokens = new Map(first.map((r) => [r.id, r.token]));
    for (const row of second) {
      expect(row.token, `token moved for ${row.id}`).toBe(tokens.get(row.id));
    }
  });

  it("does not move first_seen, and does move last_seen", () => {
    const feed = parseFeed(fixture("baltimorebanner-public.xml"));
    const url = "https://www.thebanner.com/arc/outboundfeeds/public-feed-rss/";
    upsertFeedItems(db, { profile: "baltimorebanner", feedUrl: url, items: feed.items, at: "2026-09-16T10:00:00.000Z" });
    upsertFeedItems(db, { profile: "baltimorebanner", feedUrl: url, items: feed.items, at: "2026-09-16T12:00:00.000Z" });
    for (const row of forClient(db)) {
      expect(row.firstSeen, "arrival is when it arrived").toBe("2026-09-16T10:00:00.000Z");
      expect(row.lastSeen, "presence is the latest poll that saw it").toBe("2026-09-16T12:00:00.000Z");
    }
  });

  it("reports a second poll as updates rather than as new items", () => {
    const feed = parseFeed(fixture("theverge-index.xml"));
    const url = "https://www.theverge.com/rss/index.xml";
    expect(upsertFeedItems(db, { profile: "theverge", feedUrl: url, items: feed.items }))
      .toEqual({ inserted: 10, updated: 0 });
    expect(upsertFeedItems(db, { profile: "theverge", feedUrl: url, items: feed.items }))
      .toEqual({ inserted: 0, updated: 10 });
    expect(forClient(db)).toHaveLength(10);
  });

  /**
   * The Verge's resize is applied when the picture is fetched, because the
   * approval came with a fallback chain — transformed, then the original, then
   * no image — and a row holding the transformed URL has nothing to fall back
   * to. `image_url` is the name that invites storing the one you mean to use.
   */
  it("stores the image URL the feed gave, untransformed", () => {
    const feed = parseFeed(fixture("theverge-index.xml"));
    upsertFeedItems(db, {
      profile: "theverge",
      feedUrl: "https://www.theverge.com/rss/index.xml",
      items: feed.items,
    });
    // Read from sqlite rather than through `forClient`, which cannot return an
    // address at all — see the next describe block.
    const stored = db.prepare("SELECT image_url FROM feed_items").all() as {
      image_url: string | null;
    }[];
    expect(stored).toHaveLength(10);
    for (const row of stored) {
      expect(row.image_url).not.toBeNull();
      expect(
        new URL(row.image_url!).searchParams.has("w"),
        "no transformation on the row",
      ).toBe(false);
    }
  });

  /**
   * **The token is not decorative.** A row handed to a client alongside the
   * address the token was invented to replace teaches the next reader that the
   * indirection is ceremony — and they would be right about the code in front
   * of them. So this is not "the route must drop `imageUrl`" but **"no
   * exported reader returns one"**: an instruction is read once by one session
   * on one afternoon, a shape is read by everyone who touches it.
   */
  it("cannot hand a publisher's address to a client at all", () => {
    const feed = parseFeed(fixture("theverge-index.xml"));
    upsertFeedItems(db, {
      profile: "theverge",
      feedUrl: "https://www.theverge.com/rss/index.xml",
      items: feed.items,
    });
    const rows = forClient(db);
    expect(rows).toHaveLength(10);

    const serialised = JSON.stringify(rows);
    expect(serialised.includes("platform.theverge.com"), "no publisher address anywhere").toBe(
      false,
    );
    for (const row of rows) {
      expect(Object.keys(row)).not.toContain("imageUrl");
      expect(row.hasImage, "only whether one can be asked for").toBe(true);
    }
  });

  it("says a picture is absent without saying what is absent", () => {
    const feed = parseFeed(fixture("washingtonpost-politics.xml"));
    upsertFeedItems(db, {
      profile: "washingtonpost",
      feedUrl: "https://feeds.washingtonpost.com/rss/politics",
      items: feed.items,
    });
    const rows = forClient(db, { limit: 50 });
    expect(rows).toHaveLength(42);
    expect(rows.every((r) => r.hasImage === false)).toBe(true);
  });
});

describe("two names on one feed", () => {
  const POLITICS = "https://feeds.washingtonpost.com/rss/politics";
  const LEGACY = "https://feeds.washingtonpost.com/rss/rss_election-2012";

  it("is visible from the digest when both were polled", () => {
    const raw = fixture("washingtonpost-politics.xml");
    const feed = parseFeed(raw);
    for (const url of [POLITICS, LEGACY]) {
      upsertFeedItems(db, { profile: "washingtonpost", feedUrl: url, items: feed.items });
      recordPoll(db, {
        feedUrl: url,
        profile: "washingtonpost",
        status: 200,
        digest: bodyDigest(raw),
        itemCount: feed.items.length,
      });
    }
    expect(aliasedFeeds(db, "washingtonpost")).toEqual([
      { digest: bodyDigest(raw), feeds: [POLITICS, LEGACY] },
    ]);
  });

  /**
   * **The guard, and the reason for it.** Two feeds that both returned an
   * error page share a digest, and two that both returned nothing share one
   * too. Without the guard the first outage would teach the daemon that two
   * unrelated feeds are the same thing — and it would go on believing it after
   * the outage ended.
   */
  it("is not inferred from two feeds that failed the same way", () => {
    const errorPage = "<html><body>Please enable JS and disable any ad blocker</body></html>";
    for (const url of [POLITICS, "https://feeds.washingtonpost.com/rss/world"]) {
      recordPoll(db, {
        feedUrl: url,
        profile: "washingtonpost",
        status: 503,
        digest: bodyDigest(errorPage),
        itemCount: 0,
      });
    }
    expect(aliasedFeeds(db, "washingtonpost"), "a shared failure is not a shared feed").toEqual([]);
  });

  /**
   * **Latent, asserted so that it is known rather than discovered.** The item
   * key is per feed, so the same 42 articles arriving under two feed URLs are
   * two rows and two tokens — 42 duplicate cards in a merged stream. Only
   * latent because the legacy Post section is not enabled. The digest catches
   * it at poll level; nothing deduplicates items, and this test says so.
   */
  it("produces duplicate rows today, which is why the digest check matters", () => {
    const feed = parseFeed(fixture("washingtonpost-politics.xml"));
    for (const url of [POLITICS, LEGACY]) {
      upsertFeedItems(db, { profile: "washingtonpost", feedUrl: url, items: feed.items });
    }
    const rows = forClient(db, { limit: 200 });
    expect(rows, "84 rows for 42 articles").toHaveLength(84);
    expect(new Set(rows.map((r) => r.token)).size, "all distinct tokens").toBe(84);
    expect(new Set(rows.map((r) => r.id)).size, "for 42 distinct articles").toBe(42);
  });
});

describe("the merged stream", () => {
  it("orders by publication and filters by profile", () => {
    for (const [file, profile, url] of [
      ["wired-rss.xml", "wired", "https://www.wired.com/feed/rss"],
      ["theverge-index.xml", "theverge", "https://www.theverge.com/rss/index.xml"],
    ] as const) {
      upsertFeedItems(db, { profile, feedUrl: url, items: parseFeed(fixture(file)).items });
    }
    const all = forClient(db, { limit: 200 });
    expect(all).toHaveLength(60);
    for (let i = 1; i < all.length; i++) {
      const previous = all[i - 1]!.published ?? all[i - 1]!.firstSeen;
      const current = all[i]!.published ?? all[i]!.firstSeen;
      expect(previous >= current, "newest first").toBe(true);
    }
    expect(forClient(db, { profiles: ["theverge"], limit: 200 })).toHaveLength(10);
  });
});
