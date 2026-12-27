/**
 * Challenge handlers, plan section 9.
 *
 * A handler is what happens when the daemon notices it cannot get past
 * something on its own. There is exactly one in v1, `notify`, and the registry
 * exists so that adding another is a file and a name rather than a change to
 * everything that raises a challenge.
 *
 * A handler does not resolve the challenge. It hands the problem to whoever can
 * solve it and returns; resolution arrives later, from the detector seeing a
 * clean navigation, from the owner, or from the clock giving up.
 */
import type { CdpClient } from "../chrome/cdp-client.ts";
import { parse } from "tldts";
import type { ResolvedProfile } from "../config/load.ts";
import { nextNoticeAt, sendFailure, type Notification, type Notifier } from "../notify/index.ts";
import type { Challenge, ChallengeKind, Resolution, Store } from "../store/index.ts";

/**
 * Section 9. A handler gets enough to actually do something about a challenge:
 * the profile's own CDP connection to drive the browser, the notifier to ask a
 * human, the store to read history, and `resolve` for the case where it managed
 * it on its own.
 */
export interface HandlerContext {
  /** The profile the challenge is on, which is how a handler knows its class. */
  profile: ResolvedProfile;
  /** The profile's raw CDP client, or null when its browser is not running. */
  cdp: CdpClient | null;
  notifier: Notifier;
  store: Store;
  /** Where a notification should send the owner. */
  dashboardUrl: string;
  /**
   * Is the owner watching this profile right now — a live view open on it,
   * M21?
   *
   * Not a property of the wall, which is why it is here rather than on the
   * Challenge. The same wall is worth a buzz an hour later when nobody is
   * looking, and the row it wrote stays either way.
   */
  operatorWatching?: boolean;
  /** Card RA1: this node is only the standby of the profile and the holder's session is good: nothing here rings the phone. */
  standbyCovered?: boolean;
  /** Card QM1: the other nodes asked, for a few seconds at most, whether quiet was pressed there. Before the phone rings. */
  freshQuiet?: () => Promise<void>;
  /** Record an event on the challenge's profile. */
  record(event: { level: "info" | "warn" | "error"; type: string; msg: string }): void;
  /**
   * Close the challenge from inside the handler. A handler that gets past
   * something itself resolves it `handler`; that is the resolution nothing else
   * produces.
   */
  resolve(resolution: Resolution): void;
}

/**
 * Can a person do anything about this wall?
 *
 * `rate_limit` is the one kind where the answer is no. A 429 is a statement
 * about how often an address has asked, and no human action shortens it —
 * going and looking at the page achieves nothing except looking at it. Waiting
 * is the whole remedy, and the breaker is already doing the waiting.
 *
 * Everything else is something a person can go and deal with in the live view:
 * a login wall, a Cloudflare check, a site's own puzzle, something unclassified
 * that wants a pair of eyes.
 */
export function canBeCleared(kind: ChallengeKind): boolean {
  return kind !== "rate_limit";
}

/**
 * How long one wall keeps a second one on the same profile quiet.
 *
 * The span of a single action the owner has just taken: press Sign in, get
 * a login wall, and a Cloudflare check appears behind it half a minute later.
 * Long enough to cover that, short enough that a challenge left standing for a
 * week does not silence its profile for a week.
 */
export const RECENT_WALL_MS = 10 * 60_000;

/**
 * Was another wall raised on this profile recently enough that the owner is
 * probably still dealing with it?
 */
export function recentlyWarned(
  challenge: Challenge,
  open: readonly Challenge[],
  now = Date.now(),
): boolean {
  return open.some(
    (other) =>
      other.id !== challenge.id &&
      !other.resolved_at &&
      now - new Date(other.detected_at).getTime() < RECENT_WALL_MS,
  );
}

