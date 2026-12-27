/**
 * The runtime actions from plan section 12.
 *
 * All idempotent, all producing events, and none of them able to change policy:
 * class, domains, and egress are file-only. What these do is start, stop, and
 * clear — the things an owner wants at two in the morning without editing
 * YAML.
 */
import type { Registry } from "../registry/index.ts";
import type { ResetTrigger } from "../store/index.ts";
import { startHandoff, type RunningHandoff } from "../chrome/handoff.ts";
import { defaultChromeBinary } from "../chrome/binary.ts";
import { CHROME_BINARY } from "../chrome/flags.ts";
import { readExitType } from "../chrome/supervisor.ts";
import { describeCookies, readCookieFile, summarizeCookies, type CookieRow, type CookieSummary } from "../chrome/cookie-file.ts";
import { profileCacheDir, profileDataDir } from "../paths.ts";
import { claimedDomains, type ResolvedProfile } from "../config/load.ts";
import { lookWords, type PlaceSeen } from "../places/saw.ts";

export interface ActionResult {
  status: 200 | 400 | 404 | 409 | 503;
  body: Record<string, unknown>;
}

const ok = (body: Record<string, unknown>): ActionResult => ({ status: 200, body });

type Found =
  | { error: ActionResult; profile?: undefined; supervisor?: undefined }
  | {
      error?: undefined;
      profile: NonNullable<ReturnType<Registry["profile"]>>;
      supervisor: NonNullable<ReturnType<Registry["supervisor"]>>;
    };

function requireProfile(registry: Registry, id: string): Found {
  const profile = registry.profile(id);
  if (!profile) {
    return { error: { status: 404, body: { error: "no_such_profile", profile: id } } };
  }
  const supervisor = registry.supervisor(id);
  if (!supervisor) {
    return { error: { status: 503, body: { error: "profile_not_supervised", profile: id } } };
  }
  return { profile, supervisor };
}

/**
 * The owner has this profile's browser, M21.
 *
 * A hand-off stops the daemon's Chrome precisely so that only one Chrome holds
 * the profile directory — two is how a profile gets corrupted. Start and
 * Restart would put a second one there, and neither asked. The card no longer
 * offers them during a hand-off, but a card is not the only door: the lesson
 * from `handoff/done` this same day is that the route has to hold the rule.
 */
function heldByOperator(registry: Registry, id: string): ActionResult | null {
  if (!registry.handoff(id)) return null;
  return {
    status: 409,
    body: {
      error: "handoff_in_progress",
      profile: id,
      detail:
        "you have this profile's browser. Starting the daemon's Chrome would put a " +
        `second one on the same profile directory. Press Done, or POST /api/profiles/${id}/handoff/done.`,
    },
  };
}

export async function startProfile(registry: Registry, id: string): Promise<ActionResult> {
  const found = requireProfile(registry, id);
  if (found.error) return found.error;
  const held = heldByOperator(registry, id);
  if (held) return held;

  if (found.supervisor.state === "running") return ok({ profile: id, state: "running" });
  // Starting it by hand lifts the hand stop.
  registry.clearOperatorStop(id);
  try {
    await registry.startProfileChrome(id);
    registry.record({ level: "info", profile: id, type: "profile.start", msg: "started by you" });
    return ok({ profile: id, state: found.supervisor.state });
  } catch (error) {
    return { status: 503, body: { error: "start_failed", message: (error as Error).message } };
  }
}

export async function stopProfile(registry: Registry, id: string): Promise<ActionResult> {
  const found = requireProfile(registry, id);
  if (found.error) return found.error;

  if (found.supervisor.state === "stopped" && registry.stoppedByOperator(id)) {
    return ok({ profile: id, state: "stopped" });
  }
  const wasAsleep = registry.isSleeping(id);
  await registry.stopProfileForOperator(id);
  registry.record({
    level: "info",
    profile: id,
    type: "profile.stop",
    msg: wasAsleep ? "stopped by you while asleep; nothing wakes it until Start" : "stopped by you",
  });
  return ok({ profile: id, state: found.supervisor.state });
}

