/**
 * What a boot would launch, asked of the code the daemon actually runs.
 *
 * On 15 September the manager reported that sleeping had stopped surviving
 * restarts, and asked for the commit that broke it. Nothing had: the event log
 * showed `profile.slept` at the restart and then, thirty seconds later,
 * `profile.waking — a request needs this profile` from a googlong engine
 * request, which is wake-on-demand working and answering in 0.6 seconds.
 *
 * But the suspicion behind the report was sound, and this file exists because
 * of it. The test that proves sleeping survives a restart —
 * `start-on-demand.e2e.test.ts`, "comes back asleep rather than running" —
 * calls `registry.restoreSleeping()` directly and asserts on the registry. It
 * never runs the launch loop. Its own comment says "the supervisors are
 * re-attached by main.ts either way", which is an assumption about the code it
 * does not execute.
 *
 * **So it would have been green for exactly the failure that was suspected**:
 * the restore reading the store correctly and the loop launching the profile
 * anyway. A test that agrees with itself about the half it can see, which is
 * the shape section 14a is about.
 *
 * `bootPlan` is that loop's decision with the launching taken out, so the whole
 * question can be asked without a Chrome existing.
 */
import { describe, expect, it } from "vitest";
import { bootPlan, launchedBy } from "../src/boot-plan.ts";
import { parseConfig } from "../src/config/load.ts";
import { maySleep } from "../src/chrome/sleep.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { startProfile, stopProfile } from "../src/api/actions.ts";
import { fetchViaAsset } from "../src/via/fetch.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

