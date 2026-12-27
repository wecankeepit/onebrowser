import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  acknowledgeAttention,
  closeBreaker,
  resetProfile,
  resolveChallenge,
  startHandoffFor,
  finishHandoffFor,
  restartProfile,
  startProfile,
  stopProfile,
} from "../src/api/actions.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** A supervisor that records what it was asked to do, without a browser. */
function fakeSupervisor(registry: Registry, id: string, state = "running") {
  const calls: string[] = [];
  const fake = {
    profile: registry.profile(id),
    state,
    pid: 100,
    memMb: 10,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
    async start() {
      calls.push("start");
      fake.state = "running";
    },
    async stop() {
      calls.push("stop");
      fake.state = "stopped";
    },
    async reset() {
      calls.push("reset");
      fake.state = "running";
    },
  };
  registry.attach(fake as unknown as ChromeSupervisor);
  return { fake, calls };
}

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

const types = () => registry.status().events.map((e) => e.type);

describe("start, stop, restart", () => {
  it("stops a running profile and records it", async () => {
    const { calls } = fakeSupervisor(registry, "anon");
    expect(await stopProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(calls).toEqual(["stop"]);
    expect(types()).toContain("profile.stop");
  });

  it("is idempotent: stopping a stopped profile does nothing more", async () => {
    const { calls } = fakeSupervisor(registry, "anon", "stopped");
    expect(await stopProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(await stopProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(calls).toEqual([]);
  });

  it("is idempotent: starting a running profile does nothing more", async () => {
    const { calls } = fakeSupervisor(registry, "anon", "running");
    expect(await startProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(calls).toEqual([]);
  });

  it("starts a stopped profile", async () => {
    const { calls, fake } = fakeSupervisor(registry, "anon", "stopped");
    expect(await startProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(calls).toEqual(["start"]);
    expect(fake.state).toBe("running");
  });

  it("restarts as a stop then a start", async () => {
    const { calls } = fakeSupervisor(registry, "anon");
    expect(await restartProfile(registry, "anon")).toMatchObject({ status: 200 });
    expect(calls).toEqual(["stop", "start"]);
    expect(types()).toContain("profile.restart");
  });

  it("404s for a profile that is not configured", async () => {
    expect(await startProfile(registry, "nope")).toMatchObject({ status: 404 });
    expect(await stopProfile(registry, "nope")).toMatchObject({ status: 404 });
    expect(await restartProfile(registry, "nope")).toMatchObject({ status: 404 });
  });

  it("reports a start that fails rather than pretending", async () => {
    fakeSupervisor(registry, "anon", "stopped");
    const supervisor = registry.supervisor("anon") as unknown as { start: () => Promise<void> };
    supervisor.start = () => Promise.reject(new Error("chrome is missing"));
    expect(await startProfile(registry, "anon")).toMatchObject({
      status: 503,
      body: { error: "start_failed" },
    });
  });
});

describe("reset", () => {
  it("resets anon and records the trigger and the next due time", async () => {
    const { calls } = fakeSupervisor(registry, "anon");
    const result = await resetProfile(registry, "anon", "operator");

    expect(result).toMatchObject({ status: 200, body: { trigger: "operator" } });
    expect(calls).toEqual(["reset"]);
    expect(types()).toContain("profile.reset");

    const state = registry.store.resetState("anon");
    expect(state.last_trigger).toBe("operator");
    expect(new Date(state.next_at!).getTime()).toBeGreaterThan(Date.now());
    expect(registry.status().profiles[0]!.reset).toMatchObject({ last_at: state.last_at });
  });

  it("refuses on a subs profile, whose whole value is the session in that directory", async () => {
    const { calls } = fakeSupervisor(registry, "nytimes");
    const result = await resetProfile(registry, "nytimes", "operator");
    expect(result.status).toBe(400);
    expect(String(result.body.detail)).toContain("would delete its signed-in session");
    expect(calls).toEqual([]);
  });
});

describe("counting a navigation", () => {
  it("records it in the pacer and in navigations_today, once", () => {
    registry.recordNavigation("anon", "https://www.nytimes.com/section/world");
    expect(registry.pacer("anon").navigationsToday).toBe(1);
    expect(registry.status().profiles[0]!.navigations_today).toBe(1);
  });

  /**
   * M16: one navigation no longer holds the profile back, because the profile
   * ceiling is a runaway guard with no interval. The site it touched does hold,
   * which is where the spacing belongs.
   */
  it("holds the site rather than the profile", () => {
    registry.recordNavigation("anon", "https://www.nytimes.com/section/world");
    const status = registry.status().profiles[0]!;
    expect(status.pacing.next_allowed_at).toBeNull();
    expect(status.pacing.site_next_allowed_at).not.toBeNull();
    expect(status.pacing.sites_this_hour).toBe(1);
  });

  it("counts subdomains of one site as that site", () => {
    registry.recordNavigation("anon", "https://www.nytimes.com/a");
    registry.recordNavigation("anon", "https://cooking.nytimes.com/b");
    expect(registry.status().profiles[0]!.pacing.sites_this_hour).toBe(1);
    expect(registry.domainPacer("anon", "https://nytimes.com/c")!.navigationsThisHour).toBe(2);
  });

  it("has no site to count for about:blank", () => {
    registry.recordNavigation("anon", "about:blank");
    expect(registry.status().profiles[0]!.pacing.sites_this_hour).toBe(0);
    expect(registry.status().profiles[0]!.navigations_today).toBe(1);
  });

  it("ignores a profile that is not configured", () => {
    registry.recordNavigation("nope");
    expect(registry.status().events).toEqual([]);
  });

  it("logs pace_exceeded once per hour window, not once per navigation", () => {
    const now = Date.now();
    const max = registry.profile("anon")!.pacing.max_per_hour;
    for (let i = 0; i <= max + 3; i++) registry.recordNavigation("anon", "", now);

    const exceeded = registry.status().events.filter((e) => e.type === "policy.pace_exceeded");
    expect(exceeded).toHaveLength(1);
    expect(exceeded[0]!.msg).toContain(`over max_per_hour of ${max}`);
  });

  it("says nothing while the profile is inside its rate", () => {
    for (let i = 0; i < 5; i++) registry.recordNavigation("anon");
    expect(registry.status().events.map((e) => e.type)).not.toContain("policy.pace_exceeded");
  });

  it("logs again in the next hour window", () => {
    const now = Date.now();
    const max = registry.profile("anon")!.pacing.max_per_hour;
    for (let i = 0; i <= max; i++) registry.recordNavigation("anon", "", now);
    for (let i = 0; i <= max; i++) registry.recordNavigation("anon", "", now + 3_600_000);

    expect(registry.status().events.filter((e) => e.type === "policy.pace_exceeded")).toHaveLength(2);
  });
});

describe("the breaker action", () => {
  it("closes an open breaker and reports it closed", () => {
    const breaker = registry.breaker("anon");
    for (let i = 0; i < breaker.config.trip_after; i++) breaker.record();
    expect(registry.breakerState("anon").state).toBe("open");

    expect(closeBreaker(registry, "anon")).toMatchObject({
      status: 200,
      body: { closed: true, breaker: { state: "closed", until: null } },
    });
    expect(types()).toContain("policy.breaker_closed");
  });

  it("is idempotent on a closed breaker", () => {
    expect(closeBreaker(registry, "anon")).toMatchObject({ status: 200, body: { closed: false } });
  });

  it("404s for an unknown profile", () => {
    expect(closeBreaker(registry, "nope")).toMatchObject({ status: 404 });
  });
});

describe("challenges", () => {
  const challenge = (id = "ch_1") => ({
    id,
    profile: "nytimes",
    kind: "login" as const,
    url: "https://myaccount.nytimes.com/auth/login",
    title: "Log in",
    detected_at: new Date(Date.now() - 30_000).toISOString(),
    detected_during: "keepalive" as const,
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
  });

  it("resolves one as human and records how long it took", () => {
    registry.store.insertChallenge(challenge());
    const result = resolveChallenge(registry, "ch_1");
    expect(result).toMatchObject({ status: 200, body: { resolution: "human" } });
    expect(Number(result.body.resolve_seconds)).toBeGreaterThanOrEqual(29);
    expect(registry.status().attention).toEqual([]);
    expect(types()).toContain("challenge.resolved");
  });

  it("is idempotent: resolving twice keeps the first resolution", () => {
    registry.store.insertChallenge(challenge());
    resolveChallenge(registry, "ch_1");
    expect(resolveChallenge(registry, "ch_1")).toMatchObject({
      status: 200,
      body: { already: true, resolution: "human" },
    });
  });

  /**
   * From pressing Sign in on tapesearch: the login challenge, then the
   * Cloudflare check behind it. Two rows, one act of signing in.
   */
  it("closes every open challenge on that profile, not only the one clicked", () => {
    registry.store.insertChallenge(challenge("ch_login"));
    registry.store.insertChallenge({
      ...challenge("ch_cf"),
      kind: "cf_challenge" as const,
      url: "https://auth.example.com/authorize",
      title: "Just a moment...",
    });

    const result = resolveChallenge(registry, "ch_login");
    expect(result.status).toBe(200);
    expect(result.body.also_resolved).toEqual(["ch_cf"]);

    // The live view is per profile: the owner is looking at one browser, and
    // what they did in it settles both.
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    expect(registry.status().attention).toEqual([]);
    expect(registry.store.challenge("ch_cf")?.resolution).toBe("human");
  });

  it("leaves other profiles alone", () => {
    registry.store.insertChallenge(challenge("ch_here"));
    registry.store.insertChallenge({ ...challenge("ch_elsewhere"), profile: "anon" });

    resolveChallenge(registry, "ch_here");
    expect(registry.store.challenge("ch_elsewhere")?.resolved_at).toBeNull();
  });

  it("says nothing about others when there were none", () => {
    registry.store.insertChallenge(challenge());
    expect(resolveChallenge(registry, "ch_1").body).not.toHaveProperty("also_resolved");
  });

  it("404s for a challenge that does not exist", () => {
    expect(resolveChallenge(registry, "ch_nope")).toMatchObject({ status: 404 });
  });

  it("acknowledging a challenge takes it off the attention list without resolving it", () => {
    registry.store.insertChallenge(challenge());
    expect(registry.status().attention).toHaveLength(1);

    expect(acknowledgeAttention(registry, "ch_1")).toMatchObject({ status: 200 });
    expect(registry.status().attention).toEqual([]);
    // Still open, so a session request for that profile is still refused.
    expect(registry.store.pendingChallenge("nytimes")).not.toBeNull();
  });

  it("acknowledging a crash loop clears it until the profile loops again", () => {
    let crashLooped = true;
    let listener: ((state: string) => void) | null = null;
    registry.attach({
      profile: registry.anon,
      state: "crashed",
      pid: null,
      memMb: null,
      browser: null,
      get crashLooped() {
        return crashLooped;
      },
      on(event: string, fn: (state: string) => void) {
        if (event === "state") listener = fn;
      },
    } as unknown as ChromeSupervisor);
    listener!("crashed");

    expect(registry.status().attention).toHaveLength(1);
    expect(acknowledgeAttention(registry, "crashloop:anon")).toMatchObject({ status: 200 });
    expect(registry.status().attention).toEqual([]);

    // A new loop, with a new "since", comes back.
    crashLooped = false;
    listener!("running");
    crashLooped = true;
    vi.setSystemTime(new Date(Date.now() + 1000));
    listener!("crashed");
    expect(registry.status().attention).toHaveLength(1);
    vi.useRealTimers();
  });

  /**
   * The line that should have been there on 15 September, M21.
   *
   * The focus guard fired ten times in three minutes while the owner typed a
   * LinkedIn password at the daemon's Chrome, and the only trace was ten
   * identical event rows nobody was reading. **A rule firing repeatedly against
   * the owner is a defect signal**, and a defect signal belongs where the
   * owner looks.
   */
  it("says so on the dashboard when the focus guard keeps fighting the owner", () => {
    // Real elapsed time would work, but it would take seconds; the window is
    // ten minutes and every one of these has to land inside it.
    vi.useFakeTimers();
    const fired = (n: number) => {
      for (let i = 0; i < n; i++) {
        registry.record({
          level: "info",
          profile: "nytimes",
          type: "focus.taken_back",
          msg: "handed it back to Terminal",
        });
        vi.setSystemTime(new Date(Date.now() + 1000));
      }
    };

    // The per-operation guard's returns are a different thing and must not
    // count: half a second borrowed during the daemon's own page drive happens
    // dozens of times a day and is nobody being fought. The live table had five
    // of these in the row on the first read.
    for (let i = 0; i < 6; i++) {
      registry.record({
        level: "info",
        profile: "nytimes",
        type: "focus.guard_returned",
        msg: "reading nytimes.com took focus 0.6s in; handed it back to Terminal",
      });
    }
    expect(registry.status().attention).toEqual([]);

    // Twice is an accident, and an accident is not worth a row.
    fired(2);
    expect(registry.status().attention).toEqual([]);

    fired(1);
    const [row] = registry.status().attention;
    expect(row).toMatchObject({ id: "focus:nytimes", type: "focus", profile: "nytimes" });
    // The remedy, because the remedy is the thing nothing was telling them.
    expect(row!.detail).toContain("3 times on nytimes");
    expect(row!.detail).toContain("Hand off");

    // Read and gone — until it happens again.
    expect(acknowledgeAttention(registry, "focus:nytimes")).toMatchObject({ status: 200 });
    expect(registry.status().attention).toEqual([]);
    fired(1);
    expect(registry.status().attention).toHaveLength(1);
    vi.useRealTimers();
  });

  /**
   * Stop and Sleep both stop a Chrome, M21.
   *
   * Before sleeping existed, nothing started a profile behind the owner's
   * back, so there was nothing for Stop to be confused with. `ensureAwake` is
   * that something. A consumer request arriving after the owner pressed Stop
   * is not permission to undo it.
   */
  it("keeps a profile the owner stopped stopped, and Start lifts it", async () => {
    fakeSupervisor(registry, "nytimes");
    await stopProfile(registry, "nytimes");
    expect(registry.stoppedByOperator("nytimes")).toBe(true);
    // Not asleep. Those are different states and only one of them wakes.
    expect(registry.isSleeping("nytimes")).toBe(false);
    expect(await registry.ensureAwake("nytimes")).toBe(false);

    await startProfile(registry, "nytimes");
    expect(registry.stoppedByOperator("nytimes")).toBe(false);
  });

  /**
   * Every other way the owner puts a profile back into service lifts it too.
   *
   * Missing one of these is the failure mode that is hard to see: a profile
   * visibly running, on a card that says running, which every consumer request
   * is still told it cannot have.
   */
  it("lifts the hand stop on restart and reset as well", async () => {
    fakeSupervisor(registry, "nytimes");
    await stopProfile(registry, "nytimes");
    await restartProfile(registry, "nytimes");
    expect(registry.stoppedByOperator("nytimes")).toBe(false);

    fakeSupervisor(registry, "anon");
    await stopProfile(registry, "anon");
    await resetProfile(registry, "anon", "operator");
    expect(registry.stoppedByOperator("anon")).toBe(false);
  });

  /**
   * The button that did nothing, M21.
   *
   * The engine row renders an Acknowledge like every other row with that
   * action, and `acknowledgeAttention` had no branch for it: pressing it
   * answered 404 and the row stayed. Spotted while adding the focus row, which
   * would have been the second dead button on the same list.
   */
  it("acknowledges a broken engine, and the row comes back when it breaks again", () => {
    const broken = (since: string) =>
      registry.store.setEngineHealth({
        engine: "quodb",
        checked_at: since,
        ok: false,
        detail: "the results page no longer parses",
        broken_since: since,
        links: null,
      });

    broken("2026-09-14T00:00:00.000Z");
    const [row] = registry.status().attention.filter((a) => a.type === "engine");
    expect(row!.id).toBe("engine:quodb");

    expect(acknowledgeAttention(registry, "engine:quodb")).toMatchObject({ status: 200 });
    expect(registry.status().attention.filter((a) => a.type === "engine")).toEqual([]);

    // Fixed, then broken again: a new break is a new row, not the one they read.
    broken("2026-09-15T00:00:00.000Z");
    expect(registry.status().attention.filter((a) => a.type === "engine")).toHaveLength(1);
  });

  it("404s for an engine that is not broken, rather than pretending it acknowledged one", () => {
    expect(acknowledgeAttention(registry, "engine:quodb")).toMatchObject({ status: 404 });
  });

  /**
   * A verification is about the session that was there, M21.
   *
   * A marker-based wake proves the session survived being stopped, and that
   * outranks any count of cookies. But it is evidence about *that* session: a
   * login wall says it is gone, and a `verified` left standing would go on
   * granting sleep on the strength of something that has lapsed.
   */
  it("retires a sleep verification when a login wall goes up", () => {
    registry.store.recordSleepVerified("nytimes");
    expect(registry.store.sleepCheck("nytimes")!.verified_at).not.toBeNull();

    registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the session lapsed",
    });

    expect(registry.store.sleepCheck("nytimes")!.verified_at).toBeNull();
  });

  /**
   * A captcha is the site being difficult, not the session being gone. Throwing
   * away the strongest evidence the daemon has because Cloudflare had an
   * opinion would make the field worthless.
   */
  it("keeps it through a captcha, which says nothing about the session", () => {
    registry.store.recordSleepVerified("nytimes");
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/",
      reason: "a bot check",
    });
    expect(registry.store.sleepCheck("nytimes")!.verified_at).not.toBeNull();
  });

  it("404s for an attention item that does not exist", () => {
    expect(acknowledgeAttention(registry, "crashloop:anon")).toMatchObject({ status: 404 });
    expect(acknowledgeAttention(registry, "ch_nope")).toMatchObject({ status: 404 });
  });
});

/**
 * The tapesearch incident, 6 September 2026.
 *
 * The owner pressed Sign in, the Cloudflare page reloaded itself every
 * eighteen seconds with a fresh __cf_chl_rt_tk in its URL, and every reload
 * looked like a new wall: fifteen challenges and fifteen notifications in six
 * minutes, all of them the same page refusing the same profile.
 */
describe("a wall that reloads itself", () => {
  const cf = (token: string) =>
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "cf_challenge",
      url: `https://auth.example.com/authorize?state=x&__cf_chl_rt_tk=${token}`,
      reason: 'the title is "Just a moment..."',
    });

  it("is one challenge however many times the token changes", () => {
    const first = cf("aaa");
    const second = cf("bbb");
    const third = cf("ccc");

    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });

  /**
   * The first version of this fix compared only against the oldest open
   * challenge. On the owner's second attempt the `login` challenge sat at
   * the front of the queue, so every reload's `cf_challenge` was compared
   * against a `login`, the kinds never matched, and they piled up behind it.
   */
  it("still collapses reloads when another kind of challenge is queued first", () => {
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://www.example.com/auth/login",
      reason: "the owner asked to sign in",
    });
    cf("aaa");
    cf("bbb");
    cf("ccc");

    // The login, and one wall — not the login and three.
    expect(registry.store.openChallenges("nytimes")).toHaveLength(2);
  });

  it("keeps a different kind of wall on the same site separate", () => {
    // A login page and a bot check are different things to do something about,
    // even when they are served by the same host.
    cf("aaa");
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://auth.example.com/login",
      reason: "a sign-in form",
    });
    expect(registry.store.openChallenges("nytimes")).toHaveLength(2);
  });

  it("keeps the same wall on a different site separate", () => {
    cf("aaa");
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "cf_challenge",
      url: "https://elsewhere.example.org/authorize",
      reason: 'the title is "Just a moment..."',
    });
    expect(registry.store.openChallenges("nytimes")).toHaveLength(2);
  });
});

