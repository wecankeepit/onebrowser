import { beforeEach, describe, expect, it } from "vitest";
import {
  describeChallenge,
  handlerFor,
  handlerNames,
  liveViewUrl,
  NotifyHandler,
  registerHandler,
  type ChallengeHandler,
} from "../src/challenge/handler.ts";
import { declinedBefore, recentlyWarned, shouldNotify, RECENT_WALL_MS } from "../src/challenge/handler.ts";
import { DisabledNotifier, NotifyError, type Notifier, type Notification } from "../src/notify/index.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry, HUMAN_WINDOW_MS, pathOf } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { Challenge } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const challenge = (over: Partial<Challenge> = {}): Challenge => ({
  id: "ch_1",
  profile: "nytimes",
  kind: "login",
  url: "https://myaccount.nytimes.com/auth/login",
  title: "Log in",
  detected_at: new Date().toISOString(),
  detected_during: "keepalive",
  session_id: null,
  handler: "notify",
  resolved_at: null,
  resolution: null,
  resolve_seconds: null,
  acknowledged_at: null,
  ...over,
});

describe("where a breaker notification points", () => {
  /**
   * The dashboard, not the live view. A resting profile is something to look at
   * rather than drive: the Close breaker action is on the dashboard, and the
   * attention row there links to the live view for anyone who does want to
   * watch. A challenge is the opposite — it needs a thumb on the screen — which
   * is why that one points at the live view.
   */
  it("is the dashboard root", async () => {
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const sent: Notification[] = [];
    registry.setNotifier({ name: "test", async send(n) { sent.push(n); } });

    for (let i = 0; i < 3; i += 1) {
      registry.recordInterstitial({
        profile: "nytimes",
        kind: "captcha",
        url: "https://www.nytimes.com/",
        reason: "a captcha",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));

    const resting = sent.find((n) => n.title.includes("is resting"));
    expect(resting).toBeDefined();
    expect(resting!.url).toBe(parseConfig(configYaml()).daemon.dashboard_url);
    expect(resting!.url).not.toContain("/live/");
  });
});

describe("the handler registry", () => {
  it("has notify, which is the only handler in v1", () => {
    expect(handlerNames()).toEqual(["notify"]);
    expect(handlerFor("notify")).toBeInstanceOf(NotifyHandler);
  });

  it("does not invent a handler for a name it does not know", () => {
    expect(handlerFor("carrier-pigeon")).toBeUndefined();
  });

  it("gives a handler what it needs to act, including a way to resolve", async () => {
    // "handler" is the resolution nothing else can produce.
    const seen: string[] = [];
    registerHandler({
      name: "test-resolver",
      async handle(_c, ctx) {
        expect(ctx.store).toBeDefined();
        expect(ctx.profile.id).toBe(SUBS_PROFILE.id);
        expect(ctx.cdp).toBeNull();
        ctx.resolve("handler");
        seen.push("ran");
      },
    });

    const { ctx, resolutions } = context(new DisabledNotifier());
    await handlerFor("test-resolver")!.handle(challenge(), ctx);
    expect(seen).toEqual(["ran"]);
    expect(resolutions).toEqual(["handler"]);
  });

  it("takes another one by name", () => {
    const seen: Challenge[] = [];
    const handler: ChallengeHandler = {
      name: "test-handler",
      async handle(c) {
        seen.push(c);
      },
    };
    registerHandler(handler);
    expect(handlerFor("test-handler")).toBe(handler);
    expect(seen).toEqual([]);
  });
});

describe("liveViewUrl", () => {
  it("resolves against the configured dashboard URL", () => {
    expect(liveViewUrl("http://100.101.102.103:7700/ui/", "nytimes")).toBe(
      "http://100.101.102.103:7700/ui/live/nytimes",
    );
    expect(liveViewUrl("http://host:7700/ui", "ft")).toBe("http://host:7700/ui/live/ft");
  });

  it("falls back to a relative path when the config URL is unusable", () => {
    expect(liveViewUrl("not a url", "anon")).toBe("/ui/live/anon");
  });
});

describe("describeChallenge", () => {
  it("says what happened in words a phone notification can carry", () => {
    expect(describeChallenge(challenge()).title).toBe("onebrowser: nytimes needs a sign-in");
    expect(describeChallenge(challenge({ kind: "captcha" })).title).toContain("hit a captcha");
    // A rehearsal says so, rather than telling the owner their subscription
    // needs a sign-in when it does not.
    expect(describeChallenge(challenge({ detected_during: "rehearsal" })).title).toBe(
      "onebrowser: rehearsal on nytimes",
    );
    expect(describeChallenge(challenge({ kind: "rate_limit" })).title).toContain("rate limited");
    expect(describeChallenge(challenge({ kind: "cf_challenge" })).title).toContain("Cloudflare");
  });
});

const SUBS_PROFILE = parseConfig(configYaml()).profiles.find((p) => p.class === "subs")!;
const ANON_PROFILE = parseConfig(configYaml()).profiles.find((p) => p.class === "anon")!;

function context(
  notifier: Notifier,
  profile: ResolvedProfile = SUBS_PROFILE,
  operatorWatching = false,
) {
  const events: Array<{ type: string; msg: string }> = [];
  const resolutions: string[] = [];
  const store = new Store(":memory:");
  return {
    events,
    resolutions,
    store,
    ctx: {
      profile,
      cdp: null,
      notifier,
      store,
      dashboardUrl: "http://100.101.102.103:7700/ui/",
      operatorWatching,
      record: (event: { level: string; type: string; msg: string }) =>
        events.push({ type: event.type, msg: event.msg }),
      resolve: (resolution: string) => resolutions.push(resolution),
    },
  };
}

describe("the notify handler", () => {
  it("sends one notification with a deep link to the live view", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx } = context(notifier);
    await new NotifyHandler().handle(challenge(), ctx);

    expect(notifier.suppressed).toHaveLength(1);
    /**
     * The deep link carries the challenge, M25.
     *
     * A notification is somebody being told about a wall, and tapping it is
     * them coming for that wall — the one case where the live view should put
     * the page back if a restart took the tab. Without the id on the link the
     * daemon cannot tell that tap from any other connection, so the reopen
     * fired for all of them and any attach navigated the profile.
     */
    expect(notifier.suppressed[0]!.url).toBe(
      `http://100.101.102.103:7700/ui/live/nytimes?challenge=${challenge().id}`,
    );
    // Disabled means the dashboard still shows what would have gone out.
    expect(events).toEqual([
      { type: "notify.suppressed", msg: "onebrowser: nytimes needs a sign-in" },
    ]);
  });

  it("records notify.sent when a notifier actually sends", async () => {
    const sent: unknown[] = [];
    const notifier: Notifier = {
      name: "ntfy",
      async send(notification) {
        sent.push(notification);
      },
    };
    const { events, ctx } = context(notifier);
    await new NotifyHandler().handle(challenge(), ctx);
    expect(sent).toHaveLength(1);
    expect(events[0]!.type).toBe("notify.sent");
  });

  it("records notify.failed rather than throwing at whoever raised the challenge", async () => {
    const notifier: Notifier = {
      name: "ntfy",
      async send() {
        throw new NotifyError("ntfy returned 503");
      },
    };
    const { events, ctx } = context(notifier);
    await expect(new NotifyHandler().handle(challenge(), ctx)).resolves.toBeUndefined();
    expect(events[0]!.type).toBe("notify.failed");
    expect(events[0]!.msg).toContain("503");
  });
});