export async function restartProfile(registry: Registry, id: string): Promise<ActionResult> {
  const found = requireProfile(registry, id);
  if (found.error) return found.error;
  const held = heldByOperator(registry, id);
  if (held) return held;

  registry.clearOperatorStop(id);
  await found.supervisor.stop();
  try {
    await registry.startProfileChrome(id);
  } catch (error) {
    return { status: 503, body: { error: "start_failed", message: (error as Error).message } };
  }
  registry.record({
    level: "info",
    profile: id,
    type: "profile.restart",
    msg: "restarted by you",
  });
  return ok({ profile: id, state: found.supervisor.state });
}

/**
 * Reset is anon only. A `subs` profile's whole value is the signed-in session
 * in its user data directory, and deleting that is not a runtime action.
 */
export async function resetProfile(
  registry: Registry,
  id: string,
  trigger: ResetTrigger,
): Promise<ActionResult> {
  const found = requireProfile(registry, id);
  if (found.error) return found.error;
  if (found.profile.class !== "anon") {
    return {
      status: 400,
      body: {
        error: "reset_not_allowed",
        detail: `profile "${id}" is class subs; resetting would delete its signed-in session`,
      },
    };
  }

  // A reset ends with the profile running, so it lifts a hand stop the same way
  // Start does. Leaving the flag set would give back a running Chrome that the
  // next consumer request is still told it cannot have.
  registry.clearOperatorStop(id);
  try {
    await found.supervisor.reset();
  } catch (error) {
    return { status: 503, body: { error: "reset_failed", message: (error as Error).message } };
  }

  const now = new Date();
  const every = found.profile.class === "anon" ? found.profile.reset?.every_ms : undefined;
  registry.store.setResetState({
    profile: id,
    last_at: now.toISOString(),
    last_trigger: trigger,
    next_at: every ? new Date(now.getTime() + every).toISOString() : null,
  });
  registry.record({
    level: "info",
    profile: id,
    type: "profile.reset",
    msg: `reset (${trigger})`,
  });
  return ok({ profile: id, state: found.supervisor.state, trigger });
}

export function closeBreaker(registry: Registry, id: string): ActionResult {
  if (!registry.profile(id)) {
    return { status: 404, body: { error: "no_such_profile", profile: id } };
  }
  const closed = registry.closeBreaker(id);
  return ok({ profile: id, closed, breaker: registry.breakerState(id) });
}

export function resolveChallenge(
  registry: Registry,
  id: string,
  /**
   * What actually happened, M22.
   *
   * `human` is the default because it is what the button has always meant: I
   * signed in, I cleared it, the session is good. `abandoned` is the ending
   * that was missing — a wall nobody cleared and nobody will, which is
   * `anon`'s Condé Nast bot check for an account `anon` does not have.
   *
   * The daemon could already say it; only the person could not. Recording
   * `human` for a wall no human touched would leave the log agreeing with a
   * story instead of with what happened.
   */
  resolution: "human" | "abandoned" = "human",
): ActionResult {
  const challenge = registry.store.challenge(id);
  if (!challenge) return { status: 404, body: { error: "no_such_challenge", challenge_id: id } };
  if (challenge.resolved_at) {
    return ok({ challenge_id: id, resolution: challenge.resolution, already: true });
  }

  const resolved = registry.resolveChallengeAs(id, resolution, undefined, resolution === "human" ? { record: "look" } : {})!;

  /**
   * Done closes everything open on that profile, not only the one the live view
   * was opened for.
   *
   * The live view is per profile, not per challenge: the owner is looking at
   * one browser, and whatever they just did in it is what settles all of them.
   * Pressing Sign in on tapesearch raised a login challenge and then a
   * Cloudflare challenge behind it; making the owner press Done twice for
   * one act of signing in is asking them to service the bookkeeping.
   *
   * They are resolved `human` because a human did them — that is true of the
   * others as much as of the one that was clicked.
   */
  /**
   * Only `human` closes the others, M22.
   *
   * The sweep above is "whatever the owner just did in that browser settles
   * everything open in it", which is true of signing in and **not** of giving
   * up on one wall: abandoning the Condé Nast check says nothing about a
   * Cloudflare check on another site, and recording that it did would be the
   * same falsification in a wider blast radius.
   */
  const alsoClosed: string[] = [];
  if (resolution === "human") {
    for (const open of registry.store.openChallenges(challenge.profile)) {
      if (open.id === id) continue;
      registry.resolveChallengeAs(open.id, "human");
      alsoClosed.push(open.id);
    }
  }

  return ok({
    challenge_id: id,
    resolution: resolved.resolution,
    resolve_seconds: resolved.resolve_seconds,
    ...(alsoClosed.length > 0 ? { also_resolved: alsoClosed } : {}),
  });
}

