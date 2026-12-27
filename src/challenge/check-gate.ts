/**
 * Card WR1 (25 December 2026, after R11): a scheduled check of a library pass meets the ladder (src/challenge/ladder.ts) like a consumer's request does.
 *
 * Until now a due check never asked whether a wall was open on the site it was about to open. On a machine the site refuses it opened the site every six hours
 * for ever, past the ladder (1 h, 6 h, then the owner's look), and each failed run fed the profile's breaker. Now, for a recipe profile:
 *
 *  - a wall of this node's own (an open `captcha` or `rate_limit` row of the profile, not a copy that came from another node) whose try is not due: the check
 *    waits, and its next time is the ladder's;
 *  - a wall whose try is due: the check is that try (the probe is noted on the row, and the wall met again does not feed the breaker);
 *  - a renewal that is due, or a pass within the hour of its end: the check runs as the try without waiting for the hour;
 *  - two tries used: no run, also for a pass about to end, until the owner looks; the owner is told once, per wall, with the pass's end;
 *  - a copy (`copied_from`) never gates; a refresh pressed by hand is never held and counts as the try.
 */
import type { Registry } from "../registry/index.ts";
import type { ResolvedProfile } from "../config/load.ts";
import type { Challenge, KeepaliveState, SiteKeepaliveState } from "../store/index.ts";
import { passLabel } from "../failing/names.ts";
import { trustedEnd } from "../recipes/pass-end.ts";
import { registrableOf } from "../policy/resolve.ts";
import { isInterstitial } from "./classify.ts";
import { WALL_LADDER_SEC, WALL_OWNER_SEC, wallState } from "./ladder.ts";

/** A pass within this long of its end is not made to wait for a wall's try (the check runs as the try). */
export const URGENT_BEFORE_END_MS = 60 * 60_000;

/**
 * Card WR1 (repair 9): a wall that is the reason a pass's check does not run (this machine's own captcha or rate limit on a recipe profile, both tries used, nobody has looked)
 * is not given up on after a day: the sweep that abandons what nobody dealt with would otherwise empty `ownWalls` and the gate would say go though nobody looked. A good run, or
 * the owner's look, closes it as before. Card WR4: every subscription profile (the pass's check, an ordinary keep-alive, a client's request all stop at it); the anonymous profile's stops still end by the sweep.
 */
export function holdsTheCheck(registry: Pick<Registry, "store" | "profile">, wall: Challenge, now: number = Date.now()): boolean {
  if (wall.resolved_at || wall.copied_from || !isInterstitial(wall.kind)) return false;
  const profile = registry.profile(wall.profile);
  if (!profile || profile.class !== "subs") return false;
  // One rule in one place: the ladder's own reading (a look counts only when it is later than the last try, so a wall that stopped again after a look is held again).
  const state = wallState(wall, now);
  return !state.take && state.ownerMustLook;
}

/** What a check would walk into: this profile's own open interstitials (a login is the sign-in's business; a copy says the other node was refused, not this one). */
export function ownWalls(registry: Pick<Registry, "store">, profileId: string, url?: string): Challenge[] {
  const walls = registry.store.openChallenges(profileId).filter((row) => isInterstitial(row.kind) && !row.copied_from);
  return url === undefined ? walls : walls.filter((row) => sameSite(row.url, url));
}

/**
 * Card WR2: a wall belongs to a site by its registrable domain, as `closedHereDomain` matches a site (the host itself and its subdomains, never a look-alike). A profile with several
 * sites (`google`, a social profile) goes on with the others while one is walled.
 */
export function sameSite(wallUrl: string | null | undefined, url: string): boolean {
  const wall = registrableOf(wallUrl ?? "");
  return wall !== null && wall === registrableOf(url);
}

export type CheckGate =
  | { go: true; walls: Challenge[]; early: boolean }
  | { go: false; stop: false; untilMs: number; wall: Challenge }
  | { go: false; stop: true; wall: Challenge };

/**
 * Whether a due check may go. `urgent`: a renewal that is due or a pass within the hour of its end. Every standing wall must have its try due for a check that
 * is not urgent; one that has used both tries stops it whatever the pass's end.
 */