describe("who gets notified, section 10", () => {
  /**
   * The rule used to be `kind` plus `class`: no buzz for a `rate_limit` or a
   * `captcha` on `anon`. That was a proxy for "could a person clear this",
   * and it was right about Google and wrong about a site hosting its own
   * check — scholar.archive.org's puzzle was a `captcha` on `anon`, clearable
   * in the live view in seconds, and it stayed silent for two days.
   *
   * The predicate is the question itself now. Do not carve out a kind again.
   */
  it("notifies for a captcha on anon, which a person can go and clear", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx } = context(notifier, ANON_PROFILE);
    await new NotifyHandler().handle(challenge({ kind: "captcha", profile: "anon" }), ctx);

    expect(notifier.suppressed).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual(["notify.suppressed"]);
  });

  it("does not notify for a rate limit, which no human action shortens", async () => {
    for (const profile of [ANON_PROFILE, SUBS_PROFILE]) {
      const notifier = new DisabledNotifier();
      const { events, ctx } = context(notifier, profile);
      await new NotifyHandler().handle(challenge({ kind: "rate_limit", profile: profile.id }), ctx);

      expect(notifier.suppressed, profile.id).toHaveLength(0);
      expect(events.at(-1)!.msg).toContain("rate limit");
    }
  });

  it("does not read the profile's class at all, which said nothing about whether a person can act", async () => {
    for (const profile of [ANON_PROFILE, SUBS_PROFILE]) {
      for (const kind of ["captcha", "login", "cf_challenge", "unknown"] as const) {
        const notifier = new DisabledNotifier();
        const { ctx } = context(notifier, profile);
        await new NotifyHandler().handle(challenge({ kind, profile: profile.id }), ctx);
        expect(notifier.suppressed, `${kind} on ${profile.class}`).toHaveLength(1);
      }
    }
  });

  /**
   * Quiet means "I am at this machine, give it back to me". A buzz on the
   * phone in their pocket about the machine they are sitting in front of is
   * the least useful notification there is, and the dashboard is right there.
   */
  it("stays silent while the owner has asked for the machine back", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx, store } = context(notifier, ANON_PROFILE);
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());

    await new NotifyHandler().handle(challenge({ kind: "captcha", profile: "anon" }), ctx);

    expect(notifier.suppressed).toHaveLength(0);
    expect(events.at(-1)!.type).toBe("notify.skipped");
    expect(events.at(-1)!.msg).toContain("quiet until");
  });

  /**
   * Held, not lost. A challenge only ever notifies on the raise, so dropping
   * the buzz outright would mean a wall raised during a quiet hour is silent
   * forever — the exact failure the new rule exists to fix.
   */
  it("holds the buzz for when quiet ends rather than losing it", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx, store } = context(notifier, ANON_PROFILE);
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());

    const walled = challenge({ id: "ch_quiet", kind: "captcha", profile: "anon" });
    store.insertChallenge(walled);
    await new NotifyHandler().handle(walled, ctx);

    expect(notifier.suppressed).toHaveLength(0);
    expect(events.at(-1)!.msg).toContain("deferred");
    expect(store.deferredNotifications().map((d) => d.challenge_id)).toEqual(["ch_quiet"]);
  });

  it("does not hold a rate limit, which will not be worth a buzz later either", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());

    const limited = challenge({ id: "ch_rl", kind: "rate_limit", profile: "anon" });
    store.insertChallenge(limited);
    await new NotifyHandler().handle(limited, ctx);

    expect(store.deferredNotifications()).toHaveLength(0);
  });

  it("rings again once quiet has passed", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.setQuietUntil(new Date(Date.now() - 1_000).toISOString());

    await new NotifyHandler().handle(challenge({ kind: "captcha", profile: "anon" }), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("puts the live view in the body, which is the only link worth tapping", async () => {
    const notifier = new DisabledNotifier();
    const { ctx } = context(notifier, ANON_PROFILE);
    await new NotifyHandler().handle(challenge({ kind: "captcha", profile: "anon" }), ctx);

    const sent = notifier.suppressed[0]!;
    expect(sent.body).toContain("/ui/live/anon");
    expect(sent.url).toContain("/ui/live/anon");
    // And nothing else linkable: the September 6th lesson.
    expect(sent.body.match(/https?:\/\//g) ?? []).toHaveLength(1);
  });

  /**
   * From pressing Sign in on tapesearch: the login challenge notified, and
   * thirty seconds later the Cloudflare check behind it notified again. The
   * owner's phone went off twice for one action they had just taken, and the
   * second told them nothing the first had not.
   */
  it("does not notify again while the owner still has one open here", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx, store } = context(notifier);

    const first = challenge({ id: "ch_login", kind: "login" });
    store.insertChallenge(first);
    await new NotifyHandler().handle(first, ctx);

    // The first still gets through. That is the half worth pinning.
    expect(notifier.suppressed).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual(["notify.suppressed"]);

    const second = challenge({ id: "ch_cf", kind: "cf_challenge" });
    store.insertChallenge(second);
    await new NotifyHandler().handle(second, ctx);

    expect(notifier.suppressed).toHaveLength(1);
    expect(events.at(-1)!.type).toBe("notify.skipped");
    expect(events.at(-1)!.msg).toContain("already dealing with this");

    // The challenge itself is kept: only the buzz was skipped.
    expect(store.openChallenges(first.profile).map((c) => c.id).sort()).toEqual([
      "ch_cf",
      "ch_login",
    ]);
  });

  /**
   * The hole the bound closes. A challenge the owner decides to leave open
   * is a legitimate choice — the Scholar bot check stood for days — and the
   * unbounded clause let it silence its whole profile for as long as it stood.
   * A different source dying would then have rung nothing, because a source had
   * already died.
   */
  it("notifies for a different wall on a profile whose open one is not recent", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);

    const standing = challenge({
      id: "ch_standing",
      kind: "captcha",
      profile: "anon",
      url: "https://scholar.archive.org/verify",
      detected_at: new Date(Date.now() - 3 * 24 * 3_600_000).toISOString(),
    });
    store.insertChallenge(standing);

    const fresh = challenge({
      id: "ch_fresh",
      kind: "login",
      profile: "anon",
      url: "https://www.google.com/sign-in",
    });
    store.insertChallenge(fresh);
    await new NotifyHandler().handle(fresh, ctx);

    expect(notifier.suppressed).toHaveLength(1);
    // And the old one is still open; it was not resolved to make room.
    expect(store.openChallenges("anon")).toHaveLength(2);
  });

  it("still says nothing about the same wall seen again", async () => {
    // Handled before the handler is reached: raiseChallenge matches kind and
    // registrable domain, so this is the property that lets the clause above
    // be as narrow as it is.
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const notifier = new DisabledNotifier();
    registry.setNotifier(notifier);

    const raise = () =>
      registry.raiseChallenge({
        profile: "anon",
        kind: "captcha",
        url: `https://www.example.com/verify?tok=${Math.random()}`,
        reason: "a bot check",
        during: "session",
      });
    const first = raise();
    const again = raise();
    // The handler is dispatched without awaiting; give it a turn.
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(again.id).toBe(first.id);
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
    // One wall, one buzz, however many times the site re-raises it.
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("notifies again once the earlier one has been answered", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier);

    const first = challenge({ id: "ch_login", kind: "login" });
    store.insertChallenge(first);
    await new NotifyHandler().handle(first, ctx);
    store.resolveChallenge("ch_login", "human");

    const later = challenge({ id: "ch_later", kind: "login" });
    store.insertChallenge(later);
    await new NotifyHandler().handle(later, ctx);

    expect(notifier.suppressed).toHaveLength(2);
  });

  it("always notifies for a login wall on a subs profile", async () => {
    const notifier = new DisabledNotifier();
    const { ctx } = context(notifier);
    await new NotifyHandler().handle(challenge({ kind: "login" }), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("still notifies for anything else on anon", async () => {
    for (const kind of ["login", "cf_challenge", "unknown"] as const) {
      const notifier = new DisabledNotifier();
      const { ctx } = context(notifier, ANON_PROFILE);
      await new NotifyHandler().handle(challenge({ kind, profile: "anon" }), ctx);
      expect(notifier.suppressed, kind).toHaveLength(1);
    }
  });
});

describe("how long one wall keeps the next one quiet", () => {
  const at = (msAgo: number) =>
    challenge({ id: `ch_${msAgo}`, detected_at: new Date(Date.now() - msAgo).toISOString() });

  it("counts a wall from a moment ago, which is the same action still unfolding", () => {
    const fresh = challenge({ id: "ch_new" });
    expect(recentlyWarned(fresh, [at(30_000)])).toBe(true);
  });

  it("does not count one from outside the window, however open it still is", () => {
    const fresh = challenge({ id: "ch_new" });
    expect(recentlyWarned(fresh, [at(RECENT_WALL_MS + 1000)])).toBe(false);
  });

  it("does not count itself", () => {
    const only = challenge({ id: "ch_only" });
    expect(recentlyWarned(only, [only])).toBe(false);
  });

  it("does not count one that has been answered", () => {
    const answered = { ...at(30_000), resolved_at: new Date().toISOString() };
    expect(recentlyWarned(challenge({ id: "ch_new" }), [answered])).toBe(false);
  });
});

/**
 * The abandon cycle, and why it had to be stopped before it started.
 *
 * A challenge nobody deals with is abandoned after a day, which lifts the
 * walled-domain gate; the next request walks into the same check; a new
 * challenge is raised; and since every clearable wall now rings the phone, the
 * owner is told again about the wall they saw yesterday and left. A day
 * later, again. That is the storm at one buzz a day — slow enough that nobody
 * would call it a storm while it taught them to ignore the one that matters.
 *
 * This was found by tracing forward from a real open challenge rather than from
 * a report: the Scholar bot check raised on 12 September was due to be
 * abandoned at 12:21Z the next day.
 */
describe("a wall they have already declined", () => {
  const wall = (over: Partial<Challenge> = {}) =>
    challenge({
      id: "ch_new",
      profile: "anon",
      kind: "captcha",
      url: "https://scholar.archive.org/verify?next=/search",
      ...over,
    });

  const closed = (resolution: Challenge["resolution"], over: Partial<Challenge> = {}) =>
    challenge({
      id: "ch_old",
      profile: "anon",
      kind: "captcha",
      url: "https://scholar.archive.org/search?q=x",
      resolved_at: new Date(Date.now() - 3_600_000).toISOString(),
      resolution,
      ...over,
    });

  it("is quiet when the last one on that site was abandoned", () => {
    expect(declinedBefore(wall(), [closed("abandoned")])).toBe(true);
  });

  /**
   * A wall they cleared and that came back is news about the site rather than
   * a repetition about them, so the phone rings again. One step, no timer,
   * self-healing in both directions.
   */
  it("rings again once they have actually cleared one", () => {
    for (const resolution of ["human", "auto", "handler"] as const) {
      expect(declinedBefore(wall(), [closed(resolution)]), resolution).toBe(false);
    }
  });

  it("reads only the most recent closure, not the history of them", () => {
    // Newest first, the order the store returns. Three abandonments and then a
    // clearing means they have engaged; the three before it are past.
    const history = [closed("human", { id: "ch_c" }), closed("abandoned", { id: "ch_b" })];
    expect(declinedBefore(wall(), history)).toBe(false);
  });

  it("matches by registrable domain, the way every other wall comparison does", () => {
    const other = closed("abandoned", { url: "https://www.google.com/sorry/index" });
    expect(declinedBefore(wall(), [other])).toBe(false);
    const subdomain = closed("abandoned", { url: "https://web.archive.org/x" });
    expect(declinedBefore(wall(), [subdomain])).toBe(true);
  });

  it("says nothing when there is no registrable domain to compare", () => {
    expect(declinedBefore(wall({ url: "about:blank" }), [closed("abandoned", { url: "about:blank" })])).toBe(
      false,
    );
  });

  /** The Jewish Times, 29 October: abandoned by the manager so a re-armed attempt could try; its hand-over is news. */
  it("is not a decline once a sign-in attempt has begun since the abandon", () => {
    const abandoned = closed("abandoned");
    expect(declinedBefore(wall(), [abandoned], new Date().toISOString())).toBe(false);
    expect(declinedBefore(wall(), [abandoned], new Date(Date.now() - 2 * 3_600_000).toISOString())).toBe(true);
    expect(declinedBefore(wall(), [abandoned], null)).toBe(true);
  });

  it("does not count itself", () => {
    const only = wall({ id: "ch_same", resolution: "abandoned" });
    expect(declinedBefore(only, [only])).toBe(false);
  });

  it("stays quiet through the handler, and says which of the three reasons it was", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx, store } = context(notifier, ANON_PROFILE);
    store.insertChallenge(closed("abandoned"));

    await new NotifyHandler().handle(wall(), ctx);

    expect(notifier.suppressed).toHaveLength(0);
    expect(events.at(-1)!.type).toBe("notify.skipped");
    expect(events.at(-1)!.msg).toContain("already declined");
  });

  it("still notifies when the previous one was cleared", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.insertChallenge(closed("human"));

    await new NotifyHandler().handle(wall(), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("notifies the hand-over of a sign-in attempt begun after the abandon", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.insertChallenge(closed("abandoned"));
    store.recordSignInAttempt("anon", null, new Date());

    await new NotifyHandler().handle(wall(), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  /**
   * Not deferred either. Deferring a buzz we have decided not to send would
   * turn the daily repeat into a daily repeat arriving at an unpredictable
   * hour, which is worse than the thing being fixed.
   */
  it("is not held for the end of quiet, because it is not a buzz we owe them", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.insertChallenge(closed("abandoned"));
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());

    await new NotifyHandler().handle(wall(), ctx);
    expect(store.deferredNotifications()).toHaveLength(0);
  });
});

describe("raising a challenge through the registry", () => {
  let registry: Registry;
  let notifier: DisabledNotifier;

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
    notifier = new DisabledNotifier();
    registry.setNotifier(notifier);
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("notifies once when the breaker trips, naming the profile and the cooldown", async () => {
    const breaker = registry.breaker("anon");
    for (let i = 0; i < breaker.config.trip_after; i++) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "rate_limit",
        url: `https://www.google.com/sorry/index?n=${i}`,
        reason: "a /sorry/ page",
      });
    }
    await flush();

    // The interstitials themselves said nothing; the trip is what speaks.
    expect(notifier.suppressed).toHaveLength(1);
    expect(notifier.suppressed[0]!.title).toBe("onebrowser: anon is resting");
    expect(notifier.suppressed[0]!.body).toContain(`${breaker.config.cooldown_minutes} minutes`);
    expect(registry.status().events.map((e) => e.type)).toContain("policy.breaker_tripped");
  });

  it("stores it, says so, and runs the profile's handler", async () => {
    const raised = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "a login wall",
    });
    await flush();

    expect(registry.store.challenge(raised.id)).not.toBeNull();
    expect(raised.handler).toBe("notify");
    expect(notifier.suppressed).toHaveLength(1);

    const types = registry.status().events.map((e) => e.type);
    expect(types).toContain("challenge.detected");
    expect(types).toContain("notify.suppressed");
  });

  it("treats the same wall seen twice as one challenge", async () => {
    const first = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the watch saw it",
      during: "session",
    });
    const second = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the keep-alive visit saw it too",
      during: "keepalive",
    });
    await flush();

    expect(second.id).toBe(first.id);
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
    // The keep-alive visit knows why the page was opened; the watch does not.
    expect(registry.store.challenge(first.id)!.detected_during).toBe("keepalive");
    // One challenge, one notification.
    expect(notifier.suppressed).toHaveLength(1);
  });

  /**
   * Not just the same URL: the same kind anywhere on the same registrable
   * domain. This is the property that matters, because the wall that caused it
   * changed its own URL on every reload — a fresh `__cf_chl_rt_tk` each time —
   * and fifteen reloads sent fifteen notifications in six minutes.
   *
   * It matters more now that more kinds ring than used to.
   */
  it("does not ring again for the same kind elsewhere on the same site", async () => {
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/verify?tok=first",
      reason: "the watch saw it",
      during: "session",
    });
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://myaccount.nytimes.com/verify?tok=second",
      reason: "and again, thirty seconds later",
      during: "session",
    });
    await flush();

    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("raises a separate challenge for a different wall", async () => {
    const first = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "one",
    });
    const second = registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "a different kind",
    });
    expect(second.id).not.toBe(first.id);
  });

  it("lets a handler close a challenge itself, with resolution handler", async () => {
    registerHandler({
      name: "self-closing",
      async handle(_challenge, ctx) {
        ctx.resolve("handler");
      },
    });
    registry.config.profiles[1]!.on_challenge = "self-closing";

    const raised = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "a login wall",
    });
    await flush();

    expect(registry.store.challenge(raised.id)!.resolution).toBe("handler");
    expect(registry.status().attention).toEqual([]);
    expect(registry.status().events.map((e) => e.type)).toContain("challenge.resolved");
  });

  it("says so rather than failing silently when the handler name is unknown", async () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.defaults.on_challenge = "notify";
      }),
    );
    registry.updateConfig(config);
    // Force a handler name nothing implements.
    registry.config.profiles[1]!.on_challenge = "carrier-pigeon";

    registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://x.test/",
      reason: "a login wall",
    });
    await flush();
    expect(registry.status().events.map((e) => e.type)).toContain("challenge.no_handler");
  });
});

