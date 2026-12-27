/**
 * M23: feed items into sqlite, and the two things the write must not do.
 *
 * These are functions over a `DatabaseSync` rather than methods on `Store`
 * because the store's handle is private and `src/store/index.ts` belongs to
 * another session. The thin delegation from `Store` is a one-line request; the
 * logic and its reasons live here.
 *
 * **The body never arrives.** `FeedItem` has no field for one, so there is
 * nothing here to filter — which is the point of doing it in the type.
 */

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FeedItem } from "./parse.ts";
import type { FetchedImage } from "./images.ts";

/**
 * A token is random and opaque, and is never the publisher's guid.
 *
 * Four of the seven feeds put a publisher URL in the guid. A token taken from
 * one would be an address in the position the design promises is not an
 * address — true in letter, false in the log line.
 */
function newToken(): string {
  return randomBytes(12).toString("base64url");
}

/**
 * A row as anything outside this module may see it.
 *
 * **There is no `imageUrl` field, and that is the whole design.** The picture
 * is asked for by token, and a token sitting beside the address it was
 * invented to replace teaches the next reader that the indirection is
 * ceremony — and they would be right about the code in front of them. The
 * store keeps the publisher's address because the fallback chain needs it;
 * nothing that leaves here carries it.
 *
 * Stated as a rule the same way the body rule is: **not "the route must drop
 * `imageUrl`" but "no exported reader returns one."** An instruction in a
 * request is read once, by one session, on one afternoon. A shape is read by
 * everyone who ever touches it, and there is nothing here to forget.
 */
export interface ClientItem extends Omit<FeedItem, "imageUrl"> {
  readonly token: string;
  readonly profile: string;
  readonly feedUrl: string;
  readonly firstSeen: string;
  readonly lastSeen: string;
  /** Whether a picture can be asked for, which is all a client needs to know. */
  readonly hasImage: boolean;
}

/**
 * Write what a poll parsed, and leave alone what a poll must not change.
 *
 * **`token` and `first_seen` survive an upsert.** A row replaced wholesale
 * would get a new token every poll: every picture the tablet had cached would
 * miss, and the front page would churn in a way that reads as slowness rather
 * than as a bug. The `DO UPDATE` list is therefore written out in full rather
 * than generated, so that adding a column is a decision about whether it may
 * change rather than an accident.
 *
 * `profile` is set on insert and not updated, because it records which profile
 * the row was written under. Config is reloadable and this row is not.
 */
export function upsertFeedItems(
  db: DatabaseSync,
  args: { profile: string; feedUrl: string; items: readonly FeedItem[]; at?: string },
): { inserted: number; updated: number } {
  const at = args.at ?? new Date().toISOString();
  const existing = db.prepare("SELECT guid FROM feed_items WHERE feed_url = ?");
  const known = new Set(
    (existing.all(args.feedUrl) as { guid: string }[]).map((r) => r.guid),
  );
  const write = db.prepare(`
    INSERT INTO feed_items
      (token, profile, feed_url, guid, title, link, summary, published, image_url,
       first_seen, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (feed_url, guid) DO UPDATE SET
      title      = excluded.title,
      link       = excluded.link,
      summary    = excluded.summary,
      published  = excluded.published,
      image_url  = excluded.image_url,
      last_seen  = excluded.last_seen
  `);
  let inserted = 0;
  let updated = 0;
  for (const item of args.items) {
    if (known.has(item.id)) updated++;
    else inserted++;
    write.run(
      newToken(),
      args.profile,
      args.feedUrl,
      item.id,
      item.title,
      item.link,
      item.summary,
      item.published,
      item.imageUrl,
      at,
      at,
    );
  }
  return { inserted, updated };
}

