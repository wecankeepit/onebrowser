import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import {
  configSchema,
  feedSchema,
  MIN_FEED_INTERVAL_MS,
} from "../src/config/schema.ts";
import { parseConfig } from "../src/config/load.ts";

/**
 * M23: the `feeds:` block, and the one number in it that nothing else guards.
 *
 * Every other bound on feed polling is measured, tested and asserted. `every`
 * is hand-written by the owner in a file nobody validates but this, and it
 * is one keystroke from sixty times the intended rate.
 */

function feed(over: Record<string, unknown> = {}) {
  return {
    url: "https://www.wired.com/feed/rss",
    source: "declared",
    every: "8h",
    backlog_window_hours: 34,
    ...over,
  };
}

describe("how often a feed may be polled", () => {
  /**
   * **`1m` would be guarded by nothing else in the system.** The per-host gap
   * is two seconds, which bounds a burst and not a rate — at one poll a minute
   * the gap is satisfied every time. The hourly ceiling counts across all
   * feeds, so sixty polls of one feed passes under it untouched. And a
   * publisher answering 200 for ever is not a failure, so the breaker never
   * fires. Nothing notices; the publisher just gets 60 MB a day.
   */
  it("refuses an interval no measured feed could justify", () => {
    for (const every of ["1m", "5m", "10m", "30s", "1s"]) {
      const result = feedSchema.safeParse(feed({ every }));
      expect(result.success, `${every} should be refused`).toBe(false);
      expect(result.error!.issues[0]!.message).toContain("15m");
    }
  });

  it("accepts the floor itself and everything above it", () => {
    for (const every of ["15m", "1h", "2h", "8h", "12h", "1d"]) {
      expect(feedSchema.safeParse(feed({ every })).success, every).toBe(true);
    }
  });

  /**
   * The floor is four times more generous than the tightest real case: The
   * Verge holds ten items across 6.8 hours, a quarter of which is 1.7 hours.
   * If this assertion ever fails, the comment beside the constant is wrong too.
   */
  it("sits well inside what the shortest measured backlog allows", () => {
    const shortestBacklogHours = 6.8;
    const safest = (shortestBacklogHours / 4) * 3_600_000;
    expect(MIN_FEED_INTERVAL_MS).toBeLessThan(safest);
    expect(MIN_FEED_INTERVAL_MS).toBe(15 * 60_000);
  });

  it("still refuses something that is not a duration at all", () => {
    expect(feedSchema.safeParse(feed({ every: "soon" })).success).toBe(false);
    expect(feedSchema.safeParse(feed({ every: "" })).success).toBe(false);
  });
});

describe("what a feed entry may say", () => {
  it("requires https, because the daemon fetches these itself", () => {
    expect(feedSchema.safeParse(feed({ url: "http://www.wired.com/feed/rss" })).success).toBe(
      false,
    );
    expect(feedSchema.safeParse(feed({ url: "not a url" })).success).toBe(false);
  });

  /** A guessed URL that works today is not a declared one, and must say which. */
  it("makes the provenance of the URL a required choice", () => {
    expect(feedSchema.safeParse(feed({ source: "guessed" })).success).toBe(true);
    const missing = feed();
    delete (missing as Record<string, unknown>).source;
    expect(feedSchema.safeParse(missing).success, "no default is honest here").toBe(false);
    expect(feedSchema.safeParse(feed({ source: "probably" })).success).toBe(false);
  });

  /**
   * Absent means nobody sampled this feed, which is a different fact from a
   * short window — three Washington Post sections are in exactly that state.
   */
  it("lets a feed carry no measured backlog rather than a borrowed one", () => {
    const unsampled = feed();
    delete (unsampled as Record<string, unknown>).backlog_window_hours;
    expect(feedSchema.safeParse(unsampled).success).toBe(true);
  });

  /**
   * **Deliberately absent: whether a feed answers 304.** Advertising no
   * validator and being unable to answer conditionally are indistinguishable
   * from the headers, so the daemon probes. A config line recording it would
   * go stale in the expensive direction the day a publisher changed CDN.
   */
  it("has nowhere to record what the daemon must probe for", () => {
    expect(feedSchema.safeParse(feed({ conditional: "etag" })).success).toBe(false);
    expect(feedSchema.safeParse(feed({ answers_304: true })).success).toBe(false);
  });

  it("refuses a typo rather than ignoring it", () => {
    expect(feedSchema.safeParse(feed({ evry: "8h" })).success).toBe(false);
    expect(feedSchema.safeParse(feed({ backlog: 34 })).success).toBe(false);
    expect(
      feedSchema.safeParse(feed({ backlog_window: "34h" })).success,
      "the old duration-shaped name is a typo now",
    ).toBe(false);
  });
});

