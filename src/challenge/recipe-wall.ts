import { noteStoppedWall } from "./check-gate.ts";
import type { Registry } from "../registry/index.ts";
import type { ChallengeKind, DetectedDuring } from "../store/index.ts";
import type { EngineWall } from "../engines/index.ts";
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import { pendingChallengeFor } from "./pending.ts";
import { wallRetryAfterSec, wallWords, withoutQuery } from "./ladder.ts";
import { registrableOf } from "../policy/resolve.ts";

/** The row a recipe's verdict raises, or null where it is not a wall to wait out (consent, a sign-in). */
export function wallKind(code: EngineWall["code"]): ChallengeKind | null {
  switch (code) {
    case "challenge":
      return "captcha";
    case "rate_limited":
      return "rate_limit";
    default:
      return null;
  }
}

export { withoutQuery } from "./ladder.ts";

/**
 * Card L1c: the wall gate once pacing has let a request through, the one helper the three routes call. It reads the
 * wall as it stands now, not as the request peeked it before waiting: a wall another request met meanwhile gates this
 * one too (the second of two queued searches no longer walks into the wall the first just met), and one resolved
 * meanwhile does not. Answers the refusal, or whether this request took the ladder's probe (`probing`), which alone
 * keeps a wall it then meets from feeding the breaker, and `tried`, the row whose try it was (card WL2: the site's oldest, which may be another page's).
 */
export function wallGateAfterPacing(
  registry: Registry,
  profileId: string,
  url: string,
  now = Date.now(),
): { refused: ErrorEnvelope; probing: false } | { refused: null; probing: boolean; tried?: string } {
  const standing = pendingChallengeFor(registry, profileId, url);
  if (!standing) return { refused: null, probing: false };
  const taken = registry.takeWallProbe(standing, now);
  if (!taken.take) {
    noteStoppedWall(registry, standing, taken);
    return { refused: failure("challenge", wallWords(standing.kind, registrableOf(standing.url) ?? profileId, taken), taken.retryAfterSec), probing: false };
  }
  return { refused: null, probing: true, tried: standing.id };
}

/**
 * Meet a recipe's wall: the row raised or met again, and the answer. `probe` is whether this request was the
 * ladder's probe of a wall already open on the site; `tripped`, whether the breaker opened, for the caller's
 * `onBreakerTrip`. A verdict that is no wall (consent, a sign-in) is answered as before, with no row.
 */
export function meetRecipeWall(
  registry: Registry,
  input: { profile: string; url: string; wall: EngineWall; during: DetectedDuring; probe: boolean; now?: number },
): { envelope: ErrorEnvelope; tripped: boolean } {
  const kind = wallKind(input.wall.code);
  if (!kind) return { envelope: failure(input.wall.code, input.wall.message, input.wall.retryAfterSec), tripped: false };
  const url = withoutQuery(input.url);
  const outcome = registry.recordInterstitial({
    profile: input.profile,
    kind,
    url,
    reason: input.wall.message,
    during: input.during,
    probe: input.probe,
  });
  const seconds = wallRetryAfterSec(pendingChallengeFor(registry, input.profile, url), input.now ?? Date.now());
  return { envelope: failure(input.wall.code, input.wall.message, seconds), tripped: outcome.tripped };
}
