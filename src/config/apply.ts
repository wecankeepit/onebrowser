/**
 * What a reloaded config does to what is already running, plan section 5.
 *
 * Most of a reload is absorbed in place: new limits, new domains, new
 * schedules. Three changes cannot be, and each one ends with a browser starting
 * or stopping:
 *
 *   - A profile whose class changed is stopped, not migrated. A class decides
 *     what a profile may serve and what is in its data directory, and there is
 *     no honest way to carry a running browser across that line.
 *   - A profile that was added or newly enabled is launched.
 *   - A profile that was removed or newly disabled is stopped.
 *
 * The launching and stopping themselves are hooks, because the daemon owns
 * supervisors and this does not.
 */
import type { ConfigDelta } from "./store.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";

export interface ApplyHooks {
  launch(profileId: string): Promise<void>;
  stop(profileId: string): Promise<void>;
}

export interface AppliedChange {
  launched: string[];
  stopped: string[];
}

export async function applyConfigDelta(
  registry: Registry,
  delta: ConfigDelta,
  logger: Logger,
  hooks: ApplyHooks,
): Promise<AppliedChange> {
  const result: AppliedChange = { launched: [], stopped: [] };

  const stop = async (id: string, type: string, why: string) => {
    registry.record({ level: "warn", profile: id, type, msg: why });
    const supervisor = registry.supervisor(id);
    if (!supervisor || supervisor.state === "stopped") return;
    try {
      await hooks.stop(id);
      result.stopped.push(id);
      logger.warn({ profile: id }, why);
    } catch (error) {
      logger.error({ err: error, profile: id }, `could not stop ${id}`);
    }
  };

  for (const id of delta.class_changed) {
    await stop(id, "profile.class_changed", "class changed in profiles.yaml; stopped rather than migrated");
  }
  for (const id of delta.removed) {
    await stop(id, "profile.removed", "removed from profiles.yaml; stopped");
  }
  for (const id of delta.disabled) {
    await stop(id, "profile.disabled", "disabled in profiles.yaml; stopped");
  }

  for (const id of [...delta.added, ...delta.enabled]) {
    /**
     * Whether to start it is asked **here**, where the starting happens.
     *
     * `delta.added` used to carry the filter, which made it under-report every
     * new profile that arrived disabled — which is every new subscription, since
     * they all land `enabled: false` and wait for a hand-off. The delta is a
     * report of what changed; this is the decision about what to run.
     */
    if (!registry.profile(id)?.enabled) continue;
    // A profile that is already running was added to the file while its browser
    // was up, which happens when the daemon started before the edit landed.
    if (registry.supervisor(id)?.state === "running") continue;
    registry.record({
      level: "info",
      profile: id,
      type: delta.added.includes(id) ? "profile.added" : "profile.enabled",
      msg: "in profiles.yaml and enabled; launching",
    });
    try {
      await hooks.launch(id);
      result.launched.push(id);
      logger.info({ profile: id }, "launched a profile from a config reload");
    } catch (error) {
      logger.error({ err: error, profile: id }, `could not launch ${id}`);
    }
  }

  return result;
}