/**
 * Has the owner already been told about this wall and chosen not to act?
 *
 * ## The cycle this exists to break
 *
 * A challenge nobody deals with is abandoned after a day, which lifts the
 * walled-domain gate; the next request walks into the same check; a new
 * challenge is raised; and — since every clearable wall now rings the phone —
 * the owner is told again about the wall they saw yesterday and left. A day
 * later, again. That is the notification storm at one buzz a day, slow enough
 * that nobody would call it a storm while it taught them to ignore the one that
 * matters.
 *
 * **Abandonment is the record that we told them and they did not act.** That is
 * a legitimate choice — the Scholar bot check is one, and this daemon will not
 * answer it whoever asks — and it is not a reason to tell them again.
 *
 * ## Why it reads the most recent closure rather than counting abandonments
 *
 * A timer would need a number nobody can defend, and a count would silence a
 * site permanently. The most recent closure on this site and kind is the whole
 * state: closed as `abandoned` means the last thing that happened is that they
 * declined, so stay quiet; closed any other way means they cleared it, or the
 * detector saw it lift, and a wall that comes back after that is news about the
 * site rather than a repetition about them.
 *
 * That makes it self-healing in one step and in both directions, with nothing
 * to expire. The attention row is untouched either way — an abandoned row
 * survives in attention until acknowledged — so nothing becomes invisible.
 * Only the phone stops repeating.
 *
 * ## A sign-in attempt since the abandon is news, 29 October 2026
 *
 * The Jewish Times' spent row was abandoned by the manager so a re-armed
 * attempt (the recipe had changed) could try; it handed over, and the phone
 * stayed still because "they have already declined it". They had not: the
 * abandon was not theirs, and an attempt the daemon began after it is a new
 * thing to be told about. So an abandon followed by a sign-in attempt on the
 * profile is not a decline. The record cannot say who abandoned; an attempt
 * starts only on a re-arm or a new lapse, and either is news, so it does not
 * need to.
 *
 * ## A wall nobody was told of was not declined (card LC2, 23 December 2026)
 *
 * An abandoned wall whose own notice never left this machine (the line was down, or quiet outlasted the wall) says nothing
 * about the owner. The notice's row stays after the abandon to say so (`neverTold`).
 */
export function declinedBefore(
  challenge: Challenge,
  /** Closed challenges of the same kind on the same profile, newest first. */
  closed: readonly Challenge[],
  /** When the profile's current sign-in attempt began, or null with none on record. */
  signInAttemptedAt: string | null = null,
  /** The walls whose notice is still owed: it was never sent. */
  neverTold: ReadonlySet<string> = new Set(),
): boolean {
  const site = siteOf(challenge.url);
  // No registrable domain is "not comparable", not "the same" — the rule
  // registrable matching has everywhere else in this daemon.
  if (site === null) return false;
  const last = closed.find((other) => other.id !== challenge.id && siteOf(other.url) === site);
  if (last?.resolution !== "abandoned" || neverTold.has(last.id)) return false;
  return !(signInAttemptedAt && last.resolved_at && signInAttemptedAt > last.resolved_at);
}

/** The registrable domain of a challenge's URL, or null when it has none. */
function siteOf(url: string): string | null {
  const parsed = parse(url ?? "");
  return parsed.domain ?? null;
}

/**
 * Section 10's notification policy.
 *
 * ## What this used to be, and why it was wrong
 *
 * It used to skip `rate_limit` **and `captcha`** on `anon`, reasoning that the
 * owner could do nothing about a Google interstitial but wait. That was true
 * of Google, and `kind` plus `class` was standing in for the question it could
 * not ask: *could a person clear this?*
 *
 * The proxy broke the first time a site hosted its own check. On 9 September
 * 2026 scholar.archive.org put a proof-of-work puzzle in front of every first
 * search — a `captcha` on `anon`, so silent by the old rule — and the owner
 * could have cleared it in the live view in about ten seconds. Instead the
 * engine returned nothing for two days and nobody was told.
 *
 * So the predicate is now the thing itself rather than a proxy for it, and the
 * profile's class is gone from the decision entirely: what class a profile is
 * says nothing about whether a person can act. If you are here because a phone
 * buzzed at an awkward hour, the fix is not to carve out a kind again — it is
 * `canBeCleared`, the dedupe below, or quiet mode.
 */