describe("automatic resolution", () => {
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
    registry.store.insertChallenge(challenge({ detected_at: new Date(Date.now() - 10_000).toISOString() }));
  });

  it("resolves as auto when nobody was watching", () => {
    const resolved = registry.autoResolve("nytimes", "https://www.nytimes.com/");
    expect(resolved?.resolution).toBe("auto");
    expect(resolved?.resolve_seconds).toBeGreaterThanOrEqual(9);
    expect(registry.status().attention).toEqual([]);
  });

  it("resolves as human when a live view was open in the last two minutes", () => {
    registry.noteLiveView("nytimes", Date.now() - (HUMAN_WINDOW_MS - 5000));
    expect(registry.autoResolve("nytimes", "https://www.nytimes.com/")?.resolution).toBe("human");
  });

  it("goes back to auto once that window has passed", () => {
    registry.noteLiveView("nytimes", Date.now() - (HUMAN_WINDOW_MS + 5000));
    expect(registry.autoResolve("nytimes", "https://www.nytimes.com/")?.resolution).toBe("auto");
  });

  it("does nothing when the profile has no open challenge", () => {
    expect(registry.autoResolve("ft", "https://www.ft.com/")).toBeNull();
  });

  /**
   * A subs profile serves every publisher one library unlocks, so "this profile
   * had a clean navigation" is not the same claim as "the site that was asking
   * for a sign-in has stopped asking". On 6 September 2026 a clean load of
   * catalog.pgcmls.info closed an eight-hour-old myaccount.nytimes.com
   * challenge, and the owner's actual sign-in was never what cleared it.
   */
  /**
   * The first rehearsal, on 6 September 2026, was closed 186 milliseconds after
   * it was raised — before the owner's phone had finished buzzing. A
   * rehearsal is raised on a page that is perfectly fine, which is the whole
   * idea, so the next clean navigation is not evidence that anything was fixed.
   */
  it("never closes a rehearsal, however clean the navigation", () => {
    registry.store.insertChallenge(
      challenge({
        id: "ch_rehearsal",
        url: "https://www.nytimes.com/account",
        detected_during: "rehearsal",
      }),
    );

    // The same URL that would close any other challenge on this profile.
    registry.autoResolve("nytimes", "https://www.nytimes.com/account");

    expect(registry.store.challenge("ch_rehearsal")!.resolved_at).toBeNull();
  });

  it("still closes an ordinary challenge on a profile that also has a rehearsal open", () => {
    registry.store.insertChallenge(
      challenge({ id: "ch_rehearsal2", url: "https://www.nytimes.com/account", detected_during: "rehearsal" }),
    );

    // The one from beforeEach is an ordinary login on myaccount.nytimes.com.
    expect(registry.autoResolve("nytimes", "https://www.nytimes.com/")?.resolution).toBe("auto");
    expect(registry.store.challenge("ch_rehearsal2")!.resolved_at).toBeNull();
  });

  it("does not close a challenge about another site", () => {
    expect(registry.autoResolve("nytimes", "https://catalog.pgcmls.info/polaris/logon.aspx")).toBeNull();
    expect(registry.status().attention).toHaveLength(1);
  });

  it("closes it for any host under the same registrable domain", () => {
    // The challenge is on myaccount.nytimes.com; the clean load is on www.
    expect(registry.autoResolve("nytimes", "https://www.nytimes.com/section/world")?.resolution).toBe(
      "auto",
    );
  });

  it("leaves a challenge that has no URL of its own to a successful run", () => {
    registry.store.insertChallenge(
      challenge({ id: "ch_stepfail", url: "", detected_during: "refresh" }),
    );
    registry.autoResolve("nytimes", "https://www.nytimes.com/");

    // The nytimes.com one closed; the step failure did not.
    expect(registry.store.openChallenges("nytimes").map((c) => c.id)).toEqual(["ch_stepfail"]);
  });
});

