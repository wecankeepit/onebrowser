/**
 * Forward-only migrations for the SQLite store.
 *
 * Each entry is applied once, in order, and never edited afterwards: the
 * database on the mini is the owner's, and a rewritten migration would mean
 * one thing on a fresh machine and another on theirs. To change the schema, add
 * an entry. A store knows an entry by its name (`migrationList` in index.ts), so a name is never changed either. A copy's own go in own.ts.
 */

export interface Migration {
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    name: "001-initial",
    sql: `
      CREATE TABLE events (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        at       TEXT    NOT NULL,
        level    TEXT    NOT NULL,
        profile  TEXT,
        type     TEXT    NOT NULL,
        msg      TEXT    NOT NULL
      );
      CREATE INDEX events_at ON events (at DESC);
      CREATE INDEX events_profile ON events (profile, at DESC);
      CREATE INDEX events_type ON events (type, at DESC);

      -- The section 9 Challenge shape, one row per challenge.
      CREATE TABLE challenges (
        id              TEXT PRIMARY KEY,
        profile         TEXT NOT NULL,
        kind            TEXT NOT NULL,
        url             TEXT NOT NULL,
        title           TEXT NOT NULL DEFAULT '',
        detected_at     TEXT NOT NULL,
        detected_during TEXT NOT NULL,
        session_id      TEXT,
        handler         TEXT NOT NULL,
        resolved_at     TEXT,
        resolution      TEXT,
        resolve_seconds INTEGER,
        acknowledged_at TEXT
      );
      CREATE INDEX challenges_open ON challenges (profile, resolved_at);

      -- One row per profile per local calendar day, matching the _today fields
      -- in the status document.
      CREATE TABLE daily_counters (
        profile             TEXT    NOT NULL,
        day                 TEXT    NOT NULL,
        sessions_today      INTEGER NOT NULL DEFAULT 0,
        navigations_today   INTEGER NOT NULL DEFAULT 0,
        denials_today       INTEGER NOT NULL DEFAULT 0,
        interstitials_today INTEGER NOT NULL DEFAULT 0,
        sso_roundtrips_today INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (profile, day)
      );

      CREATE TABLE keepalive_state (
        profile     TEXT PRIMARY KEY,
        last_at     TEXT,
        last_result TEXT,
        next_at     TEXT
      );
    `,
  },
  {
    name: "002-reset-state",
    sql: `
      -- When a profile was last reset and when it is due again, so a restart
      -- does not lose the schedule or fire one immediately.
      CREATE TABLE reset_state (
        profile TEXT PRIMARY KEY,
        last_at TEXT,
        last_trigger TEXT,
        next_at TEXT
      );
    `,
  },
  {
    name: "003-refresh-state",
    sql: `
      -- A recipe profile schedules from the expiry the site reported, not from
      -- a fixed interval, so the schedule row has to carry both.
      ALTER TABLE keepalive_state ADD COLUMN mode TEXT NOT NULL DEFAULT 'interval';
      ALTER TABLE keepalive_state ADD COLUMN expires_at TEXT;
    `,
  },
  {
    name: "004-quiet",
    sql: `
      -- Quiet mode, plan section 8: the operator asks for their machine back
      -- for a while, and the daemon stops arranging windows in front of them.
      -- One row, because there is one daemon and one desk.
      CREATE TABLE quiet (
        id       INTEGER PRIMARY KEY CHECK (id = 1),
        until    TEXT NOT NULL,
        asked_at TEXT NOT NULL
      );
    `,
  },
  {
    name: "005-consumer-cache",
    sql: `
      -- Contract section 2: a 24 hour response cache, keyed on route and the
      -- canonical body. It exists so that a consumer asking the same thing
      -- twice costs the home IP one page load rather than two; googlong caches
      -- independently and the flag is informational.
      --
      -- Which also means queries are retained on the mini for 24 hours, and the
      -- contract says so out loud rather than leaving it to be discovered.
      CREATE TABLE consumer_cache (
        key        TEXT PRIMARY KEY,
        route      TEXT NOT NULL,
        response   TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX consumer_cache_expiry ON consumer_cache (expires_at);
    `,
  },
  {
    name: "006-via-devices",
    sql: `
      -- A device the operator has signed in for reading, plan section 14 (M11).
      --
      -- The cookie's value is this id and nothing else. The operator token
      -- never enters a cookie jar: a phone that is stolen can read pages
      -- through the profiles, which is the same as having the phone unlocked,
      -- and cannot drive a browser or reach /api.
      --
      -- token_fingerprint binds the device to the token that created it, so
      -- rotating the token revokes every device at once without a revocation
      -- list. It is a hash; the token itself is not stored.
      CREATE TABLE via_devices (
        id                 TEXT PRIMARY KEY,
        token_fingerprint  TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        last_seen_at       TEXT NOT NULL,
        label              TEXT
      );
      CREATE INDEX via_devices_seen ON via_devices (last_seen_at);
    `,
  },
  {
    name: "007-via-device-mode",
    sql: `
      -- How this device wants links rewritten: back through /via/, or straight
      -- at the site. Per device rather than per request, so the operator enters
      -- and leaves reading mode once instead of on every page.
      --
      -- 'via' is the default and the safe one: nothing the reader's browser
      -- fetches goes to the site directly. 'direct' is the operator saying they
      -- would like ordinary browsing back, which is theirs to say.
      ALTER TABLE via_devices ADD COLUMN mode TEXT NOT NULL DEFAULT 'via';
    `,
  },
  {
    name: "008-via-device-address",
    sql: `
      -- Where this device last spoke to the daemon from, M15.
      --
      -- Split DNS has no cookies and no headers: a resolver sees a UDP packet
      -- from an address and nothing else. The banner's switch has to stay the
      -- one switch, so the address is how a query is tied back to the device
      -- row that holds the mode — recorded whenever the device uses the reading
      -- proxy, which is the same act that proves it is signed in.
      --
      -- Nullable, because a device that has only ever signed in and not read
      -- anything has no address yet, and that is a fact rather than a fault.
      ALTER TABLE via_devices ADD COLUMN last_address TEXT;
      ALTER TABLE via_devices ADD COLUMN last_address_at TEXT;
    `,
  },
  {
    name: "009-breaker-and-pacer-state",
    sql: `
      -- What the breaker and the pacers know, kept where it survives a restart.
      --
      -- Both were in memory only. They protect the standing of the operator's
      -- home address with a site — one address, durable, shared by every
      -- profile — and that is exactly the thing that does not go away when a
      -- process does. A restart dropped an open breaker on the floor and zeroed
      -- every rolling window, and the moment it happened was the moment just
      -- after a site had said we look like a robot: the worst possible moment
      -- to resume at full rate. During development that was many times a day,
      -- and nothing failed visibly, which is the tell.
      --
      -- One row per profile. \`interstitials\` is the sliding window as a JSON
      -- array of epoch milliseconds; it is at most a handful of entries,
      -- because three of them trip the breaker.
      CREATE TABLE breaker_state (
        profile       TEXT PRIMARY KEY,
        open_until    TEXT,
        interstitials TEXT NOT NULL DEFAULT '[]'
      );

      -- One row per counted navigation, keyed the way the pacers are keyed:
      -- \`anon\` is a profile, \`anon:google\` an engine on it, \`anon@nytimes.com\`
      -- a site on it. Append-only and pruned to a day, which is all any limit
      -- looks at.
      --
      -- A row per navigation rather than a serialised array per key: the write
      -- is an append on a path that already writes a counter, where rewriting a
      -- growing blob on every navigation would not be.
      CREATE TABLE pacer_history (
        key TEXT    NOT NULL,
        at  INTEGER NOT NULL
      );
      CREATE INDEX pacer_history_key ON pacer_history (key, at DESC);
    `,
  },
  {
    name: "010-deferred-notifications",
    sql: `
      -- Challenges that would have rung but did not, because the operator had
      -- asked for their machine back.
      --
      -- Quiet suppresses the buzz and it should: a notification about the
      -- machine somebody is sitting in front of is the least useful one there
      -- is. But a challenge only ever notifies on the raise, so suppressing it
      -- outright means a check raised during a quiet hour is silent forever —
      -- which is the failure this week was spent fixing. So the buzz is
      -- deferred rather than dropped, and this is where a deferred one waits.
      --
      -- In the store rather than in memory for the same reason as the breaker:
      -- a restart during a quiet hour would otherwise lose the very
      -- notification the deferral existed to preserve.
      CREATE TABLE deferred_notify (
        challenge_id TEXT PRIMARY KEY,
        deferred_at  TEXT NOT NULL
      );
    `,
  },
  {
    name: "011-engine-health",
    sql: `
      -- Whether each engine can still read its own results page.
      --
      -- Google stopped publishing result destinations on 8 September 2026 and
      -- \`google/search\` answered \`ok\` with zero results for four days. The
      -- parse suite would have caught it the moment anybody refreshed a
      -- fixture, and nothing ever refreshed one. A test that only works when
      -- somebody happens to do the thing it depends on is not a test, so the
      -- daemon asks each engine one dull question a week and looks at what
      -- comes back.
      --
      -- One row per engine, which is what makes the attention row deduplicate:
      -- \`broken_since\` is set on the first failure and survives until a check
      -- succeeds, so an engine broken for a month is one row that has been
      -- there a month rather than four rows saying the same thing.
      CREATE TABLE engine_health (
        engine       TEXT PRIMARY KEY,
        checked_at   TEXT NOT NULL,
        ok           INTEGER NOT NULL,
        detail       TEXT,
        broken_since TEXT
      );
    `,
  },
  {
    name: "012-resolve-tokens",
    sql: `
      -- §4.9: the destination behind one linkless result, exchangeable once the
      -- consumer has decided the result is worth a click.
      --
      -- Google stopped publishing result destinations on 8 September 2026 and
      -- resolves them server-side instead, so the only thing the page carries
      -- is \`/goto?url=<opaque payload>\`. A token here stands for one such
      -- payload from one search, and \`resolve\` exchanges it for the Location
      -- Google answers with.
      --
      -- **A row, rather than an encoding of the target.** A self-describing
      -- token would need no table and would also be a general-purpose "fetch
      -- this URL through the daemon" primitive for anyone who could write one.
      -- Minting here means a consumer can only ever resolve a destination this
      -- daemon actually saw on a page it actually loaded.
      --
      -- \`expires_at\` is the answering search's own cache lifetime, set from
      -- the same instant, because a token from a cached answer must still
      -- resolve — a consumer that resolves after fusion would otherwise find
      -- tokens expired precisely when the cache was working.
      CREATE TABLE resolve_tokens (
        token      TEXT PRIMARY KEY,
        profile    TEXT NOT NULL,
        engine     TEXT NOT NULL,
        target     TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX resolve_tokens_expiry ON resolve_tokens (expires_at);
    `,
  },
  {
    name: "013-engine-links",
    sql: `
      -- A third state between "reads its results page" and "cannot read it".
      --
      -- Google has published no result destinations since 8 September 2026. The
      -- parser reads the page perfectly; the page has no links in it. With the
      -- weekly probe asking the way a caller without \`accept_unlinked\` asks,
      -- that came back \`parse_failed\` and opened an attention row that could
      -- never close — a permanent row for a state we had chosen, documented and
      -- built two routes around, which is how people learn to scroll past the
      -- row that matters.
      --
      -- So the probe asks with the flag and this column records what it found:
      -- 'published' when the results carry destinations, 'none' when they parse
      -- and carry none, NULL when the question does not apply. Readable but
      -- publishing nothing is a fact about the site rather than a failure of
      -- ours, it raises no attention row, and it clears itself on the first
      -- probe after Google restores links.
      ALTER TABLE engine_health ADD COLUMN links TEXT;

      -- And a broken verdict recorded under the old question is not an answer
      -- to the new one. \`google\` is marked broken right now because the probe
      -- asked without the flag; asked with it, the same page reads. So a row
      -- that is currently broken is made due again, and the next tick checks it.
      --
      -- Only the broken ones. Making every engine due would be five navigations
      -- caused by a deploy, and "starting the daemon never causes traffic as a
      -- side effect" is a rule this daemon keeps deliberately — see
      -- \`scheduleUnseen\`. A healthy row's answer is still true under the new
      -- question; a broken one is the only kind the change can overturn.
      UPDATE engine_health SET checked_at = '1970-01-01T00:00:00.000Z' WHERE ok = 0;
    `,
  },
  {
    name: "014-recheck-unchecked-engines",
    sql: `
      -- The same principle as 013, applied to rows 013 produced.
      --
      -- Making \`google\` due meant the tick probed it seconds after a restart,
      -- while Chrome was still starting. The answer was \`upstream\` — nothing
      -- was asked of Google at all — and the row recorded it as a successful
      -- check, clearing a real \`broken_since\` and announcing recovery for an
      -- engine nobody had tested. The code no longer does that; this is the one
      -- row it already did it to.
      --
      -- A row whose own detail says no check happened is not an answer, so it
      -- goes back to being a question.
      UPDATE engine_health SET checked_at = '1970-01-01T00:00:00.000Z'
        WHERE detail LIKE 'not checked:%';
    `,
  },
  {
    name: "015-sign-in-attempts",
    sql: `
      -- M20: one autonomous sign-in attempt per lapse, and a durable record of
      -- it, because the alternative is protection by coincidence.
      --
      -- A lapsed session raises a \`login\` challenge, and that challenge is what
      -- triggers the attempt. A failed attempt used to raise a challenge of its
      -- own, which would trigger another attempt — a loop prevented only by the
      -- raise-dedupe, which \`autoResolve\` can break because the recipe's first
      -- hop is a different path on the same site.
      --
      -- Two guards. The run now annotates the challenge it is answering instead
      -- of raising a new one, which removes the loop by construction; and this
      -- row survives the case that does not cover — a challenge retired
      -- mid-attempt and re-raised by the next request.
      --
      -- **Written before the attempt, never after.** A daemon that dies partway
      -- through a sign-in must not wake up and try again; the library this
      -- discipline came from locks an account after five failures.
      --
      -- \`env_mtime_ms\` is the modification time of .env when the attempt was
      -- made, not a hash of anything in it. A wrong password is the case where
      -- the operator fixes the credential and nothing else changes: the
      -- challenge is abandoned by the timer rather than resolved by them, so
      -- no other clearing condition fires and autonomous sign-in would stop
      -- forever without saying why. A changed mtime means they touched the
      -- credentials, which is worth one more attempt. Crude, cheap, and it
      -- holds no secret.
      CREATE TABLE sign_in_attempts (
        profile      TEXT PRIMARY KEY,
        attempted_at TEXT NOT NULL,
        outcome      TEXT NOT NULL,
        detail       TEXT,
        env_mtime_ms INTEGER
      );
    `,
  },
  {
    name: "016-sleep-checks",
    sql: `
      -- M21: whether stopping a profile would cost it its session.
      --
      -- Sleeping keeps what is on disk and loses what is in memory. A
      -- persistent cookie survives; a session cookie does not. So a profile
      -- whose sign-in lives in a session cookie would be signed out by an idle
      -- timer, silently, every night — and which profiles those are is a fact
      -- about each one rather than a global switch.
      --
      -- **Counts, never values.** A cookie value is the session itself; putting
      -- one in this database would hand the operator's subscription to the
      -- dashboard and to every error message that quotes a row. What is kept is
      -- how many cookies the profile holds on its own domains and how many of
      -- them go when Chrome does.
      --
      -- \`verified_at\` is the stronger evidence: a sleep and a wake that left
      -- the profile still signed in, judged against its own signed-in marker
      -- rather than against the absence of a login wall.
      CREATE TABLE sleep_checks (
        profile     TEXT PRIMARY KEY,
        checked_at  TEXT NOT NULL,
        total       INTEGER NOT NULL,
        session     INTEGER NOT NULL,
        verified_at TEXT
      );
    `,
  },
  {
    name: "017-cookie-reads-need-a-navigation",
    sql: `
      -- Was the browser known to have loaded a page when this reading was
      -- taken, M21?
      --
      -- Session cookies do not exist until a navigation sets them. A jar read
      -- on a Chrome that has just started looks like a jar with no session
      -- cookies, because the persistent ones are restored from disk and the
      -- session ones have not been created yet — so the reading is blind, and
      -- it is blind in exactly one direction: it reports "nothing to lose".
      --
      -- Measured on \`wired\`, 15 September 2026. Read 84 seconds after a start
      -- with no page loaded: 62 cookies, 0 session, verdict "may sleep". Read
      -- two seconds after a keep-alive actually visited the site: 66 cookies,
      -- **4** session, verdict "stays up". Nothing about the profile changed.
      --
      -- NULL for every row written before this migration, and NULL means "we do
      -- not know", which grants nothing. The zeros already in this table were
      -- taken by the old code and cannot be told apart from blind ones.
      ALTER TABLE sleep_checks ADD COLUMN after_navigation INTEGER;
    `,
  },
  {
    name: "018-sleeping-survives-a-restart",
    sql: `
      -- Which profiles are asleep, M21.
      --
      -- In the store rather than in memory, and the distinction from the
      -- operator's Stop is deliberate. A hand stop has never survived a restart
      -- and making it do so would be new behaviour; sleeping is different,
      -- because the whole point of it is the memory it gives back, and a
      -- restart that silently relaunched four Chromes would hand that straight
      -- back. On 15 September a restart did exactly that to three profiles the
      -- operator had just slept.
      --
      -- One row per sleeping profile; the row is deleted on waking, so presence
      -- is the whole state.
      CREATE TABLE sleeping (
        profile   TEXT PRIMARY KEY,
        since     TEXT NOT NULL,
        reason    TEXT NOT NULL
      );
    `,
  },
  {
    name: "019-what-sleeping-cost-and-saved",
    sql: `
      -- The ratio the operator asked about, per day, M21: is the memory a
      -- sleeping profile gives back worth the wait when something needs it
      -- again? Two counts on the card answer that at a glance, where reading it
      -- out of the event log does not. Failures are counted apart from wakes
      -- because a wake that did not come up in time is the cost of sleeping
      -- showing itself, and an average would hide it.
      --
      -- This is 019 and not part of 018 because 018 had already run on the
      -- operator's database by the time these columns were wanted. Editing an
      -- applied migration is the one thing the header of this file forbids, and
      -- adding to one is the same mistake wearing a smaller hat: the daemon
      -- came up and answered 500 on every status read until this was split out.
      ALTER TABLE daily_counters ADD COLUMN sleeps_today INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE daily_counters ADD COLUMN wakes_today INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE daily_counters ADD COLUMN wake_failures_today INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    name: "020-site-keepalive-state",
    sql: `
      -- One schedule per site of a shared-session profile, M22.
      --
      -- A separate table rather than a \`site\` column on \`keepalive_state\`,
      -- because SQLite cannot widen a primary key in place and because the two
      -- are different questions: a profile's keep-alive asks whether its
      -- **session** is alive, a site's asks whether that **site** is signed in.
      -- One Google lapse is one profile-level answer and N site-level ones, and
      -- keeping them in one table would have invited code that treats them as
      -- interchangeable rows.
      --
      -- No \`mode\`: a site has no recipe. A site that needs one needs a profile.
      CREATE TABLE site_keepalive_state (
        profile     TEXT NOT NULL,
        site        TEXT NOT NULL,
        last_at     TEXT,
        last_result TEXT,
        next_at     TEXT,
        PRIMARY KEY (profile, site)
      );
    `,
  },
  {
    name: "021-feed-items",
    sql: `
    -- One row per item per feed, M23: what the front page is built from.
    --
    -- THERE IS NO BODY COLUMN AND THE ABSENCE IS THE POINT. The Atlantic's
    -- public feed carries complete article text: median 7,897 characters of
    -- prose and up to 61,567, /magazine/ pieces included. (Measured on
    -- test/fixtures/feeds/theatlantic-all.xml with tags stripped and
    -- whitespace collapsed. The same bodies measure 10,452 counted as raw file
    -- characters with entities undecoded, which is what an earlier draft of
    -- this comment said without saying which; docs/feeds/findings.md has all
    -- three readings and why each is right.) The rule is a property of this
    -- database rather than of the parser: no row of any table the daemon
    -- writes contains the body of a feed item. A parser that discards is how
    -- that is achieved; this is the thing it protects.
    --
    -- \`token\` is the row's own opaque surrogate and is what a client names
    -- when it asks for the picture. IT IS NOT THE GUID, and the measurement is
    -- the reason: FOUR of the seven feeds put a publisher URL in the guid —
    -- the NYT, the Post and the Banner use the article URL, and The Verge uses
    -- a permalink, https://www.theverge.com/?p=996416. A token taken from the
    -- guid would literally be an address, keeping "the client never names a
    -- URL" in letter and breaking it in logs and in appearance.
    --
    -- \`token\` MUST BE STABLE ACROSS POLLS. The upsert below updates the
    -- mutable columns and never touches \`token\` or \`first_seen\`. An upsert
    -- that replaced the row would issue a new token every poll, miss every
    -- picture the tablet had cached, and churn the front page — and it would
    -- look like a slow front page rather than like a bug, which is why a test
    -- parses the same fixture twice and asserts the token is byte-identical.
    --
    -- \`image_url\` HOLDS WHAT THE FEED GAVE, never a transformed one. The
    -- Verge resize (w=800) is applied at fetch time, because the approval came
    -- with a fallback chain — transformed, then the original, then no image —
    -- and a row holding the transformed URL has nothing to fall back to. It is
    -- also the only way the config's own sentence stays true: a transformation
    -- we perform, not a property of the feed.
    --
    -- \`(feed_url, guid)\` is the identity, not \`guid\` alone: Condé's ids are
    -- bare ObjectIds, unique inside their own feed and nowhere else, so a
    -- cross-feed collision would silently merge two publishers' items.
    --
    -- LATENT, AND WRITTEN DOWN SO IT IS NOT DISCOVERED: because that key is
    -- per feed, two feeds carrying the same articles produce two rows and two
    -- tokens for each — 42 duplicate cards if both Washington Post sections
    -- were enabled, /rss/politics and /rss/rss_election-2012 having been
    -- byte-identical when captured. The digest on feed_poll_state catches that
    -- at poll level; NOTHING DEDUPLICATES ITEMS. Only latent because the
    -- legacy name is not enabled. Whoever enables a Post section should know
    -- what they are turning on.
    --
    -- \`published\` is nullable on purpose. A date the parser could not read is
    -- null and never now(), since the stream is ordered by it and an invented
    -- timestamp sorts an item into a place it did not earn; \`first_seen\` is
    -- the fallback for ordering.
    --
    -- \`profile\` is denormalised from config and DERIVED ONCE, AT INSERT, from
    -- the same config read that chose to poll the feed. Config is reloadable
    -- and these rows are not: the row records which profile it was written
    -- under, not which profile config would name today. If the two ever
    -- disagree that is a fact about a config change and NOT a thing to repair
    -- by re-deriving — repairing it would rewrite history to match the
    -- present, which is what the column exists to prevent.
    --
    -- DEBT, STATED SO IT DOES NOT BECOME PERMANENT BY SILENCE: nothing sweeps
    -- this table yet. Retention has two inputs — an item is kept while it is
    -- in its feed OR saved on a device — and the later-list table does not
    -- exist. \`last_seen\` is populated for the sweep that does not yet run. A
    -- sweep written before the thing it must not delete exists is a sweep that
    -- will one day delete it; a few hundred unswept rows harm nothing, and an
    -- unbounded table on a machine that swaps is not a debt to leave unwritten.
    CREATE TABLE feed_items (
      token       TEXT PRIMARY KEY,
      profile     TEXT NOT NULL,
      feed_url    TEXT NOT NULL,
      guid        TEXT NOT NULL,
      title       TEXT NOT NULL,
      link        TEXT NOT NULL,
      summary     TEXT NOT NULL,
      published   TEXT,
      image_url   TEXT,
      first_seen  TEXT NOT NULL,
      last_seen   TEXT NOT NULL,
      UNIQUE (feed_url, guid)
    );
    CREATE INDEX feed_items_stream ON feed_items (published DESC, first_seen DESC);
    CREATE INDEX feed_items_profile ON feed_items (profile, published DESC);
    CREATE INDEX feed_items_sweep ON feed_items (feed_url, last_seen);

    -- What the daemon LEARNED about a feed, never what anyone configured, M23.
    --
    -- "Advertises no validator" and "cannot be polled conditionally" are
    -- indistinguishable from headers and distinguishable only from an attempt:
    -- the NYT and the Post advertise neither ETag nor Last-Modified and answer
    -- 304 to If-Modified-Since; Condé advertises nothing and means it. So this
    -- is runtime state, re-earned by observation. A config field recording it
    -- would go stale silently in the expensive direction — the day a publisher
    -- changes CDN, a free feed reverts to full bodies with nobody looking.
    --
    -- THERE IS NO last_body COLUMN, for the same reason feed_items has no
    -- body. For the two feeds that ignore conditional requests a 200 is not a
    -- change, so something must compare responses — and the obvious way keeps
    -- the previous one, which stores an Atlantic article in full inside the
    -- table meant to police exactly that. \`body_sha256\` answers the same
    -- question and is not the body.
    --
    -- The digest pays for itself twice: two feeds of ONE PROFILE sharing a
    -- digest are the same feed under two names, which is how Post aliasing
    -- becomes visible instead of silently doubling a section's weight.
    -- GUARDED: infer that only from a 200 that parsed to at least one item.
    -- Two feeds that both returned an error page also share a digest, and two
    -- that both returned empty share one too — so without the guard the first
    -- outage teaches the daemon that two unrelated feeds are the same thing.
    --
    -- \`consecutive_failures\` IS NOT THE COOLDOWN and is named at length so
    -- that nobody wires it to one. It counts this FEED failing — a guessed
    -- Post section that has started answering 404 is a fact about that URL and
    -- must be visible — and it decides nothing. Politeness toward a server is
    -- per host and lives in feed_host_state below. Two counters, two concepts,
    -- two names; the previous draft called both of them \`failures\` and had
    -- them disagree.
    CREATE TABLE feed_poll_state (
      feed_url             TEXT PRIMARY KEY,
      profile              TEXT NOT NULL,
      last_at              TEXT,
      last_status          INTEGER,
      etag                 TEXT,
      last_modified        TEXT,
      last_built           TEXT,
      body_sha256          TEXT,
      next_at              TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0
    );

    -- How a SERVER is being treated, M23, and it must survive a restart.
    --
    -- The daemon already learned this once, in src/policy/breaker.ts: "a
    -- restart used to drop an open breaker silently, and the likeliest moment
    -- for a restart is just after a site has said we look like a robot." The
    -- same sentence is true here and for the same reason — the likeliest
    -- moment for a restart is just after something went wrong, which is
    -- exactly when a host is in cooldown. Held in memory, three failures and a
    -- thirty-minute cooldown would evaporate on the next restart and the very
    -- next poll would retry a server that had just refused us.
    --
    -- \`open_until\` IS AN EXPIRY, NOT A REMAINING DURATION. A cooldown does
    -- not pause because the process did; storing what is left would restart
    -- the clock on every bounce. Copied from the breaker, where the same
    -- choice is what makes its state survive at all.
    --
    -- PER HOST, NOT PER FEED, because four Washington Post section feeds are
    -- one server: retrying each of them through an outage is four times the
    -- impoliteness for the same information.
    --
    -- NOT THE SAME THING AS policy/breaker.ts, which is per profile and counts
    -- interstitials — a site saying the operator's address looks like a robot,
    -- measured in hours. This is per host and counts fetch failures — ordinary
    -- politeness toward a server having a bad day, measured in minutes.
    -- Nothing of the operator's standing is at stake here.
    CREATE TABLE feed_host_state (
      host       TEXT PRIMARY KEY,
      failures   INTEGER NOT NULL DEFAULT 0,
      open_until TEXT,
      last_at    TEXT
    );
  `,
  },
  {
    name: "022-sign-in-recipe-identity",
    sql: `
    -- Which recipe made the attempt, M29 (3 October 2026).
    --
    -- The one-attempt rule re-armed only when .env changed. Facebook's
    -- skeleton recipe — which types nothing — spent the attempt, the real
    -- recipe replaced it, and nothing re-armed: the operator had to touch .env
    -- to let the new recipe try. A hash of the recipe's module, recorded with
    -- the attempt, lets a changed recipe earn its own attempt. NULL for rows
    -- written before this, which never re-arm on it.
    ALTER TABLE sign_in_attempts ADD COLUMN recipe_identity TEXT;
  `,
  },
  {
    name: "023-front-page-runs",
    sql: `
    -- The front page, M30 (4 October 2026): one row per source per attempt to
    -- read its landing page and have the model organise it. The page's "not
    -- read today: <reason>" comes from here; the text and the model's output
    -- live in files under the data directory, never here and never in an event.
    --
    -- state: running while it runs, then ok, walled (a challenge or a lapsed
    -- sign-in), failed (the navigation, the capture or the model), or skipped
    -- (the profile could not be woken, or the source was disabled).
    -- woke: 1 when the run found the profile asleep and put it back after.
    CREATE TABLE front_page_runs (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      source           TEXT NOT NULL,
      day              TEXT NOT NULL,
      started_at       TEXT NOT NULL,
      finished_at      TEXT,
      state            TEXT NOT NULL,
      reason           TEXT,
      woke             INTEGER NOT NULL DEFAULT 0,
      input_bytes      INTEGER,
      background_bytes INTEGER,
      prompt_tokens    INTEGER,
      output_tokens    INTEGER,
      thinking_tokens  INTEGER,
      latency_ms       INTEGER,
      model            TEXT
    );
    CREATE INDEX front_page_runs_source_day ON front_page_runs (source, day);
  `,
  },
  {
    name: "024-front-page-shape-bent",
    sql: `
    -- How often the model bent Drudge's shape on this run, M30 (4 October
    -- 2026): splash headlines over the rule's twelve words, kept but counted.
    -- NULL for runs before this column, and for runs that never reached the model.
    ALTER TABLE front_page_runs ADD COLUMN shape_bent INTEGER;
  `,
  },
  {
    name: "025-front-page-narrative-coverage",
    sql: `
    -- The narrative format, M30 (4 October 2026): how much of the page the
    -- prose wove in — stories linked in the narrative over the stories the
    -- articles format kept, 0 to 1. NULL for runs before this column and for
    -- runs that never reached the model.
    ALTER TABLE front_page_runs ADD COLUMN narrative_coverage REAL;
  `,
  },
  {
    name: "026-front-page-order",
    sql: `
    -- The operator's order for the front page's sources, M30 (5 October 2026):
    -- set by dragging them on the page, applied to /api/front. Display only. A
    -- source the block has and this does not follows in the block's order.
    -- Seeded with the order the operator gave.
    CREATE TABLE front_page_order (
      source   TEXT PRIMARY KEY,
      position INTEGER NOT NULL
    );
    INSERT INTO front_page_order (source, position) VALUES
      ('baltimorebanner', 0), ('washingtonpost', 1), ('nytimes', 2), ('theatlantic', 3),
      ('newyorker', 4), ('theverge', 5), ('wired', 6);
  `,
  },
  {
    name: "027-front-page-index",
    sql: `
    -- The front page's archive index, M31 (5 October 2026): every story link a
    -- source's capture numbered, per day, kept indefinitely, so "new compared to"
    -- any earlier day or visit can be answered after the capture itself is gone.
    -- first_seen_at is when that day's read first saw the address; a Refresh
    -- later the same day adds what it finds new and leaves the rest.
    CREATE TABLE front_page_index (
      day           TEXT NOT NULL,
      source        TEXT NOT NULL,
      url           TEXT NOT NULL,
      n             INTEGER NOT NULL,
      first_seen_at TEXT NOT NULL,
      PRIMARY KEY (day, source, url)
    );
    CREATE INDEX front_page_index_source_url ON front_page_index (source, url);
  `,
  },
  {
    name: "028-front-page-visits",
    sql: `
    -- "New compared to my last visit", M31 (5 October 2026): per device — an
    -- opaque id the page keeps in its own storage, nothing about the person —
    -- when it last loaded today's front page, and its last two visits. A load
    -- is a new visit only when the device's previous load was more than thirty
    -- minutes earlier; a day view from the archive never counts.
    CREATE TABLE front_page_visits (
      device            TEXT PRIMARY KEY,
      last_load_at      TEXT NOT NULL,
      last_visit_at     TEXT NOT NULL,
      previous_visit_at TEXT
    );
  `,
  },
  {
    name: "029-operator-stop-survives-a-restart",
    sql: `
    -- The operator's Stop, kept across a restart (12 October 2026). Migration
    -- 018 kept it in memory on purpose, because a restart then started every
    -- enabled profile anyway. Since the boot plan, a restart starts only what
    -- it must, and the one thing it forgot was the instruction: chatgpt, claude
    -- and gemini, stopped by hand at 19:22Z, came back as merely sleeping, which
    -- any request wakes. One row per stopped profile, deleted by Start, Restart,
    -- Reset or a finished hand-off; presence is the whole state.
    CREATE TABLE operator_stops (
      profile TEXT PRIMARY KEY,
      since   TEXT NOT NULL
    );
  `,
  },
  {
    name: "030-bmoretgif",
    sql: `
    -- bmoreTGIF, M40 (23 October 2026): the weekly happenings issue.
    --
    -- One row per assembly of a weekend, named by its Friday (YYYY-MM-DD, local
    -- to the block's time zone). state is running, ok, failed or abandoned;
    -- why is schedule, catch-up or assemble; doc_url and pdf_url are the
    -- bridge's answer once the issue is published; counts is the run's own
    -- JSON (sources read, listings, happenings, images). Never a secret.
    CREATE TABLE bmoretgif_runs (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      friday    TEXT NOT NULL,
      started   TEXT NOT NULL,
      finished  TEXT,
      state     TEXT NOT NULL,
      why       TEXT NOT NULL,
      reason    TEXT,
      doc_url   TEXT,
      pdf_url   TEXT,
      counts    TEXT
    );
    CREATE INDEX bmoretgif_runs_friday ON bmoretgif_runs (friday, id DESC);

    -- Where each source's listings were last found, for the calendar locator:
    -- the URL that yielded dated listings, its signature (the locator's own
    -- JSON: link count, date words), and when it last did.
    CREATE TABLE bmoretgif_source_nav (
      source    TEXT PRIMARY KEY,
      url       TEXT NOT NULL,
      signature TEXT NOT NULL,
      last_ok   TEXT NOT NULL
    );
  `,
  },
  {
    name: "031-bmoretgif-places",
    sql: `
    -- Where bmoreTGIF's venues are, M40 v2 (23 October 2026): each venue
    -- address geocoded once through the US Census Geocoder and kept. address is
    -- the normalised address asked (the key); matched_address is the Census's
    -- own spelling of the match; geoid is the match's county GEOID (Baltimore
    -- City, an independent city, is 24510). state is placed or unplaced: an
    -- address the Census does not match is a result, kept, and asked again only
    -- after a while. Only venue addresses are here, never a person's.
    CREATE TABLE bmoretgif_places (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      address         TEXT NOT NULL UNIQUE,
      state           TEXT NOT NULL,
      matched_address TEXT,
      lat             REAL,
      lon             REAL,
      geoid           TEXT,
      matched_at      TEXT NOT NULL
    );
  `,
  },
  {
    name: "032-bmoretgif-registry",
    sql: `
    -- bmoreTGIF's registry, M40 v2 (23 October 2026): every happening the
    -- issue has known, and every weekend it was listed. A happening is keyed by
    -- its sponsor's host and the Friday it was first seen; kind is one-weekend,
    -- multi-weekend, exhibition or standing; decided_by says what made the row
    -- (the archive seed, or collation's judgment), notes why. A listing is one
    -- sighting: the weekend, the source, its address when known, the excerpt,
    -- the start and end (local ISO), and the evidence for what was decided.
    CREATE TABLE bmoretgif_happenings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      sponsor_host TEXT NOT NULL,
      title        TEXT NOT NULL DEFAULT '',
      first_seen   TEXT NOT NULL,
      last_seen    TEXT NOT NULL,
      kind         TEXT NOT NULL,
      primary_url  TEXT,
      ticket_url   TEXT,
      youtube_url  TEXT,
      place_id     INTEGER REFERENCES bmoretgif_places(id),
      decided_by   TEXT NOT NULL,
      notes        TEXT
    );
    CREATE INDEX bmoretgif_happenings_host ON bmoretgif_happenings (sponsor_host, last_seen DESC);
    CREATE INDEX bmoretgif_happenings_primary ON bmoretgif_happenings (primary_url);
    CREATE INDEX bmoretgif_happenings_ticket ON bmoretgif_happenings (ticket_url);

    CREATE TABLE bmoretgif_listings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      happening_id INTEGER NOT NULL REFERENCES bmoretgif_happenings(id),
      friday       TEXT NOT NULL,
      source       TEXT NOT NULL,
      url          TEXT,
      excerpt      TEXT,
      start        TEXT,
      "end"        TEXT,
      evidence     TEXT
    );
    CREATE INDEX bmoretgif_listings_happening ON bmoretgif_listings (happening_id);
    CREATE INDEX bmoretgif_listings_friday ON bmoretgif_listings (friday);
    CREATE INDEX bmoretgif_listings_url ON bmoretgif_listings (url);
  `,
  },
  {
    name: "033-bmoretgif-places-google",
    sql: `
    -- A venue's Google Maps place, M40 v2 (23 October 2026): the Places API
    -- (New) Text Search's top hit for a place name and address, kept beside the
    -- Census's rows in the same table. source is census (an address, as 031) or
    -- places (a query); a places row's address is "places:" and the normalised
    -- query, which a normalised address can never be, so the two never meet.
    -- lat and lon are Places' location, geoid the Census county at that point;
    -- name, formatted_address, google_place_id and maps_url are the hit's.
    -- state unplaced is a miss, kept as the Census's is.
    ALTER TABLE bmoretgif_places ADD COLUMN source TEXT NOT NULL DEFAULT 'census';
    ALTER TABLE bmoretgif_places ADD COLUMN name TEXT;
    ALTER TABLE bmoretgif_places ADD COLUMN formatted_address TEXT;
    ALTER TABLE bmoretgif_places ADD COLUMN google_place_id TEXT;
    ALTER TABLE bmoretgif_places ADD COLUMN maps_url TEXT;
  `,
  },
  {
    name: "034-bmoretgif-drive-folders",
    sql: `
    -- Where bmoreTGIF's doc and PDF go in the owner's Drive, M40 (23 October
    -- 2026): each folder found by name once (the block's folder, and the PDF
    -- folder named for the site inside it) and its id kept, so a publish asks
    -- Drive for it by id. A folder gone or trashed is found again.
    CREATE TABLE bmoretgif_drive_folders (
      path     TEXT PRIMARY KEY,
      id       TEXT NOT NULL,
      found_at TEXT NOT NULL
    );
  `,
  },
  {
    name: "035-bmoretgif-editable-stage",
    sql: `
    -- bmoreTGIF's editable stage, M40 (plans 9e332f5 and 81890c9, 24 October
    -- 2026): the operator's corrections to a Friday's cards, what they teach.
    --
    -- An edit is one correction on one card: the card's registry happening
    -- when it has one (cleared, not refused, if a re-run drops the happening),
    -- and always the card key it was made on (excluded happenings have no
    -- registry id; a title edit or a new start time changes the key). kind is
    -- image, include, exclude, section, duplicate or prompt; control the
    -- control's own JSON; a prompt edit keeps its prompt and a hash of the
    -- material it was made from. before and after are the card's fields as
    -- JSON. A later edit of the same group on the same card supersedes the
    -- earlier one (include and exclude are one group); retired_at is the
    -- operator's undo.
    CREATE TABLE bmoretgif_edits (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      happening_id  INTEGER REFERENCES bmoretgif_happenings(id) ON DELETE SET NULL,
      friday        TEXT NOT NULL,
      card_key      TEXT NOT NULL,
      kind          TEXT NOT NULL,
      control       TEXT,
      prompt        TEXT,
      material_hash TEXT,
      "before"      TEXT NOT NULL,
      "after"       TEXT NOT NULL,
      at            TEXT NOT NULL,
      superseded_by INTEGER REFERENCES bmoretgif_edits(id),
      retired_at    TEXT
    );
    CREATE INDEX bmoretgif_edits_card ON bmoretgif_edits (friday, happening_id, card_key, kind);

    -- A standing rule collation applies before any model call, keyed by a
    -- sponsor host, curator, venue or happening (the id as text). Every one
    -- traces to the edit it came from; retiring the edit leaves it standing.
    CREATE TABLE bmoretgif_preferences (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      key_kind   TEXT NOT NULL,
      "key"      TEXT NOT NULL,
      rule       TEXT NOT NULL,
      value      TEXT,
      edit_id    INTEGER NOT NULL REFERENCES bmoretgif_edits(id),
      at         TEXT NOT NULL,
      retired_at TEXT
    );
    CREATE INDEX bmoretgif_preferences_key ON bmoretgif_preferences (key_kind, "key");

    -- A stage's guidance in words, for the description, image, inclusion and
    -- sections prompts, with the edits it was drawn from. Rewording retires
    -- the row and adds a new one.
    CREATE TABLE bmoretgif_notes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      stage      TEXT NOT NULL,
      text       TEXT NOT NULL,
      from_edits TEXT NOT NULL DEFAULT '[]',
      at         TEXT NOT NULL,
      retired_at TEXT
    );
    CREATE INDEX bmoretgif_notes_stage ON bmoretgif_notes (stage);
  `,
  },
  {
    name: "036-bmoretgif-drafts",
    sql: `
    -- A run over some of a weekend's sources, M40 (plans 289b728, d4ec37c, 25
    -- October 2026): a draft, never the issue, until the operator promotes it.
    -- Its id is the run's; its files are <friday>/drafts/<run id>/. sources is
    -- the JSON list it read, fresh whether every read was forced, pictures
    -- "now" or "later". The run's own row is state 'draft'.
    CREATE TABLE bmoretgif_drafts (
      run_id      INTEGER PRIMARY KEY REFERENCES bmoretgif_runs(id),
      friday      TEXT NOT NULL,
      sources     TEXT NOT NULL,
      fresh       INTEGER NOT NULL,
      pictures    TEXT NOT NULL,
      made_at     TEXT NOT NULL,
      promoted_at TEXT
    );
    CREATE INDEX bmoretgif_drafts_friday ON bmoretgif_drafts (friday);
  `,
  },
  {
    name: "037-bmoretgif-publishes",
    sql: `
    -- Each publish of a weekend's issue, M40 phase 3 (plan 316f530, 25 October
    -- 2026): when, the doc and PDF it left in Drive, the issue's hash it was
    -- made from, and the preview it published (its number under the weekend's
    -- preview/ folder).
    CREATE TABLE bmoretgif_publishes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      friday     TEXT NOT NULL,
      at         TEXT NOT NULL,
      doc_url    TEXT NOT NULL,
      pdf_url    TEXT NOT NULL,
      issue_hash TEXT,
      preview_n  INTEGER
    );
    CREATE INDEX bmoretgif_publishes_friday ON bmoretgif_publishes (friday, at DESC);
  `,
  },
  {
    name: "038-bmoretgif-started-by",
    sql: `
    -- Who started a make (plan 3d9f028, 26 October 2026): "manager" (a token
    -- call), "operator:page" (the page's Make button) or "operator:twin" (a
    -- twin request). Null on the runs before it: not known, and not guessed.
    ALTER TABLE bmoretgif_runs ADD COLUMN started_by TEXT;
  `,
  },
  {
    name: "039-front-page-order-and-visits-by-page",
    sql: `
    -- The front page becomes one page of several (plan 6ad784c, 29 October
    -- 2026): the operator's order for the sources, and each device's visits,
    -- are kept per page. The rows before are the front page's, page 'front'.
    -- Runs and the archive's index stay keyed by source, since a source id is
    -- unique across every page (config/load.ts).
    CREATE TABLE front_page_order_by_page (
      page     TEXT NOT NULL,
      source   TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (page, source)
    );
    INSERT INTO front_page_order_by_page (page, source, position) SELECT 'front', source, position FROM front_page_order;
    DROP TABLE front_page_order;
    ALTER TABLE front_page_order_by_page RENAME TO front_page_order;
    CREATE TABLE front_page_visits_by_page (
      page              TEXT NOT NULL,
      device            TEXT NOT NULL,
      last_load_at      TEXT NOT NULL,
      last_visit_at     TEXT NOT NULL,
      previous_visit_at TEXT,
      PRIMARY KEY (page, device)
    );
    INSERT INTO front_page_visits_by_page (page, device, last_load_at, last_visit_at, previous_visit_at)
      SELECT 'front', device, last_load_at, last_visit_at, previous_visit_at FROM front_page_visits;
    DROP TABLE front_page_visits;
    ALTER TABLE front_page_visits_by_page RENAME TO front_page_visits;
  `,
  },
  {
    name: "040-bmoretgif-source-order",
    sql: `
    -- The curator order (plan 70d0de9, 29 October 2026): the operator's order
    -- for bmoreTGIF's sources, dragged on the Make tab, which collation reads as
    -- the curator rank when curators disagree. A source the block has and this
    -- does not follows in the block's order; empty, the block's order is it.
    CREATE TABLE bmoretgif_source_order (
      source   TEXT PRIMARY KEY,
      position INTEGER NOT NULL
    );
  `,
  },
  {
    name: "041-bmoretgif-source-enabled",
    sql: `
    -- The Make tab's default ticks (29 October 2026): whether each of
    -- bmoreTGIF's sources is read by a make that names none. A source the block
    -- has and this does not is on, so a new source starts ticked. The one row
    -- of bmoretgif_source_settings says when the order or the ticks were last
    -- saved and by whom ("page", or "twin:<uid>"), so a request from the twin
    -- older than the last save is not applied over it.
    CREATE TABLE bmoretgif_source_enabled (
      source  TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL
    );
    CREATE TABLE bmoretgif_source_settings (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    );
  `,
  },
  {
    name: "042-bmoretgif-source-starred",
    sql: `
    -- A source's star (29 October 2026, the operator's): saved beside its tick
    -- and the order, carried to collation as the make's starred sources. A
    -- source with no row, or a row from before this, is not starred.
    ALTER TABLE bmoretgif_source_enabled ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
  `,
  },
  {
    name: "043-bmoretgif-place-website",
    sql: `
    -- A Places hit's own website, its websiteUri (plan 5536755, the manager's
    -- ruling on the Save Your Soul card f77a7c1): row 1 of a card with no own
    -- page holds the venue's site. Null for a Census row, for a Places row kept
    -- before this until the one-time backfill by google_place_id fills it, and
    -- for a place Places gives no website.
    ALTER TABLE bmoretgif_places ADD COLUMN website TEXT;
  `,
  },
  {
    name: "044-bmoretgif-repeats",
    sql: `
    -- A standing happening's repeat rule (plans 3eaf3eb and 7c9cfcc, the
    -- standing section): one row per happening, gone with it. recurs is weekly,
    -- monthly, every-other-month or irregular ("once or twice a month": shown
    -- while fresh, never matched by ordinal); weekdays a JSON array of Mon..Sun;
    -- ordinal the week of a monthly rule; time HH:MM local; since and through
    -- the rule's first and last dates, resolved at seeding ("Sep through Apr");
    -- except the months it skips ("Jan-Mar", "Jan,Feb"); words the repeat line
    -- as written, for the operator. link is the row's link as seeded, its
    -- liveness checked through the anon route (link_checked_at, link_alive 1 or
    -- 0; null before the first check).
    CREATE TABLE bmoretgif_repeats (
      happening_id    INTEGER PRIMARY KEY REFERENCES bmoretgif_happenings(id) ON DELETE CASCADE,
      recurs          TEXT NOT NULL CHECK (recurs IN ('weekly', 'monthly', 'every-other-month', 'irregular')),
      weekdays        TEXT NOT NULL CHECK (json_valid(weekdays) AND json_type(weekdays) = 'array'),
      ordinal         TEXT CHECK (ordinal IN ('first', 'second', 'third', 'fourth', 'last')),
      time            TEXT,
      since           TEXT,
      through         TEXT,
      "except"        TEXT,
      words           TEXT NOT NULL,
      link            TEXT,
      link_checked_at TEXT,
      link_alive      INTEGER,
      decided_by      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
  `,
  },
  {
    name: "045-seats",
    sql: `
    -- Subscription seats (card r1, plan 75fd8b2). seat_catalogs: one row per
    -- site, its latest reading's catalog (src/seats/catalog.ts, catalogFrom),
    -- what the allowlist dropped, counted by kind, and the reading's selector
    -- check (src/seats/snippets.ts) — replaced by each reading that reached the
    -- site's home. seat_turns: one row per seat turn, by sizes and checksums
    -- only: never the input's or the reply's text. request_id is the client's
    -- own id for the turn; raw_differs whether the box's raw text differed from
    -- its canonical form at the gate; error the runner's own words, never text
    -- read from a page.
    CREATE TABLE seat_catalogs (
      site      TEXT PRIMARY KEY CHECK (site IN ('chatgpt.com', 'gemini.google.com', 'claude.ai')),
      read_at   TEXT NOT NULL,
      catalog   TEXT NOT NULL CHECK (json_valid(catalog)),
      dropped   TEXT NOT NULL CHECK (json_valid(dropped)),
      "check"   TEXT CHECK ("check" IS NULL OR json_valid("check"))
    );
    CREATE TABLE seat_turns (
      id          INTEGER PRIMARY KEY,
      request_id  TEXT,
      started_at  TEXT NOT NULL,
      finished_at TEXT,
      site        TEXT NOT NULL,
      mode        TEXT NOT NULL,
      by          TEXT CHECK (by IS NULL OR json_valid(by)),
      input_chars INTEGER NOT NULL,
      input_fnv   INTEGER NOT NULL,
      method      TEXT CHECK (method IN ('paste', 'type')),
      pieces      INTEGER,
      gate        TEXT CHECK (gate IN ('passed', 'failed')),
      raw_differs INTEGER,
      reply_chars INTEGER,
      reply_fnv   INTEGER,
      timings     TEXT CHECK (timings IS NULL OR json_valid(timings)),
      steps       INTEGER,
      tokens      TEXT CHECK (tokens IS NULL OR json_valid(tokens)),
      outcome     TEXT NOT NULL CHECK (outcome IN ('running', 'ok', 'failed')),
      error       TEXT,
      restored    INTEGER
    );
    CREATE INDEX seat_turns_started ON seat_turns (started_at);
  `,
  },
  {
    name: "046-seat-refused-reading",
    sql: `
    -- A reading that would make a site's catalog worse (card c1, plan a1b2dfe):
    -- one that dropped a mode, or lacks a mode the stored catalog holds. It is
    -- kept here beside the stored catalog, which stays, until a reading agrees
    -- or the manager accepts it: {readAt, catalog, dropped, check, why}.
    ALTER TABLE seat_catalogs ADD COLUMN refused TEXT CHECK (refused IS NULL OR json_valid(refused));
  `,
  },
  {
    name: "047-seat-switch-marks",
    sql: `
    -- A switch of the operator's account a seat turn changed for its length (card k5, plan b178424:
    -- claude.ai's browser connector, switched off around a turn that does not act). Written before the
    -- click, cleared once the switch reads as found again; a row found standing (the daemon died, a close
    -- failed) is put back at start and before the site's next turn or reading. One row a site and switch.
    CREATE TABLE seat_switch_marks (
      site      TEXT NOT NULL,
      switch    TEXT NOT NULL,
      found     TEXT NOT NULL CHECK (found IN ('on')),
      marked_at TEXT NOT NULL,
      PRIMARY KEY (site, switch)
    );
  `,
  },
  {
    name: "048-seat-runs",
    sql: `
    -- A long run a seat turn started (start-and-check, plan e57aee4 and the manager's seven limits): Deep
    -- research left running in the operator's ordinary chat, its state here and nowhere else, so a daemon
    -- restart loses nothing. \`id\` is opaque and random, never derived from the address; \`address\` is the
    -- run's conversation, kept here only (never in a log, event, answer or trace) and cleared 24 hours after
    -- the run's final state. \`caller\` and \`request_id\` say who may check it. The input's sizes and
    -- checksums check the conversation's first message on reopening; \`by\` is the start's selection, for the
    -- final answer. One running row a site.
    CREATE TABLE seat_runs (
      id            TEXT PRIMARY KEY,
      site          TEXT NOT NULL,
      mode          TEXT NOT NULL,
      caller        TEXT NOT NULL,
      request_id    TEXT,
      start_turn    INTEGER,
      input_chars   INTEGER NOT NULL,
      input_fnv     INTEGER NOT NULL,
      gate_len      INTEGER NOT NULL,
      gate_fnv      INTEGER NOT NULL,
      by            TEXT CHECK (by IS NULL OR json_valid(by)),
      address       TEXT,
      started_at    TEXT NOT NULL,
      next_check_at TEXT NOT NULL,
      checks        INTEGER NOT NULL DEFAULT 0,
      state         TEXT NOT NULL CHECK (state IN ('running', 'done', 'timeout', 'failed')),
      finished_at   TEXT,
      report_chars  INTEGER,
      report_fnv    INTEGER
    );
    CREATE INDEX seat_runs_site_state ON seat_runs (site, state);
  `,
  },
  {
    name: "049-seat-long-stops",
    sql: `
    -- Card r2 (plan dc26764): a site that showed its own usage limit on a long run or its check. Long starts there
    -- are refused while the row stands, through any restart, until the operator acknowledges its attention row.
    CREATE TABLE seat_long_stops (
      site       TEXT PRIMARY KEY,
      stopped_at TEXT NOT NULL
    );
  `,
  },
  {
    name: "050-seat-restores",
    sql: `
    -- Card p1 (plan 906639c): a put-back owed on a site: what a turn found (its model button's text in a new chat) when
    -- its put-back read wrong, or when it died before its put-back. The first found is kept: a later turn's put-back
    -- aims at it and cannot overwrite it, so failures cannot chain. Gone when a put-back reads it.
    CREATE TABLE seat_restores (
      site       TEXT PRIMARY KEY,
      found      TEXT NOT NULL,
      owed_since TEXT NOT NULL,
      turn_id    INTEGER,
      tries      INTEGER NOT NULL DEFAULT 0
    );
  `,
  },
  {
    name: "051-seat-runs-ended-why",
    sql: `
    -- Card b2 (bloomwinnow's first long start, 23:22Z on 17 November: its rule refused our \`running\` write): why a
    -- run ended where its state alone does not say; \`undelivered\`, a start whose \`running\` answer could not be
    -- written to its caller, let go (state \`failed\`) so it holds no site's slot.
    ALTER TABLE seat_runs ADD COLUMN ended_why TEXT;
  `,
  },
  {
    name: "052-seat-tool-marks",
    sql: `
    -- Card n3 (23 November): a mode's \`refusing\` a turn's whole tools read set (chatgpt.com's chat and work, turns 191
    -- and 197, a false mark that no turn could test again, since a turn is then refused before anything opens). Its age
    -- here, never in the published catalog: \`set_at\` when a turn's read set or renewed it, \`tested_at\` when a request
    -- was last let through to test it; \`kinds\` the kinds on (a JSON array). A mark a reading set has no row and is not
    -- re-tested; a reading's stored catalog, or one accepted, clears the site's rows.
    CREATE TABLE seat_tool_marks (
      site      TEXT NOT NULL,
      mode      TEXT NOT NULL,
      kinds     TEXT NOT NULL CHECK (json_valid(kinds)),
      set_at    TEXT NOT NULL,
      tested_at TEXT,
      PRIMARY KEY (site, mode)
    );
  `,
  },
  {
    name: "053-seat-restores-mode",
    sql: `
    -- Card lb2 (worker three's review rv2, 24 November): the catalog mode a put-back is owed in, by its id, beside its
    -- label, so a label two modes hold ("GPT-5.6 Sol") is chosen and judged in its own; null for a debt owed before it,
    -- judged by its label alone as then.
    ALTER TABLE seat_restores ADD COLUMN mode TEXT;
  `,
  },
  {
    name: "054-challenge-wall-ladder",
    sql: `
    -- Card L1 (the owner's ruling of 25 November): the pause after a wall is a ladder kept on the row, so a restart
    -- never puts a wall back to its first hour. \`probes\` counts the probes let through since the wall was met or the
    -- owner last looked, \`probed_at\` when the last one went, \`looked_at\` when the owner himself acknowledged it (an
    -- acknowledgement the daemon makes sets acknowledged_at only). See src/challenge/ladder.ts.
    ALTER TABLE challenges ADD COLUMN probes INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE challenges ADD COLUMN probed_at TEXT;
    ALTER TABLE challenges ADD COLUMN looked_at TEXT;
  `,
  },
  {
    name: "055-program-turns",
    sql: `
    -- Program seats (plan 09565ab): the labs' own command-line programs, run on the operator's plans. program_turns: one
    -- row per turn, by settings and sizes only: never the prompt's or the answer's text. \`trace\` is the program's own
    -- record of its steps, redacted and capped (names and sizes, no output text); \`env\` the child's environment by
    -- the count of names passed and kept out, never a value. program_surfaces: what a surface's last answers said, so a
    -- restart keeps it: whether its allowance is out (and until when) and whether it answered signed out.
    CREATE TABLE program_turns (
      id          INTEGER PRIMARY KEY,
      request_id  TEXT,
      surface     TEXT NOT NULL,
      started_at  TEXT NOT NULL,
      finished_at TEXT,
      model       TEXT,
      effort      TEXT,
      tools       TEXT CHECK (tools IS NULL OR json_valid(tools)),
      permission  TEXT,
      outcome     TEXT NOT NULL CHECK (outcome IN ('running', 'ok', 'failed')),
      finish      TEXT,
      error       TEXT,
      kind        TEXT,
      exit_code   INTEGER,
      waited_ms   INTEGER,
      input_chars INTEGER,
      reply_chars INTEGER,
      files_in    INTEGER,
      artifacts   INTEGER,
      usage       TEXT CHECK (usage IS NULL OR json_valid(usage)),
      trace       TEXT CHECK (trace IS NULL OR json_valid(trace)),
      env         TEXT CHECK (env IS NULL OR json_valid(env))
    );
    CREATE INDEX program_turns_started ON program_turns (started_at);
    CREATE TABLE program_surfaces (
      surface         TEXT PRIMARY KEY,
      allowance_out   INTEGER NOT NULL DEFAULT 0,
      allowance_until TEXT,
      signed_out      INTEGER NOT NULL DEFAULT 0,
      updated_at      TEXT NOT NULL
    );
  `,
  },
  {
    name: "056-payg-accounts",
    sql: `
    -- Pay-per-use accounts (payments card P1, plan 3b3a8e2). One row per key the operator entered; the key's value is in
    -- the macOS Keychain (service onebrowser.payg, account = id) and is nowhere in this store: there is no column for it.
    -- fingerprint: the first 8 hex characters of the value's SHA-256, worked out by the daemon when the key is entered.
    -- shared: whether the key may be sealed to bloomwinnow's cloud (a later card). verified_*: the last provider check.
    CREATE TABLE payg_accounts (
      id              TEXT PRIMARY KEY,
      provider        TEXT NOT NULL CHECK (provider IN ('openrouter', 'openai', 'anthropic', 'google', 'nous', 'other')),
      label           TEXT NOT NULL,
      fingerprint     TEXT NOT NULL,
      shared          INTEGER NOT NULL DEFAULT 1 CHECK (shared IN (0, 1)),
      cap_per_day_usd REAL CHECK (cap_per_day_usd IS NULL OR cap_per_day_usd >= 0),
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      verified_at     TEXT,
      verified_ok     INTEGER CHECK (verified_ok IS NULL OR verified_ok IN (0, 1))
    );
  `,
  },
  {
    name: "057-payg-check-result",
    sql: `
    -- Card P2: what the last provider check said. verified_code is a short word (unauthorized, no_credit, network,
    -- unavailable, keychain), never the provider's body; credit_left_usd is what openrouter's key route gives.
    ALTER TABLE payg_accounts ADD COLUMN verified_code TEXT;
    ALTER TABLE payg_accounts ADD COLUMN credit_left_usd REAL;
  `,
  },
  {
    name: "058-payg-open-catalog",
    sql: `
    -- Card P2b (plan daf8f76): the provider is a catalog id, "other:<name>" or "other", checked in code against the open
    -- catalog (src/payments/providers.ts), so the six-name CHECK goes. SQLite cannot drop a CHECK; the table is rebuilt and
    -- every row kept.
    CREATE TABLE payg_accounts_new (
      id              TEXT PRIMARY KEY,
      provider        TEXT NOT NULL,
      label           TEXT NOT NULL,
      fingerprint     TEXT NOT NULL,
      shared          INTEGER NOT NULL DEFAULT 1 CHECK (shared IN (0, 1)),
      cap_per_day_usd REAL CHECK (cap_per_day_usd IS NULL OR cap_per_day_usd >= 0),
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      verified_at     TEXT,
      verified_ok     INTEGER CHECK (verified_ok IS NULL OR verified_ok IN (0, 1)),
      verified_code   TEXT,
      credit_left_usd REAL,
      -- what the key is for: a model (inference), a search API, or media; the profile carries it (contract §10, §11).
      kind            TEXT NOT NULL DEFAULT 'inference' CHECK (kind IN ('inference', 'search', 'media'))
    );
    INSERT INTO payg_accounts_new (id, provider, label, fingerprint, shared, cap_per_day_usd, created_at, updated_at, verified_at, verified_ok, verified_code, credit_left_usd)
      SELECT id, provider, label, fingerprint, shared, cap_per_day_usd, created_at, updated_at, verified_at, verified_ok, verified_code, credit_left_usd FROM payg_accounts;
    DROP TABLE payg_accounts;
    ALTER TABLE payg_accounts_new RENAME TO payg_accounts;

    -- The operator's flat-fee plans, entered on the page (or imported once from config payments.subscriptions).
    -- price_usd is what he pays per interval, null while unknown; renew_day is the day of the month it renews.
    CREATE TABLE payg_subscriptions (
      id         TEXT PRIMARY KEY,
      provider   TEXT NOT NULL,
      plan       TEXT NOT NULL,
      price_usd  REAL CHECK (price_usd IS NULL OR price_usd >= 0),
      interval   TEXT NOT NULL CHECK (interval IN ('month', 'year')),
      renew_day  INTEGER CHECK (renew_day IS NULL OR (renew_day >= 1 AND renew_day <= 31)),
      surfaces   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(surfaces)),
      note       TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `,
  },
  {
    name: "059-payg-readings",
    sql: `
    -- Card D1: what a provider's own API says about an account, over time. Numbers and a short note only (no body is kept).
    -- A reading is stored when it differs from the last one, or after a day; account_id is not a foreign key because the
    -- daemon's own .env keys (env-gemini, env-nous) have readings too and no row in payg_accounts.
    CREATE TABLE payg_readings (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id      TEXT NOT NULL,
      at              TEXT NOT NULL,
      balance_usd     REAL,
      spent_usd       REAL,
      period          TEXT CHECK (period IS NULL OR period IN ('day', 'month')),
      spent_today_usd REAL,
      usage_note      TEXT,
      source          TEXT NOT NULL CHECK (source IN ('api', 'console', 'page')),
      ok              INTEGER NOT NULL CHECK (ok IN (0, 1)),
      code            TEXT
    );
    CREATE INDEX payg_readings_by_account ON payg_readings (account_id, at);
  `,
  },
  {
    name: "060-payg-reading-meters",
    sql: `
    -- Card D3: usage meters as data, so nothing parses a note: [{"window": "rolling", "percent": 30, "resetsAt": "2026-12-08T20:00:00.000Z"}].
    -- Filled by OpenCode Go's usage reader, and later by the page reader (card D2).
    ALTER TABLE payg_readings ADD COLUMN meters TEXT CHECK (meters IS NULL OR json_valid(meters));
  `,
  },
  {
    name: "061-payments-chat",
    sql: `
    -- Card C1: the conversation on the Payments page, kept to its last 500 messages. A user message is stored only after it passed
    -- the redactor; actions (assistant messages only) are proposals as JSON, never done by the message itself.
    CREATE TABLE payments_chat (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      role    TEXT NOT NULL CHECK (role IN ('user', 'onebrowser', 'assistant')),
      text    TEXT NOT NULL,
      actions TEXT CHECK (actions IS NULL OR json_valid(actions)),
      item_id TEXT
    );
    -- The "needs you" items onebrowser has written about: one row each while it is open, so a new act item is told once and its
    -- resolution once.
    CREATE TABLE payments_chat_items (
      item_id     TEXT PRIMARY KEY,
      text        TEXT NOT NULL,
      first_at    TEXT NOT NULL,
      resolved_at TEXT
    );
  `,
  },
  {
    name: "062-payg-plan-readings",
    sql: `
    -- Card D2: what a plan's own account page said, once a day, in the operator's Chrome. Four kinds of figure only: the plan's name,
    -- its renewal date, its usage meters and (for a console) a balance or spend; no page body, no model note, no address. A row is
    -- kept for each page read, good or not (ok 0 and a code), so "signed out" is a reading too. subscription_id is the provider's only
    -- plan, or the one whose name the page gave, else null.
    CREATE TABLE payg_plan_readings (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id         TEXT NOT NULL,
      subscription_id TEXT,
      at              TEXT NOT NULL,
      plan            TEXT,
      renews_on       TEXT,
      usage           TEXT CHECK (usage IS NULL OR json_valid(usage)),
      ok              INTEGER NOT NULL CHECK (ok IN (0, 1)),
      code            TEXT NOT NULL
    );
    CREATE INDEX payg_plan_readings_by_sub ON payg_plan_readings (subscription_id, at);
    CREATE INDEX payg_plan_readings_by_page ON payg_plan_readings (page_id, at);
    -- Each page's last visit and whether it is held: a page that showed keys, or a challenge, is not visited again until the manager rules.
    CREATE TABLE payg_page_state (
      page_id   TEXT PRIMARY KEY,
      last_at   TEXT NOT NULL,
      code      TEXT NOT NULL,
      held_at   TEXT,
      held_why  TEXT
    );
  `,
  },
  {
    name: "063-plan-allowance",
    sql: `
    -- Card D3b: what a plan's allowance looks like, window by window, from a program's own report or from its usage page.
    -- windows is [{window, usedPercent, resetsAt}], extras {resetsBanked?, credits?, creditsOn?}: numbers and words onebrowser made, no page
    -- text. A row is kept for each read, good or not (ok 0 and a code). Nothing writes it yet but the readers of card D2 (widened).
    CREATE TABLE plan_allowance (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL,
      at              TEXT NOT NULL,
      source          TEXT NOT NULL CHECK (source IN ('program', 'page')),
      windows         TEXT NOT NULL CHECK (json_valid(windows)),
      extras          TEXT NOT NULL CHECK (json_valid(extras)),
      ok              INTEGER NOT NULL CHECK (ok IN (0, 1)),
      code            TEXT
    );
    CREATE INDEX plan_allowance_by_sub ON plan_allowance (subscription_id, at);
    -- What he chose for a key whose provider gives no spend by key (Google): let onebrowser read the console, or a billing export.
    -- Only a note for now; nothing acts on it.
    CREATE TABLE payg_choices (
      provider TEXT PRIMARY KEY,
      choice   TEXT NOT NULL CHECK (choice IN ('console', 'export')),
      at       TEXT NOT NULL
    );
  `,
  },
  {
    name: "064-payg-sealed",
    sql: `
    -- Card P3: onebrowser's own record of the sealed copies it has written to bloomwinnow (users/{owner}/bridge/v1/sealed/{account}).
    -- The bridge's user cannot read that collection, so this table is how the daemon knows what is there: a copy is written when no row
    -- says one is, the fingerprint or the kid moved, or shared came back on; deleted (deleted_at set) when shared went off, the account
    -- was removed or it has been unusable for a day. There is no key, no box and no public key in it: a fingerprint, a kid and times.
    -- unusable_since is when a check first found the key refused or out of credit (null while it is not).
    CREATE TABLE payg_sealed (
      account_id     TEXT PRIMARY KEY,
      kid            TEXT NOT NULL,
      fingerprint    TEXT NOT NULL,
      sealed_at      TEXT NOT NULL,
      deleted_at     TEXT,
      deleted_why    TEXT,
      unusable_since TEXT
    );
  `,
  },
  {
    name: "065-payg-spend",
    sql: `
    -- Card P4: the spend bloomwinnow's Functions report, one document per paid call at users/{owner}/bridge/v1/spend/{id}
    -- (contract proposals/payments-profile.md section 8.3), kept here as the daemon's own copy. doc_id is the Firestore document id, so
    -- reading the same document twice changes nothing. day is the call's day in America/New_York, taken once when the row is
    -- written, so a day's sum is one indexed read. There is no key, no prompt and no answer in a row: a model name, token counts and a cost.
    CREATE TABLE payg_spend (
      doc_id        TEXT PRIMARY KEY,
      at            TEXT NOT NULL,
      day           TEXT NOT NULL,
      account_id    TEXT NOT NULL,
      provider      TEXT NOT NULL,
      model         TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cost_usd      REAL NOT NULL,
      cost_from     TEXT NOT NULL CHECK (cost_from IN ('provider', 'estimate')),
      request_id    TEXT NOT NULL,
      step          TEXT NOT NULL,
      seen_at       TEXT NOT NULL
    );
    CREATE INDEX payg_spend_by_account_day ON payg_spend (account_id, day);
    -- Where the last read of the spend collection got to: the newest "at" seen. One row.
    CREATE TABLE payg_spend_cursor (
      id      INTEGER PRIMARY KEY CHECK (id = 1),
      last_at TEXT NOT NULL
    );
  `,
  },
  {
    name: "066-payg-readings-promo",
    sql: `
    -- Card D2 promo: the promotional credits a console page states (Anthropic's "API credit": what is left, of what, and when it expires),
    -- kept as a JSON list on the page reading. Names, dollar amounts and dates only.
    ALTER TABLE payg_readings ADD COLUMN promo TEXT CHECK (promo IS NULL OR json_valid(promo));
  `,
  },
  {
    name: "067-placement-groups",
    sql: `
    -- Front door card F2 (contract proposals/inference-front-door.md section 12.3): which vendor and plan each request of one group
    -- (a bloomwinnow turn id) has been placed on, so no two requests of a group share one, a restart included. A row is ignored once
    -- it is 24 hours old, or released (its candidate ended before an answer, so nothing was answered there); the request path
    -- never deletes one. request_id lets a request's own fall-over to a second candidate of the same vendor stand. Ids and names
    -- only: no prompt, no answer. program_turns keeps the group and the candidates passed over (site and reason, a JSON list).
    CREATE TABLE placement_groups (
      id          INTEGER PRIMARY KEY,
      group_id    TEXT NOT NULL,
      request_id  TEXT NOT NULL,
      vendor      TEXT,
      plan        TEXT NOT NULL,
      placed_at   TEXT NOT NULL,
      released_at TEXT
    );
    CREATE INDEX placement_groups_by_group ON placement_groups (group_id, placed_at);
    ALTER TABLE program_turns ADD COLUMN group_id TEXT;
    ALTER TABLE program_turns ADD COLUMN passed_over TEXT CHECK (passed_over IS NULL OR json_valid(passed_over));
  `,
  },
  {
    name: "068-payg-reading-voids",
    sql: `
    -- Card P1: a reading that a later reading corrected, kept and marked, never deleted or edited. The runway counts the drops
    -- between balance readings, so a misread balance followed by the right one counted as money spent. A void names the reading and
    -- says why in plain words; the runway skips a voided reading, every other view still lists it. Append-only.
    CREATE TABLE payg_reading_voids (
      reading_id INTEGER PRIMARY KEY,
      at         TEXT NOT NULL,
      why        TEXT NOT NULL
    );
    -- The one known: Nous's console page read as a balance the 30-day spend (40.50 here; the figures and times are made up), until the parser was fixed and the next read
    -- gave -0.50. Matched on account, time and balance exactly, so a database without that row gets no void.
    INSERT INTO payg_reading_voids (reading_id, at, why)
      SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'page''s 30-day spend read as balance; corrected at 2026-12-10T00:00:00Z'
      FROM payg_readings
      WHERE account_id IN ('nous-0a0a0a0a', 'env-nous') AND at = '2026-12-09T23:30:00.000Z' AND balance_usd = 40.5;
  `,
  },
  {
    name: "069-seat-site-holds",
    sql: `
    -- Front door card F3: why a web seat's site is passed over by placement, kept so a restart keeps it. A site's sign-in asked for, its own
    -- usage limit, and a check it showed (a challenge). \`until\` is a stated reset, else an hour after (sign-in, limit); a challenge has none
    -- and stands until the operator's own acknowledge of its attention row sets \`cleared_at\`. Rows are updated, never deleted.
    CREATE TABLE seat_site_holds (
      site       TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('signed_out', 'allowance', 'challenge')),
      held_at    TEXT NOT NULL,
      until      TEXT,
      cleared_at TEXT,
      PRIMARY KEY (site, kind)
    );
    -- The group, and the candidates passed over, on the placed turn's own row (ids and names, never text).
    ALTER TABLE seat_turns ADD COLUMN group_id TEXT;
    ALTER TABLE seat_turns ADD COLUMN passed_over TEXT CHECK (passed_over IS NULL OR json_valid(passed_over));
  `,
  },
  {
    name: "070-plan-credit-readings",
    sql: `
    -- Card N1: how a provider's credit divides between what its plan grants each month and what the operator topped up himself (Nous's
    -- billing page: "Subscription credits", "Top-up credits", "Spent this period"). Read from the page, kept per provider, append-only;
    -- the hermes allowance gate reads the newest. Dollar amounts and a time only.
    CREATE TABLE plan_credit_readings (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      provider         TEXT NOT NULL,
      at               TEXT NOT NULL,
      subscription_usd REAL NOT NULL,
      topup_usd        REAL NOT NULL,
      spent_period_usd REAL
    );
    CREATE INDEX plan_credit_readings_by_provider ON plan_credit_readings (provider, at);
  `,
  },
  {
    name: "071-program-allowance-at",
    sql: `
    -- Card A1 (contract program-seats §25): when a program surface's allowance mark was set (the failing turn's time), kept apart from
    -- updated_at, which a sign-in change also moves. An out mark with no \`allowance_until\` (the program named no reset) ends 60 minutes
    -- after this; a row written before this column reads its updated_at as that time.
    ALTER TABLE program_surfaces ADD COLUMN allowance_at TEXT;
  `,
  },
  {
    name: "072-seat-product-owed",
    sql: `
    -- Card G1c (17 December 2026): the product a site's page was found on (chatgpt.com's "Switch mode": ChatGPT | Codex) when it was not
    -- the one our code drives, owed back after a turn or a reading switched it. The same life as seat_restores (p1): the first found is
    -- kept (a later session reads the page where an earlier one left it, and cannot overwrite it), it goes when a put-back reads it, and
    -- the daemon's own put-back counts its tries here. A row apart because a seat_restores row names a model label and its mode.
    CREATE TABLE seat_product_owed (
      site       TEXT PRIMARY KEY,
      product    TEXT NOT NULL,
      owed_since TEXT NOT NULL,
      turn_id    INTEGER,
      tries      INTEGER NOT NULL DEFAULT 0
    );
  `,
  },
  {
    name: "073-program-battery",
    sql: `
    -- Card H8 (17 December 2026; contract program-seats §27): the measured battery on a program surface's models. One row a run (a model
    -- on a battery id, ten turns), with the model's listed rates it was costed at (USD per token) and, once complete, the §27 figures as
    -- JSON; one row a turn, kept for the record (no reply text, only which checks were missed). A run left 'running' by a stopped daemon
    -- is failed at the next start. Only a 'complete' run is published.
    CREATE TABLE program_battery_runs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      surface        TEXT NOT NULL,
      model          TEXT NOT NULL,
      battery        TEXT NOT NULL,
      started_at     TEXT NOT NULL,
      finished_at    TEXT,
      status         TEXT NOT NULL,
      why            TEXT,
      input_rate     REAL NOT NULL,
      output_rate    REAL NOT NULL,
      cache_rate     REAL,
      rates_read_at  TEXT,
      right_n        INTEGER,
      of_n           INTEGER,
      figures        TEXT
    );
    CREATE INDEX program_battery_runs_model ON program_battery_runs (surface, model, id);
    CREATE TABLE program_battery_turns (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id        INTEGER NOT NULL,
      round         INTEGER NOT NULL,
      item          TEXT NOT NULL,
      size          TEXT NOT NULL,
      request_id    TEXT NOT NULL,
      complete      INTEGER NOT NULL,
      ended         TEXT NOT NULL,
      seconds       REAL NOT NULL,
      input_tokens  INTEGER,
      cached_tokens INTEGER,
      output_tokens INTEGER,
      cost_usd      REAL,
      right_n       INTEGER NOT NULL,
      of_n          INTEGER NOT NULL,
      missed        TEXT NOT NULL,
      ended_at      TEXT NOT NULL
    );
    CREATE INDEX program_battery_turns_run ON program_battery_turns (run_id);
  `,
  },
  {
    name: "074-program-battery-skips",
    sql: `
    -- Card H8b (17 December 2026; contract program-seats §27.1, "cost-bounded passes"): a model the battery did not run because, projected at
    -- the lowest token volumes any measured model used, its cost per full-size turn is above the best published one plus the margin. One row
    -- a model on a battery id, with the listed rates it was judged at (a row at other rates is stale) and the figures it was judged on.
    CREATE TABLE program_battery_skips (
      surface    TEXT NOT NULL,
      model      TEXT NOT NULL,
      battery    TEXT NOT NULL,
      input_rate REAL NOT NULL,
      output_rate REAL NOT NULL,
      at         TEXT NOT NULL,
      projected  REAL NOT NULL,
      best       REAL NOT NULL,
      best_se    REAL NOT NULL,
      PRIMARY KEY (surface, model, battery)
    );
  `,
  },
  {
    name: "075-payments-scheme",
    sql: `
    -- Card P4 (payments-profile section 12): the fallback order he saved on the Payments page for bloomwinnow, and a per-month cap on each paid
    -- entry he offers it. The scheme is one row, replaced on each of his Save presses (nothing else writes it); no row means no scheme is published.
    -- tiers is JSON: [{"kind":"sub","plans":[ids]},{"kind":"paid","entry":id}]. A month cap is on the entry, whichever tier names it.
    CREATE TABLE payments_scheme (
      id        INTEGER PRIMARY KEY CHECK (id = 1),
      tiers     TEXT NOT NULL CHECK (json_valid(tiers)),
      crowd_max INTEGER NOT NULL CHECK (crowd_max BETWEEN 1 AND 5),
      set_at    TEXT NOT NULL
    );
    CREATE TABLE payg_month_caps (
      account_id TEXT PRIMARY KEY,
      cap_usd    REAL NOT NULL CHECK (cap_usd > 0),
      set_at     TEXT NOT NULL
    );
  `,
  },
  {
    name: "076-hold-standby-use",
    sql: `
    -- Card R1 (contract multi-node section 11): a node that does not hold an identity may still make its configured keep-alive visits on it,
    -- and every such navigation counts in the identity's one figure. Each one is written here as it is counted (the identity, the count key
    -- of section 11.5, the time in epoch ms) and published in the node's heartbeat as \`standbyUse\`, so the holder adds it to its own counts.
    -- Pruned to a day, which is all any limit looks at. Nothing is written unless \`holds.enabled\`.
    CREATE TABLE hold_standby_use (
      identity TEXT    NOT NULL,
      key      TEXT    NOT NULL,
      at       INTEGER NOT NULL
    );
    CREATE INDEX hold_standby_use_identity ON hold_standby_use (identity, at DESC);
  `,
  },
  {
    name: "077-front-page-index-source-day",
    sql: `
    -- Card W1c (21 December 2026): the start's backfill asks which source and day the index has rows for (and when each was last first-seen). With
    -- only the (day, source, url) key and the (source, url) index that read the whole 100,000-row table: 7 s on a cold disk, in one block of the
    -- event loop. This covers the question: a source's days and their last first-seen are one range of this index, read a source at a time.
    CREATE INDEX front_page_index_source_day ON front_page_index (source, day, first_seen_at);
  `,
  },
  {
    name: "078-home-archive-pause",
    sql: `
    -- Card H1 (contract proposals/home-fetch.md, 21 December 2026): the one stop on the home address's requests to archive.org (a 429, a refused or
    -- dropped connection, three 5xx in a row), kept so a restart does not forget it. One row; the hold document carries the same stop to the other node.
    CREATE TABLE home_archive_pause (
      id     INTEGER PRIMARY KEY CHECK (id = 1),
      until  INTEGER NOT NULL,
      reason TEXT    NOT NULL,
      set_at INTEGER NOT NULL
    );
  `,
  },
  {
    name: "079-home-primary-hosts",
    sql: `
    -- Card H2 (contract proposals/home-fetch.md section 10, 22 December 2026): the home address's requests to a listed primary host (one the googlong
    -- worker child fetches from directly, beside the Archive). A host's stop (a 403, a 429 or a challenge for 24 hours; a refused or dropped connection
    -- or three 5xx in a row for an hour), kept so a restart does not forget it; the hold document carries the same stop to the other node.
    CREATE TABLE home_primary_pause (
      host   TEXT    PRIMARY KEY,
      until  INTEGER NOT NULL,
      reason TEXT    NOT NULL,
      set_at INTEGER NOT NULL
    );
    -- When a host's robots.txt was last answered (any status below 500 that is not a stop), so a fetch is granted only after it, and a restart does
    -- not forget it. One row a host.
    CREATE TABLE home_primary_robots (
      host    TEXT    PRIMARY KEY,
      read_at INTEGER NOT NULL,
      status  INTEGER NOT NULL
    );
  `,
  },
  {
    name: "080-ia-save-memory",
    sql: `
    -- Card SP1c (contract proposals/ia-save.md): what the \`ia_save\` route remembers across a restart. One row a thing: a host the Archive said blocks capture
    -- (kind blocked_host, until = a week), a host that answered the Archive with its own 429 (host_pause, 20 s), an address's captures today (url_day, n
    -- and the local day), and the route's own stop until local midnight (route_stop, key ''). A rejected key is not kept: the keys are read at a restart.
    -- The key of a url_day row is a hash of the address, so no address (and no query) is stored.
    CREATE TABLE ia_save_memory (
      kind  TEXT    NOT NULL,
      key   TEXT    NOT NULL,
      until INTEGER NOT NULL DEFAULT 0,
      n     INTEGER NOT NULL DEFAULT 0,
      day   TEXT    NOT NULL DEFAULT '',
      PRIMARY KEY (kind, key)
    );
  `,
  },
  {
    name: "081-iarchive-loans",
    sql: `
    -- Card AB1d (contract proposals/ia-borrow.md): one row for each loan the \`ia_borrow\` route may have taken, written BEFORE the first click that could borrow, so
    -- that a crash or a restart cannot lose one. State: open (may be on loan), held (kept for a continuation until held_until), unconfirmed (a return was tried and not
    -- confirmed), then the ends: returned, not_taken (nothing was on loan: a clean end), lapsed (the hour ended it). Nothing here is page text, a phrase or a snippet:
    -- the item's identifier, the request's id, times, counts. Rows are never deleted. All times are epoch ms.
    CREATE TABLE iarchive_loans (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      item       TEXT    NOT NULL,
      request    TEXT    NOT NULL,
      state      TEXT    NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      held_until INTEGER NOT NULL DEFAULT 0,
      next_leaf  INTEGER NOT NULL DEFAULT 0,
      wakes      INTEGER NOT NULL DEFAULT 0,
      last_wake  INTEGER NOT NULL DEFAULT 0,
      loud       INTEGER NOT NULL DEFAULT 0,
      ended_at   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX iarchive_loans_state ON iarchive_loans (state);
  `,
  },
  {
    name: "082-first-sign-in",
    sql: `
    -- Card V7: this node's own first sign-in on a profile: when the operator first asked for one here, and when a session of the profile was first seen to work here.
    CREATE TABLE first_sign_in (
      profile    TEXT PRIMARY KEY,
      pressed_at TEXT,
      worked_at  TEXT
    );
  `,
  },
  {
    name: "083-seat-controls-found",
    sql: `
    -- Card P1c (repair): when a reading of the site last found its controls on this node (the prompt box and the model button), kept beside the catalog,
    -- which holds only the latest reading: a node that was signed in once and whose last reading went wrong is not a node that never signed in.
    -- Seeded from the catalogs there are: one whose check found them, or one whose modes a later reading marked not drivable (it was good before).
    CREATE TABLE seat_controls_found (
      site     TEXT PRIMARY KEY CHECK (site IN ('chatgpt.com', 'gemini.google.com', 'claude.ai')),
      found_at TEXT NOT NULL
    );
    INSERT INTO seat_controls_found (site, found_at)
      SELECT site, read_at FROM seat_catalogs
      WHERE (json_extract("check", '$.box') = 1 AND json_extract("check", '$.modelButton') = 1)
         OR EXISTS (SELECT 1 FROM json_each(json_extract("check", '$.modes')) WHERE json_extract(value, '$.box') = 1 AND json_extract(value, '$.modelButton') = 1)
         OR instr(catalog, 'not_drivable') > 0;
  `,
  },
  {
    name: "084-refresh-article",
    sql: `
    -- Card LS2 (contract §14.1): the one recent article address (public, of the site's own host, no query) a library pass's entitlement check was made with, or
    -- would be: this node's own front-page read gave it, or the last holder's document did. A node with no read of its own checks the pass with it.
    CREATE TABLE refresh_article (
      profile TEXT PRIMARY KEY,
      url     TEXT NOT NULL,
      seen_at INTEGER NOT NULL
    );
  `,
  },
  {
    name: "085-challenge-copied-from",
    sql: `
    -- Card AW1 (23 December 2026): a wall another node met, taken in here as a row (card R1), says which node it came from; a wall this node meets itself
    -- clears the mark. A copied wall closes when that node says it is gone. NULL: this node's own.
    ALTER TABLE challenges ADD COLUMN copied_from TEXT;
  `,
  },
  {
    name: "086-unsent-notices",
    sql: `
    -- Card LC2 (23 December 2026): a wall's notice whose send failed waits here too, beside the ones quiet held back, and is tried again until it is sent or
    -- the wall closes. \`unsent\` 1: its own send failed (0: quiet held it back); \`tries\`: the sends that failed; \`next_at\`: not before then. A row whose wall
    -- was abandoned stays: it says the operator was never told of that wall. Only the wall's id and times, never the notice or an address.
    ALTER TABLE deferred_notify ADD COLUMN unsent INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE deferred_notify ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE deferred_notify ADD COLUMN next_at TEXT;
  `,
  },
  {
    name: "087-refresh-hold",
    sql: `
    -- Card LC4 (23 December 2026, contract multi-node §14.1): a pass's last good run (\`ran_at\`, \`next_due\`, \`expires_at\`), which a failed run overwrites in
    -- keepalive_state; the stop that began a renewal held for the operator (\`held_since\`); and the operator's word as another node had it (\`cleared_at\`). ISO times.
    -- Filled from what is known now: the pass's row if its last run was good, else the last good run's own event; and a stop that found the pass granted elsewhere.
    CREATE TABLE refresh_hold (
      profile    TEXT PRIMARY KEY,
      ran_at     TEXT,
      next_due   TEXT,
      expires_at TEXT,
      held_since TEXT,
      cleared_at TEXT
    );
    INSERT INTO refresh_hold (profile, ran_at, next_due, expires_at, held_since)
      SELECT k.profile,
        CASE WHEN k.last_result = 'ok' THEN k.last_at
          ELSE (SELECT MAX(e.at) FROM events e WHERE e.profile = k.profile AND e.type = 'refresh.completed' AND e.level = 'info') END,
        CASE WHEN k.last_result = 'ok' THEN k.next_at END,
        CASE WHEN k.last_result = 'ok' THEN k.expires_at END,
        COALESCE(
          (SELECT MAX(e.at) FROM events e WHERE e.profile = k.profile AND e.type = 'refresh.completed' AND e.level = 'warn'
            AND e.msg LIKE '%bcpl''s own WSJ sign-in does not carry it%' AND e.msg LIKE '%renewal held from now%'),
          (SELECT MAX(e.at) FROM events e WHERE e.profile = k.profile AND e.type = 'refresh.completed' AND e.level = 'warn'
            AND e.msg LIKE '%bcpl''s own WSJ sign-in does not carry it%'))
      FROM keepalive_state k WHERE k.mode = 'recipe';
  `,
  },
  {
    name: "088-wall-clearings",
    sql: `
    -- Card WL1 (23 December 2026, contract multi-node §11.6b): a wall this node held only as a copy of another node's, or a seat's check or long-run stop, and
    -- that was closed here by a real event (a navigation that passed, or the operator's own look). The record goes into the hold document, so the node that met
    -- the wall closes its own row on it when it returns. \`wall\` is the pause's key, \`detected_at\` the wall's own time (epoch ms), \`at\` when it was cleared
    -- here (epoch ms). Kept 14 days.
    CREATE TABLE wall_clearings (
      identity    TEXT NOT NULL,
      met_on      TEXT NOT NULL,
      wall        TEXT NOT NULL,
      detected_at INTEGER NOT NULL,
      at          INTEGER NOT NULL,
      how         TEXT NOT NULL,
      by_node     TEXT NOT NULL,
      PRIMARY KEY (identity, met_on, wall, detected_at, by_node)
    );
  `,
  },
  {
    name: "089-refresh-hold-local",
    sql: `
    -- Card RF1 (23 December 2026, contract multi-node §14.1): a hold about this node's own session (a teaser inside the pass, no hand-off run). It is kept apart from
    -- \`held_since\`, is never told in the hold document and is ended only by a good run made on this node or by the operator's word.
    ALTER TABLE refresh_hold ADD COLUMN local_held_since TEXT;
  `,
  },
  {
    name: "090-last-good",
    sql: `
    -- Card QF1 (23 December 2026): when each thing that is watched last gave a good result (\`good_at\`), moved forward only; its first try known, for one that never did;
    -- \`began_at\`, when it was first seen to be failing for longer than its rhythm allows; \`said_at\`, when the operator was told, once. \`identity\` is the hold it goes with
    -- to another node (NULL: this machine's own). ISO times. Many rows it is read from keep only their last try, so once a thing fails its last good time is gone there.
    CREATE TABLE last_good (
      kind     TEXT NOT NULL,
      name     TEXT NOT NULL,
      identity TEXT,
      good_at  TEXT,
      first_at TEXT,
      began_at TEXT,
      said_at  TEXT,
      PRIMARY KEY (kind, name)
    );
  `,
  },
  {
    name: "091-catalog-taken",
    sql: `
    -- Card CT1 (24 December 2026, contract multi-node §14.4): the catalog in use was read on another node and taken over with the readings job: {by, readAt, catalog (what
    -- crossed, passed on unchanged), differsAt? (a turn here found the page otherwise)}. NULL: read here. \`read_at\` and "check" stay this node's own reading's.
    ALTER TABLE seat_catalogs ADD COLUMN taken TEXT CHECK (taken IS NULL OR json_valid(taken));
  `,
  },
  {
    name: "092-battery-taken",
    sql: `
    -- Card BT1 (23 December 2026, contract program-seats §27): one machine measures (the holder of job-seats-reading) and the figures go with that job's state. A run
    -- taken over from the other machine is a complete run here with \`taken\` = {by, at} (NULL: measured here); a skip carries the read time of the rates cache it was
    -- judged from; the lowest volumes the other machine's turns used are kept per item, so cannotWin judges the same on both. Nothing here is a turn's text.
    ALTER TABLE program_battery_runs ADD COLUMN taken TEXT CHECK (taken IS NULL OR json_valid(taken));
    ALTER TABLE program_battery_skips ADD COLUMN rates_read_at TEXT;
    CREATE TABLE program_battery_volumes (
      surface  TEXT NOT NULL,
      battery  TEXT NOT NULL,
      item     TEXT NOT NULL,
      size     TEXT NOT NULL,
      uncached INTEGER NOT NULL,
      cached   INTEGER NOT NULL,
      output   INTEGER NOT NULL,
      by       TEXT NOT NULL,
      PRIMARY KEY (surface, battery, item, size)
    );
  `,
  },
  {
    name: "093-payments-chat-cut",
    sql: `
    -- Card PC1 (24 December 2026, contract multi-node §14.3a): where this node's own conversation stops and the carried one begins. At the first export or take-in on a node whose own
    -- rows are not the record (any but the mini), cut_id is the newest message's row number then and cut_items the notices it then had: what such a node raised while it did not hold
    -- the job is neither written into the state nor listed as told. Nothing is deleted from payments_chat or payments_chat_items.
    CREATE TABLE payments_chat_cut (
      id     INTEGER PRIMARY KEY CHECK (id = 1),
      cut_id INTEGER NOT NULL,
      at     TEXT NOT NULL
    );
    CREATE TABLE payments_chat_cut_items (
      item_id TEXT PRIMARY KEY
    );
  `,
  },
  {
    name: "094-notice-told",
    sql: `
    -- Card ON1 (24 December 2026, contract multi-node section 11.6e): when a wall's notice was sent, kept after its deferred_notify row is gone, so that the hold document can say
    -- "told" (toldAt) and a machine that takes the wall over does not send it again. subject is a challenge id. Rows older than 60 days are dropped when one is written.
    CREATE TABLE notice_told (
      subject TEXT PRIMARY KEY,
      told_at TEXT NOT NULL
    );
  `,
  },
  {
    name: "095-quiet-shared",
    sql: `
    -- Card QM1 (24 December 2026, contract multi-node §14.9): the node the press was made on (NULL: this one, before the card). The row is kept when quiet
    -- is ended early, with \`until\` = \`asked_at\`, so a press made earlier elsewhere can't start it again.
    ALTER TABLE quiet ADD COLUMN pressed_on TEXT;
    -- A profile whose breaker opened during quiet: its notice is owed when quiet ends, if the breaker is still open then. \`tries\` and \`next_at\` as in deferred_notify.
    CREATE TABLE quiet_resting (
      profile TEXT PRIMARY KEY,
      at      TEXT NOT NULL,
      tries   INTEGER NOT NULL DEFAULT 0,
      next_at TEXT
    );
  `,
  },
  {
    name: "096-level-refused",
    sql: `
    -- Card ML1 (24 December 2026, contract program-seats section 30): a model a turn was refused as unknown or not on the plan, by surface and model, kept across a restart so that a level
    -- that moved to a newer version of its line does not move to it again. program_version is the installed program's version when it was refused (null: not known); the refusal
    -- counts only while the program's version is the same, since an update may make the model known. No text of the refusal is kept, only its kind.
    CREATE TABLE level_refused (
      surface TEXT NOT NULL,
      model TEXT NOT NULL,
      reason TEXT NOT NULL,
      program_version TEXT,
      refused_at TEXT NOT NULL,
      PRIMARY KEY (surface, model)
    );
  `,
  },
  {
    name: "097-page-state-node",
    sql: `
    -- Card NC1 (the Linux worker's reading, 24 December 2026): the name of the node that made the visit a page state records ("mini" for a daemon with no node name). A state taken in from another node
    -- carries that node's name; a row with none (made before this) is nobody's own, so a visit another machine made is never taken for this one's.
    ALTER TABLE payg_page_state ADD COLUMN node TEXT;
  `,
  },
  {
    name: "098-redeem-pressed",
    sql: `
    -- Card WR3 (25 December 2026, contract multi-node section 14.1): when a redeem control was pressed (written just before the press) and nothing since has said whether it took. Cleared by the
    -- next good run or by an end that has moved. Told in the hold document as \`redeemPressedAt\`. Nullable and additive; nothing is read from older rows.
    ALTER TABLE refresh_hold ADD COLUMN redeem_pressed_at TEXT;
    -- Card WR1 (repair 6, the Linux worker's reading): the pass's end known when this node's own hold (local_held_since) began, so that a new pass made elsewhere, told first with the old good run's
    -- time and then confirmed, still ends that hold (the end is compared with this one, not with the end the first telling raised). Empty (a hold begun before this) = the end known now.
    ALTER TABLE refresh_hold ADD COLUMN local_held_end TEXT;
  `,
  },
  {
    name: "099-recipe-version",
    sql: `
    -- What a recipe is, for re-arming a sign-in, was a hash of its file and is now a version its writer raises. An identity recorded before never matches one
    -- of the new kind, so every site with a failed or unfinished attempt would be sent the credentials once more, one that ended at a CAPTCHA or a code
    -- among them (the old build recorded those as failed). With no identity an attempt is not re-armed by a recipe; \`.env\` and the owner's own sign-in do as before.
    UPDATE sign_in_attempts SET recipe_identity = NULL;
  `,
  },
  {
    name: "100-home-archive-hand-stop",
    sql: `
    -- 27 December 2026: a stop on archive.org set by hand on another node (\`archive_not_before\`), kept beside the Archive's own (\`home_archive_pause\`) and no longer in its place: lifting
    -- the one must not end the other. One row; \`until\` 0 once it is over. A copy an older build kept in \`home_archive_pause\` is read from there and written here at the first use.
    CREATE TABLE home_archive_hand_stop (
      id     INTEGER PRIMARY KEY CHECK (id = 1),
      until  INTEGER NOT NULL,
      reason TEXT    NOT NULL,
      set_at INTEGER NOT NULL
    );
  `,
  },
  {
    name: "101-program-turns-unkept",
    sql: `
    -- Contract program-seats §37: the turns of requests with \`keep: false\` whose leavings aren't removed yet, so that a daemon that stopped in the middle removes them at its next start. A row goes
    -- once that is done. No text: the turn's row, whether it went by the audio route (\`audio\`) or the program itself (\`program\`), and the program's own id for the conversation, once it said one.
    CREATE TABLE program_turns_unkept (
      turn_id INTEGER PRIMARY KEY REFERENCES program_turns(id),
      way     TEXT NOT NULL,
      session TEXT
    );
  `,
  },
  {
    name: "102-plan-credit-granted",
    sql: `
    -- What the plan gave this period, where the billing page states it ("provided this period"). Spent this period counts the top-up too, so it can't be worked out from
    -- the other figures once the plan's credit is gone. Empty: not stated, or read before this.
    ALTER TABLE plan_credit_readings ADD COLUMN granted_usd REAL;
  `,
  },
];