export function shouldNotify(
  challenge: Challenge,
  /** Was another wall raised on this profile in the last few minutes? */
  alreadyWaiting = false,
  /** The owner has the machine back until this time, if they asked for it. */
  quietUntil: string | null = null,
  /** Did they already decline this exact wall? See `declinedBefore`. */
  alreadyDeclined = false,
  /** Is a live view open on this profile right now? See `HandlerContext`. */
  operatorWatching = false,
): boolean {
  /**
   * One buzz per action, not one buzz per profile.
   *
   * Pressing Sign in on tapesearch raised the login challenge, and thirty
   * seconds later the Cloudflare check behind it raised a second — so the
   * owner's phone went off twice for one action they had just taken, and
   * the second told them nothing the first had not. A phone that buzzes about
   * what you are already doing is a phone you learn to ignore.
   *
   * That clause used to read "any other open challenge on this profile", with
   * no bound, and it had a hole big enough to undo the rest of this file: a
   * challenge the owner *decides to leave open* — which is a legitimate
   * choice, and the Scholar bot check is one — silenced that profile
   * indefinitely. A Google captcha on `anon` would have rung nothing for as
   * long as the Scholar check stood, which is a source dying quietly because a
   * different source had already died quietly.
   *
   * So it is bounded to the window an action plausibly occupies. Two walls
   * seconds apart are one thing happening; two walls days apart are two things,
   * and the second deserves to be heard even when the first is still sitting
   * there. Ten minutes is generous for the first and nowhere near the second.
   *
   * A repeat of the *same* wall never gets this far at all: `raiseChallenge`
   * matches on kind and registrable domain and returns before the handler is
   * called, so a site re-raising with a fresh token is one challenge however
   * many times it is seen. That is where the storm was, and it is handled
   * where it should be — which is why this clause can afford to be as narrow
   * as it now is.
   */
  if (alreadyWaiting) return false;

  /**
   * Reconnaissance, not work.
   *
   * The daemon was sent to look at a site on purpose, and found a wall. That is
   * worth recording and worth gating on — we did learn the site walls us — but
   * `canBeCleared` answers the wrong question for it: a person *could* clear it,
   * and nobody wants it cleared. **The difference is who asked.**
   *
   * The same wall met by a consumer's request still rings, because then nobody
   * chose to go there and the source is silently unusable until someone does
   * something. This is not a way to silence a wall a consumer hit — the flag
   * can only be set by the daemon's own local run route, which is loopback and
   * operator-token only, and a consuming project's request cannot carry it.
   */
  if (challenge.detected_during === "investigation") return false;

  /**
   * And the same rule when the owner is driving, M21.
   *
   * A live view open on this profile means they are at the daemon's Chrome with
   * their hands on it. A wall they are looking at is a wall they found, whoever
   * the request belonged to — so it is the investigation rule again, reached by
   * a different fact: recorded, gating, silent. Buzzing a phone about the page
   * on the screen in front of them is the notification they will learn to
   * ignore, and it is also how they learn to close the live view.
   *
   * `detected_during` is deliberately not rewritten to "investigation" here.
   * That column says **who asked**, and a consumer's request that hit a wall
   * while the owner happened to be watching was still the consumer's. What
   * changes is only whether the phone rings, so only that is decided here.
   *
   * Nothing gets quieter later: the moment they close the live view this
   * predicate goes back to true, and the row is still open and still waiting.
   */
  if (operatorWatching) return false;

  /**
   * And one buzz per decision, not one per abandon cycle.
   *
   * Checked before quiet on purpose: a wall they have already declined should
   * not be *deferred* to the end of quiet either, because the buzz it would
   * defer is one we have decided not to send. Deferring it would turn the daily
   * repeat into a daily repeat that arrives at an unpredictable hour.
   */
  if (alreadyDeclined) return false;

  /**
   * Quiet mode, new here.
   *
   * Quiet means "I am at this machine, give it back to me for a while". A buzz
   * on the phone in their pocket about the machine they are sitting in front of
   * is the least useful notification there is, and the attention list is right
   * there on the dashboard. So the challenge is stored and shown, and the phone
   * stays still.
   *
   * **Deferred, not dropped.** Dropping was the first version and it combined
   * badly with the rule that a challenge only ever notifies on the raise: a
   * check raised during a quiet hour would have been silent forever, which is
   * the exact failure this was written to fix. Quiet already knows how to
   * defer rather than cancel — a refresh whose deferral would let an access
   * lapse runs anyway — so this defers too. One notification when quiet ends,
   * about something still true, is not the same as a queue of pushes
   * describing a situation that resolved itself an hour ago.
   */
  if (quietUntil && new Date(quietUntil).getTime() > Date.now()) return false;

  return canBeCleared(challenge.kind);
}

export interface ChallengeHandler {
  readonly name: string;
  handle(challenge: Challenge, context: HandlerContext): Promise<void>;
}

