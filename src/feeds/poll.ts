/**
 * M23: fetching a feed, which is the daemon's first outbound request with no
 * browser and no profile behind it.
 *
 * A third kind of egress beside `anon` and `subs`: the daemon itself, no
 * cookies, a User-Agent naming onebrowser. It touches only hosts named in a
 * profile's feed list, and **it takes that list from its caller rather than
 * reading config.** That keeps it exercisable against the seven captured
 * fixtures without a config file, which is what makes the tests below mean
 * anything.
 *
 * What it will not do: follow a redirect off https, follow more than two,
 * read an unbounded body, or treat a 200 as evidence that anything changed.
 *
 * **Its host cooldown is not `policy/breaker.ts` and must not be merged with
 * it.** That breaker is per *profile* and counts interstitials: a site saying
 * the owner's home address looks like a robot, measured in hours, with the
 * owner's standing at stake. This is per *host* and counts fetch failures:
 * ordinary politeness toward a server having a bad day, measured in minutes,
 * with nothing of the owner's standing involved. They share the word
 * "breaker" and nothing else.
 */

import type { DatabaseSync } from "node:sqlite";
import { parseFeed } from "./parse.ts";
import { bodyDigest, recordPoll, upsertFeedItems, type HostState } from "./store.ts";

/** Named in every request. There is no reason for this to be a browser. */
export const USER_AGENT = "onebrowser/0.1 (+feed poller; personal use)";

/**
 * The most body we will read from a publisher, M23.
 *
 * The largest of the seven measured 406 KB — the Atlantic, which ships full
 * article text — so 4 MB is an order of magnitude of headroom and still finite.
 * **A feed over the cap is refused, not truncated.** Truncation would hand the
 * parser a prefix that parses to a plausible, shorter feed: items would
 * silently vanish from the front page and nothing would say why. A refusal is
 * a row on the dashboard.
 */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Redirects are followed twice, and only ever to https. */
export const MAX_REDIRECTS = 2;

export interface FeedToPoll {
  readonly profile: string;
  readonly url: string;
  /** Milliseconds between polls, the `every` of the config fragment. */
  readonly everyMs: number;
}

export type PollVerdict =
  | "fetched" // 200, parsed, items written
  | "unchanged" // 304, or a 200 whose bytes were identical to last time
  | "too-large" // refused at the cap
  | "refused" // a redirect we would not follow, or a body we would not read
  | "failed"; // transport error, 4xx, 5xx

export interface PollResult {
  readonly url: string;
  readonly verdict: PollVerdict;
  readonly status: number;
  readonly items: number;
  /** Set when the verdict is a refusal or a failure, in the owner's words. */
  readonly note?: string;
}

export interface Clock {
  now(): number;
}

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: "manual"; signal?: AbortSignal },
) => Promise<Response>;

export interface PollerOptions {
  readonly db: DatabaseSync;
  readonly fetch?: FetchLike;
  readonly clock?: Clock;
  /** Minimum gap between two requests to one host. */
  readonly hostGapMs?: number;
  /** The most polls this poller will make in any rolling hour, across feeds. */
  readonly hourlyCeiling?: number;
  /** Consecutive failures on a host before it is left alone. */
  readonly breakerAfter?: number;
  /** How long a tripped host is left alone. */
  readonly breakerCooldownMs?: number;
  /**
   * Where host standing is read from and written to.
   *
   * **The poller does not know about the store**, which is the shape
   * `policy/breaker.ts` already uses: what a cooldown protects is our standing
   * as a polite client of one address, and where that is written down is not
   * its business. But it must be written down. The daemon learned this once
   * already — *"a restart used to drop an open breaker silently, and the
   * likeliest moment for a restart is just after a site has said we look like
   * a robot"* — and the sentence is true here for the same reason: the
   * likeliest moment for a restart is just after something went wrong, which
   * is exactly when a host is in cooldown.
   *
   * **Reading and writing are one option and not two, deliberately.** The
   * breaker takes `state` and `onChange` separately, and I made the mistake
   * that shape allows within ten minutes of writing this: a poller given the
   * writer but not the reader starts with an empty memory, fails once, and
   * **persists `failures: 1, openUntil: null` over a live cooldown** — so the
   * act of forgetting erases the record that would have corrected it. One
   * object makes that unrepresentable rather than discouraged.
   */
  readonly hosts?: HostStore;
}

/** Load and save as one thing, so neither can be supplied without the other. */
export interface HostStore {
  load(): readonly HostState[];
  save(state: HostState): void;
}

interface LiveHost {
  lastAt: number;
  failures: number;
  openUntil: number;
}