export function acknowledgeAttention(registry: Registry, id: string): ActionResult {
  // Card R1 (contract multi-node §11.6): the owner's look at a wall is written where the identity is held; a node that does not hold it says where to look
  // and acknowledges nothing, so no node clears another node's pause.
  const wall = registry.store.challenge(id);
  const holds = registry.holds;
  if (wall && holds?.governs(wall.profile) && !holds.held(wall.profile)) {
    const holder = holds.holder(wall.profile);
    return { status: 409, body: { error: "held_elsewhere", id, message: `${wall.profile} is held by ${holder ?? "another node"}; look there` } };
  }
  if (!registry.acknowledgeAttention(id)) {
    return { status: 404, body: { error: "no_such_attention_item", id } };
  }
  return ok({ id, acknowledged: true });
}

/**
 * Hand the profile's browser to the owner, contract-free: this is between
 * the daemon and the person who owns it.
 *
 * Some sign-ins cannot be automated and the honest answer is not a cleverer
 * recipe. The daemon stops its own Chrome, launches a plain one on the same
 * profile directory with **no debugging port**, and gets out of the way. When
 * the owner is done the daemon takes the directory back with the session in
 * it, having typed nothing.
 *
 * The no-port part has a consequence worth saying out loud, and the challenge
 * detail says it: there is no live view of that browser. The sign-in happens at
 * the mini's own screen or over Screen Sharing.
 */
export async function startHandoffFor(
  registry: Registry,
  id: string,
  options: { url?: string; start?: typeof startHandoff } = {},
): Promise<ActionResult> {
  const profile = registry.profile(id);
  if (!profile) return { status: 404, body: { error: "no_such_profile", profile: id } };

  // Asked before the supervisor, because "anon signs in to nothing" is true
  // whether or not its browser happens to be running, and answering 503 there
  // would send someone to start a profile that would refuse them anyway.
  if (profile.class !== "subs") {
    return { status: 409, body: { error: "not_a_subs_profile", detail: `${id} is anonymous by design` } };
  }

  const found = requireProfile(registry, id);
  if (found.error) return found.error;
  if (registry.handoff(id)) {
    return { status: 409, body: { error: "handoff_in_progress", profile: id } };
  }

  const url = options.url ?? (profile.class === "subs" ? profile.signin_url : undefined) ?? profile.login_urls[0]?.replace(/\*+$/, "");
  if (!url) {
    return {
      status: 400,
      body: { error: "no_signin_url", detail: `${id} has no login_urls to hand off to` },
    };
  }

  // The daemon's own Chrome must let go of the directory first: two Chromes on
  // one profile is how a profile gets corrupted.
  await found.supervisor.stop();

  // The same browser the daemon's own profiles run in: the config's `chrome_binary` where it names one.
  const configured = registry.config.chrome_binary ?? undefined;
  let running: RunningHandoff | null = null;
  try {
    const opened = (options.start ?? startHandoff)({
      userDataDir: profileDataDir(id),
      cacheDir: profileCacheDir(id),
      url,
      ...(configured ? { binary: configured } : {}),
    });
    if (await (opened.launched ?? true)) running = opened;
  } catch (error) {
    registry.record({ level: "warn", profile: id, type: "handoff.failed", msg: (error as Error).message });
  }
  if (!running) {
    const message = `Chrome didn't start at ${configured ?? defaultChromeBinary() ?? CHROME_BINARY}.`;
    registry.record({ level: "error", profile: id, type: "handoff.failed", msg: message });
    // The profile gets its browser back; where that is the same Chrome, its own start says why it can't.
    await registry.startProfileChrome(id).catch(() => undefined);
    return { status: 503, body: { error: "chrome_didnt_start", message } };
  }
  registry.setHandoff(id, running);

  registry.record({
    level: "warn",
    profile: id,
    type: "handoff.started",
    msg: `handed the browser to you at ${url}; the daemon's Chrome is stopped`,
  });

  const challenge = registry.raiseChallenge({
    profile: id,
    kind: "login",
    url,
    title: `Sign in to ${profile.domains[0] ?? id}`,
    reason:
      `sign in at ${registry.config.only_computer ? "this computer's own screen" : registry.config.node === "mini" ? "the mini's screen, or over Screen Sharing" : `${registry.config.node}'s own screen`}. This browser has no debugging ` +
      "port, so there is no live view of it — which is the point: it is yours, not the " +
      "daemon's. Press Done when you have finished and the daemon will take it back.",
    during: "operator",
  });

  return ok({ profile: id, url, pid: running.pid, challenge_id: challenge.id });
}