/**
 * Parking a tab that will not stop asking, plan section 10 applied to one page.
 *
 * On 6 September 2026 a Cloudflare check reloaded itself every eighteen seconds
 * for forty-three minutes — forty requests to the same host from the home IP —
 * and nothing in the daemon would ever have stopped it. The breaker does not
 * count cf_challenge, deliberately; the dedupe produced one row while the tab
 * kept reloading underneath it. This is the part that stops the asking.
 */
describe("a wall that will not stop asking", () => {
  /** A CDP client that records what was asked of it. */
  function fakeClient(pages: Array<{ targetId: string; url: string }>) {
    const navigated: string[] = [];
    return {
      navigated,
      client: {
        send: async (method: string, params: Record<string, unknown>) => {
          if (method === "Target.getTargets") {
            return { targetInfos: pages.map((p) => ({ ...p, type: "page" })) };
          }
          if (method === "Target.attachToTarget") return { sessionId: `s-${params["targetId"]}` };
          if (method === "Page.navigate") navigated.push(String(params["url"]));
          return {};
        },
      },
    };
  }

  function attachFake(profile: string, pages: Array<{ targetId: string; url: string }>) {
    const { client, navigated } = fakeClient(pages);
    registry.attach({
      profile: registry.profile(profile),
      state: "running",
      pid: 1,
      memMb: 1,
      browser: { isConnected: () => true },
      cdp: client,
      crashLooped: false,
      on() {},
    } as never);
    return navigated;
  }

  const wall = (token: string) =>
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "cf_challenge",
      url: `https://auth.example.com/authorize?__cf_chl_rt_tk=${token}`,
      reason: 'the title is "Just a moment..."',
    });

  it("parks the tab on the third appearance, not the first or second", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/authorize" },
    ]);

    wall("a");
    wall("b");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated, "two is not yet a pattern").toEqual([]);

    wall("c");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated).toEqual(["about:blank"]);
  });

  it("leaves the challenge open, so the owner still has something to answer", async () => {
    attachFake("nytimes", [{ targetId: "t1", url: "https://auth.example.com/x" }]);
    wall("a"); wall("b"); wall("c");
    await new Promise((r) => setTimeout(r, 20));

    // Parking stops the asking. It does not decide the wall is dealt with.
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });

  it("says what it did, with the count", async () => {
    attachFake("nytimes", [{ targetId: "t1", url: "https://auth.example.com/x" }]);
    wall("a"); wall("b"); wall("c");
    await new Promise((r) => setTimeout(r, 20));

    const parked = registry.status().events!.find((e) => e.type === "challenge.parked");
    expect(parked).toBeDefined();
    expect(parked!.msg).toContain("3 times");
    expect(parked!.msg).toContain("example.com");
  });

  it("parks once, however many more times the wall comes back", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/x" },
    ]);
    for (const token of ["a", "b", "c", "d", "e", "f"]) wall(token);
    await new Promise((r) => setTimeout(r, 30));
    expect(navigated).toEqual(["about:blank"]);
  });

  /**
   * The half that matters most. If the owner is looking at the tab, taking
   * it away from them is worse than any number of requests — and they are the
   * one person who can actually answer the wall.
   */
  it("does not park while someone is watching", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/x" },
    ]);
    registry.liveViewAttached("nytimes");

    for (const token of ["a", "b", "c", "d"]) wall(token);
    await new Promise((r) => setTimeout(r, 30));
    expect(navigated).toEqual([]);
  });

  it("parks again once they close the live view", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/x" },
    ]);
    registry.liveViewAttached("nytimes");
    wall("a"); wall("b"); wall("c");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated).toEqual([]);

    registry.liveViewDetached("nytimes");
    wall("d");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated).toEqual(["about:blank"]);
  });

  it("counts viewers, so a second one leaving does not say nobody is here", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/x" },
    ]);
    registry.liveViewAttached("nytimes");
    registry.liveViewAttached("nytimes");
    registry.liveViewDetached("nytimes");

    for (const token of ["a", "b", "c", "d"]) wall(token);
    await new Promise((r) => setTimeout(r, 30));
    expect(navigated, "one viewer is still there").toEqual([]);
  });

  it("starts counting again after the owner answers", async () => {
    const navigated = attachFake("nytimes", [
      { targetId: "t1", url: "https://auth.example.com/x" },
    ]);
    const first = wall("a");
    wall("b"); wall("c");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated).toHaveLength(1);

    registry.resolveChallengeAs(first.id, "human");

    // A new wall after the answer is a new event, not a continuation.
    wall("d");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated, "one appearance is not three").toHaveLength(1);
  });

  it("leaves a tab that is already blank alone", async () => {
    const navigated = attachFake("nytimes", [{ targetId: "t1", url: "about:blank" }]);
    wall("a"); wall("b"); wall("c");
    await new Promise((r) => setTimeout(r, 20));
    expect(navigated).toEqual([]);
  });
});