/**
 * Loading the wall is not getting past the wall.
 *
 * On 13 September 2026 a navigation to `scholar.archive.org/verify?next=…`
 * returned 200 and retired a fourteen-hour-old bot check. **The daemon retired
 * a bot check because it had successfully loaded the bot check.** It was the
 * third `auto` retirement of the same wall — 12 September 00:51, 12 September
 * 09:19, 13 September 02:30 — and the two fixes before this one were about how
 * the daemon reached the page rather than what the page was, which is why
 * neither caught it.
 */
describe("a navigation that landed on the wall itself", () => {
  let registry: Registry;

  const wall = (url: string) =>
    challenge({
      id: "ch_wall",
      profile: "anon",
      kind: "captcha",
      url,
      detected_at: new Date(Date.now() - 14 * 3_600_000).toISOString(),
    });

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

  /**
   * The real pair. The wall's URL carries the search it interrupted, so the
   * query differs every time — which is exactly why matching the whole URL
   * would have missed all three and matching the path catches all three.
   */
  it("does not retire it, though the query differs from the one it interrupted", () => {
    registry.store.insertChallenge(
      wall("https://scholar.archive.org/verify?next=/search%3Fq%3Dcanal%2Block%2Bengineering"),
    );
    const landed = "https://scholar.archive.org/verify?next=/search%3Fq%3Dsemicolon%2Bhistory";
    expect(registry.autoResolve("anon", landed, 200)).toBeNull();
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
  });

  it("ignores a trailing slash, which is the same page", () => {
    registry.store.insertChallenge(wall("https://scholar.archive.org/verify"));
    expect(registry.autoResolve("anon", "https://scholar.archive.org/verify/", 200)).toBeNull();
  });

  /**
   * And still retires on a real page, which is the behaviour the whole thing
   * exists for: the wall lifted, the search ran, the challenge closes.
   */
  it("still retires when the navigation reached somewhere else on the site", () => {
    registry.store.insertChallenge(wall("https://scholar.archive.org/verify?next=/search"));
    const resolved = registry.autoResolve("anon", "https://scholar.archive.org/search?q=x", 200);
    expect(resolved?.resolution).toBe("auto");
  });

  /**
   * Per challenge, not per domain: landing on one wall's page says nothing
   * about a different wall open on the same site.
   */
  it("still retires a different wall on the same site", () => {
    registry.store.insertChallenge(wall("https://scholar.archive.org/verify"));
    registry.store.insertChallenge(
      challenge({
        id: "ch_other",
        profile: "anon",
        kind: "login",
        url: "https://scholar.archive.org/account/login",
        detected_at: new Date(Date.now() - 3_600_000).toISOString(),
      }),
    );
    const resolved = registry.autoResolve("anon", "https://scholar.archive.org/verify", 200);
    expect(resolved?.id).toBe("ch_other");
    // And the one it landed on is still standing.
    expect(registry.store.openChallenges("anon").map((c) => c.id)).toContain("ch_wall");
  });

  it("reads a path the way the guard does", () => {
    expect(pathOf("https://scholar.archive.org/verify?next=/search")).toBe("/verify");
    expect(pathOf("https://scholar.archive.org/verify/")).toBe("/verify");
    expect(pathOf("https://scholar.archive.org/")).toBe("/");
    expect(pathOf("not a url")).toBeNull();
  });
});

