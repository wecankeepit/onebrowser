/**
 * The attention box made plain (plan 29 October 2026): a make's walls on anon
 * acknowledged by the daemon when the sweep gives up on them, and every row's
 * `ask` — what happened, whether it is over, and what its buttons do.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store, type Challenge, type DetectedDuring } from "../src/store/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { assemblyReadOptions } from "../src/bmoretgif/assemble.ts";
import { challengeAsk, dayOf, otherAsk, type ChallengeFacts } from "../src/api/attention-ask.ts";
import type { AttentionItem } from "../src/api/status.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const logger = pino({ level: "silent" });
let registry: Registry;

beforeEach(() => {
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

const DAY_AND_AN_HOUR = 25 * 60 * 60_000;
const raise = (id: string, profile: string, during: DetectedDuring, kind: Challenge["kind"] = "captcha", agoMs = DAY_AND_AN_HOUR) =>
  registry.store.insertChallenge({
    id,
    profile,
    kind,
    url: profile === "anon" ? "https://www.eventbrite.com/e/a-night-of-songs-1234" : "https://myaccount.nytimes.com/auth/login",
    title: "",
    detected_at: new Date(Date.now() - agoMs).toISOString(),
    detected_during: during,
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
  });

describe("a one-off read's wall on anon", () => {
  it("is a make's: every read of a make says so, unless it was sent as an investigation", () => {
    expect(assemblyReadOptions()).toMatchObject({ during: "assembly" });
    expect(assemblyReadOptions({ pictures: { max: 1 } as never })).toMatchObject({ during: "assembly" });
    expect(assemblyReadOptions({ during: "investigation" })).toMatchObject({ during: "investigation" });
  });

  it("is acknowledged by the daemon when the sweep gives up on it, kept in the store and the events", async () => {
    raise("ch_make", "anon", "assembly");
    raise("ch_look", "anon", "investigation");
    raise("ch_session", "anon", "session");
    raise("ch_subs", "nytimes", "assembly", "login");
    const result = await new MaintenanceScheduler({ registry, logger }).tick();

    expect(result.challenges_abandoned.sort()).toEqual(["ch_look", "ch_make", "ch_session", "ch_subs"]);
    expect(result.challenges_acknowledged.sort()).toEqual(["ch_look", "ch_make"]);
    const left = registry.status().attention.map((item) => item.id).sort();
    // A subscription profile's wall stays until the owner dismisses it; so does anon's own session's.
    expect(left).toEqual(["ch_session", "ch_subs"]);
    expect(registry.store.challenge("ch_make")).toMatchObject({ resolution: "abandoned", acknowledged_at: expect.any(String) });
    const said = registry.status().events.filter((e) => e.type === "attention.acknowledged").map((e) => e.msg);
    expect(said).toEqual(
      expect.arrayContaining([
        "challenge ch_make acknowledged by the daemon: a bmoreTGIF make's read met it on anon, which nobody clears",
        "challenge ch_look acknowledged by the daemon: an investigation met it on anon, which nobody clears",
      ]),
    );
  });

  it("is a make's when the navigation watch raised it during a make's read, and acknowledged by the sweep (run 43's Etix 403)", async () => {
    // fetch-page announces the read; the watch, which sees the navigation and not who made it, raises "session".
    const withdraw = registry.noteReadNavigation("anon", "https://www.etix.com/ticket/p/44726228/monster-madness", "assembly");
    const watched = registry.raiseChallenge({ profile: "anon", kind: "unknown", url: "https://www.etix.com/ticket/p/44726228/monster-madness", reason: "HTTP 403, not otherwise classified", during: "session" });
    expect(watched.detected_during).toBe("assembly");
    // Its redirect on the same site is the read's too (run 38's Union Craft event page to /visit).
    const visit = registry.noteReadNavigation("anon", "https://unioncraftbrewing.com/events/creekside-meetup", "assembly");
    expect(registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.unioncraftbrewing.com/visit", reason: "reCAPTCHA", during: "session" }).detected_during).toBe("assembly");
    visit();
    // Another site, another profile, or a raise that says why itself: not the read's.
    expect(registry.raiseChallenge({ profile: "anon", kind: "unknown", url: "https://other.example.test/x", reason: "HTTP 403", during: "session" }).detected_during).toBe("session");
    expect(registry.raiseChallenge({ profile: "nytimes", kind: "unknown", url: "https://www.etix.com/ticket/p/1", reason: "HTTP 403" }).detected_during).toBe("session");
    withdraw();
    // Withdrawn when the read is done: a later sighting is the watch's own.
    expect(registry.raiseChallenge({ profile: "anon", kind: "rate_limit", url: "https://www.etix.com/ticket/p/2", reason: "HTTP 429" }).detected_during).toBe("session");

    // Acknowledged on raise, so the sweep abandons it a day later without acknowledging it twice.
    expect(watched.acknowledged_at).toEqual(expect.any(String));
    expect(registry.status().attention.map((item) => item.id)).not.toContain(watched.id);
    const result = await new MaintenanceScheduler({ registry, logger }).tick(Date.now() + DAY_AND_AN_HOUR);
    expect(result.challenges_abandoned).toContain(watched.id);
    expect(result.challenges_acknowledged).not.toContain(watched.id);
  });

  it("is acknowledged as it is raised, a watcher's 403 and fetch-page's CAPTCHA alike; a subs profile's and a keep-alive's are not (30 October 2026)", () => {
    const url = "https://www.etix.com/ticket/p/44726228/monster-madness";
    const withdraw = registry.noteReadNavigation("anon", url, "assembly");
    const watched = registry.raiseChallenge({ profile: "anon", kind: "unknown", url, reason: "HTTP 403, not otherwise classified", during: "session" });
    const fetched = registry.recordInterstitial({ profile: "anon", kind: "captcha", url: "https://dice.fm/event/x", reason: "a bot check outside a login form (reCAPTCHA)", during: "assembly" }).challenge;
    withdraw();
    const looked = registry.raiseChallenge({ profile: "anon", kind: "cf_challenge", url: "https://www.thedailyrecord.com/", reason: "Cloudflare", during: "investigation" });
    const subs = registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: "https://www.nytimes.com/x", reason: "reCAPTCHA", during: "assembly" });
    const subsWatched = (() => {
      const done = registry.noteReadNavigation("nytimes", "https://www.nytimes.com/y", "assembly");
      try {
        return registry.raiseChallenge({ profile: "nytimes", kind: "unknown", url: "https://www.nytimes.com/y", reason: "HTTP 403", during: "session" });
      } finally {
        done();
      }
    })();
    const kept = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.kept-site.test/", reason: "reCAPTCHA", during: "keepalive" });
    const probed = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.probed-site.test/", reason: "reCAPTCHA", during: "probe" });

    for (const challenge of [watched, fetched, looked]) {
      expect(challenge.acknowledged_at).toEqual(expect.any(String));
      expect(registry.store.challenge(challenge.id)).toMatchObject({ acknowledged_at: expect.any(String), resolved_at: null });
    }
    for (const challenge of [subs, subsWatched, kept, probed]) expect(registry.store.challenge(challenge.id)?.acknowledged_at).toBeNull();
    // Shown nowhere but the events and the make's count: out of the box, and no phone rung for them.
    expect(registry.status().attention.map((item) => item.id).sort()).toEqual([subs.id, subsWatched.id, kept.id, probed.id].sort());
    const events = registry.status().events;
    expect(events.filter((e) => e.type === "attention.acknowledged").map((e) => e.msg).sort()).toEqual(
      [
        `challenge ${watched.id} acknowledged by the daemon on raise: a bmoreTGIF make's read met it on anon, which nobody clears`,
        `challenge ${fetched.id} acknowledged by the daemon on raise: a bmoreTGIF make's read met it on anon, which nobody clears`,
        `challenge ${looked.id} acknowledged by the daemon on raise: an investigation met it on anon, which nobody clears`,
      ].sort(),
    );
    expect(events.filter((e) => e.type === "challenge.detected")).toHaveLength(7);
    // Still open, so the site stays walled until a clean read or the 24 h abandon.
    expect(registry.store.openChallenges("anon").map((c) => c.id)).toEqual(expect.arrayContaining([watched.id, fetched.id, looked.id]));
    expect(registry.store.challengesSince(new Date(Date.now() - 60_000).toISOString())).toHaveLength(7);
  });

  /** Run 48, 30 October 2026: the make's first YouTube trailer search sent to Google's /sorry, another site. */
  it("is a make's when a trailer search the make announced is sent to Google's /sorry on another site, and acknowledged on raise", () => {
    const search = "https://www.youtube.com/results?search_query=Boooo%20Springsteen%20and%20the%20Eeeek%20Street%20Band";
    const sorry = (target: string) => `https://www.google.com/sorry/index?continue=${encodeURIComponent(target)}&q=EgQx`;
    const withdraw = registry.noteReadNavigation("anon", search, "assembly");
    const watched = registry.raiseChallenge({ profile: "anon", kind: "rate_limit", url: sorry(search), reason: "navigated to a /sorry/ interstitial", during: "session" });
    withdraw();
    expect(watched).toMatchObject({ detected_during: "assembly", acknowledged_at: expect.any(String) });
    expect(registry.status().attention.map((item) => item.id)).not.toContain(watched.id);

    // A consumer's Google search sent there, with no read announced: the watch's own, and it stays in the box.
    const consumer = registry.raiseChallenge({ profile: "anon", kind: "rate_limit", url: sorry("https://www.google.com/search?q=x"), reason: "navigated to a /sorry/ interstitial", during: "session" });
    // (The same wall as the first, one row per site: the earlier row answers.)
    expect(consumer.id).toBe(watched.id);
    registry.resolveChallengeAs(watched.id, "auto", "test");
    const other = registry.raiseChallenge({ profile: "anon", kind: "rate_limit", url: sorry("https://www.google.com/search?q=y"), reason: "navigated to a /sorry/ interstitial", during: "session" });
    expect(other).toMatchObject({ detected_during: "session", acknowledged_at: null });
    // Another profile's sighting of that /sorry is not anon's read.
    const announce = registry.noteReadNavigation("anon", search, "assembly");
    expect(registry.raiseChallenge({ profile: "nytimes", kind: "rate_limit", url: sorry(search), reason: "x", during: "session" }).detected_during).toBe("session");
    announce();
  });

  it("is acknowledged when a read's announcement upgrades a watcher's row it met first", () => {
    const url = "https://www.unioncraftbrewing.com/visit";
    const first = registry.raiseChallenge({ profile: "anon", kind: "captcha", url, reason: "reCAPTCHA", during: "session" });
    expect(first.acknowledged_at).toBeNull();
    const again = registry.raiseChallenge({ profile: "anon", kind: "captcha", url, reason: "reCAPTCHA", during: "assembly" });
    expect(again).toMatchObject({ id: first.id, detected_during: "assembly", acknowledged_at: expect.any(String) });
    expect(registry.status().attention.map((item) => item.id)).not.toContain(first.id);
  });

  it("is left alone before the day is out", async () => {
    raise("ch_young", "anon", "assembly", "captcha", 60 * 60_000);
    expect((await new MaintenanceScheduler({ registry, logger }).tick()).challenges_acknowledged).toEqual([]);
    expect(registry.status().attention.map((item) => item.id)).toEqual(["ch_young"]);
  });
});