/**
 * Handing the browser to the owner, for a site the daemon cannot sign in to.
 *
 * Tapesearch's sign-in sits behind a Cloudflare check this daemon will not
 * answer. The honest answer is not a cleverer recipe: stop our Chrome, hand
 * them a plain one on the same profile directory, and take it back with the
 * session in it. Driven here with a stand-in for the launch, so no test ever
 * opens a browser.
 */
describe("handing the browser to the owner", () => {
  /** A Chrome that never was. */
  function fakeChrome() {
    const launched: string[][] = [];
    let quits = 0;
    let alive = true;
    const start = (options: { userDataDir: string; url: string }) => {
      launched.push([options.userDataDir, options.url]);
      return {
        pid: 4242,
        startedAt: new Date().toISOString(),
        url: options.url,
        running: () => alive,
        async quit() {
          quits += 1;
          alive = false;
          return "quit" as const;
        },
      };
    };
    return { start, launched, quits: () => quits, kill: () => { alive = false; } };
  }

  it("stops the daemon's Chrome before handing the directory over", async () => {
    const chrome = fakeChrome();
    const { calls } = fakeSupervisor(registry, "nytimes");

    const result = await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    // Two Chromes on one profile directory is how a profile gets corrupted.
    expect(calls).toContain("stop");
    expect(result.status).toBe(200);
    expect(chrome.launched).toHaveLength(1);
  });

  it("raises a challenge that says there is no live view of it", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
    // The owner has to know where to go, and it is not the live view. The
    // reason rides in the event, which is what the dashboard shows them.
    const detected = registry.status().events!.find((e) => e.type === "challenge.detected")!;
    expect(detected.msg).toMatch(/screen/i);
    expect(detected.msg).toMatch(/no debugging port|no live view/i);
    expect(registry.status().events!.some((e) => e.type === "handoff.started")).toBe(true);
  });

  it("refuses the anonymous profile, which signs in to nothing", async () => {
    const chrome = fakeChrome();
    const result = await startHandoffFor(registry, "anon", { start: chrome.start, url: "https://x.test/" });
    expect(result.status).toBe(409);
    expect(chrome.launched).toEqual([]);
  });

  it("refuses a second hand-off while one is running", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    const again = await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    expect(again.status).toBe(409);
    expect(chrome.launched).toHaveLength(1);
  });

  it("refuses when the profile has no login URL to hand off to", async () => {
    // Better than launching a browser at nowhere and letting the owner work
    // out why they are looking at a blank tab.
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    const result = await startHandoffFor(registry, "nytimes", { start: chrome.start });
    expect(result.status).toBe(400);
    expect((result.body as { error: string }).error).toBe("no_signin_url");
    expect(chrome.launched).toEqual([]);
  });

  it("takes the browser back, relaunches, and reports what the probe said", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    const done = await finishHandoffFor(registry, "nytimes", {
      probe: async () => ({ result: "ok" }),
    });

    expect(chrome.quits()).toBe(1);
    expect(registry.supervisor("nytimes")!.state).toBe("running");
    expect(done.body).toMatchObject({ browser: "quit", auth: "ok" });
    expect(registry.status().events!.some((e) => e.type === "handoff.finished")).toBe(true);
  });

  it("says unknown rather than ok when the probe cannot tell", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    const done = await finishHandoffFor(registry, "nytimes", {
      probe: async () => ({ result: "unknown" }),
    });
    // A hand-off that cannot be verified is not a hand-off that worked.
    expect(done.body).toMatchObject({ auth: "unknown" });
  });

  /**
   * The 409 on a freshly signed-in profile, 15 September 2026.
   *
   * The hand-off raises a `login` challenge so the profile refuses sessions
   * while the owner has the browser. Nothing retired it. Wired was signed in
   * by hand, the daemon took the browser back, and the next `POST /api/sessions`
   * answered `challenge_pending` on a profile that had just been signed in.
   */
  it("resolves the wall it raised, so the profile takes sessions again", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);

    const done = await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }) });

    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    expect(registry.store.pendingChallenge("nytimes")).toBeNull();
    // `human`, because a human did it — and because that is the resolution the
    // autonomous sign-in guard reads.
    expect((done.body as { resolved: string[] }).resolved).toHaveLength(1);
  });

  /**
   * washingtonpost and theatlantic, 6 December 2026: the owner pressed Done, the keep-alive probe said login_required,
   * and `handoff.finished` closed the login challenge as `human` anyway. A challenge closes on evidence (9183f1a), and
   * the hand-off's own probe is the evidence.
   */
  it("leaves the wall open when its own probe says login_required", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    const [wall] = registry.store.openChallenges("nytimes");
    expect(wall).toBeDefined();

    const done = await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "login_required" }) });

    // The browser is taken back and restarted either way; only the closing waits for evidence.
    expect(chrome.quits()).toBe(1);
    expect(registry.supervisor("nytimes")!.state).toBe("running");
    expect(registry.handoff("nytimes")).toBeFalsy();
    expect(done.body).toMatchObject({ browser: "quit", auth: "login_required", left_open: [wall!.id] });
    expect((done.body as { resolved?: string[] }).resolved).toBeUndefined();
    expect(registry.store.openChallenges("nytimes").map((c) => c.id)).toEqual([wall!.id]);
    expect(registry.store.pendingChallenge("nytimes")).not.toBeNull();
    const finished = registry.status().events!.filter((e) => e.type === "handoff.finished");
    expect(finished.at(-1)).toMatchObject({ level: "warn" });
    expect(finished.at(-1)!.msg).toContain("stay");
  });

  it("records what Chrome wrote about its exit, read before the restart", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }), exitType: () => "SessionEnded" });
    const finished = registry.status().events!.filter((e) => e.type === "handoff.finished");
    expect(finished.at(-1)!.msg).toContain("Chrome recorded exit_type SessionEnded");
  });

  it("carries the cookie file as the quit left it, between the quit and the restart, by name only", async () => {
    const chrome = fakeChrome();
    const { calls } = fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    calls.length = 0;
    const seen: string[] = [];
    const at = new Date(Date.now() + 1000).toISOString();
    const done = await finishHandoffFor(registry, "nytimes", {
      probe: async () => ({ result: "login_required" }),
      cookieFile: (_dir, domains) => {
        seen.push(`quits ${chrome.quits()}; ${calls.join(",") || "no start yet"}; ${domains.length} domains`);
        return [
          { host: ".nytimes.com", name: "a_login", persistent: false, created: at, updated: at, expires: null },
          { host: ".nytimes.com", name: "old", persistent: true, created: "2020-01-01T00:00:00.000Z", updated: "2020-01-01T00:00:00.000Z", expires: "2030-01-01T00:00:00.000Z" },
        ];
      },
    });
    // Read while the owner's Chrome has just quit and before the daemon's own starts.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^quits 1; no start yet; [1-9]\d* domains$/);
    expect(done.body).toMatchObject({ cookies: { total: 2, session: 1, written_total: 1, written: [{ name: "a_login", persistent: false }] } });
    const msg = registry.status().events!.filter((e) => e.type === "handoff.finished").at(-1)!.msg;
    expect(msg).toContain("nytimes.com a_login (session)");
    expect(msg).not.toContain("old (");
  });

  it("reads no jar when no hand-off was running", async () => {
    fakeSupervisor(registry, "nytimes");
    let reads = 0;
    const done = await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }), cookieFile: () => (reads++, []) });
    expect(reads).toBe(0);
    expect((done.body as { cookies?: unknown }).cookies).toBeUndefined();
  });

  it("keeps the sign-in record when the probe says login_required, and clears it on ok", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    const clear = vi.spyOn(registry.store, "clearSignInAttempt");

    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "login_required" }) });
    expect(clear).not.toHaveBeenCalled();

    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }) });
    expect(clear).toHaveBeenCalledWith("nytimes");
  });

  it("still closes the wall when the probe cannot tell (unknown), as before", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    const done = await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "unknown" }) });
    expect((done.body as { resolved: string[] }).resolved).toHaveLength(1);
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
  });

  /**
   * Two Chromes on one profile directory is how a profile gets corrupted, and
   * the hand-off stops the daemon's for exactly that reason.
   *
   * The card no longer offers Start or Restart during a hand-off, but a card is
   * not the only door — which is the lesson of the `handoff/done` defect on the
   * same day. The route holds the rule.
   */
  it("refuses to start a second Chrome on a profile the owner is holding", async () => {
    const chrome = fakeChrome();
    const { calls } = fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    calls.length = 0;

    const started = await startProfile(registry, "nytimes");
    const restarted = await restartProfile(registry, "nytimes");

    expect(started.status).toBe(409);
    expect(restarted.status).toBe(409);
    expect(JSON.stringify(started.body)).toContain("handoff/done");
    // Nothing was launched, and nothing was stopped out from under them either.
    expect(calls).toEqual([]);
  });

  /** And the card offers that ending, which until now existed only in curl. */
  it("puts the hand-off on the card, so the dashboard has a Done to press", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    const card = registry.status().profiles.find((p) => p.id === "nytimes")!;
    expect(card.handoff).toBe(true);

    await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }) });
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.handoff).toBeUndefined();
  });

  /** The hand-off's own share of the rule above: it ends with the profile in service. */
  it("lifts a hand stop, because a finished hand-off is the owner putting it back", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await stopProfile(registry, "nytimes");
    expect(registry.stoppedByOperator("nytimes")).toBe(true);

    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });
    await finishHandoffFor(registry, "nytimes", { probe: async () => ({ result: "ok" }) });
    expect(registry.stoppedByOperator("nytimes")).toBe(false);
  });

  it("forgets a browser the owner closed themselves", async () => {
    const chrome = fakeChrome();
    fakeSupervisor(registry, "nytimes");
    await startHandoffFor(registry, "nytimes", { start: chrome.start, url: "https://x.test/login" });

    chrome.kill();
    // They pressed Cmd+Q instead of Done. The hand-off is over either way.
    expect(registry.handoff("nytimes")).toBeUndefined();
  });
});