export function checkGate(walls: Challenge[], now: number, urgent: boolean): CheckGate {
  if (walls.length === 0) return { go: true, walls, early: false };
  const states = walls.map((wall) => ({ wall, state: wallState(wall, now) }));
  for (const { wall, state } of states) if (!state.take && state.ownerMustLook) return { go: false, stop: true, wall };
  const waiting = states.flatMap(({ wall, state }) => (state.take ? [] : [{ wall, untilMs: now + state.retryAfterSec * 1000 }]));
  if (waiting.length === 0) return { go: true, walls, early: false };
  if (urgent) return { go: true, walls, early: true };
  const latest = waiting.reduce((a, b) => (b.untilMs > a.untilMs ? b : a));
  return { go: false, stop: false, untilMs: latest.untilMs, wall: latest.wall };
}

/**
 * The run that follows is the ladder's try of every standing wall: noted on the row, whatever state it was in (an early try, or one pressed by hand while the
 * ladder waits for the owner, takes a step but never past the last; the owner's look starts it again, as for the consumer routes). Returns whether any wall stood.
 */
/** What the ladder stood at on each wall before a run noted its try, so that a run that never reached the site can take the try back. */
export interface WallProbeState {
  id: string;
  probes: number;
  probedAt: string | null;
}

export function wallProbeStates(registry: Pick<Registry, "store">, profileId: string, url?: string): WallProbeState[] {
  return ownWalls(registry, profileId, url).map((wall) => ({ id: wall.id, probes: wall.probes ?? 0, probedAt: wall.probed_at ?? null }));
}

/** The try a run noted is given back: that run never reached the site, so it was no look at the wall. In doubt the try counts (the caller decides). */
export function takeBackCheckTry(registry: Pick<Registry, "store">, saved: WallProbeState[]): void {
  for (const wall of saved) registry.store.restoreWallProbe(wall.id, wall.probes, wall.probedAt);
}

export function noteCheckTry(registry: Pick<Registry, "store">, profileId: string, now: number, url?: string): boolean {
  const walls = ownWalls(registry, profileId, url);
  for (const wall of walls) {
    const state = wallState(wall, now);
    const probes = state.take && state.afterLook ? 0 : Math.min((wall.probes ?? 0) + 1, WALL_LADDER_SEC.length);
    registry.store.noteWallProbe(wall.id, probes, new Date(now));
  }
  return walls.length > 0;
}

export const gateNextSubject = (profileId: string): string => `wall-gate-next:${profileId}`;
/** The time the gate replaced when it set its own (the first one, when it waits several times in a row). */
export const gateWasSubject = (profileId: string): string => `wall-gate-was:${profileId}`;

/**
 * The check's next time, set by the gate, and remembered as the gate's own (a mark in `notice_told`: the time itself), so that the owner's look can bring it forward and nothing
 * else's. Beside it the time the gate replaced (the first one, while the gate waits several times in a row): the hold document tells THAT, since a wall is this machine's own
 * and the machine that takes over is not refused by it.
 */
function setGateNext(registry: Pick<Registry, "store">, profileId: string, state: KeepaliveState, untilMs: number): void {
  const next = new Date(untilMs);
  const told = registry.store.noticesTold();
  const mark = told.get(gateNextSubject(profileId));
  const still = mark !== undefined && state.next_at !== null && Date.parse(state.next_at) === mark;
  const was = still ? told.get(gateWasSubject(profileId)) : state.next_at !== null ? Date.parse(state.next_at) : undefined;
  registry.store.setKeepalive({ ...state, next_at: next.toISOString() });
  registry.store.forgetNoticeTold(gateNextSubject(profileId));
  registry.store.forgetNoticeTold(gateWasSubject(profileId));
  registry.store.noteNoticeTold(gateNextSubject(profileId), next);
  if (was !== undefined && Number.isFinite(was)) registry.store.noteNoticeTold(gateWasSubject(profileId), new Date(was));
}

