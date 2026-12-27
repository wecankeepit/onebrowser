/**
 * Post-grant enforcement, plan section 7.
 *
 * Resolving by the initial URL is not enough, because a CDP consumer can
 * navigate anywhere afterwards. Every top-level document navigation on every
 * profile is put through this function, and a denial is blocked before the
 * request leaves the machine.
 *
 * The rule is narrow on purpose. Section 7 names two violations — a `subs`
 * profile reaching Google, and a profile reaching a domain another `subs`
 * profile has claimed — and nothing else. A subscription site's login flow
 * passes through identity providers and CDNs that nobody has claimed, and
 * blocking those would break the very sessions this exists to protect.
 */
import { isGoogleSsoHost } from "./google-domains.ts";
import { GEMINI_HOST, GOOGLE_SEARCH_HOST, isGoogleAccountHost, isGoogleSearchPath, isGoogleSearchUrl } from "./google-domains.ts";
import { closedHereDomain } from "./closed-here.ts";
import { claimants, hostKeys, isGoogleHost, resolveProfile, UnusableUrlError, type ProfileFacts } from "./resolve.ts";

export interface EnforcedProfile extends ProfileFacts {
  google_sso: { enabled: boolean };
  /**
   * M22: `google` means this profile's session is a Google session, and it may
   * reach the account host it claims. Optional so every existing caller keeps
   * compiling, and absent reads as `site`, which grants nothing.
   */
  login?: "site" | "google";
  /** M33: the one Google product this profile may use, as SubsProfileConfig.google_product says (card G2: or search). */
  google_product?: "gemini" | "search";
  /** Card CS1: the sites (registrable domains, subdomains too) this machine does not open through this profile. Absent: none. */
  sites_closed_here?: readonly string[];
}

export type AllowReason =
  | "internal"
  | "own_domain"
  | "unclaimed"
  | "google_on_anon"
  | "sso"
  /** M22: a `login: google` profile reading its own Google account page. */
  | "google_account_page"
  /** M32: the one tab a front-page read of a Google consumer surface opened. */
  | "google_surface"
  /** M33: Gemini, on the one profile whose config names it. */
  | "google_product"
  /** Card G2: Google's results pages, on the search profile. */
  | "google_search"
  | "daemon_idle_page";
export type DenyReason = "google_on_subs" | "claimed_by_other" | "daemon_origin" | "google_search_moved" | "closed_here";

export type NavigationDecision =
  | { allowed: true; reason: AllowReason; host: string }
  /** `domain` (card CS1): the configured closed domain that covered the address, where the reason is `closed_here`. */
  | { allowed: false; reason: DenyReason; host: string; detail: string; domain?: string };

/** about:blank, devtools, and the like. The daemon itself navigates here. */
export function isInternalUrl(url: string): boolean {
  return /^(about|chrome|chrome-extension|devtools|data|blob|edge):/i.test(url.trim());
}

/**
 * The daemon's own origin, M13.
 *
 * A profile's idle tab shows a page the daemon serves, so the owner sitting
 * at the mini can read "pgcmls · signed in · idle" instead of three windows all
 * titled about:blank. That page is token-free, which is only acceptable while
 * nothing else can reach it: it is served on loopback only, and this rule
 * refuses the daemon's origin to every navigation except the one the daemon
 * makes itself into its own idle tab.
 *
 * Without this the origin would fall through as "unclaimed" and a CDP consumer
 * could point a tab at the daemon's own web surface. It never could reach /api
 * without the token, but the reading proxy and the idle page are there, and a
 * consumer has no business at either.
 */
export interface DaemonOrigin {
  host: string;
  port: number;
  /** The one tab the daemon has told the watcher it is loading the page into. */
  idleTargetId?: string | null;
}

function isDaemonOrigin(url: string, origin: DaemonOrigin | null | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(url);
    // URL keeps the brackets on an IPv6 hostname, so `[::1]` never equals
    // `::1`. The via guard had the same shape of bug in September and it is
    // worth writing the unwrapping down rather than rediscovering it.
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
    return loopback && parsed.port === String(origin.port);
  } catch {
    return false;
  }
}