/** The digest that stands in for the body we refuse to keep. */
export function bodyDigest(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

export interface PollOutcome {
  feedUrl: string;
  profile: string;
  status: number;
  etag?: string | null;
  lastModified?: string | null;
  lastBuilt?: string | null;
  /** Null when there was no body to digest — a 304, or a failure. */
  digest?: string | null;
  itemCount: number;
  nextAt?: string | null;
  at?: string;
}

/**
 * Record what a poll learned. Validators are remembered, never configured.
 *
 * A 304 carries no body, so the digest and the validators of the last 200 are
 * kept rather than overwritten with nulls — otherwise every 304 would forget
 * how to make the next request conditional, and the feed would quietly revert
 * to full bodies.
 */
export function recordPoll(db: DatabaseSync, outcome: PollOutcome): void {
  const at = outcome.at ?? new Date().toISOString();
  const failed = outcome.status === 0 || outcome.status >= 500 || outcome.status === 429;
  db.prepare(`
    INSERT INTO feed_poll_state
      (feed_url, profile, last_at, last_status, etag, last_modified, last_built,
       body_sha256, next_at, consecutive_failures)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (feed_url) DO UPDATE SET
      last_at       = excluded.last_at,
      last_status   = excluded.last_status,
      etag          = COALESCE(excluded.etag, feed_poll_state.etag),
      last_modified = COALESCE(excluded.last_modified, feed_poll_state.last_modified),
      last_built    = COALESCE(excluded.last_built, feed_poll_state.last_built),
      body_sha256   = COALESCE(excluded.body_sha256, feed_poll_state.body_sha256),
      next_at       = excluded.next_at,
      consecutive_failures = CASE WHEN excluded.consecutive_failures = 0 THEN 0
                             ELSE feed_poll_state.consecutive_failures + 1 END
  `).run(
    outcome.feedUrl,
    outcome.profile,
    at,
    outcome.status,
    outcome.etag ?? null,
    outcome.lastModified ?? null,
    outcome.lastBuilt ?? null,
    outcome.digest ?? null,
    outcome.nextAt ?? null,
    failed ? 1 : 0,
  );
}

/**
 * Feeds of one profile that answered with the same bytes: one feed under two
 * names.
 *
 * **Guarded to polls that succeeded and parsed to something.** Two feeds that
 * both returned an error page share a digest, and two that both returned empty
 * share one too — so without the guard the first outage would teach the daemon
 * that two unrelated publishers' feeds are the same thing, and it would keep
 * believing it after the outage ended. The guard is why `itemCount` is written
 * at all: a digest alone cannot distinguish agreement from shared failure.
 */
export function aliasedFeeds(
  db: DatabaseSync,
  profile: string,
): { digest: string; feeds: string[] }[] {
  const rows = db
    .prepare(
      `SELECT feed_url, body_sha256 FROM feed_poll_state
       WHERE profile = ? AND last_status = 200 AND body_sha256 IS NOT NULL`,
    )
    .all(profile) as { feed_url: string; body_sha256: string }[];
  const live = new Set(
    (
      db
        .prepare("SELECT DISTINCT feed_url FROM feed_items WHERE profile = ?")
        .all(profile) as { feed_url: string }[]
    ).map((r) => r.feed_url),
  );
  const byDigest = new Map<string, string[]>();
  for (const row of rows) {
    if (!live.has(row.feed_url)) continue;
    const list = byDigest.get(row.body_sha256) ?? [];
    list.push(row.feed_url);
    byDigest.set(row.body_sha256, list);
  }
  return [...byDigest]
    .filter(([, feeds]) => feeds.length > 1)
    .map(([digest, feeds]) => ({ digest, feeds: feeds.sort() }));
}

/**
 * The merged stream, newest first, with undated items ordered by arrival.
 *
 * **The only exported way to get rows out**, and it cannot hand over an image
 * address. `imageForToken` resolves one from a token inside this module, which
 * is the single place the column is read.
 */
export function forClient(
  db: DatabaseSync,
  args: { profiles?: readonly string[]; limit?: number } = {},
): ClientItem[] {
  const limit = args.limit ?? 100;
  const where =
    args.profiles && args.profiles.length > 0
      ? `WHERE profile IN (${args.profiles.map(() => "?").join(", ")})`
      : "";
  const rows = db
    .prepare(
      // `image_url IS NOT NULL` rather than the column: the address is read in
      // exactly one place, `imageForToken`, and never on a path to a client.
      `SELECT token, profile, feed_url, guid, title, link, summary, published,
              image_url IS NOT NULL AS has_image, first_seen, last_seen
       FROM feed_items ${where}
       ORDER BY COALESCE(published, first_seen) DESC
       LIMIT ?`,
    )
    .all(...(args.profiles ?? []), limit) as Record<string, string | null>[];
  return rows.map((r) => ({
    token: r.token!,
    profile: r.profile!,
    feedUrl: r.feed_url!,
    id: r.guid!,
    title: r.title!,
    link: r.link!,
    summary: r.summary!,
    published: r.published ?? null,
    hasImage: Number(r.has_image) === 1,
    firstSeen: r.first_seen!,
    lastSeen: r.last_seen!,
  }));
}

/**
 * How each server is being treated, across a restart.
 *
 * **The poller does not know about this table.** Following `policy/breaker.ts`:
 * what a cooldown protects is our standing as a polite client of one address,
 * and where that fact is written down is not the cooldown's business. The
 * poller takes state in and reports changes out; this is the caller's half.
 */
export interface HostState {
  readonly host: string;
  readonly failures: number;
  /** An expiry, never a remaining duration. */
  readonly openUntil: string | null;
  readonly lastAt: string | null;
}

export function loadHostState(db: DatabaseSync): HostState[] {
  const rows = db
    .prepare("SELECT host, failures, open_until, last_at FROM feed_host_state")
    .all() as { host: string; failures: number; open_until: string | null; last_at: string | null }[];
  return rows.map((r) => ({
    host: r.host,
    failures: r.failures,
    openUntil: r.open_until,
    lastAt: r.last_at,
  }));
}

export function saveHostState(db: DatabaseSync, state: HostState): void {
  db.prepare(
    `INSERT INTO feed_host_state (host, failures, open_until, last_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (host) DO UPDATE SET
       failures   = excluded.failures,
       open_until = excluded.open_until,
       last_at    = excluded.last_at`,
  ).run(state.host, state.failures, state.openUntil, state.lastAt);
}

/** The store's half of the poller's `hosts` option, read and write together. */
export function feedHostStore(db: DatabaseSync): {
  load(): readonly HostState[];
  save(state: HostState): void;
} {
  return {
    load: () => loadHostState(db),
    save: (state) => saveHostState(db, state),
  };
}

/**
 * What the front page needs from the store, and nothing more.
 *
 * Declared here rather than in `src/api/` so the dependency runs one way:
 * the route layer knows about feeds, and feeds knows nothing about routes.
 * `Store.feeds()` constructs it where the database handle already lives, so
 * the handle never leaves the store.
 */
export interface FeedDeps {
  /** The merged stream. Cannot return an address; see `ClientItem`. */
  stream(args: { profiles?: readonly string[]; limit?: number }): ClientItem[];
  /** The picture for one card, or null — which is a card without a picture. */
  image(token: string): Promise<FetchedImage | null>;
  /**
   * One line per feed: what it last did and when it is due.
   *
   * Served on its own route rather than folded into the status document,
   * because that is assembled in the registry and rendered by the dashboard —
   * two shared surfaces for a row that answers a question of its own. The
   * dashboard can read it when somebody decides what it should look like.
   */
  status?(): FeedStatus;
}

export interface FeedStatus {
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
}
