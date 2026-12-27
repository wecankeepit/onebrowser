/**
 * Session resolution and grants, plan section 7.
 *
 * The decision is kept out of the route so it can be tested without a server.
 * The `profile` field on a request is a hint: it is validated against
 * resolution and never trusted, which is what makes a class boundary a boundary
 * rather than a convention.
 */
import type { Registry } from "../registry/index.ts";
import { resolveProfile, UnusableUrlError } from "../policy/resolve.ts";
import { isSearchProfile, SEARCH_PROFILE_PRIVATE } from "../policy/google-domains.ts";
import { withoutQuery } from "../challenge/ladder.ts";
import { pendingChallengeFor } from "../challenge/pending.ts";
import type { Session } from "../sessions/index.ts";

export interface GrantRequest {
  url: string;
  /** A hint from the caller, validated against resolution. */
  profile?: string;
  /** Address the request came from, recorded on the session. */
  caller: string;
}

export interface GrantAddress {
  bindAddress: string;
  port: number;
}

export type GrantOutcome =
  | {
      ok: true;
      status: 200;
      session: Session;
      body: { session_id: string; profile: string; cdp_url: string; cdp_http_url: string };
    }
  | { ok: false; status: 400 | 403 | 409 | 503; body: Record<string, unknown> };

export function sessionUrls(
  address: GrantAddress,
  profile: string,
  sessionId: string,
): { cdp_url: string; cdp_http_url: string } {
  const authority = `${address.bindAddress}:${address.port}`;
  return {
    // The section 7 form, for a consumer that speaks CDP over a WebSocket.
    cdp_url: `ws://${authority}/api/cdp/${profile}?session=${sessionId}`,
    // Playwright's connectOverCDP wants an http endpoint it can append
    // /json/version to, which a query string would break, so the session is in
    // the path here.
    cdp_http_url: `http://${authority}/api/cdp/${profile}/${sessionId}`,
  };
}