function registryOver(store: Store): Registry {
  return new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

describe("what a boot launches", () => {
  it("launches every enabled profile when nothing was asleep", () => {
    const config = parseConfig(configYaml());
    expect(launchedBy(bootPlan(config.profiles, new Set()))).toEqual(["anon", "nytimes"]);
  });

  /**
   * The whole point: a profile in the store's sleeping set is **not launched**,
   * by the loop the daemon runs rather than by a helper the test calls.
   *
   * This is the assertion the manager asked for — a store with a profile in the
   * sleeping set, a full boot, zero launches for it — and the one the existing
   * test structurally could not make.
   */
  it("does not launch a profile a previous daemon left asleep", () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    store.markSleeping("nytimes", "the owner asked");

    const stillAsleep = new Set(registry.restoreSleeping());
    expect(stillAsleep.has("nytimes")).toBe(true);

    const plan = bootPlan(registry.config.profiles, stillAsleep);
    expect(launchedBy(plan)).toEqual(["anon"]);
    expect(plan.find((e) => e.profile === "nytimes")).toEqual({
      profile: "nytimes",
      action: "register",
      why: "asleep",
    });
  });

  /**
   * And it is registered rather than forgotten. A sleeping profile still has a
   * card, a watch and a keep-alive schedule — it simply is not running, and a
   * `skip` here would be a profile that vanished from the dashboard.
   */
  it("registers it rather than skipping it, so it still has a card", () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    store.markSleeping("nytimes", "test");
    const plan = bootPlan(registry.config.profiles, new Set(registry.restoreSleeping()));
    expect(plan.map((e) => e.action)).toEqual(["launch", "register"]);
  });

  /**
   * A disabled profile is skipped whether or not it is asleep, and
   * `restoreSleeping` also clears its row — two rules that have to agree. This
   * checks the agreement rather than trusting it, because relying on one of
   * them from two places is how the pair drifts.
   */
  it("skips a disabled profile, and stops calling it asleep", () => {
    const store = new Store(":memory:");
    const config = parseConfig(
      configYaml((doc: any) => {
        doc.profiles.find((p: any) => p.id === "nytimes").enabled = false;
      }),
    );
    const registry = new Registry({
      config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    store.markSleeping("nytimes", "test");

    const stillAsleep = new Set(registry.restoreSleeping());
    expect(stillAsleep.has("nytimes"), "a disabled profile is not asleep, it is off").toBe(false);
    expect(store.sleepingProfiles()).toEqual([]);

    const plan = bootPlan(config.profiles, stillAsleep);
    expect(launchedBy(plan)).toEqual(["anon"]);
    expect(plan.find((e) => e.profile === "nytimes")?.action).toBe("skip");
  });
});

/**
 * A profile that would be stopped again ten minutes later is not started, M21.
 *
 * The other half of the grace rule, and the one that actually saves the memory:
 * a restart used to cost nine Chromes and then, with the grace rule, nine
 * Chromes for ten minutes. Not starting them costs nothing at all, and the
 * first request or keep-alive tick starts one in the 0.6 seconds measured under
 * a real consumer request on 15 September.
 *
 * The verdict comes from the **stored** sleep check, because that is the only
 * reading available before a browser exists — starting a Chrome to ask whether
 * to start a Chrome is the expense this avoids.
 */
describe("a profile the boot does not bother starting", () => {
  function windowedConfig(idleAfter: string | null) {
    return parseConfig(
      configYaml((doc: any) => {
        const nytimes = doc.profiles.find((p: any) => p.id === "nytimes");
        if (idleAfter) nytimes.idle_after = idleAfter;
      }),
    );
  }

  /** The predicate main.ts passes: a window, and a stored verdict that allows it. */
  const mayRest = (store: Store) => (profile: any) =>
    Boolean(profile.idle_after) && maySleep(profile, store.sleepCheck(profile.id)).may_sleep;

  it("registers a verified windowed profile asleep instead of launching it", () => {
    const store = new Store(":memory:");
    store.recordSleepVerified("nytimes");
    const config = windowedConfig("3h");

    const plan = bootPlan(config.profiles, new Set(), mayRest(store));
    expect(launchedBy(plan)).toEqual(["anon"]);
    expect(plan.find((e) => e.profile === "nytimes")).toEqual({
      profile: "nytimes",
      action: "register",
      why: "rested",
    });
  });

  /**
   * `anon` keeps starting, and this is the assertion that matters most.
   *
   * It has no idle window — the owner has never said it may be stopped —
   * and it does the most work of any profile, so resting it would trade the
   * daemon's responsiveness for memory nobody asked to save. Its verdict says
   * `nothing_to_lose`, so a rule keyed on the verdict alone would rest it.
   */
  it("always starts a profile with no idle window, however sleepable", () => {
    const store = new Store(":memory:");
    const config = windowedConfig(null);
    const anon = config.profiles.find((p) => p.id === "anon")!;
    expect(maySleep(anon, null).may_sleep, "its verdict alone would allow it").toBe(true);
    expect(launchedBy(bootPlan(config.profiles, new Set(), mayRest(store)))).toContain("anon");
  });

  /**
   * A profile with a window but no verdict launches as it always did. Nobody
   * has established that its session survives being stopped, and resting it on
   * that absence would be reading "we have not looked" as "it is fine" — the
   * mistake this whole area keeps making.
   */
  it("starts a windowed profile nobody has checked", () => {
    const store = new Store(":memory:");
    const config = windowedConfig("3h");
    expect(launchedBy(bootPlan(config.profiles, new Set(), mayRest(store)))).toEqual([
      "anon",
      "nytimes",
    ]);
  });

  /** And one whose jar refuses it. Session cookies, no verification: start it. */
  it("starts a windowed profile whose session would not survive", () => {
    const store = new Store(":memory:");
    store.recordSleepCheck("nytimes", {
      checked_at: new Date().toISOString(),
      total: 9,
      session: 3,
      after_navigation: true,
    });
    const config = windowedConfig("3h");
    expect(launchedBy(bootPlan(config.profiles, new Set(), mayRest(store)))).toContain("nytimes");
  });

  /**
   * Card y (plan d0132e2): a Chrome that loaded no page before the daemon
   * stopped held no session cookie, and no Chrome is running at boot to hold
   * one, so the stored pre-navigation reading rests it rather than starting it
   * to be slept ten minutes later.
   */
  it("rests a windowed profile whose stored reading was taken before any page loaded", () => {
    const store = new Store(":memory:");
    store.recordSleepCheck("nytimes", {
      checked_at: new Date().toISOString(),
      total: 46,
      session: 0,
      after_navigation: false,
    });
    const config = windowedConfig("3h");
    const plan = bootPlan(config.profiles, new Set(), mayRest(store));
    expect(launchedBy(plan)).toEqual(["anon"]);
    expect(plan.find((e) => e.profile === "nytimes")).toEqual({ profile: "nytimes", action: "register", why: "rested" });
  });

  /** With no predicate at all, nothing changes — the old behaviour is the default. */
  it("starts everything when the caller says nothing", () => {
    const config = windowedConfig("3h");
    expect(launchedBy(bootPlan(config.profiles, new Set()))).toEqual(["anon", "nytimes"]);
  });
});

/**
 * The thing rest-at-boot must not cost: the keep-alive.
 *
 * A profile that is never started holds no session open, and a subscription
 * whose keep-alive silently stopped running would lapse without anything
 * saying so — the most expensive way this pair of rules could be wrong.
 *
 * It does not, and the chain is two links. `runKeepalive` calls `ensureAwake`
 * before it touches the supervisor, unconditionally and with no sleeping or
 * running guard anywhere in the scheduler's tick; and `ensureAwake` starts a
 * rested profile, which is this test. The second link is also the one measured
 * live on 15 September, when a sleeping tapesearch answered a googlong engine
 * request 0.6 seconds after it arrived.
 */
describe("what resting a profile at boot must not cost", () => {
  it("leaves it wakeable, so its keep-alive still runs", async () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    let started = false;
    registry.attach({
      profile: registry.profile("nytimes"),
      get state() {
        return started ? "running" : "stopped";
      },
      pid: null,
      memMb: null,
      browser: { isConnected: () => started },
      crashLooped: false,
      on() {},
      async stop() {
        started = false;
      },
      async start() {
        started = true;
      },
    } as unknown as Parameters<Registry["attach"]>[0]);

    registry.restAtBoot("nytimes", "verified");
    expect(registry.isSleeping("nytimes"), "rested means sleeping, not stopped").toBe(true);
    expect(store.sleepingProfiles().map((r) => r.profile)).toEqual(["nytimes"]);

    expect(await registry.ensureAwake("nytimes")).toBe(true);
    expect(registry.isSleeping("nytimes")).toBe(false);
  });

  /**
   * And resting is not sleeping, in the one place the difference shows: nothing
   * was given back, because nothing was taken, so it does not count as a sleep
   * on the card's ratio. The owner's question was what sleeping costs and
   * saves, and a boot that never started a Chrome saved nothing it can claim.
   */
  it("does not count as a sleep, because nothing was stopped", () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    registry.restAtBoot("nytimes", "verified");
    expect(store.counters("nytimes").sleeps_today).toBe(0);
  });
});

