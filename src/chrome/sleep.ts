import type { ResolvedProfile } from "../config/load.ts";

/** What the daemon knows about one profile's cookies, from a cheap read. */
export interface CookieShape {
  checked_at: string;
  /** Cookies on the profile's own domains. */
  total: number;
  /** Of those, how many go when Chrome does. */
  session: number;
  /**
   * Whether a sleep-and-wake check has confirmed the session survives, against
   * the profile's signed-in marker. Null when nobody has run one.
   */
  verified_at: string | null;
  /**
   * Had this browser loaded a page when the reading was taken, M21?
   *
   * **Session cookies do not exist until a navigation sets them.** A jar read
   * on a Chrome that has just started shows the persistent cookies restored
   * from disk and no session ones, because none have been created yet — so the
   * reading looks healthy and is blind, and it is blind in exactly one
   * direction: it reports "nothing to lose".
   *
   * `null` means nobody knows, which is every row written before migration 017
   * and every reading taken by the old code. It grants nothing, the same as
   * `false`.
   */
  after_navigation: boolean | null;
  /**
   * What the profile's latest keep-alive answered (`ok`, `login_required`,
   * `unknown`, `error`), or null when it has not run or nobody filled it in.
   *
   * Read for exactly one answer. `login_required` is the daemon's own reading
   * that the profile is signed out, so there is no session for a stop to cost
   * (`signed_out`). Every other value, and an absent one, grants nothing.
   * Optional so that a reading taken by code that does not know it reads as
   * "no answer", which is the safe direction.
   */
  keepalive_result?: string | null;
}

export type SleepReason =
  | "operator_said_never"
  | "nothing_to_lose"
  | "self_healing"
  | "verified"
  | "signed_out"
  | "cookies_persist"
  | "nothing_loaded"
  | "session_cookies"
  | "not_checked";

export interface SleepPolicy {
  may_sleep: boolean;
  reason: SleepReason;
  /** The words the card shows. */
  detail: string;
  checked_at?: string;
}

/**
 * The rule, as a pure function of the config and one stored fact.
 *
 * Kept away from anything that can open a browser so it can be read and tested
 * as a rule rather than as a behaviour — this is the thing the idle timer will
 * consult, and it decides whether the owner gets signed out in their sleep.
 */
