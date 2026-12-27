import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { FeedPoller } from "../src/feeds/poll.ts";
import {
  FeedScheduler,
  FIRST_POLL_SPACING_MS,
  feedsFrom,
} from "../src/feeds/schedule.ts";
import { feedHostStore, forClient } from "../src/feeds/store.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

/**
 * M23: which feeds are due, and the spacing that stops them ever bursting.
 */

let db: DatabaseSync;
let now = Date.parse("2026-09-16T20:00:00.000Z");
const clock = { now: () => now };

function exampleConfig(): ResolvedConfig {
  return parseConfig(
    readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"),
  );
}

/** Every example profile carrying feeds ships disabled; enable them to schedule. */
function allEnabled(): ResolvedConfig {
  const config = exampleConfig();
  return {
    ...config,
    profiles: config.profiles.map((p) => ({ ...p, enabled: true })),
  } as ResolvedConfig;
}

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/feeds/${name}`, import.meta.url), "utf8");
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration.sql);
  now = Date.parse("2026-09-16T20:00:00.000Z");
});

afterEach(() => db.close());

describe("which feeds the daemon would poll", () => {
  it("takes every feed of every enabled subscription profile", () => {
    const feeds = feedsFrom(allEnabled());
    expect(feeds).toHaveLength(10);
    expect(new Set(feeds.map((f) => f.profile))).toEqual(
      new Set([
        "pgcmls",
        "theverge",
        "theatlantic",
        "washingtonpost",
        "baltimorebanner",
        "wired",
        "newyorker",
      ]),
    );
    expect(feeds.filter((f) => f.profile === "washingtonpost")).toHaveLength(4);
  });

  it("reads each feed's own interval rather than one number", () => {
    const byProfile = new Map(feedsFrom(allEnabled()).map((f) => [f.profile, f.everyMs]));
    expect(byProfile.get("theverge"), "shortest backlog, shortest interval").toBe(3_600_000);
    expect(byProfile.get("wired")).toBe(8 * 3_600_000);
    expect(byProfile.get("newyorker")).toBe(12 * 3_600_000);
  });

  /**
   * A disabled profile has no session to open an article with, so a row of its
   * headlines is a row nothing can be read from — and polling for it spends a
   * publisher's bandwidth on something the owner cannot use.
   *
   * The example ships every subscription disabled (card OS1), so nothing is
   * scheduled from it as it stands; switching `pgcmls` on schedules its one.
   */
  it("skips a profile the owner has switched off", () => {
    expect(feedsFrom(exampleConfig())).toHaveLength(0);
    const config = exampleConfig();
    config.profiles.find((p) => p.id === "pgcmls")!.enabled = true;
    const scheduled = feedsFrom(config);
    expect(scheduled.map((f) => f.profile)).toEqual(["pgcmls"]);
    expect(scheduled.some((f) => f.profile === "washingtonpost")).toBe(false);
  });
});

describe("the first poll after a restart", () => {
  function scheduler(): FeedScheduler {
    return new FeedScheduler({ db, config: allEnabled, clock });
  }

  /**
   * **The burst is not the reason and the reason outlives the first tick.**
   * Seven feeds in one second is, from each publisher's side, one request for a
   * feed — what any reader does. What matters is that feeds starting together
   * stay together: every feed sharing an interval would fire in the same second
   * on every cycle, for ever, which is a self-inflicted load spike and a
   * perfectly periodic signature no human reader has.
   */
  it("places each feed's first poll apart from the others", () => {
    scheduler().placeFirstPolls();
    const placed = (
      db.prepare("SELECT feed_url, next_at FROM feed_poll_state ORDER BY next_at").all() as {
        feed_url: string;
        next_at: string;
      }[]
    ).map((r) => Date.parse(r.next_at));

    expect(placed).toHaveLength(10);
    for (let i = 1; i < placed.length; i++) {
      expect(placed[i]! - placed[i - 1]!).toBe(FIRST_POLL_SPACING_MS);
    }
    expect(placed[0]!, "and the first is due immediately").toBe(now);
  });

  /** The whole front page fills within minutes, not within an interval. */
  it("has them all polled inside five minutes", () => {
    scheduler().placeFirstPolls();
    const last = db
      .prepare("SELECT MAX(next_at) AS at FROM feed_poll_state")
      .get() as { at: string };
    expect(Date.parse(last.at) - now).toBeLessThanOrEqual(5 * 60_000);
  });

  /**
   * Placed once and persisted, so a restart keeps a feed's slot. Placing again
   * on every start would make a restart loop poll every publisher every time.
   */
  it("does not place a feed that already has a slot", () => {
    const first = scheduler();
    first.placeFirstPolls();
    const before = db.prepare("SELECT feed_url, next_at FROM feed_poll_state").all();

    now += 15_000;
    scheduler().placeFirstPolls();
    const after = db.prepare("SELECT feed_url, next_at FROM feed_poll_state").all();

    expect(after).toEqual(before);
  });
});

describe("a tick", () => {
  function pollerServing(body: string) {
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      return new Response(body, { status: 200 });
    };
    const poller = new FeedPoller({
      db,
      clock,
      fetch,
      hostGapMs: 0,
      hosts: feedHostStore(db),
    });
    return { poller, asked };
  }

  it("polls only what is due, and writes what it parsed", async () => {
    const { poller, asked } = pollerServing(fixture("wired-rss.xml"));
    const scheduler = new FeedScheduler({ db, config: allEnabled, clock, poller });
    scheduler.placeFirstPolls();

    const first = await scheduler.tick();
    expect(first, "one slot is due at t=0").toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(forClient(db, { limit: 300 })).toHaveLength(50);

    now += FIRST_POLL_SPACING_MS;
    const second = await scheduler.tick();
    expect(second).toHaveLength(1);
    expect(asked).toHaveLength(2);
  });

  /**
   * **Re-entrant by refusal rather than by queueing.** Two passes at once would
   * defeat the per-host gap by running two of it, and the feeds a skipped tick
   * would have polled are still due on the next one.
   */
  it("does nothing when the previous tick is still running", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const poller = new FeedPoller({
      db,
      clock,
      hostGapMs: 0,
      hosts: feedHostStore(db),
      fetch: async () => {
        await held;
        return new Response(fixture("wired-rss.xml"), { status: 200 });
      },
    });
    const scheduler = new FeedScheduler({ db, config: allEnabled, clock, poller });
    scheduler.placeFirstPolls();

    const running = scheduler.tick();
    expect(await scheduler.tick(), "the second pass declines").toEqual([]);
    release!();
    expect(await running).toHaveLength(1);
  });

  it("reports nothing to poll as nothing rather than as a failure", async () => {
    const { poller, asked } = pollerServing(fixture("wired-rss.xml"));
    const allOff = () => {
      const config = exampleConfig();
      return {
        ...config,
        profiles: config.profiles.map((p) => ({ ...p, enabled: false })),
      } as ResolvedConfig;
    };
    const scheduler = new FeedScheduler({ db, config: allOff, clock, poller });
    expect(await scheduler.tick(), "nothing enabled is not a failure").toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("what the dashboard is told", () => {
  it("is read from the store, so a restart shows the last run's work", async () => {
    const asked: string[] = [];
    const poller = new FeedPoller({
      db,
      clock,
      hostGapMs: 0,
      hosts: feedHostStore(db),
      fetch: async (url) => {
        asked.push(url);
        return new Response(fixture("theverge-index.xml"), { status: 200 });
      },
    });
    const scheduler = new FeedScheduler({ db, config: allEnabled, clock, poller });
    scheduler.placeFirstPolls();
    await scheduler.tick();

    // A different scheduler, as a restart would build.
    const afterRestart = new FeedScheduler({ db, config: allEnabled, clock });
    const status = afterRestart.status();

    expect(status.feeds).toHaveLength(10);
    const polled = status.feeds.find((f) => f.lastStatus !== null)!;
    expect(polled.items, "and how many cards it is holding").toBe(10);
    expect(polled.nextAt).not.toBeNull();
    expect(polled.failures).toBe(0);
    expect(
      status.lastTickAt,
      "this process has not ticked, and says so rather than borrowing",
    ).toBeNull();
  });

  it("shows a feed that has never been polled as a row rather than as absent", () => {
    const scheduler = new FeedScheduler({ db, config: allEnabled, clock });
    scheduler.placeFirstPolls();
    const status = scheduler.status();
    expect(status.feeds).toHaveLength(10);
    expect(status.feeds.every((f) => f.lastAt === null && f.items === 0)).toBe(true);
    expect(status.feeds.every((f) => f.nextAt !== null), "but due at a known time").toBe(true);
  });
});
