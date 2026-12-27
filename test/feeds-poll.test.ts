import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FeedPoller, MAX_BODY_BYTES, USER_AGENT, type FeedToPoll } from "../src/feeds/poll.ts";
import { feedHostStore, loadHostState, forClient } from "../src/feeds/store.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

/**
 * M23: the daemon's first outbound request with no browser behind it.
 *
 * Every response here is served from the seven captures in
 * `test/fixtures/feeds/`, so what is asserted is behaviour against the feeds
 * the owner actually reads rather than against a sketch of one.
 */

let db: DatabaseSync;
let now = Date.parse("2026-09-16T12:00:00.000Z");
const clock = { now: () => now };

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration.sql);
  now = Date.parse("2026-09-16T12:00:00.000Z");
});

afterEach(() => db.close());

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

interface Served {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

/** A publisher that answers however the test says, and records what it was asked. */
function serving(...answers: Served[]) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  let at = 0;
  const fetch = async (url: string, init: { headers: Record<string, string> }) => {
    asked.push({ url, headers: init.headers });
    const answer = answers[Math.min(at++, answers.length - 1)] ?? {};
    return new Response(answer.status === 304 ? null : (answer.body ?? ""), {
      status: answer.status ?? 200,
      headers: answer.headers ?? {},
    });
  };
  return { fetch, asked };
}

const WIRED: FeedToPoll = {
  profile: "wired",
  url: "https://www.wired.com/feed/rss",
  everyMs: 8 * 3_600_000,
};

describe("asking conditionally, always", () => {
  /**
   * **The implementation that would be wrong** sends a conditional header only
   * where a validator was offered. The NYT and the Post advertise none and
   * answer 304; Condé advertises none and means it; the two are identical in
   * the headers and separable only by asking.
   */
  it("sends If-Modified-Since on the second poll of a feed that advertises nothing", async () => {
    const wired = fixture("wired-rss.xml");
    const publisher = serving({ body: wired }, { body: wired });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });

    await poller.pollOne(WIRED);
    now += 8 * 3_600_000;
    await poller.pollOne(WIRED);

    expect(publisher.asked[0]!.headers["if-modified-since"], "nothing to send yet").toBeUndefined();
    expect(
      publisher.asked[1]!.headers["if-modified-since"],
      "the feed's own lastBuildDate, since the server offered no validator",
    ).toBe("Wed, 16 Sep 2026 19:31:18 GMT");
    expect(publisher.asked[0]!.headers["user-agent"]).toBe(USER_AGENT);
  });

  /** The Banner answers 200 to If-None-Match on its weak ETag and 304 to the date. */
  it("prefers the date over a weak ETag", async () => {
    const banner = fixture("baltimorebanner-public.xml");
    const publisher = serving(
      { body: banner, headers: { etag: 'W/"4c21-2NIbhm01"', "last-modified": "Wed, 16 Sep 2026 19:33:03 GMT" } },
      { body: banner },
    );
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    const feed: FeedToPoll = {
      profile: "baltimorebanner",
      url: "https://www.thebanner.com/arc/outboundfeeds/public-feed-rss/",
      everyMs: 2 * 3_600_000,
    };
    await poller.pollOne(feed);
    now += 2 * 3_600_000;
    await poller.pollOne(feed);

    expect(publisher.asked[1]!.headers["if-modified-since"]).toBe("Wed, 16 Sep 2026 19:33:03 GMT");
    expect(publisher.asked[1]!.headers["if-none-match"], "a weak tag is not an If-None-Match token").toBeUndefined();
  });

  /** The Verge's is strong and it answers 304 to it. */
  it("does send a strong ETag, alongside the date", async () => {
    const verge = fixture("theverge-index.xml");
    const publisher = serving(
      { body: verge, headers: { etag: '"7df1a8f18ee40501d73090bb4f98f8c1"' } },
      { status: 304 },
    );
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    const feed: FeedToPoll = { profile: "theverge", url: "https://www.theverge.com/rss/index.xml", everyMs: 3_600_000 };
    await poller.pollOne(feed);
    now += 3_600_000;
    expect((await poller.pollOne(feed)).verdict).toBe("unchanged");
    expect(publisher.asked[1]!.headers["if-none-match"]).toBe('"7df1a8f18ee40501d73090bb4f98f8c1"');
  });

  it("writes nothing on a 304 and keeps what it knew", async () => {
    const publisher = serving({ body: fixture("wired-rss.xml") }, { status: 304 });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    await poller.pollOne(WIRED);
    now += 8 * 3_600_000;
    const second = await poller.pollOne(WIRED);

    expect(second.verdict).toBe("unchanged");
    expect(forClient(db, { limit: 100 })).toHaveLength(50);
    const row = db.prepare("SELECT * FROM feed_poll_state").get() as Record<string, unknown>;
    expect(row.last_built, "a 304 must not forget how to ask next time").not.toBeNull();
    expect(row.body_sha256).not.toBeNull();
  });
});