const ON = "2026-10-21T14:00:00.000Z";
const facts = (over: Partial<ChallengeFacts["challenge"]> = {}, rest: Partial<Omit<ChallengeFacts, "challenge">> = {}): ChallengeFacts => ({
  challenge: { kind: "login", url: "https://accounts.google.com/v3/signin", detected_at: ON, detected_during: "keepalive", resolved_at: null, resolution: null, ...over },
  profileClass: "subs",
  recipe: null,
  attempt: null,
  ...rest,
});

describe("each row's ask", () => {
  const day = dayOf(ON);

  it("asks the owner to sign in themselves on a lapsed session, and says what the recipe did", () => {
    expect(challengeAsk({ profile: "google", action: "takeover" }, facts())).toBe(
      `Open: accounts.google.com asked the google profile to sign in on ${day}. Take over opens the live view: sign in yourself, then press Done there. Resolved says it is done, if you already have.`,
    );
    expect(challengeAsk({ profile: "bcpl", action: "takeover" }, facts({ url: "https://sso.accounts.dowjones.com/login" }, { recipe: "bcpl-wsj", attempt: { outcome: "failed" } }))).toBe(
      `Open: sso.accounts.dowjones.com asked the bcpl profile to sign in on ${day} and its sign-in recipe (bcpl-wsj) tried once and could not. Take over opens the live view: sign in yourself, then press Done there. Resolved says it is done, if you already have.`,
    );
    expect(challengeAsk({ profile: "aeon", action: "takeover" }, facts({ url: "https://aeon.co/" }, { recipe: "aeon" }))).toContain("(its sign-in recipe, aeon, tries once by itself first)");
  });

  it("says a row the sweep gave up on is over, and that Dismiss hides it", () => {
    const ask = challengeAsk(
      { profile: "anon", action: "acknowledge" },
      facts({ kind: "captcha", url: "https://www.eventbrite.com/e/1", detected_during: "assembly", resolved_at: "2026-10-22T15:00:00.000Z", resolution: "abandoned" }, { profileClass: "anon" }),
    );
    expect(ask).toBe(
      `Over: a CAPTCHA met on an anonymous read of eventbrite.com on ${day} during a bmoreTGIF make; the daemon gave up on it on ${dayOf("2026-10-22T15:00:00.000Z")}, a day later, so nothing waits on it. Dismiss hides this row.`,
    );
    expect(challengeAsk({ profile: "nytimes", action: "acknowledge" }, facts({ resolved_at: "2026-10-22T15:00:00.000Z", resolution: "human" }))).toMatch(/^Over: .*; it was cleared, so nothing waits on it\. Dismiss hides this row\.$/);
  });

  it("says an investigation's wall needs nobody, and what each of its three buttons does", () => {
    const ask = challengeAsk({ profile: "anon", action: "acknowledge" }, facts({ kind: "cf_challenge", url: "https://www.thedailyrecord.com/", detected_during: "investigation" }, { profileClass: "anon" }));
    expect(ask).toBe(
      `Open: a Cloudflare check met on an anonymous read of thedailyrecord.com on ${day}, where the daemon was sent to look; nobody needs to clear it, but the profile refuses new sessions while it stands. Nobody can clear this closes it; Dismiss hides this row and leaves it open; Look shows the page.`,
    );
  });

  it("words a check, a rate limit and an unrecognised page by what can be done about each", () => {
    expect(challengeAsk({ profile: "anon", action: "takeover" }, facts({ kind: "captcha", url: "https://x.example/", detected_during: "session" }, { profileClass: "anon" }))).toBe(
      `Open: a CAPTCHA met on an anonymous read of x.example on ${day}; the daemon never answers one. Take over opens the live view: clear it yourself, then press Done there. Resolved says it is already through. Nobody signs in to anon: if the read is not worth it, leave it, and the daemon gives up after a day.`,
    );
    expect(challengeAsk({ profile: "nytimes", action: "takeover" }, facts({ kind: "rate_limit", url: "https://www.nytimes.com/", detected_during: "session" }))).toBe(
      `Open: a rate limit met on the nytimes profile at nytimes.com on ${day}; there is nothing to do but wait. Take over opens the live view to look; Resolved says the site reads again.`,
    );
    expect(challengeAsk({ profile: "nytimes", action: "takeover" }, facts({ kind: "unknown", url: "", detected_during: "session" }))).toBe(
      `Open: something the daemon did not recognise met on the nytimes profile at a site on ${day}. Take over opens the live view to look: press Done there once it shows the site. Resolved says it already does.`,
    );
  });

  const item = (over: Partial<AttentionItem>): AttentionItem => ({
    id: "x",
    type: "breaker",
    profile: "anon",
    since: ON,
    action: "acknowledge",
    kind: null,
    url: null,
    live_url: null,
    until: null,
    ask: "",
    resolved_at: null,
    resolution: null,
    detected_during: null,
    ...over,
  });

  it("words the breaker, engine, focus and crash-loop rows by their own buttons", () => {
    expect(otherAsk(item({ type: "breaker", action: "close_breaker", until: "2026-10-21T17:30:00.000Z" }))).toMatch(
      /^The anon profile's breaker opened after repeated walls, and nothing is read on it until it closes, by itself, at \d\d:\d\d on .+\. Press Close breaker only once whatever tripped it is fixed\.$/,
    );
    expect(otherAsk(item({ type: "engine", detail: "no result links on the page" }), { engine: "google" })).toBe(
      `The google engine on anon has not read its results page since ${day} (no result links on the page). Nothing for you to do: it is for whoever maintains the parsers. Press Acknowledge to clear this row until it breaks again.`,
    );
    expect(otherAsk(item({ type: "focus", detail: "focus was taken back from you 10 times on anon. If you are signing in, press Hand off first — that is the path this daemon leaves alone." }))).toMatch(/Hand off first .* Press Acknowledge to clear this row until it happens again\.$/);
    expect(otherAsk(item({ type: "crashloop" }))).toBe(`The anon profile's Chrome kept crashing on ${day} and is no longer restarted by itself. Press Restart on its card when you want it back, and Acknowledge to clear this row.`);
  });

  it("is on every row the status carries, with a challenge's ending and reader beside it", async () => {
    raise("ch_open", "nytimes", "keepalive", "login", 60 * 60_000);
    raise("ch_over", "anon", "session", "captcha");
    await new MaintenanceScheduler({ registry, logger }).tick();
    const rows = registry.status().attention;
    expect(rows.find((r) => r.id === "ch_open")).toMatchObject({
      action: "takeover",
      resolved_at: null,
      resolution: null,
      detected_during: "keepalive",
      ask: expect.stringMatching(/^Open: myaccount\.nytimes\.com asked the nytimes profile to sign in on .+\. Take over/),
    });
    // Over and asked of nobody now arrive apart: the page says "Over" from resolved_at.
    expect(rows.find((r) => r.id === "ch_over")).toMatchObject({ action: "acknowledge", resolved_at: expect.any(String), resolution: "abandoned", detected_during: "session", ask: expect.stringMatching(/^Over: a CAPTCHA met on an anonymous read of eventbrite\.com/) });
  });
});