/**
 * The same rule, reached by a different fact, M21.
 *
 * A live view open on the profile means the owner is at the daemon's Chrome
 * with their hands on it. Whoever the request belonged to, the wall is on the
 * screen in front of them — so it is the investigation rule again: recorded,
 * gating, silent. This is the other half of the 15 September incident, where
 * they were signing in to LinkedIn and the daemon had ten separate opinions
 * about it.
 */
describe("a wall the owner is already looking at", () => {
  const wall = () =>
    challenge({
      id: "ch_watched",
      profile: "nytimes",
      kind: "login",
      url: "https://www.linkedin.com/login",
      detected_during: "session",
    });

  it("does not ring while a live view is open on that profile", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx } = context(notifier, SUBS_PROFILE, true);
    await new NotifyHandler().handle(wall(), ctx);

    expect(notifier.suppressed).toHaveLength(0);
    expect(events.at(-1)!.type).toBe("notify.skipped");
    expect(events.at(-1)!.msg).toContain("live view is open");
  });

  /** The row is the part that must not be conditional on anyone watching. */
  it("still opens the challenge, so the gate and the attention list are unchanged", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, SUBS_PROFILE, true);
    store.insertChallenge(wall());
    await new NotifyHandler().handle(wall(), ctx);
    expect(store.openChallenges("nytimes").map((c) => c.id)).toContain("ch_watched");
  });

  /**
   * Nothing gets quieter later. Closing the live view puts the phone back, and
   * the wall that was silent a minute ago is a wall nobody is looking at now.
   */
  it("rings for the same wall once nobody is watching", async () => {
    const notifier = new DisabledNotifier();
    const { ctx } = context(notifier, SUBS_PROFILE, false);
    await new NotifyHandler().handle(wall(), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("is not deferred to the end of quiet either, because they have seen it", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, SUBS_PROFILE, true);
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());
    await new NotifyHandler().handle(wall(), ctx);
    expect(store.deferredNotifications()).toHaveLength(0);
  });
});