describe("a 200 is not a change", () => {
  /**
   * Wired and The New Yorker ignore conditional requests, so for those the
   * only thing that can say whether anything moved is the content. The digest
   * answers it without keeping the body it came in.
   */
  it("calls an identical body unchanged, though the server answered 200", async () => {
    const wired = fixture("wired-rss.xml");
    const publisher = serving({ body: wired }, { body: wired });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });

    const first = await poller.pollOne(WIRED);
    const before = forClient(db, { limit: 100 }).map((r) => r.token);
    now += 8 * 3_600_000;
    const second = await poller.pollOne(WIRED);

    expect(first.verdict).toBe("fetched");
    expect(first.items).toBe(50);
    expect(second.verdict, "same bytes, so nothing moved").toBe("unchanged");
    expect(second.items).toBe(0);
    expect(forClient(db, { limit: 100 }).map((r) => r.token), "and no token churned").toEqual(before);
  });
});

describe("a body we will not read", () => {
  /**
   * **Refused, never truncated.** A prefix of a feed parses to a plausible,
   * shorter feed: items would vanish from the front page and nothing would say
   * why. The refusal is the thing the owner can see.
   */
  it("refuses a body over the cap and stores no items from it", async () => {
    const huge = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>` +
      `<item><title>One</title><link>https://p.invalid/a</link></item>` +
      `<!-- ${"x".repeat(MAX_BODY_BYTES)} -->` +
      `</channel></rss>`;
    const publisher = serving({ body: huge });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });

    const result = await poller.pollOne(WIRED);
    expect(result.verdict).toBe("too-large");
    expect(result.note, "and it says so").toContain("refused");
    expect(forClient(db), "a truncation would have written the first item").toEqual([]);
  });

  it("records the refusal rather than silently skipping it", async () => {
    const publisher = serving({ body: "y".repeat(MAX_BODY_BYTES + 1) });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    await poller.pollOne(WIRED);
    const row = db.prepare("SELECT * FROM feed_poll_state").get() as Record<string, unknown>;
    expect(row.last_status).toBe(200);
    expect(row.body_sha256, "nothing was digested, because nothing was read").toBeNull();
  });
});

describe("where a redirect may go", () => {
  it("will not follow a feed off https", async () => {
    const publisher = serving({ status: 301, headers: { location: "http://www.wired.com/feed/rss" } });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    const result = await poller.pollOne(WIRED);
    expect(result.verdict).toBe("failed");
    expect(result.note).toContain("http:");
    expect(publisher.asked, "and does not make the second request").toHaveLength(1);
  });

  it("follows two and refuses a third", async () => {
    const hop = { status: 302, headers: { location: "https://www.wired.com/again" } };
    const publisher = serving(hop, hop, hop, hop);
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });
    const result = await poller.pollOne(WIRED);
    expect(result.verdict).toBe("failed");
    expect(result.note).toBe("too many redirects");
  });
});

