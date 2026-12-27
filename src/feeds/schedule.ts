/**
 * M23: when the daemon polls, and the stagger that stops it ever bursting.
 *
 * The poller knows how to fetch one feed politely. This decides which are due
 * and how the first ones are spaced, and it is deliberately the only thing
 * here that owns a timer.
 *
 * **Not deferred by quiet mode**, and the reason is what quiet mode is for: it
 * holds back scheduled refresh and keep-alive runs because those wake
 * profiles, take windows and land keystrokes on the owner's desk. A feed
 * poll is an HTTP request with no browser, no profile and no window — it
 * disturbs nothing a quiet hour is meant to protect, and holding it back would
 * only make the front page stale for the hour the owner asked for calm.
 */

import type { DatabaseSync } from "node:sqlite";
import type { ResolvedConfig } from "../config/load.ts";
import { FeedPoller, type FeedToPoll, type PollResult } from "./poll.ts";
import { feedHostStore } from "./store.ts";

/**
 * How far apart the first poll of each feed is placed.
 *
 * **The burst is not the reason, and the reason outlives the first tick.** Seven
 * feeds fetched in one second is, from each publisher's side, a single request
 * for a feed — which is exactly what any reader does. What actually matters is
 * that feeds starting together **stay together for ever**: every feed sharing
 * an interval would fire in the same second on every cycle, which is a load
 * spike we inflict on ourselves and a perfectly periodic signature that no
 * human reader has.
 *
 * Spacing the first poll fixes that permanently and fixes the burst as a side
 * effect. Thirty seconds is long enough to separate them and short enough that
 * the whole front page fills within a few minutes of a restart — which is the
 * other constraint, since an owner who restarts and sees nothing has no way
 * to tell "working" from "broken".
 */
export const FIRST_POLL_SPACING_MS = 30_000;

/** How often the scheduler looks for work. Not how often a feed is polled. */
export const TICK_MS = 30_000;

export interface FeedSchedulerOptions {
  readonly db: DatabaseSync;
  readonly config: () => ResolvedConfig;
  readonly poller?: FeedPoller;
  readonly clock?: { now(): number };
  readonly onResults?: (results: readonly PollResult[]) => void;
  /** Card J1a: why this node does not poll now (another node holds `job-feeds`), or null; read at each tick. Absent, always polls. */
  readonly blocked?: () => string | null;
}

/** Every feed of every enabled subs profile, as the poller wants them. */
export function feedsFrom(config: ResolvedConfig): FeedToPoll[] {
  const out: FeedToPoll[] = [];
  for (const profile of config.profiles) {
    if (profile.class !== "subs") continue;
    // A disabled profile has no session to open articles with, so a row of its
    // headlines would be a row nothing can be read from.
    if (!profile.enabled) continue;
    for (const feed of profile.feeds) {
      out.push({ profile: profile.id, url: feed.url, everyMs: feed.every_ms });
    }
  }
  return out;
}

export class FeedScheduler {
  readonly #db: DatabaseSync;
  readonly #config: () => ResolvedConfig;
  readonly #poller: FeedPoller;
  readonly #clock: { now(): number };
  readonly #onResults: ((results: readonly PollResult[]) => void) | undefined;
  readonly #blocked: (() => string | null) | undefined;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #lastResults: PollResult[] = [];
  #lastTickAt: number | null = null;

  constructor(options: FeedSchedulerOptions) {
    this.#db = options.db;
    this.#config = options.config;
    this.#clock = options.clock ?? { now: () => Date.now() };
    this.#poller =
      options.poller ??
      new FeedPoller({ db: options.db, clock: this.#clock, hosts: feedHostStore(options.db) });
    this.#onResults = options.onResults;
    this.#blocked = options.blocked;
  }

  /**
   * Give every feed the daemon has never polled a first time, spaced apart.
   *
   * Written to `feed_poll_state` so it survives a restart: a feed that was
   * placed at +90 s and then restarted at +30 s should keep its slot rather
   * than be placed again, or a restart loop would poll everything every time.
   */
  placeFirstPolls(): void {
    const known = new Set(
      (
        this.#db.prepare("SELECT feed_url FROM feed_poll_state").all() as {
          feed_url: string;
        }[]
      ).map((row) => row.feed_url),
    );
    const now = this.#clock.now();
    let slot = 0;
    const place = this.#db.prepare(
      "INSERT INTO feed_poll_state (feed_url, profile, next_at) VALUES (?, ?, ?)",
    );
    for (const feed of feedsFrom(this.#config())) {
      if (known.has(feed.url)) continue;
      place.run(feed.url, feed.profile, new Date(now + slot * FIRST_POLL_SPACING_MS).toISOString());
      slot++;
    }
  }

  /**
   * One pass: poll whatever is due.
   *
   * **Re-entrant by refusal rather than by queueing.** A tick that arrives
   * while the last one is still fetching does nothing — the feeds it would
   * have polled are still due on the next tick, and overlapping passes would
   * defeat the per-host gap by running two of them.
   */
  async tick(): Promise<readonly PollResult[]> {
    if (this.#running) return [];
    // Card J1a: a standby polls nothing (its `next_at` rows wait), and says nothing about it.
    if (this.#blocked?.()) return [];
    this.#running = true;
    try {
      this.#lastTickAt = this.#clock.now();
      const results = await this.#poller.pollDue(feedsFrom(this.#config()), () => this.#blocked?.() != null);
      if (results.length > 0) {
        this.#lastResults = results;
        this.#onResults?.(results);
      }
      return results;
    } finally {
      this.#running = false;
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.placeFirstPolls();
    this.#timer = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    // A timer that keeps the process alive is a daemon that cannot be stopped
    // by closing everything else; every other timer here is unref'd too.
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /**
   * What the dashboard shows: one line per feed, and what it last did.
   *
   * Read from the store rather than from memory, so a restart shows the same
   * thing the last run left behind rather than an empty row that reads as "no
   * feeds" when it means "not polled yet in this process".
   */
  status(): {
    lastTickAt: string | null;
    feeds: {
      url: string;
      profile: string;
      lastAt: string | null;
      lastStatus: number | null;
      nextAt: string | null;
      failures: number;
      items: number;
    }[];
  } {
    const rows = this.#db
      .prepare(
        `SELECT p.feed_url, p.profile, p.last_at, p.last_status, p.next_at,
                p.consecutive_failures,
                (SELECT COUNT(*) FROM feed_items i WHERE i.feed_url = p.feed_url) AS items
         FROM feed_poll_state p
         ORDER BY p.profile, p.feed_url`,
      )
      .all() as Record<string, string | number | null>[];
    return {
      lastTickAt: this.#lastTickAt === null ? null : new Date(this.#lastTickAt).toISOString(),
      feeds: rows.map((r) => ({
        url: String(r.feed_url),
        profile: String(r.profile),
        lastAt: (r.last_at as string | null) ?? null,
        lastStatus: (r.last_status as number | null) ?? null,
        nextAt: (r.next_at as string | null) ?? null,
        failures: Number(r.consecutive_failures ?? 0),
        items: Number(r.items ?? 0),
      })),
    };
  }

  /** The last pass's results, for a caller that wants to log them. */
  get lastResults(): readonly PollResult[] {
    return this.#lastResults;
  }
}
