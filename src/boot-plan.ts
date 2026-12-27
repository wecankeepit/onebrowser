/**
 * What the boot loop does with each profile, as an answer rather than a loop.
 *
 * Extracted on 15 September 2026 after the manager reported that sleeping had
 * stopped surviving restarts. It had not — a consumer request had woken the
 * profile thirty seconds after the restart, which is wake-on-demand working —
 * but the investigation found a real gap on the way: **the test that proves
 * sleeping survives a restart never runs this loop.** It calls
 * `restoreSleeping()` directly and then asserts on the registry, with a comment
 * saying "the supervisors are re-attached by main.ts either way", which is an
 * assumption about the very code it does not execute.
 *
 * So the test would have been green for the failure that was suspected: the
 * restore reading the store correctly and the launch loop starting the profile
 * anyway. That is the shape this codebase keeps producing — a test that agrees
 * with itself about the half it can see.
 *
 * This is the decision, and nothing else. It launches nothing, so a test can
 * ask a full boot what it would do without a Chrome existing.
 */
import type { ResolvedProfile } from "./config/load.ts";

export type BootAction =
  /** Start Chrome for it. */
  | { profile: string; action: "launch" }
  /**
   * Registered, watched, scheduled — everything but started.
   *
   * `asleep` is a previous daemon's state, carried over. `rested` is this
   * daemon deciding not to start a profile it would only have stopped again.
   */
  | { profile: string; action: "register"; why: "asleep" | "rested" | "stopped" }
  /** Not in this daemon's day at all. */
  | { profile: string; action: "skip"; why: "disabled" };

/**
 * One entry per configured profile, in config order.
 *
 * `stillAsleep` is what `Registry.restoreSleeping()` returned: the profiles a
 * previous daemon left asleep, which stay asleep. A profile that is both
 * disabled and asleep is skipped — `restoreSleeping` already clears the
 * sleeping row for a disabled profile, but the order here is the same either
 * way, and relying on that clearing from two places is how the two drift.
 */
export function bootPlan(
  profiles: readonly ResolvedProfile[],
  stillAsleep: ReadonlySet<string>,
  /**
   * May this profile be left unstarted, M21?
   *
   * The caller answers from the stored sleep verdict, because that is the only
   * reading available before a browser exists — a fresh jar read needs a Chrome,
   * and starting one to ask whether to start one is the thing this avoids.
   *
   * Optional, and absent means "start everything", so nothing about the old
   * behaviour depends on the caller remembering to pass it.
   */
  mayRest: (profile: ResolvedProfile) => boolean = () => false,
  /**
   * Did the owner stop it by hand, 12 October 2026? Then it is registered
   * and not started, and nothing but their Start brings it back. Ahead of
   * sleeping and resting: their word, not the daemon's economy.
   */
  stoppedByOperator: (profile: ResolvedProfile) => boolean = () => false,
): BootAction[] {
  return profiles.map((profile) => {
    if (!profile.enabled) return { profile: profile.id, action: "skip", why: "disabled" };
    if (stoppedByOperator(profile)) return { profile: profile.id, action: "register", why: "stopped" };
    if (stillAsleep.has(profile.id)) return { profile: profile.id, action: "register", why: "asleep" };
    /**
     * A profile that would be stopped again ten minutes later is not started.
     *
     * Only for a profile with an idle window: `idle_after` is the owner
     * saying this one may be stopped when nobody wants it, and a profile
     * without one has never been a candidate for being stopped at all. `anon`
     * has no window and does the most work, so it keeps starting at boot.
     */
    if (mayRest(profile)) return { profile: profile.id, action: "register", why: "rested" };
    return { profile: profile.id, action: "launch" };
  });
}

/** The ids this boot would start a Chrome for, which is the number that costs memory. */
export function launchedBy(plan: readonly BootAction[]): string[] {
  return plan.filter((entry) => entry.action === "launch").map((entry) => entry.profile);
}
