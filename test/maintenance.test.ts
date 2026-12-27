import { beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry, type WakeReason } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { closeSession } from "../src/api/sessions.ts";

const logger = pino({ level: "silent" });
let registry: Registry;
let resets = 0;

function withAnonSupervisor() {
  resets = 0;
  registry.attach({
    profile: registry.anon,
    state: "running",
    pid: 1,
    memMb: 1,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
    async stop() {},
    async start() {},
    async reset() {
      resets += 1;
    },
  } as unknown as ChromeSupervisor);
}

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
  withAnonSupervisor();
});

const scheduler = () => new MaintenanceScheduler({ registry, logger });

describe("the scheduled anon reset", () => {
  it("schedules a first reset rather than wiping the profile at startup", async () => {
    const result = await scheduler().tick();
    expect(result.profiles_reset).toEqual([]);
    expect(resets).toBe(0);

    const state = registry.store.resetState("anon");
    expect(new Date(state.next_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("resets when the due time has passed, and schedules the next one", async () => {
    registry.store.setResetState({
      profile: "anon",
      last_at: null,
      last_trigger: null,
      next_at: new Date(Date.now() - 1000).toISOString(),
    });

    const result = await scheduler().tick();
    expect(result.profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);

    const state = registry.store.resetState("anon");
    expect(state.last_trigger).toBe("schedule");
    expect(new Date(state.next_at!).getTime()).toBeGreaterThan(Date.now());
    expect(registry.status().events.map((e) => e.type)).toContain("profile.reset");
  });

  it("leaves a profile with no reset block alone", async () => {
    const noReset = parseConfig(
      configYaml((doc) => {
        delete doc.profiles[0].reset;
      }),
    );
    registry.updateConfig(noReset);
    await scheduler().tick();
    expect(registry.store.resetState("anon").next_at).toBeNull();
  });
});

describe("giving up on a challenge", () => {
  const raise = (agoMs: number) =>
    registry.store.insertChallenge({
      id: `ch_${agoMs}`,
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      title: "Log in",
      detected_at: new Date(Date.now() - agoMs).toISOString(),
      detected_during: "keepalive",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });

  it("leaves a challenge alone until it is a day old", async () => {
    raise(23 * 60 * 60_000);
    expect((await scheduler().tick()).challenges_abandoned).toEqual([]);
  });

  it("abandons one after 24 hours and says so", async () => {
    const stale = raise(25 * 60 * 60_000);
    const result = await scheduler().tick();

    expect(result.challenges_abandoned).toEqual([stale.id]);
    expect(registry.store.challenge(stale.id)!.resolution).toBe("abandoned");
    expect(registry.status().events.map((e) => e.type)).toContain("challenge.abandoned");
  });

  it("keeps the attention row until the owner acknowledges it", async () => {
    const stale = raise(25 * 60 * 60_000);
    await scheduler().tick();

    // Given up on, but not hidden: the owner still has to see it happened.
    expect(registry.status().attention.map((item) => item.id)).toContain(stale.id);
    registry.acknowledgeAttention(stale.id);
    expect(registry.status().attention.map((item) => item.id)).not.toContain(stale.id);
  });

  it("stops blocking new sessions once it is abandoned", async () => {
    const stale = raise(25 * 60 * 60_000);
    expect(registry.store.pendingChallenge("nytimes")?.id).toBe(stale.id);
    await scheduler().tick();
    expect(registry.store.pendingChallenge("nytimes")).toBeNull();
  });
});

describe("closing a breaker at the end of its cooldown", () => {
  it("closes it and records why", async () => {
    const breaker = registry.breaker("anon");
    for (let i = 0; i < breaker.config.trip_after; i++) breaker.record();
    expect(registry.breakerState("anon").state).toBe("open");

    // Not yet.
    expect((await scheduler().tick()).breakers_closed).toEqual([]);

    const after = Date.now() + (breaker.config.cooldown_minutes + 1) * 60_000;
    const result = await scheduler().tick(after);
    expect(result.breakers_closed).toEqual(["anon"]);
    expect(registry.breakerState("anon").state).toBe("closed");

    const closed = registry.status().events.find((e) => e.type === "policy.breaker_closed");
    expect(closed?.msg).toBe("cooldown elapsed");
  });

  it("says nothing about a breaker that was never open", async () => {
    expect((await scheduler().tick()).breakers_closed).toEqual([]);
    expect(registry.status().events.map((e) => e.type)).not.toContain("policy.breaker_closed");
  });
});

/**
 * The idle timer, M21.
 *
 * The owner's machine has 16 GB and swap nearly full, and three subs
 * profiles sit idle for days between keep-alives. This gives that memory back
 * without anybody pressing anything — but every clause below is a way of saying
 * "not yet" rather than "no", because the cost of sleeping the wrong profile at
 * the wrong moment is a lost session or an interrupted request.
 */
describe("sleeping a profile that has been idle long enough", () => {
  /** A subs profile that is running, sleepable, and has an idle window set. */
  function idleProfile(idleAfter = "30m") {
    registry = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          const nytimes = (doc.profiles as Array<Record<string, unknown>>).find(
            (p) => p["id"] === "nytimes",
          )!;
          nytimes["idle_after"] = idleAfter;
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    let stopped = false;
    registry.attach({
      profile: registry.profile("nytimes"),
      get state() {
        return stopped ? "stopped" : "running";
      },
      pid: 2,
      memMb: 1,
      browser: {
        isConnected: () => true,
        contexts: () => [
          {
            // Persistent, on the profile's own domain: nothing to lose.
            cookies: async () => [
              { name: "NYT-S", domain: ".nytimes.com", expires: Date.now() / 1000 + 86_400 },
            ],
          },
        ],
      },
      crashLooped: false,
      // Started two hours ago, so the navigation below is after it and the jar
      // reading counts. A reading taken before the first navigation since
      // launch grants nothing — see sleep-policy.test.ts.
      startedAt: Date.now() - 2 * 60 * 60_000,
      on() {},
      async stop() {
        stopped = true;
      },
      async start() {
        stopped = false;
      },
    } as unknown as ChromeSupervisor);
    // A navigation an hour ago, so it is idle by any window shorter than that.
    registry.recordNavigation("nytimes", "https://www.nytimes.com/", Date.now() - 60 * 60_000);
    return registry;
  }

  /**
   * Absent means never, with no default anywhere. Until the owner has the
   * numbers and writes one, this feature does nothing at all.
   */
  it("does nothing to a profile with no idle window configured", async () => {
    const r = idleProfile();
    // The `anon` profile in this config has no idle_after.
    r.recordNavigation("anon", "https://example.test/", Date.now() - 24 * 60 * 60_000);
    const result = await scheduler().tick();
    expect(result.profiles_slept).not.toContain("anon");
  });

  it("sleeps one that has been idle past its window", async () => {
    idleProfile("30m");
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual(["nytimes"]);
    expect(registry.isSleeping("nytimes")).toBe(true);
    // And it counts, so the card can show what sleeping cost and saved.
    expect(registry.store.counters("nytimes").sleeps_today).toBe(1);
  });

  it("leaves one that is inside its window alone", async () => {
    idleProfile("4h");
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual([]);
  });

  /**
   * The first design question, answered: a granted session means somebody is
   * driving that browser, and the clock starts when they let go.
   */
  it("never sleeps a profile with a granted session, however idle the clock says", async () => {
    const r = idleProfile("30m");
    const session = r.sessions.create({
      profile: "nytimes",
      url: "https://www.nytimes.com/",
      caller: "test",
    });
    expect(r.activeSessions("nytimes")).toBe(1);

    expect((await scheduler().tick()).profiles_slept).toEqual([]);

    // And the clock starts when they let go, not from before they began: this
    // profile's last navigation was an hour ago, and it is still not idle the
    // instant the session closes.
    closeSession(r, session.id);
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
    expect(r.lastActiveAt("nytimes")).toBeGreaterThan(Date.now() - 1000);
  });

  /**
   * An open challenge is the owner possibly standing in front of a wall in
   * the live view. Stopping the browser would take it away mid-answer.
   */
  it("never sleeps a profile with an open challenge", async () => {
    idleProfile("30m");
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/",
      reason: "a bot check",
    });
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual([]);
  });

  /**
   * "We have not seen it used" and "it has not been used" are the same sentence
   * in the dangerous direction. A profile with no evidence either way is left
   * alone until something happens to it.
   */
  it("does not treat an absence of evidence as idleness", async () => {
    idleProfile("30m");
    // No navigation, no session, no live view — and crucially no supervisor
    // start time either, so there is nothing to measure from.
    const bare = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          const nytimes = (doc.profiles as Array<Record<string, unknown>>).find(
            (p) => p["id"] === "nytimes",
          )!;
          nytimes["idle_after"] = "1m";
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    expect(bare.lastActiveAt("nytimes")).toBeNull();
    const result = await new MaintenanceScheduler({ registry: bare, logger }).tick();
    expect(result.profiles_slept).toEqual([]);
  });

  /**
   * And the policy still has the last word. A jar that refuses is a jar that
   * refuses, however long the profile has been sitting there.
   */
  it("still asks maySleep, and takes no for an answer", async () => {
    const r = idleProfile("30m");
    // The same profile, but its jar now holds a session cookie. The timer
    // re-reads rather than trusting what is on file, so this is what it sees.
    const supervisor = r.supervisor("nytimes")!;
    (supervisor as unknown as { browser: unknown }).browser = {
      isConnected: () => true,
      contexts: () => [{ cookies: async () => [{ name: "sid", domain: ".nytimes.com" }] }],
    };
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual([]);
  });
});

/**
 * Card SL1: a "no" of the sleep check holds for thirty minutes.
 *
 * A subs profile with a session cookie that no sleep can verify was asked again at every tick once its window had
 * passed: a jar read, an event and a store row a minute for as long as its Chrome stayed up (`bcpl` on the mini, 832
 * reads in 33 hours). The answer was the same each time. It is now asked again after a visit, a restart or a wake, and
 * otherwise after thirty minutes; one profile's "no" holds back no other profile's question.
 */
describe("a no of the sleep check, asked again", () => {
  const T0 = Date.now();
  const MIN = 60_000;
  let reads: Record<string, number>;
  let started: Record<string, number>;
  /** A Chrome that is not connected at the moment: the jar cannot be read and nobody has looked. */
  let away: Record<string, boolean>;
  /** One scheduler for the whole test: the hold is its memory, as the daemon's one scheduler keeps it. */
  let sched: MaintenanceScheduler | undefined;

  function twoProfiles() {
    registry = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          const profiles = doc.profiles as Array<Record<string, unknown>>;
          profiles.find((p) => p["id"] === "nytimes")!["idle_after"] = "30m";
          profiles.push({ id: "wsj", class: "subs", cdp_port: 7712, domains: ["wsj.com"], idle_after: "30m", keepalive: { every: "3d", url: "https://www.wsj.com/" } });
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    sched = undefined;
    reads = { nytimes: 0, wsj: 0 };
    started = { nytimes: T0 - 2 * 60 * MIN, wsj: T0 - 2 * 60 * MIN };
    away = { nytimes: false, wsj: false };
    for (const id of ["nytimes", "wsj"]) {
      const domain = id === "wsj" ? ".wsj.com" : ".nytimes.com";
      let stopped = false;
      registry.attach({
        profile: registry.profile(id),
        get state() {
          return stopped ? "stopped" : "running";
        },
        pid: 2,
        memMb: 1,
        browser: {
          isConnected: () => !away[id],
          contexts: () => [
            {
              cookies: async () => {
                reads[id]! += 1;
                // A session cookie on its own domain: the jar says no, and no sleep has verified it.
                return [{ name: "sid", domain }];
              },
            },
          ],
        },
        crashLooped: false,
        get startedAt() {
          return started[id];
        },
        on() {},
        async stop() {
          stopped = true;
        },
        async start() {
          stopped = false;
        },
      } as unknown as ChromeSupervisor);
      registry.recordNavigation(id, `https://${id === "wsj" ? "www.wsj.com" : "www.nytimes.com"}/`, T0 - 60 * MIN);
    }
    return registry;
  }

  /** The tick at `minutes` past T0, which is what the scheduler would see then. */
  const tickAt = (minutes: number) => (sched ??= scheduler()).tick(T0 + minutes * MIN);

  it("reads the jar once, and not again within thirty minutes", async () => {
    twoProfiles();
    await tickAt(0);
    expect(reads["nytimes"]).toBe(1);
    for (const m of [1, 2, 10, 29]) await tickAt(m);
    expect(reads["nytimes"]).toBe(1);
    expect(registry.isSleeping("nytimes")).toBe(false);
  });

  it("asks again when thirty minutes have gone", async () => {
    twoProfiles();
    await tickAt(0);
    await tickAt(31);
    expect(reads["nytimes"]).toBe(2);
    // and holds again from there
    await tickAt(40);
    expect(reads["nytimes"]).toBe(2);
  });

  it("asks again at once after a visit", async () => {
    twoProfiles();
    await tickAt(0);
    // A visit that is itself still past the window, so only the visit tells the check anything has happened.
    registry.recordNavigation("nytimes", "https://www.nytimes.com/", T0 - 50 * MIN);
    await tickAt(1);
    expect(reads["nytimes"]).toBe(2);
  });

  it("asks again at once after a restart or a wake", async () => {
    twoProfiles();
    await tickAt(0);
    // A new Chrome, started before the window opens again: only its start time says it is a different one.
    started["nytimes"] = T0 - 45 * MIN;
    await tickAt(1);
    expect(reads["nytimes"]).toBe(2);
  });

  it("does not remember a no when nobody looked: a Chrome not connected is asked again a minute later", async () => {
    twoProfiles();
    away["nytimes"] = true;
    await tickAt(0);
    expect(reads["nytimes"]).toBe(0);
    away["nytimes"] = false;
    await tickAt(1);
    // The real answer is asked for at once, not after thirty minutes; and that one is a no that holds.
    expect(reads["nytimes"]).toBe(1);
    await tickAt(2);
    expect(reads["nytimes"]).toBe(1);
  });

  it("holds back no other profile's question", async () => {
    twoProfiles();
    await tickAt(0);
    expect(reads).toEqual({ nytimes: 1, wsj: 1 });
    // Only the Journal's profile is visited; the Times' "no" still holds and the Journal's is lifted.
    registry.recordNavigation("wsj", "https://www.wsj.com/", T0 - 50 * MIN);
    await tickAt(1);
    expect(reads).toEqual({ nytimes: 1, wsj: 2 });
  });
});

/**
 * The grace rule, M21, pulled forward from M23 and widened.
 *
 * A Chrome that is up because the **daemon** put it there — the boot loop, or
 * the profile's own keep-alive — and that nobody has asked for since, goes back
 * after ten minutes instead of holding memory for the whole window.
 *
 * Without it the window is unreachable in practice. `lastActiveAt` includes
 * `supervisor.startedAt`, so every restart sets every profile's clock to now;
 * with windows of two and three hours and a restart every few minutes, **no
 * profile in this daemon's history had ever slept by timer**, on a machine
 * showing 205 MB free and 1.8 GB of swap in use. A daily keep-alive has the
 * same shape for a different reason: one page load holding a browser up for
 * three hours.
 */
describe("a profile that is up only because the daemon put it there", () => {
  /** Same fixture as above, with the clock and the wake reason as parameters. */
  function upFor(reason: WakeReason, minutesAgo: number, window = "3h") {
    registry = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          const nytimes = (doc.profiles as Array<Record<string, unknown>>).find(
            (p) => p["id"] === "nytimes",
          )!;
          nytimes["idle_after"] = window;
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    let stopped = false;
    registry.attach({
      profile: registry.profile("nytimes"),
      get state() {
        return stopped ? "stopped" : "running";
      },
      pid: 2,
      memMb: 1,
      browser: {
        isConnected: () => true,
        contexts: () => [
          {
            cookies: async () => [
              { name: "NYT-S", domain: ".nytimes.com", expires: Date.now() / 1000 + 86_400 },
            ],
          },
        ],
      },
      crashLooped: false,
      startedAt: Date.now() - minutesAgo * 60_000,
      on() {},
      async stop() {
        stopped = true;
      },
      async start() {
        stopped = false;
      },
    } as unknown as ChromeSupervisor);
    // The keep-alive's own visit, which is a navigation like any other — and
    // is exactly why the wake reason cannot be read off the activity clock.
    registry.recordNavigation("nytimes", "https://www.nytimes.com/", Date.now() - minutesAgo * 60_000);
    registry.noteWake("nytimes", reason);
    return registry;
  }

  it("sleeps eleven minutes after a boot, inside a three-hour window", async () => {
    upFor("boot", 11);
    expect((await scheduler().tick()).profiles_slept).toEqual(["nytimes"]);
    expect(registry.isSleeping("nytimes")).toBe(true);
  });

  /** The manager's case: woken by its own keep-alive, nothing asked, asleep at eleven minutes. */
  it("sleeps eleven minutes after its own keep-alive woke it", async () => {
    upFor("keepalive", 11);
    expect((await scheduler().tick()).profiles_slept).toEqual(["nytimes"]);
  });

  /** And not at nine, so the grace is a grace and not a rounding error. */
  it("leaves it alone inside the ten minutes", async () => {
    upFor("boot", 9);
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /**
   * The other half of the manager's test, and the one that makes this safe:
   * **woken by a keep-alive and then actually used gets the full window.**
   * Anything that wants a profile goes through `ensureAwake`, which marks it
   * `request`, and a `request` profile is judged on `idle_after` as before.
   */
  it("gives the full window to one something asked for", async () => {
    upFor("keepalive", 11);
    registry.noteWake("nytimes", "request");
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /**
   * And the reason never downgrades. A profile booted, then requested, then
   * visited by its own keep-alive is still a profile somebody wanted — the
   * keep-alive tick must not pull it back into the grace branch.
   */
  it("does not let a later keep-alive undo a request", async () => {
    upFor("boot", 11);
    registry.noteWake("nytimes", "request");
    registry.noteWake("nytimes", "keepalive");
    expect(registry.wokenFor("nytimes")).toBe("request");
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /**
   * **Woken to be looked at, and nothing happened**, M25.
   *
   * The owner opened views on profiles repeatedly one evening and closed
   * them without navigating. Every one took the full three-hour window at
   * roughly 450 MB, on a machine that was already swapping, because the live
   * view called `ensureAwake` with its default of `request` — right for every
   * other caller and wrong for the one that is somebody asking to *look*.
   */
  it("sleeps eleven minutes after a view that went nowhere", async () => {
    upFor("look", 11);
    expect((await scheduler().tick()).profiles_slept).toEqual(["nytimes"]);
  });

  /**
   * **A navigation is not a wake**, which is the clause the vocabulary cannot
   * carry. Drive the view to a real site and nothing calls `noteWake`: the
   * reason stays `look` while the profile has just been somewhere and has
   * cookies settling, which is the state M21's blind-reading work protects.
   */
  it("gives the full window to a view that actually went somewhere", async () => {
    upFor("look", 11);
    registry.recordNavigation("nytimes", "https://www.nytimes.com/", Date.now());
    expect(registry.wokenFor("nytimes"), "nothing upgraded the reason").toBe("look");
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /** And anything that asks for work while somebody watches takes it back. */
  it("gives the full window when a request arrives during the view", async () => {
    upFor("look", 11);
    registry.noteWake("nytimes", "request");
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /**
   * Looking at a profile that was already up for the daemon's own reasons must
   * not *cost* it the grace it already had. `look` outranks `boot`, so the
   * reason moves — and the second clause has to catch it, or this change would
   * have made boot-woken profiles worse.
   */
  it("does not take the grace away from a boot-woken profile somebody looked at", async () => {
    upFor("boot", 11);
    registry.noteWake("nytimes", "look");
    expect(registry.wokenFor("nytimes")).toBe("look");
    expect((await scheduler().tick()).profiles_slept).toEqual(["nytimes"]);
  });

  /**
   * And the owner can check the sentence against what they did. A grace
   * that fires silently is indistinguishable from a bug that stops a profile
   * before its time.
   */
  it("says which clause let it go early", async () => {
    upFor("look", 11);
    await scheduler().tick();
    const said = registry.store
      .queryEvents({ profile: "nytimes", type: "profile.slept", limit: 5 })
      .map((e) => e.msg);
    expect(said.join(" ")).toContain("woken to be looked at and nothing happened");
  });

  /**
   * **The grace must not fire while somebody is still looking.**
   *
   * Asserted rather than assumed, because this change is what makes it
   * load-bearing: `liveViewAttached` begins an activity line that
   * `busyForSleep` checks, and that guard sits above the grace branch. I very
   * nearly rebuilt it in duplicate once; this is the test instead.
   */
  it("does not sleep a profile while a viewer is attached to it", async () => {
    upFor("look", 11);
    registry.liveViewAttached("nytimes");
    // It answers with the reason rather than a boolean, which is the better
    // shape — the guard says *what* is busy, so a refusal to sleep is legible.
    expect(registry.busyForSleep("nytimes"), "an attached viewer is busy").toContain("live view");
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });

  /**
   * A window shorter than the grace wins. `idle_after: 5m` is the owner
   * asking for five minutes, and stretching it to ten because the daemon
   * started the browser would be the rule overriding them.
   */
  it("never lengthens a window shorter than the grace", async () => {
    upFor("boot", 6, "5m");
    expect((await scheduler().tick()).profiles_slept).toEqual(["nytimes"]);
  });

  /** And the verdict still decides. A profile that may not sleep does not. */
  it("still asks whether sleeping is safe at all", async () => {
    upFor("boot", 11);
    registry.attach({
      profile: registry.profile("nytimes"),
      state: "running",
      pid: 2,
      memMb: 1,
      browser: {
        isConnected: () => true,
        // A session cookie, unverified: stays up whatever the clock says.
        contexts: () => [{ cookies: async () => [{ name: "s", domain: ".nytimes.com" }] }],
      },
      crashLooped: false,
      startedAt: Date.now() - 11 * 60_000,
      on() {},
      async stop() {},
      async start() {},
    } as unknown as ChromeSupervisor);
    expect((await scheduler().tick()).profiles_slept).toEqual([]);
  });
});

/**
 * Card y (plan d0132e2): a Chrome that has loaded no page since it started holds
 * no session cookie, so it may sleep as `nothing_loaded`; and an open challenge
 * that only notified the owner holds its profile up for half an hour, not a day.
 */
describe("a Chrome that has loaded nothing, and a wall nobody is answering", () => {
  /** nytimes, a 30-minute window, started two hours ago and never navigated since. */
  function restartedProfile(cookies: () => Promise<unknown[]>) {
    registry = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          const nytimes = (doc.profiles as Array<Record<string, unknown>>).find((p) => p["id"] === "nytimes")!;
          nytimes["idle_after"] = "30m";
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    let stopped = false;
    registry.attach({
      profile: registry.profile("nytimes"),
      get state() {
        return stopped ? "stopped" : "running";
      },
      pid: 2,
      memMb: 1,
      browser: { isConnected: () => true, contexts: () => [{ cookies }] },
      crashLooped: false,
      startedAt: Date.now() - 2 * 60 * 60_000,
      on() {},
      async stop() {
        stopped = true;
      },
      async start() {
        stopped = false;
      },
    } as unknown as ChromeSupervisor);
    // The last Chrome's navigation, before this one started: it says nothing about this jar.
    registry.recordNavigation("nytimes", "https://www.nytimes.com/", Date.now() - 3 * 60 * 60_000);
    return registry;
  }
  const persistent = async () => [{ name: "NYT-S", domain: ".nytimes.com", expires: Date.now() / 1000 + 86_400 }];

  it("sleeps one whose jar was read before any page loaded, as nothing_loaded", async () => {
    const r = restartedProfile(persistent);
    expect(r.navigatedSinceStart("nytimes")).toBe(false);
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual(["nytimes"]);
    expect(r.store.sleepCheck("nytimes")).toMatchObject({ total: 1, session: 0, after_navigation: false });
  });

  it("does not sleep it when a page loaded while the jar was being read", async () => {
    const r = restartedProfile(async () => {
      // A keep-alive navigating between the reading and the sleep.
      r.recordNavigation("nytimes", "https://www.nytimes.com/");
      return persistent();
    });
    const result = await scheduler().tick();
    expect(result.profiles_slept).toEqual([]);
    expect(r.isSleeping("nytimes")).toBe(false);
  });

  function challenge(handler: string, minutesAgo: number, now: number) {
    registry.store.insertChallenge({
      id: `ch_${handler}_${minutesAgo}`,
      profile: "nytimes",
      kind: "unknown",
      url: "https://www.nytimes.com/",
      title: "",
      detected_at: new Date(now - minutesAgo * 60_000).toISOString(),
      detected_during: "assembly",
      session_id: null,
      handler,
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: new Date(now - minutesAgo * 60_000).toISOString(),
    } as never);
  }

  it("holds a profile up for a notify challenge inside its first half hour", async () => {
    restartedProfile(persistent);
    const now = Date.now();
    challenge("notify", 29, now);
    expect(registry.busyForSleep("nytimes", now)).toContain("a challenge is open");
    expect((await scheduler().tick(now)).profiles_slept).toEqual([]);
  });

  it("lets it sleep once the notify challenge is half an hour old, and leaves the challenge open", async () => {
    restartedProfile(persistent);
    const now = Date.now();
    challenge("notify", 31, now);
    expect(registry.busyForSleep("nytimes", now)).toBeNull();
    expect((await scheduler().tick(now)).profiles_slept).toEqual(["nytimes"]);
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });

  it("still holds it for a challenge with another handler, however old", async () => {
    restartedProfile(persistent);
    const now = Date.now();
    challenge("live-view", 120, now);
    expect(registry.busyForSleep("nytimes", now)).toContain("a challenge is open");
    expect((await scheduler().tick(now)).profiles_slept).toEqual([]);
  });

  it("holds it while any one of its open challenges still holds", async () => {
    restartedProfile(persistent);
    const now = Date.now();
    challenge("notify", 300, now);
    challenge("notify", 5, now);
    expect((await scheduler().tick(now)).profiles_slept).toEqual([]);
  });
});

/** The tick is on a timer, with nobody waiting for it: a throw in it must not end the daemon. */
describe("a tick that fails", () => {
  it("is said in the log, and the next one runs", async () => {
    const said: string[] = [];
    const spy = vi.spyOn(registry.store, "staleChallenges").mockImplementation(() => {
      throw new Error("a tab could not be opened");
    });
    const ticking = new MaintenanceScheduler({ registry, logger: pino({ level: "error" }, { write: (line: string) => void said.push(line) }), tickMs: 5 });
    ticking.start();
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(1));
    ticking.stop();
    spy.mockRestore();
    expect(said[0]).toContain("the maintenance tick failed");
  });
});