/** `/ui/live/<profile>` resolved against the configured dashboard URL. */
export function liveViewUrl(dashboardUrl: string, profile: string, challenge?: string): string {
  /**
   * The challenge rides on the link, M25.
   *
   * A notification is somebody being told about a wall, and tapping it is them
   * coming for that wall — which is exactly the case where the live view should
   * put the page back if a restart took the tab. Without the id on the link the
   * daemon cannot tell that tap from any other connection, and the reopen fires
   * for all of them.
   */
  const query = challenge ? `?challenge=${encodeURIComponent(challenge)}` : "";
  try {
    const base = dashboardUrl.endsWith("/") ? dashboardUrl : `${dashboardUrl}/`;
    return new URL(`live/${encodeURIComponent(profile)}${query}`, base).toString();
  } catch {
    return `/ui/live/${encodeURIComponent(profile)}${query}`;
  }
}

/**
 * Anything that looks like a link, taken out.
 *
 * On 6 September 2026 the notification body ended with the challenge's own URL,
 * https://www.nytimes.com/account. ntfy rendered it as a tappable link, the
 * owner tapped the obvious thing, and their phone opened the New York Times
 * — signed in, looking perfectly fine. They never reached onebrowser at all,
 * and we spent an afternoon looking for a stale browser tab.
 *
 * The one link in a notification should be the one worth tapping.
 */
export function stripUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "").replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * What to call the site, without writing anything a phone will turn into a
 * link. The registrable domain minus its suffix: nytimes.com becomes "nytimes",
 * which a person recognises and an app will not linkify.
 */
export function siteLabel(url: string): string | null {
  try {
    const parsed = parse(url);
    return parsed.domainWithoutSuffix || null;
  } catch {
    return null;
  }
}

export function describeChallenge(challenge: Challenge, liveUrl = ""): Notification {
  const what: Record<string, string> = {
    login: "needs a sign-in",
    captcha: "hit a captcha",
    rate_limit: "is being rate limited",
    cf_challenge: "hit a Cloudflare check",
    unknown: "hit something unexpected",
  };
  // A rehearsal says so on the phone. The owner asked for this one; a push
  // telling them their subscription needs a sign-in when it does not is the
  // sort of small lie that makes every later notification worth less.
  const headline =
    challenge.detected_during === "rehearsal"
      ? `onebrowser: rehearsal on ${challenge.profile}`
      : `onebrowser: ${challenge.profile} ${what[challenge.kind] ?? "needs attention"}`;

  // The site by name, never by address, and the live view as the only link.
  const site = siteLabel(challenge.url);
  const lines = [
    stripUrls(challenge.title) || `${challenge.profile} ${what[challenge.kind] ?? "needs attention"}`,
    site ? `Site: ${site}` : null,
    liveUrl || null,
  ].filter((line): line is string => Boolean(line));

  return {
    title: headline,
    body: lines.join("\n"),
    url: liveUrl,
    actions: liveUrl ? [{ action: "view", label: "Open live view", url: liveUrl }] : undefined,
  };
}

/** The subject of the mark a covered standby leaves on a wall it kept silent (`Store.noteNoticeTold`); never a challenge id, so nothing reads it as "told". */
export const standbySilentSubject = (challengeId: string): string => `standby-silent:${challengeId}`;

/**
 * The v1 handler. It sends one notification with a deep link to the live view
 * and returns. Everything else — the profile refusing new sessions, the
 * attention row, the resolution — happens around it.
 */
export class NotifyHandler implements ChallengeHandler {
  readonly name = "notify";