/** What the store remembers about a feed, read back to make the next request. */
interface Remembered {
  etag: string | null;
  last_modified: string | null;
  last_built: string | null;
  body_sha256: string | null;
  next_at: string | null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * Read at most `cap` bytes, and say so rather than return what fitted.
 *
 * `Content-Length` is not consulted as a gate: a publisher may omit it, and a
 * body may exceed a header that promised otherwise. The only honest bound is
 * the one applied while reading.
 */
async function readCapped(response: Response, cap: number): Promise<string | null> {
  const body = response.body;
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const joined = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

export class FeedPoller {
  readonly #db: DatabaseSync;
  readonly #fetch: FetchLike;
  readonly #clock: Clock;
  readonly #hostGapMs: number;
  readonly #hourlyCeiling: number;
  readonly #breakerAfter: number;
  readonly #breakerCooldownMs: number;
  readonly #hosts = new Map<string, LiveHost>();
  readonly #hostStore: HostStore | undefined;
  #recent: number[] = [];

  constructor(options: PollerOptions) {
    this.#db = options.db;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#clock = options.clock ?? { now: () => Date.now() };
    this.#hostGapMs = options.hostGapMs ?? 2_000;
    this.#hourlyCeiling = options.hourlyCeiling ?? 200;
    this.#breakerAfter = options.breakerAfter ?? 3;
    this.#breakerCooldownMs = options.breakerCooldownMs ?? 30 * 60_000;
    this.#hostStore = options.hosts;
    for (const host of options.hosts?.load() ?? []) {
      /**
       * **An expiry, not a remaining duration.** A cooldown does not pause
       * because the process did; a stored remainder would restart the clock on
       * every bounce, and a daemon that restarted often would never finish one.
       * An expiry already in the past is harmless — it simply reads as closed.
       */
      const until = host.openUntil === null ? 0 : Date.parse(host.openUntil);
      const lastAt = host.lastAt === null ? 0 : Date.parse(host.lastAt);
      this.#hosts.set(host.host, {
        lastAt: Number.isFinite(lastAt) ? lastAt : 0,
        failures: host.failures,
        openUntil: Number.isFinite(until) ? until : 0,
      });
    }
  }

