/**
 * Card WR1 (repair 12): a pass's end that cannot be true. Each pass recipe names how long its pass lasts (`passMs`); an end further ahead than now + that length + one day is never
 * KEPT against a nearer one, never told in the hold document, and never adopted from one (it is then "no end told"). What the site itself says in a run's own result is not changed,
 * only warned about, once per wrong end. A profile whose recipe names no length has no limit: nothing is dropped, as before.
 */
import type { Registry } from "../registry/index.ts";
import type { ResolvedProfile } from "../config/load.ts";
import { recipeFor } from "./index.ts";

export const END_SLACK_MS = 86_400_000;

/** How far ahead an end may lie, or null when the profile's recipe names no length. */
export function endLimitMs(profile: ResolvedProfile | undefined): number | null {
  if (!profile || profile.class !== "subs" || !profile.refresh) return null;
  const length = recipeFor(profile.refresh.recipe)?.passMs;
  return typeof length === "number" && length > 0 ? length + END_SLACK_MS : null;
}

const ms = (end: string | number | null | undefined): number => (typeof end === "number" ? end : typeof end === "string" ? Date.parse(end) : Number.NaN);

/** The latest time an end of this profile's pass may be, or null for no limit. */
export function farthestEnd(profile: ResolvedProfile | undefined, now: number): number | null {
  const limit = endLimitMs(profile);
  return limit === null ? null : now + limit;
}

export function wrongEnd(profile: ResolvedProfile | undefined, end: string | number | null | undefined, now: number): boolean {
  const farthest = farthestEnd(profile, now);
  const at = ms(end);
  return farthest !== null && Number.isFinite(at) && at > farthest;
}

/** The end as it is, or null when it cannot be true (so that it is kept, told and adopted nowhere). */
export function trustedEnd(profile: ResolvedProfile | undefined, end: string | null | undefined, now: number): string | null {
  return end && !wrongEnd(profile, end, now) ? end : null;
}

/** One warning per wrong end, with the profile and the time (never beyond that): the first sight is told, a restart or the other node's telling does not repeat it. */
export function warnWrongEnd(registry: Pick<Registry, "store" | "record">, profileId: string, end: string | number, where: string, now: number): void {
  const at = new Date(ms(end));
  if (!Number.isFinite(at.getTime())) return;
  const subject = `wrong-end:${profileId}:${at.toISOString()}`;
  if (registry.store.noticesTold().has(subject)) return;
  registry.store.noteNoticeTold(subject, new Date(now));
  registry.record({
    level: "warn",
    profile: profileId,
    type: "refresh.wrong_end",
    msg: `an end of the pass further ahead than its length allows was ${where}: ${at.toISOString()}; it is not kept, told or adopted`,
  });
}