/**
 * Reconnaissance, not work.
 *
 * On 15 September 2026 an investigation of Wired's sign-in found a bot check on
 * `id.condenast.com`, and the owner's phone rang for it. The rule was working
 * exactly as built — a person could clear it — but nobody wanted that wall
 * cleared, and **the difference is who asked**.
 */
describe("a wall found because we went looking", () => {
  const found = (over: Partial<Challenge> = {}) =>
    challenge({
      id: "ch_recon",
      profile: "anon",
      kind: "captcha",
      url: "https://id.condenast.com/interaction/x/email",
      detected_during: "investigation",
      ...over,
    });

  it("does not ring, and says why rather than leaving three reasons to choose from", async () => {
    const notifier = new DisabledNotifier();
    const { events, ctx } = context(notifier, ANON_PROFILE);
    await new NotifyHandler().handle(found(), ctx);

    expect(notifier.suppressed).toHaveLength(0);
    expect(events.at(-1)!.type).toBe("notify.skipped");
    expect(events.at(-1)!.msg).toContain("on purpose");
  });

  /**
   * The thing this must not become. The same wall, met by a consumer's request,
   * still rings — because then nobody chose to go there and the source is
   * silently unusable until somebody acts.
   */
  it("still rings when a consumer's request hit the same wall", async () => {
    const notifier = new DisabledNotifier();
    const { ctx } = context(notifier, ANON_PROFILE);
    await new NotifyHandler().handle(found({ detected_during: "session" }), ctx);
    expect(notifier.suppressed).toHaveLength(1);
  });

  it("is not merely deferred to the end of quiet either", async () => {
    const notifier = new DisabledNotifier();
    const { ctx, store } = context(notifier, ANON_PROFILE);
    store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());

    await new NotifyHandler().handle(found(), ctx);
    expect(store.deferredNotifications()).toHaveLength(0);
  });

  /**
   * Recorded and gating regardless: we did learn that the site walls us, and
   * that is the fact the walled-domain gate acts on.
   */
  it("is still a challenge, so the gate still keeps us out", async () => {
    const notifier = new DisabledNotifier();
    const { ctx } = context(notifier, ANON_PROFILE);
    const wall = found();
    await new NotifyHandler().handle(wall, ctx);
    expect(wall.detected_during).toBe("investigation");
    expect(shouldNotify(wall)).toBe(false);
    // And the same challenge from ordinary work would have.
    expect(shouldNotify({ ...wall, detected_during: "session" })).toBe(true);
  });
});
