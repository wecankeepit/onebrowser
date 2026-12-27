/** Card R1: a wall another node met, as a challenge row here. Pure, so the shape is one place. */
import { challengeId } from "../challenge/classify.ts";
import type { Challenge, ChallengeKind } from "../store/index.ts";
import type { Pause } from "./document.ts";

export function newChallengeFrom(identity: string, pause: Pause, kinds: readonly ChallengeKind[], from?: string): Challenge {
  const kind = (kinds as readonly string[]).includes(pause.kind ?? "") ? (pause.kind as ChallengeKind) : "captcha";
  return {
    id: challengeId(),
    profile: identity,
    kind,
    url: pause.origin ?? "",
    title: "",
    detected_at: new Date(pause.detectedAt ?? Date.now()).toISOString(),
    detected_during: "session",
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
    ...(from ? { copied_from: from } : {}),
  };
}