/**
 * The four endings a row can have, M22, and the one that was missing.
 *
 * The owner asked whether to press "Resolved" on `anon`'s Condé Nast row —
 * a bot check on an identity host for an account `anon` does not have — and
 * neither button they had said the true thing. "Resolved" records `human`:
 * somebody dealt with it, which is false, since nobody cleared that captcha and
 * nobody ever will. "Acknowledge" is honest and only hides the row, leaving the
 * challenge open for everything that asks whether a wall is standing. **One
 * button lied and the other did half the job.**
 *
 * `abandoned` is what the 24h sweep already records for exactly this, so the
 * accurate word existed and only the person was unable to use it.
 */
describe("ending a wall nobody can clear", () => {
  function walled(): { registry: Registry; id: string } {
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const raised = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://id.example.invalid/interaction/x/email",
      reason: "a bot check for an account this profile does not have",
      during: "investigation",
    });
    return { registry, id: raised.id };
  }

  it("records that nobody cleared it, rather than that somebody did", () => {
    const { registry, id } = walled();
    const result = resolveChallenge(registry, id, "abandoned");
    expect(result.status).toBe(200);
    expect(registry.store.challenge(id)!.resolution).toBe("abandoned");
  });

  /**
   * And it actually disarms. This is what Acknowledge did not do:
   * `attentionChallenges()` filters on `acknowledged_at`, `openChallenges()`
   * filters on `resolved_at`, so an acknowledged wall left the dashboard and
   * stayed pending — and everything that asks "is there a challenge here"
   * still said yes.
   */
  it("stops the profile having a pending challenge", () => {
    const { registry, id } = walled();
    expect(registry.store.pendingChallenge("anon")).toBeTruthy();
    resolveChallenge(registry, id, "abandoned");
    expect(registry.store.pendingChallenge("anon")).toBeFalsy();
  });

  /**
   * Giving up on one wall settles that wall and nothing else.
   *
   * `human` sweeps every other open challenge on the profile, because whatever
   * the owner just did in that browser settles all of them. That is true of
   * signing in and false of giving up: abandoning a Condé Nast check says
   * nothing about a Cloudflare check on another site, and recording that it did
   * would be the same falsification with a wider blast radius.
   */
  it("does not close other walls the way a real sign-in does", () => {
    const { registry, id } = walled();
    const other = registry.raiseChallenge({
      profile: "anon",
      kind: "cf_challenge",
      url: "https://elsewhere.example.invalid/check",
      reason: "a different wall entirely",
    });
    resolveChallenge(registry, id, "abandoned");
    expect(registry.store.challenge(other.id)!.resolved_at, "the other wall was swept up").toBeNull();
  });

  /** And `human` still sweeps, because that behaviour is not what changed. */
  it("still closes the others when a human really did deal with it", () => {
    const { registry, id } = walled();
    const other = registry.raiseChallenge({
      profile: "anon",
      kind: "cf_challenge",
      url: "https://elsewhere.example.invalid/check",
      reason: "a different wall entirely",
    });
    resolveChallenge(registry, id, "human");
    expect(registry.store.challenge(other.id)!.resolution).toBe("human");
  });
});