describe("holding back", () => {
  /**
   * Per host and not per feed: four Washington Post section feeds share one
   * server, and retrying each of them through an outage is four times the
   * impoliteness for the same information.
   */
  it("leaves a host alone after repeated failures, across all its feeds", async () => {
    const publisher = serving({ status: 503 });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 3 });
    const sections: FeedToPoll[] = ["politics", "gagikabu", "world", "local"].map((s) => ({
      profile: "washingtonpost",
      url: `https://feeds.washingtonpost.com/rss/${s}`,
      everyMs: 2 * 3_600_000,
    }));

    const verdicts: string[] = [];
    for (const section of sections) verdicts.push((await poller.pollOne(section)).verdict);

    expect(verdicts).toEqual(["failed", "failed", "failed", "refused"]);
    expect(publisher.asked, "the fourth feed never left the machine").toHaveLength(3);
    expect(poller.due(sections), "and none of them is due while the host is in cooldown").toEqual([]);
  });

  /**
   * **The lesson the daemon already learned, in `policy/breaker.ts`:** "a
   * restart used to drop an open breaker silently, and the likeliest moment
   * for a restart is just after a site has said we look like a robot." The
   * same sentence holds here — the likeliest moment for a restart is just
   * after something went wrong, which is exactly when a host is in cooldown.
   */
  it("still holds the host back after the daemon restarts", async () => {
    const publisher = serving({ status: 503 });
    const first = new FeedPoller({
      db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 3,
      hosts: feedHostStore(db),
    });
    const feed: FeedToPoll = {
      profile: "washingtonpost",
      url: "https://feeds.washingtonpost.com/rss/politics",
      everyMs: 7_200_000,
    };
    for (let i = 0; i < 3; i++) await first.pollOne(feed);
    expect((await first.pollOne(feed)).verdict).toBe("refused");

    // The daemon restarts: a new poller, the same database.
    const afterRestart = new FeedPoller({
      db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 3,
      hosts: feedHostStore(db),
    });
    const asked = publisher.asked.length;
    const result = await afterRestart.pollOne(feed);

    expect(result.verdict, "a restart must not hand the server a fresh retry").toBe("refused");
    expect(result.note).toContain("cooldown");
    expect(publisher.asked.length, "and no request left the machine").toBe(asked);
    expect(afterRestart.due([feed])).toEqual([]);
  });

  /**
   * **An expiry, not a remaining duration.** A cooldown does not pause because
   * the process did. Storing what was left would restart the clock on every
   * bounce, and a daemon that restarted often would never finish one.
   */
  it("lets a cooldown that elapsed while the daemon was down be over", async () => {
    const publisher = serving({ status: 503 }, { status: 503 }, { status: 503 }, { body: fixture("washingtonpost-politics.xml") });
    const before = new FeedPoller({
      db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 3, breakerCooldownMs: 30 * 60_000,
      hosts: feedHostStore(db),
    });
    const feed: FeedToPoll = {
      profile: "washingtonpost",
      url: "https://feeds.washingtonpost.com/rss/politics",
      everyMs: 7_200_000,
    };
    for (let i = 0; i < 3; i++) await before.pollOne(feed);

    now += 31 * 60_000; // the daemon was down for this
    const after = new FeedPoller({
      db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 3,
      hosts: feedHostStore(db),
    });
    expect((await after.pollOne(feed)).verdict, "the clock ran while we were not").toBe("fetched");
  });

  it("writes the cooldown down as an expiry rather than a duration", async () => {
    const publisher = serving({ status: 503 });
    const poller = new FeedPoller({
      db, fetch: publisher.fetch, clock, hostGapMs: 0, breakerAfter: 2, breakerCooldownMs: 30 * 60_000,
      hosts: feedHostStore(db),
    });
    const feed: FeedToPoll = { profile: "washingtonpost", url: "https://feeds.washingtonpost.com/rss/politics", everyMs: 7_200_000 };
    await poller.pollOne(feed);
    await poller.pollOne(feed);

    const [host] = loadHostState(db);
    expect(host!.host).toBe("feeds.washingtonpost.com");
    expect(host!.failures).toBe(2);
    expect(host!.openUntil, "an instant, readable by anyone").toBe(
      new Date(now + 30 * 60_000).toISOString(),
    );
  });

  it("keeps a gap between two requests to one host", async () => {
    const publisher = serving({ body: fixture("washingtonpost-politics.xml") });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock, hostGapMs: 2_000 });
    const a: FeedToPoll = { profile: "washingtonpost", url: "https://feeds.washingtonpost.com/rss/politics", everyMs: 7_200_000 };
    const b: FeedToPoll = { ...a, url: "https://feeds.washingtonpost.com/rss/world" };

    expect((await poller.pollOne(a)).verdict).toBe("fetched");
    expect((await poller.pollOne(b)).verdict, "too soon").toBe("refused");
    now += 2_000;
    expect((await poller.pollOne(b)).verdict).toBe("fetched");
  });

  it("stops at an hourly ceiling across every feed", async () => {
    const publisher = serving({ body: fixture("theverge-index.xml") });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock, hostGapMs: 0, hourlyCeiling: 2 });
    const feed: FeedToPoll = { profile: "theverge", url: "https://www.theverge.com/rss/index.xml", everyMs: 3_600_000 };
    expect((await poller.pollOne(feed)).verdict).toBe("fetched");
    expect((await poller.pollOne(feed)).verdict).toBe("unchanged");
    const third = await poller.pollOne(feed);
    expect(third.verdict).toBe("refused");
    expect(third.note).toContain("ceiling");
  });
});