export function maySleep(profile: ResolvedProfile, cookies: CookieShape | null): SleepPolicy {
  if (profile.sleep === "never") {
    return {
      may_sleep: false,
      reason: "operator_said_never",
      detail: "the owner has said this profile never sleeps",
    };
  }

  /**
   * The anonymous profile is signed into nothing, so there is no session for
   * sleeping to cost. It is also the profile that does the most work, so this
   * is the case that pays for the feature.
   */
  if (profile.class === "anon") {
    return {
      may_sleep: true,
      reason: "nothing_to_lose",
      detail: "signed in to nothing, so sleeping costs no session",
    };
  }

  /**
   * What the profile can do for itself is read but never granted on. See the
   * header: a recipe is a safety net for an unplanned lapse, not a plan to
   * lapse nightly, and sleeping a session-cookie profile with a recipe would
   * spend a real sign-in at the site every single night.
   *
   * It is carried into the refusals below so the owner can see that the
   * consequence of being wrong is bounded — which is all it is worth.
   */
  const recipe = profile.sign_in?.recipe ?? profile.refresh?.recipe;
  const net = recipe ? ` (the ${recipe} recipe would sign it back in, but a nightly sign-in is not free)` : "";

  if (!cookies) {
    return {
      may_sleep: false,
      reason: "not_checked",
      detail: `nobody has looked at whether this profile's session would survive being stopped${net}`,
    };
  }

  /**
   * A sleep-and-wake check confirmed it against the signed-in marker. That is
   * the strongest evidence available, because it is the actual experiment
   * rather than a reading of what the cookies claim.
   *
   * **It outranks the jar in both directions, deliberately.** `wired` holds
   * four session cookies — analytics, set on every visit — and was measured
   * sleeping and waking still signed in; the count would refuse it for ever on
   * a guess about which cookie holds the sign-in. The wake is the answer to
   * that question and the count is only ever a proxy for it.
   *
   * It is not permanent: a login wall or a keep-alive that answers anything but
   * `ok` clears it, because a verification is about the session that was there.
   */
  if (cookies.verified_at) {
    return {
      may_sleep: true,
      reason: "verified",
      detail: `slept and woke still signed in on ${cookies.verified_at.slice(0, 10)}, against this profile's own marker`,
      checked_at: cookies.verified_at,
    };
  }

  /**
   * Signed out already, so there is no session for a stop to cost.
   *
   * The profile's latest keep-alive answered `login_required`, which is the
   * daemon's own reading that it is signed out (`google` and `social-linkedin`,
   * 5 December 2026: their jars hold session cookies and neither had a
   * `verified_at`, so each sat awake at about 2 GB of Chrome clone to protect a
   * session that was not there). The owner agreed they may sleep signed out.
   *
   * **Waking does not try to sign in.** Nothing here, and nothing about sleeping
   * or waking, runs a recipe or types a credential: a woken profile is as signed
   * out as the one that went to sleep. It returns to the ordinary path the moment
   * a keep-alive (or a recipe) reads `ok` on it, because `keepalive_result` is
   * read afresh each time: an `ok` is no longer `login_required`, and then the
   * `verified_at`, jar and session-cookie rules above and below judge it as they
   * always did. Any other answer, `unknown` and `error` included, and no answer
   * at all, is not this branch.
   *
   * Placed after the anonymous and `verified_at` branches, which already grant
   * sleep and keep their own reasons, and before the jar rules, which would
   * refuse a signed-out profile for holding analytics session cookies.
   */
  if (cookies.keepalive_result === "login_required") {
    return {
      may_sleep: true,
      reason: "signed_out",
      detail:
        "its last keep-alive read it as signed out, so there is no session for sleeping to cost; " +
        "waking it does not sign it in",
      checked_at: cookies.checked_at,
    };
  }

  /**
   * Every cookie on its own domains outlives the browser, so there is nothing
   * for sleeping to drop. Weaker than the experiment — a site could hold a
   * session somewhere other than a cookie — but it cannot be wrong in the
   * dangerous direction: if nothing is a session cookie, nothing is lost with
   * the process.
   */
  if (cookies.total > 0 && cookies.session === 0) {
    /**
     * Unless nothing had been visited when it was read, M21: then the zero is
     * an absence, and says nothing about what a navigation would set.
     *
     * On 15 September `wired` was read 84 seconds after its Chrome started,
     * with no page loaded: 62 cookies, 0 session. Two seconds after a
     * keep-alive actually visited the site: 66 cookies, **4** session. So such
     * a reading is never `cookies_persist`, a standing claim about the profile.
     *
     * **But it is a true reading of what this Chrome holds now** (card y, plan
     * d0132e2). A Chrome that has loaded no page holds no session cookie at all:
     * none has been set, and the restart that started it already dropped every
     * one the last Chrome held — the six profiles a restart left `not_checked`
     * on 10 November all read 0 session cookies after it, and five had held
     * some before. Stopping it now drops nothing a sleep could cost. So it may
     * sleep, as `nothing_loaded`, on the reading taken at the moment of the
     * decision: the idle timer, the sleep route and the capture all read the
     * jar afresh, and the idle timer checks for a navigation again right before
     * it sleeps (`#sleepIfIdle`). The boot plan judges the stored reading while
     * no Chrome is running at all, which holds nothing either. The `wired`
     * danger was a Sleep pressed on a stale card after the keep-alive had
     * navigated; the route's fresh read refuses that one on its 4 session
     * cookies.
     *
     * `null`, a reading that does not know, still grants nothing.
     */
    if (cookies.after_navigation === false) {
      return {
        may_sleep: true,
        reason: "nothing_loaded",
        detail:
          `this Chrome has loaded no page since it started, so it holds no session cookie for sleeping to drop ` +
          `(${cookies.total} cookies, all restored from disk)`,
        checked_at: cookies.checked_at,
      };
    }
    if (!cookies.after_navigation) {
      return {
        may_sleep: false,
        reason: "not_checked",
        detail:
          `${cookies.total} cookies were read without knowing whether this browser had loaded a page, and session ` +
          "cookies do not exist until a navigation sets them, so the zero means nothing yet. " +
          `Run the keep-alive and the next reading will be a real one${net}`,
        checked_at: cookies.checked_at,
      };
    }

    return {
      may_sleep: true,
      reason: "cookies_persist",
      detail: `all ${cookies.total} cookies on this profile's own sites outlive the browser`,
      checked_at: cookies.checked_at,
    };
  }

  if (cookies.session > 0) {
    return {
      may_sleep: false,
      reason: "session_cookies",
      detail:
        `${cookies.session} of ${cookies.total} cookies on this profile's own sites go when Chrome does, ` +
        `and nothing here can tell which one holds the sign-in${net}`,
      checked_at: cookies.checked_at,
    };
  }

  /**
   * No cookies at all on its own sites: signed in to nothing, so sleeping
   * costs no session, the way it costs the anonymous profile none. 12 October
   * 2026: chatgpt, claude and gemini had sat up since the 5th at about 450 MB
   * each as "not calibrated", because nobody had signed in to them, until the
   * mini ran out of memory with eleven profiles up.
   *
   * This read "not safe: an absence, not a fact", and the worry was a stale
   * zero, a profile signed in since the reading. That cannot reach here: the
   * idle timer and the sleep route both take a fresh reading and decide on
   * it, so the first sign-in, keep-alive or hand-off that sets a cookie is
   * the reading the next decision sees. And the zero needs no navigation to
   * mean something: persistent cookies are read back from disk as Chrome
   * starts, and a session cookie cannot exist until a navigation sets one.
   *
   * "Its own sites" includes a cookie scoped to a parent of one of them, since
   * that is sent to it: Google's sign-in lives on `.google.com`, and gemini
   * claims only `gemini.google.com`. Without that, a signed-in gemini would
   * read zero here and be slept out of its session.
   */
  return {
    may_sleep: true,
    reason: "nothing_to_lose",
    // No recipe note: with nothing signed in, there is no sign-in to repeat.
    detail: "holds no cookies on its own sites, so sleeping costs no session; the first sign-in changes that",
    checked_at: cookies.checked_at,
  };
}