/**
 * And the row says what it is asking for, M22.
 *
 * `action` was the constant `"takeover"` for every open challenge, and the
 * dashboard renders that as a **primary** button into the live view — so a wall
 * the daemon was *sent* to find was the loudest thing on the page, asking for
 * an action that cannot succeed.
 */
describe("what an attention row asks for", () => {
  function rowFor(during: "investigation" | "session"): { action: string; live_url: string | null } {
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    registry.raiseChallenge({
      // A subscription profile's: anon's investigation walls are acknowledged on raise and never reach the box (30 October 2026).
      profile: during === "investigation" ? "nytimes" : "anon",
      kind: "captcha",
      url: "https://id.example.invalid/check",
      reason: "a bot check",
      during,
    });
    const row = registry.status().attention.find((a) => a.type === "challenge")!;
    return { action: row.action, live_url: row.live_url };
  }

  it("does not ask for a takeover of a wall nobody wants cleared", () => {
    expect(rowFor("investigation").action).toBe("acknowledge");
  });

  it("still asks for one when the daemon ran into the wall", () => {
    expect(rowFor("session").action).toBe("takeover");
  });

  /**
   * **And never for a wall that is already over.**
   *
   * The abandon sweep gave up on `anon`'s Condé Nast challenge at the 24-hour
   * mark and wrote `resolution: "abandoned"`. The row stayed — deliberately,
   * since a wall we backed off from should remain visible — and went on
   * offering a primary button to go and clear it. The daemon had concluded
   * nobody could, written that down, and kept saying the old thing.
   *
   * Asserted on `resolved_at` rather than on the resolution, because the
   * question is *is this over*. `attentionChallenges` happens to keep only
   * abandoned rows today; deriving from that would break the moment it kept
   * another.
   */
  it("does not ask for a takeover of a challenge that is already over", () => {
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const challenge = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://www.example.invalid/",
      reason: "a bot check",
      // The case that matters: the daemon *did* run into it, so before the
      // sweep this row correctly asked for a takeover.
      during: "session",
    });
    expect(registry.status().attention[0]!.action, "open, so a person can still try").toBe(
      "takeover",
    );

    registry.resolveChallengeAs(challenge.id, "abandoned", "nobody could clear it");

    const row = registry.status().attention.find((a) => a.type === "challenge");
    expect(row, "an abandoned wall stays visible — the 13 September lesson").toBeDefined();
    expect(row!.action, "nothing to take over; it is over").toBe("acknowledge");
    // And the link survives, so the owner can still go and look at it.
    expect(row!.live_url).toContain(challenge.id);
  });

  /**
   * **And it keeps the link either way.** The first version of this change
   * dropped it, because the dashboard renders `live_url` only inside the
   * `takeover` branch — which would have fixed "the row asks for something
   * nobody wants" by making a wall impossible to look at, three hours after
   * looking at one was made safe.
   */
  it("keeps a way to go and look, whatever it is asking for", () => {
    expect(rowFor("investigation").live_url).toBeTruthy();
    expect(rowFor("session").live_url).toBeTruthy();
  });
});