describe("when a feed is next due", () => {
  it("is not due again until its own interval has passed", async () => {
    const publisher = serving({ body: fixture("wired-rss.xml") });
    const poller = new FeedPoller({ db, fetch: publisher.fetch, clock });

    expect(poller.due([WIRED]), "never polled, so due now").toEqual([WIRED]);
    await poller.pollOne(WIRED);
    expect(poller.due([WIRED])).toEqual([]);
    now += 8 * 3_600_000;
    expect(poller.due([WIRED])).toEqual([WIRED]);
  });

  it("polls the whole due set and writes each feed's items under its profile", async () => {
    const bodies: Record<string, string> = {
      "https://www.wired.com/feed/rss": fixture("wired-rss.xml"),
      "https://www.theverge.com/rss/index.xml": fixture("theverge-index.xml"),
    };
    const fetchFixture = async (url: string) => new Response(bodies[url] ?? "", { status: 200 });
    const poller = new FeedPoller({ db, fetch: fetchFixture, clock, hostGapMs: 0 });

    const results = await poller.pollDue([
      WIRED,
      { profile: "theverge", url: "https://www.theverge.com/rss/index.xml", everyMs: 3_600_000 },
    ]);
    expect(results.map((r) => r.items)).toEqual([50, 10]);
    expect(forClient(db, { profiles: ["theverge"], limit: 100 })).toHaveLength(10);
    expect(forClient(db, { profiles: ["wired"], limit: 100 })).toHaveLength(50);
  });
});

/** A publisher that cuts the connection, or a body slower than the reader's limit: the read fails after the answer began. The poll is on a timer. */
describe("a feed whose body stops partway", () => {
  const broken = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new TypeError("terminated"));
        },
      }),
      { status: 200 },
    );

  it("is that feed's failure and no one else's: it is recorded, and the next feed is still polled", async () => {
    const fine = serving({ body: fixture("wired-rss.xml") });
    const fetch = async (url: string, init: { headers: Record<string, string> }) => (url.includes("broken") ? broken() : fine.fetch(url, init));
    const poller = new FeedPoller({ db, fetch, clock });
    const feeds: FeedToPoll[] = [
      { profile: "a", url: "https://broken.example/feed", everyMs: 3_600_000 },
      { profile: "b", url: "https://fine.example/feed", everyMs: 3_600_000 },
    ];
    const results = await poller.pollDue(feeds);
    expect(results.map((r) => r.verdict)).toEqual(["failed", "fetched"]);
    expect(results[0]!.note).toContain("terminated");
  });
});