  async handle(challenge: Challenge, context: HandlerContext): Promise<void> {
    // Card RA1: a standby's own lapse while the holder is signed in is an event and a row, not a phone notice (a rehearsal still rings: the owner asked for it).
    if (context.standbyCovered === true && challenge.detected_during !== "rehearsal") {
      // Card RA1b: remembered, so that a node which takes the hold with this wall still open asks for its notice then (`Registry.askSilentWalls`): the owner was never told of it.
      context.store.noteNoticeTold(standbySilentSubject(challenge.id), new Date());
      context.record({
        level: "info",
        type: "notify.skipped",
        msg: `${challenge.kind} on ${challenge.profile}: this machine is only the standby and the holder's session is good, so nothing for the owner to do here; the row stays open`,
      });
      return;
    }
    // Another wall on this profile in the last few minutes — not merely any
    // open one, which would let something left standing silence the profile.
    // Card LC2: one whose own notice could not be sent has told them nothing, so it keeps no other wall quiet.
    const owed = context.store.deferredNotifications();
    const unsent = new Set(owed.filter((row) => row.unsent).map((row) => row.challenge_id));
    // Card RA1b: a wall a covered standby kept silent has told them nothing either: it keeps no other wall quiet, and a wall closed unheard-of is no decline (the last wall they really heard of decides).
    const marks = context.store.noticesTold();
    const silent = (id: string): boolean => marks.has(standbySilentSubject(id));
    const waiting = recentlyWarned(challenge, context.store.openChallenges(challenge.profile).filter((open) => !unsent.has(open.id) && !silent(open.id)));
    // And whether this exact wall is one they have already been told about and
    // left — which the abandon cycle would otherwise re-announce every day.
    const declined = declinedBefore(
      challenge,
      context.store.resolvedChallenges(challenge.profile, challenge.kind).filter((closed) => !silent(closed.id)),
      context.store.signInAttempt(challenge.profile)?.attempted_at ?? null,
      new Set(owed.map((row) => row.challenge_id)),
    );

    // After the questions above, which are about the moment the wall was met. Nothing is asked where the phone wouldn't ring anyway.
    if (context.freshQuiet && shouldNotify(challenge, waiting, context.store.quietUntil(), declined, context.operatorWatching === true)) await context.freshQuiet();
    const quietUntil = context.store.quietUntil();
    const watching = context.operatorWatching === true;
    if (!shouldNotify(challenge, waiting, quietUntil, declined, watching)) {
      // The reason is worth naming: three different things suppress a buzz and
      // "notify.skipped" on its own sends the next reader to the wrong one.
      const inQuiet = Boolean(quietUntil && new Date(quietUntil).getTime() > Date.now());
      // Held for later rather than lost. Only a buzz that could still be worth
      // having is worth deferring, so a rate limit is not one.
      if (
        inQuiet &&
        !waiting &&
        !declined &&
        challenge.detected_during !== "investigation" &&
        // Not deferred either: they are looking at it now, so a buzz at the end
        // of quiet would be telling them about something they have already seen.
        !watching &&
        canBeCleared(challenge.kind)
      ) {
        context.store.deferNotification(challenge.id);
      }
      const why = waiting
        ? "another wall here a moment ago; they are already dealing with this"
        : watching
          ? "a live view is open on this profile; they are looking at it, and the row is open either way"
          : challenge.detected_during === "investigation"
          ? "found while looking at the site on purpose; recorded and gating, but nobody asked for it to be cleared"
          : declined
          ? "this wall was raised, abandoned and has come back; they have already declined it"
          : inQuiet
            ? `quiet until ${quietUntil}; deferred until then`
            : "nothing a person can do about a rate limit but wait";
      context.record({
        level: "info",
        type: "notify.skipped",
        msg: `${challenge.kind} on ${challenge.profile}: ${why}`,
      });
      return;
    }

    const notification = {
      ...describeChallenge(challenge, liveViewUrl(context.dashboardUrl, challenge.profile, challenge.id)),
    };

    try {
      await context.notifier.send(notification);
      context.store.clearDeferredNotification(challenge.id);
      context.record({
        level: "info",
        // A notifier that sends nothing says so, so the dashboard can show the
        // notification that did not go out rather than dropping it silently.
        type: context.notifier.name === "disabled" ? "notify.suppressed" : "notify.sent",
        msg: notification.title,
      });
    } catch (error) {
      // Card LC2: kept, and tried again from the maintenance tick (`Registry.flushDeferredNotifications`) until it is sent or the wall closes.
      const now = Date.now();
      const tries = (owed.find((row) => row.challenge_id === challenge.id)?.tries ?? 0) + 1;
      context.store.noteUnsentNotification(challenge.id, tries, nextNoticeAt(tries, now), new Date(now));
      context.record({
        level: "error",
        type: "notify.failed",
        msg: `${notification.title}: ${sendFailure(error)}; it is tried again while the wall is open`,
      });
    }
  }
}

const HANDLERS = new Map<string, ChallengeHandler>([["notify", new NotifyHandler()]]);

export function handlerFor(name: string): ChallengeHandler | undefined {
  return HANDLERS.get(name);
}

export function handlerNames(): string[] {
  return [...HANDLERS.keys()];
}

/** Exposed for tests; adding a handler in production means editing this file. */
export function registerHandler(handler: ChallengeHandler): void {
  HANDLERS.set(handler.name, handler);
}