/**
 * What the hold document tells as the pass's next try (card WR1, repair 7): while the row's `next_at` is the gate's own, the time the gate replaced, never later than the hour before
 * the pass's end; none replaced, now. The wall behind the gate is only a copy on the machine that takes over, and holds nothing up there; a time that has passed means it checks at
 * once, as it should (it was not refused). Any other `next_at` is told as it is.
 */
export function nextDueTold(registry: Pick<Registry, "store">, profileId: string, nextAt: string | null, expiresAt: string | null, now: number): string | null {
  const told = registry.store.noticesTold();
  const mark = told.get(gateNextSubject(profileId));
  if (mark === undefined || nextAt === null || Date.parse(nextAt) !== mark) return nextAt;
  let at = told.get(gateWasSubject(profileId)) ?? now;
  const end = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (Number.isFinite(end)) at = Math.min(at, end - URGENT_BEFORE_END_MS);
  return new Date(at).toISOString();
}

/**
 * The owner looked at a wall of this profile, or it closed: the check the gate put off (and only that time, only if nothing has moved it since) comes at the next tick, once. An
 * ordinary schedule is never shortened: no pacing gets looser.
 */
export function releaseCheckAfterLook(registry: Pick<Registry, "store" | "record">, profileId: string, now: number): boolean {
  const mark = registry.store.noticesTold().get(gateNextSubject(profileId));
  if (mark === undefined) return false;
  const state = registry.store.keepalive(profileId);
  registry.store.forgetNoticeTold(gateNextSubject(profileId));
  registry.store.forgetNoticeTold(gateWasSubject(profileId));
  if (!state.next_at || Date.parse(state.next_at) !== mark || mark <= now) return false;
  registry.store.setKeepalive({ ...state, next_at: new Date(now).toISOString() });
  registry.record({ level: "info", profile: profileId, type: "refresh.released_by_look", msg: `the wall that held the check of the pass was looked at or closed; the check comes at the next tick (it was set for ${state.next_at})` });
  return true;
}

const site = (wall: Challenge, profile: ResolvedProfile): string => registrableOf(wall.url ?? "") ?? profile.id;
const endWords = (end: string | null): string => (end ? `the pass ends ${end}` : "when the pass ends is not known here");

/**
 * Card WR4: the owner is told once per wall when it has stopped what goes through it (two tries used, until the owner looks), whoever reached the stop first: a pass's check, a keep-alive visit
 * or a client's request. One subject for all (`wall-check:<id>`, in `notice_told`, so a restart or a take-over does not say it again); only a notice that was sent counts as told (a
 * disabled notifier, a quiet hour or a failure leave it to the next time the stop is reached). A wall of a subscription profile only: the anonymous profile's stops end by the day's sweep.
 */
export const stoppedSubject = (wallId: string): string => `wall-check:${wallId}`;

/** The walls whose notice is being sent right now: a second request or visit that meets the same stop meanwhile does not send it too. */
const telling = new Set<string>();

export async function tellStoppedWall(registry: Registry, wall: Challenge, now: number, words?: { title: string; body: string }): Promise<void> {
  const subject = stoppedSubject(wall.id);
  if (registry.store.noticesTold().has(subject) || telling.has(wall.id)) return;
  const profile = registry.profile(wall.profile);
  if (!profile || profile.class !== "subs" || wall.copied_from) return;
  telling.add(wall.id);
  try {
    await sendStoppedNotice(registry, wall, profile, subject, now, words);
  } finally {
    telling.delete(wall.id);
  }
}

async function sendStoppedNotice(registry: Registry, wall: Challenge, profile: ResolvedProfile, subject: string, now: number, words?: { title: string; body: string }): Promise<void> {
  if (await registry.quietBeforeNotice()) return;
  const where = site(wall, profile);
  const sent = await registry.notify(profile.id, {
    title: words?.title ?? `onebrowser: ${where} is waiting on you`,
    body: words?.body ?? `${where} shows a ${wall.kind.replace("_", " ")}: asked twice, not asking again until you look at it.`,
    url: registry.dashboardUrl,
  });
  if (sent === "sent") registry.store.noteNoticeTold(subject, new Date(now));
}