describe("where feeds may be configured", () => {
  /**
   * Built from `config/profiles.example.yaml` rather than from a hand-written
   * literal. The example is load-bearing — the port guard already reads it —
   * and a fixture assembled by hand tests the shape its author imagined rather
   * than the shape the owner's file actually has.
   */
  const example = parse(
    readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"),
  ) as { profiles: Record<string, unknown>[] };

  function withFeedsOn(id: string, feeds: unknown[]) {
    const profiles = example.profiles.map((p) => (p.id === id ? { ...p, feeds } : p));
    return configSchema.safeParse({ ...example, profiles });
  }

  it("parses the example config as it ships", () => {
    const result = configSchema.safeParse(example);
    expect(result.success, JSON.stringify(result.error?.issues?.[0])).toBe(true);
  });

  it("accepts them on a subscription profile", () => {
    const result = withFeedsOn("wired", [feed()]);
    expect(result.success, JSON.stringify(result.error?.issues?.[0])).toBe(true);
  });

  /**
   * A feed belongs to a publisher the owner subscribes to, and `anon` has no
   * publisher. If that is ever wrong it should be a decision somebody makes
   * rather than a field that was already there.
   */
  it("refuses them on the anonymous profile", () => {
    expect(withFeedsOn("anon", [feed()]).success).toBe(false);
  });

  it("carries the floor through to a whole config", () => {
    const result = withFeedsOn("wired", [feed({ every: "1m" })]);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error!.issues)).toContain("15m");
  });
});

describe("what reaches runtime", () => {
  /**
   * The zod schema is only half of the config path: `load.ts` builds the shape
   * runtime code actually reads, and a field it does not carry is a field that
   * validates and then vanishes. That is how this was found — `main.ts` could
   * not see `feeds` on a profile the schema had just accepted.
   */
  it("carries feeds through to the resolved profile, with the interval parsed", () => {
    const config = parseConfig(
      readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"),
    );
    const wired = config.profiles.find((p) => p.id === "wired")!;
    expect(wired.class).toBe("subs");
    const feeds = (wired as { feeds: readonly { url: string; every_ms: number }[] }).feeds;
    expect(feeds).toHaveLength(1);
    expect(feeds[0]!.url).toBe("https://www.wired.com/feed/rss");
    expect(feeds[0]!.every_ms, "parsed once, here, as keepalive.every is").toBe(8 * 3_600_000);
  });

  /** A guessed URL that works today is not a declared one, at runtime too. */
  it("keeps the provenance where an operator could be told it", () => {
    const config = parseConfig(
      readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"),
    );
    const post = config.profiles.find((p) => p.id === "washingtonpost")!;
    const feeds = (post as { feeds: readonly { source: string }[] }).feeds;
    expect(feeds).toHaveLength(4);
    expect(feeds.every((f) => f.source === "guessed")).toBe(true);
  });

  it("gives a subs profile with no feeds an empty list rather than undefined", () => {
    const config = parseConfig(
      readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"),
    );
    const ft = config.profiles.find((p) => p.id === "ft")!;
    expect((ft as { feeds: readonly unknown[] }).feeds).toEqual([]);
  });
});
