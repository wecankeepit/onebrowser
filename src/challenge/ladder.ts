import type { Challenge } from "../store/index.ts";

/** The waits before the first and the second probe, in seconds. */
export const WALL_LADDER_SEC = [3_600, 21_600] as const;
/** What a refusal says once both probes met the wall: come back in a day, and only after the owner has looked. */
export const WALL_OWNER_SEC = 86_400;

export type WallState =
  | { take: true; afterLook: boolean }
  | { take: false; retryAfterSec: number; ownerMustLook: boolean };

type LadderRow = Pick<Challenge, "detected_at"> & Partial<Pick<Challenge, "probes" | "probed_at" | "looked_at">>;

function at(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Where a walled site stands on the ladder at `now`: a probe due, or the seconds a refusal should carry. */
export function wallState(challenge: LadderRow, now: number): WallState {
  const probed = at(challenge.probed_at);
  const looked = at(challenge.looked_at);
  // The owner's look, since the last probe: one probe at once.
  if (looked !== null && (probed === null || looked > probed)) return { take: true, afterLook: true };
  const probes = challenge.probes ?? 0;
  if (probes >= WALL_LADDER_SEC.length) return { take: false, retryAfterSec: WALL_OWNER_SEC, ownerMustLook: true };
  const from = probed ?? at(challenge.detected_at) ?? now;
  const left = from + WALL_LADDER_SEC[probes]! * 1000 - now;
  if (left <= 0) return { take: true, afterLook: false };
  return { take: false, retryAfterSec: Math.ceil(left / 1000), ownerMustLook: false };
}

/**
 * The seconds a `challenge` answer carries for a wall just met: the wait to the next probe, or the owner's day.
 * Where a probe is already due (only a refusal that does not itself probe, such as `resolve`, sees that), a minute,
 * so the caller's next request is the engine path's probe.
 */
export function wallRetryAfterSec(challenge: LadderRow | null, now: number): number {
  if (!challenge) return WALL_LADDER_SEC[0];
  const state = wallState(challenge, now);
  return state.take ? 60 : state.retryAfterSec;
}

/**
 * A URL's origin and path, never its query or fragment (card L1b): what a recipe wall's row keeps, and what every
 * event, log line or notice built from a challenge's URL prints, since a Google results or /sorry/ URL carries the
 * search. A row of the classifier's keeps its full URL in the store for the take-over; its text does not.
 */
export function withoutQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/)[0]!;
  }
}

/** The refusal's words for a wall already known: not yet, or not until the owner looks. */
export function wallWords(kind: string, site: string, state: { ownerMustLook: boolean }): string {
  return state.ownerMustLook
    ? `${kind} is open on ${site}; asked twice since, it is not asked again until the owner looks at it`
    : `${kind} is open on ${site}; not asking again yet`;
}