/**
 * The owner's Stop across a restart, 12 October 2026 (migration 029).
 *
 * It lived in memory, on the reasoning that a restart started every profile
 * anyway. The boot plan ended that, and the restart at 19:30Z forgot the Stop
 * the manager had put on chatgpt, claude and gemini at 19:22Z: they came back
 * merely sleeping, which any request wakes. A restart here is a new Registry
 * over the same store.
 */
describe("the owner's Stop across a restart", () => {
  function standIn(registry: Registry) {
    const supervisor = {
      started: false,
      starts: 0,
      profile: registry.profile("nytimes"),
      get state() {
        return this.started ? "running" : "stopped";
      },
      pid: null,
      memMb: null,
      get browser() {
        return this.started ? { isConnected: () => true, contexts: () => [] } : null;
      },
      crashLooped: false,
      on() {},
      async stop() {
        this.started = false;
      },
      async start() {
        this.starts += 1;
        this.started = true;
      },
    };
    registry.attach(supervisor as unknown as Parameters<Registry["attach"]>[0]);
    return supervisor;
  }

  it("is kept in the store and read back by the next daemon", async () => {
    const store = new Store(":memory:");
    await registryOver(store).stopProfileForOperator("nytimes");
    expect(store.operatorStops().map((row) => row.profile)).toEqual(["nytimes"]);
    expect(registryOver(store).stoppedByOperator("nytimes")).toBe(true);
  });

  it("is registered and not launched at boot, ahead of sleeping and resting", async () => {
    const store = new Store(":memory:");
    await registryOver(store).stopProfileForOperator("nytimes");
    // A sleeping row as well, which the 19:30Z restart turned the Stop into.
    store.markSleeping("nytimes", "not started; it was already safe to sleep");

    const registry = registryOver(store);
    const stillAsleep = new Set(registry.restoreSleeping());
    expect(stillAsleep.has("nytimes"), "a Stop is not a sleep").toBe(false);
    expect(store.sleepingProfiles()).toEqual([]);
    // Restable as well: the Stop still wins.
    const plan = bootPlan(registry.config.profiles, stillAsleep, (p) => p.id === "nytimes", (p) => registry.stoppedByOperator(p.id));
    expect(launchedBy(plan)).toEqual(["anon"]);
    expect(plan.find((e) => e.profile === "nytimes")).toEqual({ profile: "nytimes", action: "register", why: "stopped" });

    // And the card says stopped, not sleeping, once the boot is done.
    registry.markBooted();
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("stopped");
  });

  it("is not woken after the restart by a via read, a live view, a keep-alive or a request", async () => {
    const store = new Store(":memory:");
    await registryOver(store).stopProfileForOperator("nytimes");
    const registry = registryOver(store);
    const supervisor = standIn(registry);
    for (const reason of ["look", "keepalive", "request"] as const) {
      expect(await registry.ensureAwake("nytimes", undefined, reason), reason).toBe(false);
    }
    const read = await fetchViaAsset(registry, registry.profile("nytimes")!, "https://static01.nyt.com/images/a.jpg");
    expect(read).toMatchObject({ kind: "unavailable", status: 503, reason: expect.stringContaining("you stopped") });
    expect(supervisor.starts).toBe(0);
  });

  it("is lifted by Start, and stays lifted across the next restart", async () => {
    const store = new Store(":memory:");
    await registryOver(store).stopProfileForOperator("nytimes");
    const registry = registryOver(store);
    const supervisor = standIn(registry);
    expect((await startProfile(registry, "nytimes")).status).toBe(200);
    expect(supervisor.starts).toBe(1);
    expect(store.operatorStops()).toEqual([]);

    const next = registryOver(store);
    expect(next.stoppedByOperator("nytimes")).toBe(false);
    expect(launchedBy(bootPlan(next.config.profiles, new Set(), () => false, (p) => next.stoppedByOperator(p.id)))).toEqual(["anon", "nytimes"]);
  });

  it("is lifted in the store by every path that lifts it today: Restart, Reset and a finished hand-off call clearOperatorStop", async () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    await registry.stopProfileForOperator("nytimes");
    registry.clearOperatorStop("nytimes");
    expect(store.operatorStops()).toEqual([]);
    expect(registryOver(store).stoppedByOperator("nytimes")).toBe(false);
  });

  /**
   * A Stop pressed while the profile slept, 13 October 2026: the action
   * answered "stopped" because no Chrome was running, and recorded nothing.
   * chatgpt, claude and gemini, stopped that way after the boot plan rested
   * them, had no row and still read "sleeping".
   */
  it("records a Stop issued while asleep exactly as one issued while running", async () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    const supervisor = standIn(registry);
    registry.restAtBoot("nytimes", "holds no cookies on its own sites");
    registry.markBooted();
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("sleeping");

    expect(await stopProfile(registry, "nytimes")).toMatchObject({ status: 200, body: { state: "stopped" } });
    expect(store.operatorStops().map((row) => row.profile)).toEqual(["nytimes"]);
    expect(store.sleepingProfiles()).toEqual([]);
    expect(registry.stoppedByOperator("nytimes")).toBe(true);
    expect(registry.isSleeping("nytimes")).toBe(false);
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("stopped");
    expect(store.recentEvents(20).find((e) => e.type === "profile.stop")!.msg).toContain("while asleep");

    // Nothing wakes it, then or after a restart, and the boot does not start it.
    for (const reason of ["look", "keepalive", "request"] as const) {
      expect(await registry.ensureAwake("nytimes", undefined, reason), reason).toBe(false);
    }
    expect(supervisor.starts).toBe(0);
    const next = registryOver(store);
    expect(next.stoppedByOperator("nytimes")).toBe(true);
    expect(next.restoreSleeping()).toEqual([]);
    const plan = bootPlan(next.config.profiles, new Set(), (p) => p.id === "nytimes", (p) => next.stoppedByOperator(p.id));
    expect(plan.find((e) => e.profile === "nytimes")).toEqual({ profile: "nytimes", action: "register", why: "stopped" });
  });

  it("records a Stop on a Chrome that was never started, and a second Stop changes nothing", async () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    standIn(registry);
    expect((await stopProfile(registry, "nytimes")).status).toBe(200);
    expect(store.operatorStops().map((row) => row.profile)).toEqual(["nytimes"]);
    const stops = () => store.recentEvents(50).filter((e) => e.type === "profile.stop").length;
    const before = stops();
    expect(await stopProfile(registry, "nytimes")).toMatchObject({ status: 200, body: { state: "stopped" } });
    expect(stops()).toBe(before);
  });

  it("still stops a running Chrome, and records it", async () => {
    const store = new Store(":memory:");
    const registry = registryOver(store);
    const supervisor = standIn(registry);
    await supervisor.start();
    expect(await stopProfile(registry, "nytimes")).toMatchObject({ status: 200, body: { state: "stopped" } });
    expect(supervisor.started).toBe(false);
    expect(store.operatorStops().map((row) => row.profile)).toEqual(["nytimes"]);
  });

  it("drops a Stop for a profile no longer in the config", () => {
    const store = new Store(":memory:");
    store.markOperatorStop("gone");
    registryOver(store);
    expect(store.operatorStops()).toEqual([]);
  });
});