/**
 * **What a caller means when it has no daemon origin to give.**
 *
 * The parameter used to be optional, and `isDaemonOrigin` returns false without
 * it — **fail-open on a rule, and silent about it.** Two call sites omitted it
 * for months and both defeated their own stated purpose: the sign-in route's
 * comment says *"a 403 with a reason rather than a silent block"*, and for the
 * daemon's own origin it answered `allowed`.
 *
 * Required now, so the compiler asks every caller. **This is the answer for one
 * that has already refused loopback by another route** — `via` and the googlong
 * fetcher both call `refuse(target, daemonAddress, …)` first — and it is a
 * named constant rather than a bare `null` so that the reason is at the call
 * site and a reader can see the choice was made rather than skipped.
 */
export const NO_DAEMON_ORIGIN = null;

/**
 * M32: what one tab may open that its profile otherwise may not — the hosts of
 * one Google consumer surface, held by the tab a front-page read opened, for as
 * long as that read runs (Registry.grantGoogleSurface). Absent grants nothing.
 */
export interface SurfaceGrant {
  hosts: readonly string[];
}

export function decideNavigation(
  url: string,
  profile: EnforcedProfile,
  profiles: readonly ProfileFacts[],
  /**
   * **Required, deliberately.** An absent origin cannot recognise our own
   * address, and a rule that switches itself off when an argument is omitted is
   * fail-open without saying so. Pass `NO_DAEMON_ORIGIN` when a caller has
   * already refused loopback another way — and say which way, there.
   */
  daemon: (DaemonOrigin & { targetId?: string | null }) | null,
  grant: SurfaceGrant | null = null,
): NavigationDecision {
  if (isInternalUrl(url)) return { allowed: true, reason: "internal", host: "" };

  if (isDaemonOrigin(url, daemon)) {
    const isIdleTab =
      daemon?.idleTargetId != null && daemon.targetId != null && daemon.idleTargetId === daemon.targetId;
    if (isIdleTab) return { allowed: true, reason: "daemon_idle_page", host: "127.0.0.1" };
    return {
      allowed: false,
      reason: "daemon_origin",
      host: "127.0.0.1",
      detail: "the daemon's own origin is not somewhere a profile may be navigated",
    };
  }

  let keys;
  try {
    keys = hostKeys(url);
  } catch (error) {
    if (error instanceof UnusableUrlError) return { allowed: true, reason: "internal", host: "" };
    throw error;
  }

  // Card CS1: a site this machine does not open through this profile, before anything else is asked: the answer is the same wherever the address came from.
  const closed = closedHereDomain(profile.sites_closed_here, url);
  if (closed !== null) {
    return { allowed: false, reason: "closed_here", host: keys.host, domain: closed, detail: `${closed} is closed on this machine: the config does not open it through this profile (sites_closed_here)` };
  }

  /**
   * Card G2: once `defaults.google_search_profile` names the search profile, Google's results pages are that
   * profile's alone; `anon` keeps every other Google host it serves today. No fall back: the line is the switch.
   */
  if (profile.class === "anon" && isGoogleSearchUrl(url)) {
    const mover = profiles.find((other) => other.google_search === true);
    if (mover) {
      return {
        allowed: false,
        reason: "google_search_moved",
        host: keys.host,
        detail: `Google searching runs on profile "${mover.id}"; ${keys.host}'s results pages are no longer the anon profile's`,
      };
    }
  }

  if (profile.class === "subs") {
    // The SSO exception, and the only way a subs profile ever reaches Google.
    if (isGoogleSsoHost(keys.host)) {
      if (profile.google_sso.enabled) return { allowed: true, reason: "sso", host: keys.host };
      return {
        allowed: false,
        reason: "google_on_subs",
        host: keys.host,
        detail: `${keys.host} is a Google auth host and google_sso is disabled for ${profile.id}`,
      };
    }
    /**
     * A `login: google` profile reaching its own account page, M22.
     *
     * The loader lets such a profile name an allowlisted account host in
     * `domains`, and this is where that claim has to be honoured or the
     * keep-alive would be refused on the page it exists to read. Checked
     * against the profile's own domains rather than the allowlist alone, so a
     * profile that did not claim it is still refused.
     */
    if (
      profile.login === "google" &&
      isGoogleAccountHost(keys.host) &&
      profile.domains.includes(keys.host)
    ) {
      return { allowed: true, reason: "google_account_page", host: keys.host };
    }

    /**
     * The one exception to "only anon serves Google", M32: a tab that holds a
     * grant, on a profile signed in through Google, may open exactly the
     * granted hosts. Nothing else on this profile, and nothing on that tab
     * beyond those hosts — a bounce to a sign-in host is still refused.
     */
    if (grant && profile.login === "google" && grant.hosts.includes(keys.host)) {
      return { allowed: true, reason: "google_surface", host: keys.host };
    }

    /**
     * The owner's Gemini, M33: gemini.google.com on the profile that says
     * `google_product: gemini` and claims it, and no other Google host there.
     */
    if (profile.google_product === "gemini" && keys.host === GEMINI_HOST && profile.domains.includes(keys.host)) {
      return { allowed: true, reason: "google_product", host: keys.host };
    }

    /**
     * Card G2: Google's results host on the profile that says `google_product: search` and claims it, and on that
     * host its results paths alone; Maps, Travel, Books and the rest of www.google.com stay denied, as every other
     * Google host does (its sign-in hosts come through the SSO exception above).
     */
    if (profile.google_product === "search" && keys.host === GOOGLE_SEARCH_HOST && profile.domains.includes(keys.host)) {
      const path = new URL(url).pathname;
      if (isGoogleSearchPath(path)) return { allowed: true, reason: "google_search", host: keys.host };
      return {
        allowed: false,
        reason: "google_on_subs",
        host: keys.host,
        detail: `${keys.host}${path} is not one of Google's results pages; a search profile opens those alone`,
      };
    }

    if (isGoogleHost(keys)) {
      return {
        allowed: false,
        reason: "google_on_subs",
        host: keys.host,
        detail: `${keys.host} is Google-owned; only the anon profile may serve Google`,
      };
    }
  }

  /**
   * A profile that is switched off claims nothing **here**.
   *
   * Adding a `subs` profile with `enabled: false` used to take its domains away
   * from `anonymous` at once and give them to a browser that would never
   * launch — a dead zone where one profile may not go and the other cannot.
   * Found on 13 September 2026 while preparing to add a LinkedIn profile
   * disabled, which is exactly that shape: `linkedin.com` denied to `anon` as
   * `claimed_by_other` before anybody had signed in.
   *
   * It is also the honest reading of this rule. The claim exists so a
   * subscription identity's sites stay on that identity; a profile the owner
   * has switched off has no identity in play to protect, and the domains going
   * back to `anonymous` is where they were before it existed.
   *
   * **Only here.** `resolveProfile` itself still resolves to the disabled
   * profile, because the session grant uses it to answer "that profile is
   * disabled" — which is a better answer for the owner than quietly handing
   * them an anonymous session to a site they have a subscription for. One rule
   * changed, the one with the defect, rather than the resolver underneath it.
   *
   * Which profiles stay in is `claimants` (resolve.ts), shared with the collate's own check (26 December 2026).
   */
  const resolution = resolveProfile(url, claimants(profiles, profile.id));
  if (resolution.reason === "claimed" && resolution.profile !== profile.id) {
    return {
      allowed: false,
      reason: "claimed_by_other",
      host: keys.host,
      detail: `${keys.host} is claimed by profile "${resolution.profile}"`,
    };
  }

  // Everything that reaches here is allowed. Section 7 names two violations and
  // this is neither: the profile's own domain, Google on anon, or a domain that
  // no profile has claimed.
  const reason: AllowReason =
    resolution.reason === "claimed"
      ? "own_domain"
      : resolution.reason === "google"
        ? "google_on_anon"
        : "unclaimed";
  return { allowed: true, reason, host: keys.host };
}