/** A request or visit met the stop (the ladder says "not until the owner looks"): the notice, once per wall, whoever it is that meets it. Never waits, never throws. */
export function noteStoppedWall(registry: Registry, wall: Challenge, state: { take: boolean; ownerMustLook?: boolean }): void {
  if (state.take || !state.ownerMustLook) return;
  void tellStoppedWall(registry, wall, Date.now()).catch(() => undefined);
}

/**
 * A due check that does not go: its next time is set, and it says so once per step (the next time is later, so the same tick does not ask again). The owner's
 * notice is told once per wall, kept in `notice_told` under the wall's id, so a restart or a take-over does not say it again.
 */
export async function waitForWall(registry: Registry, profile: ResolvedProfile, state: KeepaliveState, gate: Extract<CheckGate, { go: false }>, now: number): Promise<void> {
  const where = site(gate.wall, profile);
  // Card WR1 (repair 13): an end that cannot be true is no end.
  const passEnd = trustedEnd(profile, state.expires_at, now);
  if (!gate.stop) {
    // Not past the hour before the pass's end: the schedule skips a check whose next time is ahead before the gate is asked, so a time later than that would sleep through the one
    // moment the check may run as the try without waiting.
    const end = passEnd ? Date.parse(passEnd) : Number.NaN;
    const untilMs = Number.isFinite(end) && end - URGENT_BEFORE_END_MS > now ? Math.min(gate.untilMs, end - URGENT_BEFORE_END_MS) : gate.untilMs;
    setGateNext(registry, profile.id, state, untilMs);
    registry.record({
      level: "info",
      profile: profile.id,
      type: "refresh.waits_for_wall",
      msg: `${gate.wall.kind} is open on ${where}; the check of the pass waits for the ladder's try, at ${new Date(gate.untilMs).toISOString()}${untilMs < gate.untilMs ? `, and is looked at again at ${new Date(untilMs).toISOString()}, within the hour of the pass's end` : ""}; ${endWords(passEnd)}`,
    });
    return;
  }
  setGateNext(registry, profile.id, state, now + WALL_OWNER_SEC * 1000);
  // The stop is said once per wall (its own mark); the notice is told once per wall, and only a notice that was sent counts as told (a disabled notifier, a quiet hour or a failure leave it to the next day's check).
  const subject = `wall-check:${gate.wall.id}`;
  if (registry.store.noticesTold().has(subject)) return;
  const said = `wall-check-event:${gate.wall.id}`;
  if (!registry.store.noticesTold().has(said)) {
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "refresh.stopped_by_wall",
      msg: `${gate.wall.kind} is open on ${where}; the check of the pass was tried twice since and is not asked again until the owner looks; ${endWords(passEnd)}`,
    });
    registry.store.noteNoticeTold(said, new Date(now));
  }
  const label = passLabel(profile.class === "subs" ? (profile.refresh?.recipe ?? "") : "", profile.id, registry.config);
  await tellStoppedWall(registry, gate.wall, now, {
    title: "onebrowser: a pass check is waiting on you",
    body: `${label}: ${where} shows a ${gate.wall.kind.replace("_", " ")} and was tried twice; onebrowser asks no more until you look at it. ${passEnd ? `The pass ends ${passEnd}.` : "When the pass ends is not known here."}`,
  });
}

/**
 * Card WR2 (25 December 2026): the ordinary keep-alive and a site's visit meet the same ladder, per SITE.
 *
 * The scheduler asks, before a due visit, for this profile's own open wall on the site the visit is about to open (`ownWalls` with the address: a copy never gates, a login is
 * the sign-in's business): the visit waits for the ladder's try, is that try, or stops after two until the owner looks. No urgency (no pass ends there). A visit by hand is never
 * held and counts as the try (the try is noted in the visit itself); a visit that never reached the site takes it back. No pacing figure gets looser: the gate only sets a time
 * later than the one the schedule had, and the release after a look only brings forward a time the gate itself had set. Only wall rows and times are read: no page is looked at.
 */
