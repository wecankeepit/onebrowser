/**
 * What the breaker and the pacers know, across a restart.
 *
 * Both were in memory only. On 12 September 2026 the breaker tripped at
 * 01:05:49Z with a cooldown to 04:05:49Z, the daemon was restarted at 01:20:46Z
 * for an unrelated change, and the status then reported `closed` — two and
 * three quarter hours early, with no `policy.breaker_closed` event, because
 * nothing had closed it. The state simply was not there any more. The pacers'
 * rolling hour and day went the same way, and had done since they were written.
 *
 * That is the wrong way round. What these two protect is the standing of the
 * owner's home address with a site: one address, shared by every profile,
 * durable in exactly the way a process is not. And the likeliest moment for a
 * restart is the moment just after a site has said we look like a robot, which
 * is the worst possible moment to resume at full rate.
 *
 * Nothing failed visibly, which is the tell. These tests are what would have
 * noticed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** One store, many daemons: which is what a restart is. */
let store: Store;

function daemon(): Registry {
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

beforeEach(() => {
  store = new Store(":memory:");
});

/** Any test that pins the clock hands it back, so the next one is not pinned. */
afterEach(() => {
  vi.useRealTimers();
});

describe("an open breaker", () => {
  it("is still open after a restart", () => {
    const before = daemon();
    const trips = before.profile("anon")!.breaker.trip_after;
    for (let i = 0; i < trips; i++) before.breaker("anon").record();
    expect(before.breakerState("anon").state).toBe("open");

    const after = daemon();
    expect(after.breakerState("anon").state).toBe("open");
  });

  it("closes at its original expiry rather than a later one", () => {
    const before = daemon();
    const trips = before.profile("anon")!.breaker.trip_after;
    for (let i = 0; i < trips; i++) before.breaker("anon").record();
    const until = before.breakerState("anon").until;

    // A restart is not a reprieve: the cooldown does not start again, and it
    // does not pause because the process did.
    expect(daemon().breakerState("anon").until).toBe(until);
  });

  it("is closed again once its cooldown has passed, and says so", () => {
    const before = daemon();
    const cooldownMs = before.profile("anon")!.breaker.cooldown_minutes * 60_000;
    const trips = before.profile("anon")!.breaker.trip_after;
    for (let i = 0; i < trips; i++) before.breaker("anon").record();

    const after = daemon();
    const later = Date.now() + cooldownMs + 1000;
    expect(after.breaker("anon").isOpen(later)).toBe(false);
    /**
     * And the close is announced rather than merely absent. A breaker whose
     * cooldown elapsed while the daemon was down should still produce a
     * `breaker_closed`; "no event because nothing closed it" is how the state
     * loss hid for as long as it did.
     */
    expect(after.breaker("anon").closeIfElapsed(later)).toBe("closed");
  });

  it("does not resurrect a window that has since expired", () => {
    const before = daemon();
    const windowMs = before.profile("anon")!.breaker.within_minutes * 60_000;
    const longAgo = Date.now() - windowMs - 60_000;
    // Two interstitials, both older than the window. One more should not trip.
    before.breaker("anon").record(longAgo);
    before.breaker("anon").record(longAgo + 1000);

    const after = daemon();
    expect(after.breaker("anon").countInWindow()).toBe(0);
    expect(after.breaker("anon").record()).toBeNull();
  });
});

describe("a pacer's rolling windows", () => {
  it("still holds its hour after a restart", () => {
    const before = daemon();
    const max = before.profile("anon")!.pacing.max_per_hour;
    for (let i = 0; i < max; i++) before.recordNavigation("anon", "", Date.now() - i);
    expect(before.pacer("anon").navigationsThisHour).toBe(max);

    const after = daemon();
    expect(after.pacer("anon").navigationsThisHour).toBe(max);
    // At the ceiling before, at the ceiling after: the next slot is not now.
    expect(after.pacer("anon").nextAllowedAtIso()).not.toBeNull();
  });

  it("keeps each site's own window, not just the profile's", () => {
    const before = daemon();
    before.recordNavigation("anon", "https://www.example.com/a");
    before.recordNavigation("anon", "https://www.example.com/b");
    before.recordNavigation("anon", "https://other.example.org/a");

    const after = daemon();
    expect(after.domainPacer("anon", "https://example.com/")!.navigationsThisHour).toBe(2);
    expect(after.domainPacer("anon", "https://other.example.org/")!.navigationsThisHour).toBe(1);
  });

  it("keeps an engine's window, which is the one with a measurement behind it", () => {
    const limits = { min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300 };
    const before = daemon();
    before.enginePacer("anon", "google", limits).record();
    before.enginePacer("anon", "google", limits).record();

    expect(daemon().enginePacer("anon", "google", limits).navigationsThisHour).toBe(2);
  });

  /**
   * **The clock is pinned, because this test is unsatisfiable at 00:30.**
   *
   * `navigationsToday` counts from *calendar* midnight (`pacing.ts:134`) while
   * `navigationsThisHour` counts back a rolling hour. The assertion needs a
   * moment that is both **today** and **more than an hour ago**, and between
   * midnight and 01:00 no such moment exists. Written as `Date.now() - 2h` it
   * simply failed every night from 00:00 to 02:00 — which is exactly when it
   * did fail, at 00:05 on 17 September, and I spent a measurement mistaking it
   * for a Node 26 regression because the toolchain had been upgraded an hour
   * earlier and that was the more interesting story.
   *
   * A test whose truth depends on the wall clock is a test that reports on the
   * hour rather than on the code.
   */
  it("does not resurrect a window that has since expired", () => {
    vi.setSystemTime(new Date("2026-09-17T12:00:00Z"));
    const before = daemon();
    const twoHoursAgo = Date.now() - 2 * 3_600_000;
    for (let i = 0; i < 50; i++) before.recordNavigation("anon", "https://www.example.com/x", twoHoursAgo + i);

    const after = daemon();
    // Counted today, spent out of the hour.
    expect(after.pacer("anon").navigationsThisHour).toBe(0);
    expect(after.pacer("anon").navigationsToday).toBe(50);
  });

  it("forgets a day-old navigation entirely, because no limit looks that far", () => {
    const before = daemon();
    before.recordNavigation("anon", "https://www.example.com/x", Date.now() - 25 * 3_600_000);
    expect(store.prunePacerHistory(Date.now() - 24 * 3_600_000)).toBeGreaterThan(0);

    const after = daemon();
    expect(after.pacer("anon").navigationsToday).toBe(0);
  });
});

/**
 * Asked because tonight's sequence could not distinguish it from the state
 * loss: the breaker tripped, `on_breaker_trip` reset the profile, and the
 * restart cleared the breaker. Any of the three could have been the cause.
 *
 * It is not the reset. A reset gives the profile a fresh cookie jar; it does
 * nothing about the address the site actually saw, and the address is what the
 * breaker is protecting. So the breaker survives its profile being reset, and
 * this pins it — because until now a restart usually followed and hid it.
 */
describe("a profile reset", () => {
  it("does not close the breaker, because it does not change the address", () => {
    const registry = daemon();
    const trips = registry.profile("anon")!.breaker.trip_after;
    for (let i = 0; i < trips; i++) registry.breaker("anon").record();
    expect(registry.breakerState("anon").state).toBe("open");

    registry.store.setResetState({
      profile: "anon",
      last_at: new Date().toISOString(),
      last_trigger: "breaker",
      next_at: null,
    });

    expect(registry.breakerState("anon").state).toBe("open");
    expect(daemon().breakerState("anon").state).toBe("open");
  });
});

/**
 * A notification quiet mode held back.
 *
 * Quiet should silence the phone — a buzz about the machine somebody is
 * sitting in front of is the least useful notification there is — but a
 * challenge only ever notifies on the raise, so silencing it outright means a
 * wall raised during a quiet hour is silent forever. Held, then, and sent once
 * when quiet ends, about something that is still true.
 */
describe("a buzz held back by quiet", () => {
  function wall(registry: Registry, url: string): string {
    return registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url,
      reason: "a bot check",
      during: "session",
    }).id;
  }

  it("goes out when quiet ends", async () => {
    const registry = daemon();
    registry.store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());
    const id = wall(registry, "https://www.example.com/verify");

    // Still quiet: nothing goes yet.
    expect(await registry.flushDeferredNotifications()).toEqual([]);

    registry.store.setQuietUntil(null);
    expect(await registry.flushDeferredNotifications()).toEqual([id]);
    // And only once.
    expect(await registry.flushDeferredNotifications()).toEqual([]);
  });

  it("survives a restart during the quiet hour", async () => {
    const before = daemon();
    before.store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());
    const id = wall(before, "https://www.example.com/verify");

    // The restart is the case this was put in the store for: losing it would
    // lose the very notification the deferral existed to preserve.
    const after = daemon();
    after.store.setQuietUntil(null);
    expect(await after.flushDeferredNotifications()).toEqual([id]);
  });

  it("says nothing about a challenge that was resolved in the meantime", async () => {
    const registry = daemon();
    registry.store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());
    const id = wall(registry, "https://www.example.com/verify");

    registry.resolveChallengeAs(id, "human");
    registry.store.setQuietUntil(null);

    // An hour later some of them are no longer true. That is the whole reason
    // for deferring rather than queueing a push.
    expect(await registry.flushDeferredNotifications()).toEqual([]);
  });

  it("rings once however many walls went up while they were working", async () => {
    const registry = daemon();
    registry.store.setQuietUntil(new Date(Date.now() + 30 * 60_000).toISOString());
    wall(registry, "https://www.first.example/verify");
    wall(registry, "https://www.second.example/verify");
    wall(registry, "https://www.third.example/verify");

    registry.store.setQuietUntil(null);
    const sent = await registry.flushDeferredNotifications();

    // One buzz per unanswered thing, the rule everywhere else. The first
    // notification takes them to the dashboard, where all three are listed.
    expect(sent).toHaveLength(1);
    expect(registry.store.deferredNotifications()).toHaveLength(0);
  });
});