export function grantSession(
  registry: Registry,
  request: GrantRequest,
  address: GrantAddress,
): GrantOutcome {
  let resolution;
  try {
    resolution = resolveProfile(request.url, registry.config.profiles);
  } catch (error) {
    if (error instanceof UnusableUrlError) {
      return { ok: false, status: 400, body: { error: "bad_request", message: error.message } };
    }
    throw error;
  }

  // The hint is validated, never trusted. Naming a profile that may not serve
  // this URL is the class boundary, and it is reported as one.
  if (request.profile && request.profile !== resolution.profile) {
    const detail =
      resolution.reason === "google"
        ? `${resolution.host} is Google-owned and is served only by "${resolution.profile}"`
        : `${resolution.host} is served by "${resolution.profile}", not "${request.profile}"`;
    // The denial belongs to the profile whose boundary was tested, which is the
    // one the caller named. A hint naming nothing real falls back to the
    // profile that would have served the URL, so the count is never lost.
    const denied = registry.profile(request.profile) ? request.profile : resolution.profile;
    registry.increment(denied, "denials_today");
    registry.record({
      level: "warn",
      profile: request.profile,
      type: "policy.denied",
      msg: `session request for ${withoutQuery(request.url)} named "${request.profile}" from ${request.caller}: ${detail}`,
    });
    return { ok: false, status: 403, body: { error: "class_boundary", detail } };
  }

  const profile = registry.profile(resolution.profile)!;

  // Card CS1: the address is known before the grant. A site this machine does not open through the profile gets no session for it: the same refusal a class boundary
  // gives (no new code, nothing woken, no count against the profile), and one info note an hour. A session already granted is held to it by the navigation watch.
  const closed = registry.closedHere(profile.id, request.url, "session");
  if (closed !== null) {
    return { ok: false, status: 403, body: { error: "class_boundary", detail: `${closed} is closed on this machine: the config does not open it through "${profile.id}" (sites_closed_here)` } };
  }

  /**
   * A profile nobody may drive, M19.
   *
   * Before availability, before the breaker, before everything: this is not a
   * reason the grant might fail today, it is a statement that this profile does
   * not answer this question at all. Reporting "not running" for a profile that
   * would refuse even while running would send whoever asked to fix the wrong
   * thing.
   *
   * A session is full control of a running browser — navigate anywhere that
   * profile may go, read any cookie a page can see, act as whoever it is signed
   * in as. `social-linkedin` carries the owner's real professional identity
   * on a platform where the people whose pages are read can see who read them.
   * Three pages an hour through §4.8 `fetch` is a different thing from that,
   * and the two capabilities are held apart by two flags rather than one.
   *
   * The live view is not affected, deliberately: it runs on its own one-time
   * tickets rather than through this grant, so the owner can still open the
   * profile, sign in, and clear a challenge. A rail that locked them out of
   * fixing their own profile would be traded away the first time it mattered.
   */
  // Card G2d: the search profile grants no session whatever its config says (the loader also requires
  // grant_sessions: false there); a session is full control of a browser signed in to Google.
  if (isSearchProfile(profile)) {
    registry.record({ level: "warn", profile: profile.id, type: "policy.denied", msg: `session request for ${withoutQuery(request.url)} from ${request.caller}: ${SEARCH_PROFILE_PRIVATE}` });
    return { ok: false, status: 403, body: { error: "sessions_not_granted", detail: `"${profile.id}" grants no sessions: ${SEARCH_PROFILE_PRIVATE}` } };
  }
  if (!profile.grant_sessions) {
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "policy.denied",
      msg: `session request for ${withoutQuery(request.url)} from ${request.caller}: "${profile.id}" grants no sessions`,
    });
    return {
      ok: false,
      status: 403,
      body: {
        error: "sessions_not_granted",
        detail:
          `"${profile.id}" answers §4.8 fetch requests and grants no CDP sessions. ` +
          `A session is full control of a browser signed in as the owner; reading a named page is not.`,
      },
    };
  }

  // Section 7 fixes the precedence: availability, then breaker, then pending
  // challenge, then pacing. Availability first because a stopped profile cannot
  // do anything about the others; the breaker ahead of the challenge because a
  // tripped breaker is the stronger statement — stop asking, rather than send
  // the owner to a login page.
  const supervisor = registry.supervisor(profile.id);
  if (!profile.enabled) {
    return { ok: false, status: 503, body: { error: "profile_unavailable", state: "disabled" } };
  }
  if (!supervisor || supervisor.state !== "running" || !supervisor.browser) {
    return {
      ok: false,
      status: 503,
      body: { error: "profile_unavailable", state: supervisor?.state ?? "stopped" },
    };
  }

  const breaker = registry.breakerState(profile.id);
  if (breaker.state === "open") {
    return { ok: false, status: 503, body: { error: "breaker_open", until: breaker.until } };
  }

  /**
   * A pending challenge blocks the site it was raised on, not the profile.
   *
   * It used to block everything: one Cloudflare check on one domain and the
   * profile would grant no session for anywhere. That is too much. A challenge
   * says "this site is asking for something"; it says nothing about the other
   * sites the profile is entitled to, and refusing those helps nobody — least
   * of all the owner, who now cannot use the profile for the thing that was
   * working.
   *
   * What still gates the whole profile is the breaker, above, and that is the
   * right division: an interstitial feeds the breaker, so a profile being
   * treated as a robot repeatedly is stopped everywhere, while a single wall on
   * a single site is scoped to that site.
   *
   * Matching is by registrable domain, the same rule the live view uses to
   * decide whether a page is still the challenge's page, so auth.example.com
   * and www.example.com are one site.
   */
  const blocking = pendingChallengeFor(registry, profile.id, request.url);
  if (blocking) {
    return {
      ok: false,
      status: 409,
      body: {
        error: "challenge_pending",
        challenge_id: blocking.id,
        live_url: `/ui/live/${profile.id}`,
      },
    };
  }

  /**
   * Section 10: the daemon cannot slow a consumer's own navigations down once a
   * session is granted, so it refuses the grant instead.
   *
   * Two reasons to refuse, M16. The profile's ceiling means a loop is already
   * running; the site's hourly cap means this particular site has had its share
   * of the hour, which is the one a consumer will actually meet — the ceiling
   * is set where a runaway lives and a session that trips it has bigger
   * problems than being refused.
   */
  // Card R1: a granted session is a use of the identity, and only the holder grants one.
  if (registry.holds?.useBlocked(profile.id)) {
    return { ok: false, status: 503, body: { error: "paced", next_allowed_at: new Date(registry.holds.blockedUntil(profile.id) ?? Date.now() + 30_000).toISOString() } };
  }
  const pacer = registry.pacer(profile.id);
  const site = registry.domainPacer(profile.id, request.url);
  const overCeiling = pacer.navigationsThisHour >= profile.pacing.max_per_hour;
  const overSite = site !== null && site.navigationsThisHour >= profile.pacing.per_domain.max_per_hour;
  if (overCeiling || overSite) {
    const next = overSite ? site.nextAllowedAtIso() : pacer.nextAllowedAtIso();
    return {
      ok: false,
      status: 503,
      body: { error: "paced", next_allowed_at: next },
    };
  }

  const session = registry.sessions.create({
    profile: profile.id,
    url: request.url,
    caller: request.caller,
  });
  registry.countSessionGrant(profile.id);
  registry.record({
    level: "info",
    profile: profile.id,
    type: "session.granted",
    msg: `${session.id} for ${request.url} to ${request.caller}`,
  });

  return {
    ok: true,
    status: 200,
    session,
    body: {
      session_id: session.id,
      profile: profile.id,
      ...sessionUrls(address, profile.id, session.id),
    },
  };
}

export function closeSession(registry: Registry, id: string, reason = "closed"): Session | null {
  const session = registry.sessions.close(id, reason);
  // The idle clock starts when they let go, M21. A session that held the
  // browser without navigating is still somebody using it, and starting the
  // clock from before they began would sleep the profile out from under the
  // next thing they do.
  if (session) registry.noteActivity(session.profile);
  if (!session) return null;
  registry.record({
    level: "info",
    profile: session.profile,
    type: "session.closed",
    msg: `${session.id} ${reason} after ${session.violations} violation(s)`,
  });
  return session;
}