  /** Tell the caller what to write down about one host. */
  #announce(host: string, state: LiveHost): void {
    this.#hostStore?.save({
      host,
      failures: state.failures,
      openUntil: state.openUntil > 0 ? new Date(state.openUntil).toISOString() : null,
      lastAt: state.lastAt > 0 ? new Date(state.lastAt).toISOString() : null,
    });
  }

  /** Feeds whose `next_at` has arrived, and which nothing is holding back. */
  due(feeds: readonly FeedToPoll[]): FeedToPoll[] {
    const now = this.#clock.now();
    return feeds.filter((feed) => {
      const host = this.#hosts.get(hostOf(feed.url));
      if (host && host.openUntil > now) return false;
      const row = this.#remembered(feed.url);
      if (row?.next_at == null) return true;
      return Date.parse(row.next_at) <= now;
    });
  }

  #remembered(url: string): Remembered | undefined {
    return this.#db
      .prepare(
        "SELECT etag, last_modified, last_built, body_sha256, next_at FROM feed_poll_state WHERE feed_url = ?",
      )
      .get(url) as Remembered | undefined;
  }

  /**
   * **A conditional header is always sent.** Whether a feed honours one is
   * something the daemon finds out by asking: the NYT and the Post advertise
   * no validator and answer 304 anyway, Condé advertises none and means it,
   * and those two states are identical in the headers. Sending only when a
   * validator was offered would poll two of seven unconditionally for ever.
   *
   * **A weak ETag is never sent as `If-None-Match`.** The Banner answers 200 to
   * one and 304 to the date, so sending its tag would turn a free poll into a
   * full body. A strong tag is sent, alongside the date when both are known;
   * that is ordinary HTTP and the server chooses which to honour.
   *
   * The date comes from `Last-Modified` where a server gave one, and otherwise
   * from the feed's own `lastBuildDate` — which is what makes the NYT and the
   * Post answer 304 at all, neither having advertised anything to echo.
   */
  #conditionalHeaders(row: Remembered | undefined): Record<string, string> {
    const headers: Record<string, string> = {
      "user-agent": USER_AGENT,
      accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5",
    };
    const since =
      row?.last_modified ?? (row?.last_built ? new Date(row.last_built).toUTCString() : null);
    if (since) headers["if-modified-since"] = since;
    const etag = row?.etag;
    if (etag && !etag.startsWith("W/")) headers["if-none-match"] = etag;
    return headers;
  }

  async pollOne(feed: FeedToPoll): Promise<PollResult> {
    const host = hostOf(feed.url);
    const now = this.#clock.now();

    this.#recent = this.#recent.filter((at) => now - at < 3_600_000);
    if (this.#recent.length >= this.#hourlyCeiling) {
      return { url: feed.url, verdict: "refused", status: 0, items: 0, note: "hourly ceiling reached" };
    }
    const state = this.#hosts.get(host);
    if (state && state.openUntil > now) {
      return { url: feed.url, verdict: "refused", status: 0, items: 0, note: `${host} is in cooldown` };
    }
    if (state && now - state.lastAt < this.#hostGapMs) {
      return { url: feed.url, verdict: "refused", status: 0, items: 0, note: `too soon after the last request to ${host}` };
    }

    const remembered = this.#remembered(feed.url);
    let url = feed.url;
    let response: Response;
    try {
      let hops = 0;
      for (;;) {
        this.#recent.push(this.#clock.now());
        this.#touchHost(host);
        response = await this.#fetch(url, {
          headers: this.#conditionalHeaders(remembered),
          redirect: "manual",
        });
        if (response.status < 300 || response.status >= 400) break;
        const location = response.headers.get("location");
        if (location === null) break;
        const next = new URL(location, url);
        // A feed that redirects to http is a feed we do not follow. The
        // request carries no cookies, but the answer would arrive in clear and
        // the daemon would have no way to say it had.
        if (next.protocol !== "https:") {
          return this.#record(feed, response.status, null, "failed", `redirect to ${next.protocol}//`);
        }
        if (++hops > MAX_REDIRECTS) {
          return this.#record(feed, response.status, null, "failed", "too many redirects");
        }
        url = next.toString();
      }
    } catch (error) {
      this.#fail(host);
      return this.#record(feed, 0, null, "failed", (error as Error).message);
    }

    if (response.status === 304) {
      this.#succeed(host);
      return this.#record(feed, 304, null, "unchanged");
    }
    if (response.status === 429 || response.status >= 500) {
      this.#fail(host);
      return this.#record(feed, response.status, null, "failed", `answered ${response.status}`);
    }
    if (response.status !== 200) {
      this.#succeed(host);
      return this.#record(feed, response.status, null, "failed", `answered ${response.status}`);
    }

    // Still the publisher's answer: a connection cut or a body too slow fails the read here, after the headers. The poll is on a timer, so it ends here.
    try {
      const body = await readCapped(response, MAX_BODY_BYTES);
      if (body === null) {
        // Not truncated and not parsed: a prefix of a feed parses to a plausible
        // shorter feed, and items would vanish from the front page with nothing
        // to say why.
        this.#succeed(host);
        return this.#record(feed, 200, null, "too-large", `body exceeded ${MAX_BODY_BYTES} bytes; refused`);
      }
      this.#succeed(host);

      const digest = bodyDigest(body);
      // **A 200 is not a change.** Two of the seven ignore conditional requests
      // entirely, so for those the only thing that can answer "did anything
      // move" is the content — and a digest answers it without keeping the body.
      if (remembered?.body_sha256 === digest) {
        return this.#record(feed, 200, { digest, items: 0, lastBuilt: remembered.last_built }, "unchanged");
      }

      const parsed = parseFeed(body);
      upsertFeedItems(this.#db, { profile: feed.profile, feedUrl: feed.url, items: parsed.items });
      return this.#record(
        feed,
        200,
        { digest, items: parsed.items.length, lastBuilt: parsed.lastBuilt, response },
        "fetched",
      );
    } catch (error) {
      this.#fail(host);
      return this.#record(feed, response.status, null, "failed", (error as Error).message);
    }
  }

  #touchHost(host: string): void {
    const state = this.#hosts.get(host) ?? { lastAt: 0, failures: 0, openUntil: 0 };
    state.lastAt = this.#clock.now();
    this.#hosts.set(host, state);
    this.#announce(host, state);
  }

  #succeed(host: string): void {
    const state = this.#hosts.get(host);
    if (state === undefined || state.failures === 0) return;
    state.failures = 0;
    state.openUntil = 0;
    this.#announce(host, state);
  }

  /**
   * A host that has failed repeatedly is left alone rather than retried.
   *
   * Per host and not per feed, because four Washington Post section feeds
   * share one server: retrying each of them through an outage is four times
   * the impoliteness for the same information.
   */
  #fail(host: string): void {
    const state = this.#hosts.get(host) ?? { lastAt: this.#clock.now(), failures: 0, openUntil: 0 };
    state.failures++;
    if (state.failures >= this.#breakerAfter) {
      state.openUntil = this.#clock.now() + this.#breakerCooldownMs;
    }
    this.#hosts.set(host, state);
    this.#announce(host, state);
  }

  #record(
    feed: FeedToPoll,
    status: number,
    body: { digest: string; items: number; lastBuilt: string | null; response?: Response } | null,
    verdict: PollVerdict,
    note?: string,
  ): PollResult {
    const at = new Date(this.#clock.now()).toISOString();
    const nextAt = new Date(this.#clock.now() + feed.everyMs).toISOString();
    const headers = body?.response?.headers;
    recordPoll(this.#db, {
      feedUrl: feed.url,
      profile: feed.profile,
      status,
      etag: headers?.get("etag") ?? null,
      lastModified: headers?.get("last-modified") ?? null,
      lastBuilt: body?.lastBuilt ?? null,
      digest: body?.digest ?? null,
      itemCount: body?.items ?? 0,
      nextAt,
      at,
    });
    return { url: feed.url, verdict, status, items: body?.items ?? 0, ...(note ? { note } : {}) };
  }

  /** Poll every feed that is due, one at a time, in the order given. */
  async pollDue(feeds: readonly FeedToPoll[], stop?: () => boolean): Promise<PollResult[]> {
    const results: PollResult[] = [];
    for (const feed of this.due(feeds)) {
      // Card V5: asked before each feed; the rest keep their `next_at`, so they are still due to whoever polls next, and nothing is recorded of them.
      if (stop?.()) break;
      results.push(await this.pollOne(feed));
    }
    return results;
  }
}