export const visitKey = (site: { id: string } | undefined): string => site?.id ?? "-";
const visitNextSubject = (profileId: string, key: string): string => `wall-visit-next:${profileId}/${key}`;
const visitUrlOf = (profile: ResolvedProfile, key: string): string | null => {
  if (profile.class !== "subs") return null;
  return key === "-" ? (profile.keepalive?.url ?? null) : (profile.sites.find((entry) => entry.id === key)?.keepalive?.url ?? null);
};

/**
 * A due visit that does not go: its next time is set (never earlier than the one it had), once, and the mark is kept so that a look brings it forward and nothing else does. The
 * stop is said once per wall and visit; no notice is sent (the wall's own notice was sent when it was met).
 */
export function waitForVisitWall(
  registry: Registry,
  profile: ResolvedProfile,
  key: string,
  nextAt: string | null,
  gate: Extract<CheckGate, { go: false }>,
  now: number,
  setNext: (iso: string) => void,
): void {
  const where = site(gate.wall, profile);
  const wanted = gate.stop ? now + WALL_OWNER_SEC * 1000 : gate.untilMs;
  const had = nextAt ? Date.parse(nextAt) : Number.NaN;
  // Only later: the schedule's own time stays where it is when it was already beyond the ladder's.
  const untilMs = Number.isFinite(had) ? Math.max(had, wanted) : wanted;
  const subject = visitNextSubject(profile.id, key);
  const changed = !(Number.isFinite(had) && had === untilMs);
  if (changed) setNext(new Date(untilMs).toISOString());
  if (untilMs === wanted) {
    registry.store.forgetNoticeTold(subject);
    registry.store.noteNoticeTold(subject, new Date(untilMs));
  }
  const name = key === "-" ? "the profile's site" : key;
  if (gate.stop) {
    const said = `wall-visit-event:${gate.wall.id}/${key}`;
    if (registry.store.noticesTold().has(said)) {
      void tellStoppedWall(registry, gate.wall, now).catch(() => undefined);
      return;
    }
    registry.store.noteNoticeTold(said, new Date(now));
    registry.record({ level: "warn", profile: profile.id, type: "keepalive.stopped_by_wall", msg: `${gate.wall.kind} is open on ${where}; the visit to ${name} was tried twice since and is not made again until the owner looks` });
    void tellStoppedWall(registry, gate.wall, now).catch(() => undefined);
    return;
  }
  if (!changed) return;
  registry.record({ level: "info", profile: profile.id, type: "keepalive.waits_for_wall", msg: `${gate.wall.kind} is open on ${where}; the visit to ${name} waits for the ladder's try, at ${new Date(untilMs).toISOString()}` });
}

/**
 * The owner looked at a wall, or it closed: the visits to its site that the gate put off (and only a time the gate set, and only if nothing has moved it since) come at the next
 * tick, once. A schedule is never shortened: no pacing gets looser.
 */
export function releaseVisitsAfterLook(registry: Pick<Registry, "store" | "record" | "profile">, wall: Pick<Challenge, "profile" | "url">, now: number): number {
  const profile = registry.profile(wall.profile);
  if (!profile || profile.class !== "subs") return 0;
  const prefix = `wall-visit-next:${wall.profile}/`;
  let released = 0;
  for (const [subject, mark] of registry.store.noticesTold()) {
    if (!subject.startsWith(prefix)) continue;
    const key = subject.slice(prefix.length);
    const url = visitUrlOf(profile, key);
    if (url === null || !sameSite(wall.url, url)) continue;
    registry.store.forgetNoticeTold(subject);
    const row = key === "-" ? registry.store.keepalive(wall.profile) : registry.store.siteKeepalive(wall.profile, key);
    if (!row.next_at || Date.parse(row.next_at) !== mark || mark <= now) continue;
    const next = new Date(now).toISOString();
    if (key === "-") registry.store.setKeepalive({ ...(row as KeepaliveState), next_at: next });
    else registry.store.setSiteKeepalive({ ...(row as SiteKeepaliveState), next_at: next });
    registry.record({ level: "info", profile: wall.profile, type: "keepalive.released_by_look", msg: `the wall that held the visit to ${key === "-" ? "the profile's site" : key} was looked at or closed; the visit comes at the next tick (it was set for ${new Date(mark).toISOString()})` });
    released += 1;
  }
  return released;
}