/** One cookie, as much of it as is ever recorded. */
export interface CookieFact {
  name: string;
  domain: string;
  /** False means it goes when Chrome does. */
  persistent: boolean;
}

/**
 * Read the shape of a profile's cookies — **names, domains, and whether each
 * outlives the browser. Never values.**
 *
 * A cookie value is the session itself: writing one to a log or a database
 * would put the owner's subscription in a file that is read by the
 * dashboard and quoted in error messages. Nothing here keeps one, and the
 * function returns facts rather than cookies so a caller cannot either.
 */
export function shapeOf(
  cookies: ReadonlyArray<{ name: string; domain: string; expires?: number }>,
  domains: readonly string[],
  at = new Date(),
  /** Had this browser loaded a page yet? See `CookieShape.after_navigation`. */
  navigated: boolean | null = null,
): CookieShape & { facts: CookieFact[] } {
  const mine = cookies.filter((cookie) => onOwnDomain(cookie.domain, domains));
  const facts = mine.map((cookie) => ({
    name: cookie.name,
    domain: cookie.domain,
    // Playwright reports a session cookie as -1, and some builds omit it.
    persistent: typeof cookie.expires === "number" && cookie.expires > 0,
  }));
  return {
    checked_at: at.toISOString(),
    total: facts.length,
    session: facts.filter((fact) => !fact.persistent).length,
    verified_at: null,
    after_navigation: navigated,
    facts,
  };
}

/**
 * Is this cookie's domain one of the profile's own?
 *
 * A cookie domain may carry a leading dot and may be a subdomain, so this is a
 * suffix match rather than equality — `.www.nytimes.com` belongs to a profile
 * that claims `nytimes.com`.
 */
export function onOwnDomain(cookieDomain: string, domains: readonly string[]): boolean {
  const scoped = cookieDomain.toLowerCase();
  const host = scoped.replace(/^\./, "");
  return domains.some((domain) => {
    const own = domain.toLowerCase();
    if (host === own || host.endsWith(`.${own}`)) return true;
    // A domain cookie on a parent is sent to the profile's site too
    // (`.google.com` reaches gemini.google.com); a host-only one is not.
    return scoped.startsWith(".") && host.includes(".") && own.endsWith(`.${host}`);
  });
}