/**
 * Take the browser back. Quits the owner's Chrome cleanly — SIGTERM, because
 * a session they have just created and a SIGKILL are a bad combination — then
 * relaunches the profile and asks whether the sign-in actually worked.
 */
export async function finishHandoffFor(
  registry: Registry,
  id: string,
  options: { probe?: (profile: ResolvedProfile) => Promise<{ result: string; seen?: PlaceSeen }>; exitType?: (userDataDir: string) => string | null; cookieFile?: (userDataDir: string, domains: readonly string[]) => CookieRow[] | null } = {},
): Promise<ActionResult> {
  const found = requireProfile(registry, id);
  if (found.error) return found.error;

  const running = registry.handoff(id);
  const how = running ? await running.quit() : "gone";
  // What Chrome wrote about its own exit, read before the restart rewrites it (6 December 2026: nobody could say whether the
  // quit had been clean, and a clean exit and a signalled one differ in what Chrome does with session cookies at its next start).
  const exitType = (options.exitType ?? readExitType)(profileDataDir(id));
  const exited = exitType ? `; Chrome recorded exit_type ${exitType}` : "";
  /**
   * The jar as the quit left it, by name (the manager's go, 6 December 2026): the one moment between the quit and the
   * restart when a session cookie the owner's Chrome made can still be seen, because the restart drops them. Names, hosts,
   * the persistent flag and times; never a value. Only when a hand-off was running, so the daemon's own Chrome is not holding
   * the file.
   */
  const rows = running ? (options.cookieFile ?? readCookieFile)(profileDataDir(id), claimedDomains(found.profile)) : null;
  const jar: CookieSummary | null = rows ? summarizeCookies(rows, running!.startedAt) : null;
  const jarNote = jar ? `; ${describeCookies(jar)}` : "";
  registry.setHandoff(id, null);

  // A finished hand-off ends with the profile running and signed in, which is
  // the owner's own doing. It lifts a hand stop for the same reason Start
  // does — this line and the four around it are all the act of putting this profile back into service.
  registry.clearOperatorStop(id);
  try {
    await registry.startProfileChrome(id);
  } catch (error) {
    registry.record({
      level: "error",
      profile: id,
      type: "handoff.finished",
      msg: `your browser ${how}${exited}${jarNote}, but the profile would not restart: ${(error as Error).message}`,
    });
    return { status: 503, body: { error: "start_failed", message: (error as Error).message } };
  }

  // Whether it worked is a question, not an assumption. The probe answers it,
  // and `unknown` is an answer this daemon is willing to give.
  let auth = "unknown";
  let seen: PlaceSeen | undefined;
  let failed = false;
  if (options.probe) {
    auth = await options
      .probe(registry.profile(id)!)
      .then((visit) => ((seen = visit.seen), visit.result))
      .catch(() => ((failed = true), "unknown"));
  }

  // A place added from the page (docs/first-place.md): what the look saw is written down, for the row and for what the person can answer by their word.
  const place = found.profile.class === "subs" && found.profile.place === true;
  if (place) registry.record({ level: "info", profile: id, type: "place.look", msg: lookWords(seen, failed ? "error" : auth) });
  // There, only a look that says `ok` is evidence of a sign-in. Without one the cards stay, until the person gives their own word.
  const cannotTell = place && (auth !== "ok" || Boolean(seen?.box || seen?.unread));

  /**
   * A probe that says `login_required` is evidence the sign-in did not take (6 December 2026: washingtonpost and theatlantic,
   * Done pressed, the probe said login_required, and the challenge was still closed as `human`). The rule is the one 9183f1a
   * set for a recipe: a challenge closes on evidence, and the hand-off's own probe is the evidence here. So the sign-in
   * record is kept, every open challenge stays open (the hand-off's own among them, so the profile keeps refusing sessions),
   * and the answer names what was left. The owner presses Done again after signing in, or hands off again.
   */
  if (auth === "login_required" || cannotTell) {
    const left = registry.store.openChallenges(id).map((open) => open.id);
    const why = cannotTell
      ? "the keep-alive probe can't tell whether the sign-in took"
      : "the keep-alive probe says login_required, so the sign-in did not take";
    registry.record({
      level: "warn",
      profile: id,
      type: "handoff.finished",
      msg: `took the browser back (${how}${exited}${jarNote}); ${why} and ${left.length} open challenge${left.length === 1 ? "" : "s"} stay${left.length === 1 ? "s" : ""} open`,
    });
    return ok({ profile: id, browser: how, auth, left_open: left, ...(jar ? { cookies: jar } : {}) });
  }

  /**
   * A finished hand-off is the owner acting, unambiguously, M21.
   *
   * The sign-in record is cleared by a `human` resolution — and the owner's
   * own sign-in produces a *clean navigation*, which `autoResolve` retires as
   * `auto` before anybody presses Done. So on 15 September the profile came
   * back fully signed in with its card still saying an attempt had failed, and
   * the next real lapse would have got no autonomous try.
   *
   * The guard cannot tell a hand-off from the abandon timer by looking at a
   * resolution. It does not have to: **pressing Done is the owner**, and
   * this is where that is known (unless its own probe says the sign-in is not there, above).
   */
  registry.store.clearSignInAttempt(id);

  /**
   * And the wall the hand-off raised itself, M21.
   *
   * `startHandoffFor` raises a `login` challenge so the profile refuses
   * sessions while the owner has the browser — that is the point of it. It
   * was never retired. On 15 September the owner signed in to Wired, the
   * daemon took the browser back, and the next `POST /api/sessions`
   * answered `409 challenge_pending` on a profile that had just been signed in by hand.
   *
   * Everything open on the profile, not only the one the hand-off raised, for
   * the reason `resolveChallenge` gives: the owner was in that browser, and
   * whatever they did in it settles all of them. `human`, because a human did
   * it — and because a `human` resolution is what the sign-in guard reads.
   */
  const closed: string[] = [];
  for (const open of registry.store.openChallenges(id)) {
    registry.resolveChallengeAs(open.id, "human");
    closed.push(open.id);
  }

  registry.record({
    level: auth === "ok" ? "info" : "warn",
    profile: id,
    type: "handoff.finished",
    msg: `took the browser back (${how}${exited}${jarNote}); the keep-alive probe says ${auth}`,
  });

  return ok({ profile: id, browser: how, auth, ...(closed.length > 0 ? { resolved: closed } : {}), ...(jar ? { cookies: jar } : {}) });
}
