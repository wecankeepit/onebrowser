/**
 * Hostname to profile, plan section 7.
 *
 * This is the whole of principle 1 in one pure function: a URL decides which
 * profile may serve it, and no caller gets to choose. The `profile` field on a
 * session request is a hint that is validated against this and never trusted.
 *
 * Order matters and is not negotiable:
 *
 *   1. A Google-owned domain resolves to `anon`, always. Google's auth hosts
 *      are not an exception here — a consumer cannot ask for a `subs` session
 *      to accounts.google.com. Those hosts are reachable on `subs` only as
 *      redirects inside an SSO round trip, which is enforcement's business and
 *      not resolution's.
 *   2. A domain claimed by a `subs` profile resolves to that profile.
 *   3. Everything else resolves to `anon`, which serves any site that needs no
 *      login.
 */
import { domainsClaimedBy } from "../config/load.ts";
import { isIP } from "node:net";
import { getDomain } from "tldts";
import { isGoogleAccountHost, isGoogleDomain, isGoogleSearchUrl } from "./google-domains.ts";

export interface ProfileFacts {
  id: string;
  class: "anon" | "subs";
  domains: readonly string[];
  /**
   * A shared-session profile's sites, M22 — **and they claim domains too.**
   *
   * Absent from this type until M28 asked which of five implementations of
   * "what does this profile claim" was canonical. The answer was none of them:
   * `permittedDomains` included sites, `claimedDomains` included sites,
   * enforcement read those facts — **and this resolver did not**, so a
   * site-claimed name was vouched for by the CA, treated as claimed by the
   * navigation watch, and routable to nobody.
   *
   * Live on the owner's machine since M22: `google` has a `runpod` site
   * claiming `runpod.io`. Refused as claimed for `anon`, unreachable for
   * `google`. **A dead zone in the configuration rather than a hypothetical.**
   */
  sites?: readonly { domains: readonly string[] }[];
  /**
   * M22: `google` means this profile's session is a Google session.
   *
   * Optional, and absent means `site` — which **grants nothing**. That is the
   * opposite direction from `enabled` below, where an absent field wrongly
   * granted permission and cost twenty minutes of denied LinkedIn fetches. A
   * field whose absence can only ever withhold is safe to add optionally; one
   * whose absence can grant is not.
   */
  login?: "site" | "google";
  /**
   * Card G2: the profile Google searching runs on (`defaults.google_search_profile` names it and it says
   * `google_product: search`). Absent everywhere else, and absent everywhere means `anon` serves Google's results, as
   * before card G2.
   */
  google_search?: true;
  /** Card G2d: the one Google product a profile serves, where its config names one (paths that must refuse it ask). */
  google_product?: "gemini" | "search";
  /**
   * Whether the owner has this profile switched on.
   *
   * **Required, and it was optional for about an hour.** `decideNavigation`
   * reads it so that a switched-off `subs` profile claims no domains; the
   * navigation watch built its fact objects by hand and did not copy the field;
   * and `enabled !== false` made the absence mean "on". So the guard held on
   * every path that passed whole profiles and was invisible on the one path
   * that blocks the request inside Chrome — and pasting the M19 block into the
   * live config denied anonymous LinkedIn fetches for twenty seconds.
   *
   * "I did not tell you" and "it is on" must not be the same value. Required
   * here means a caller that forgets it does not compile, which is the version
   * of this that could not have happened, and it is `classifier=none` against
   * `classifier=not reached` applied to a type.
   */
  enabled: boolean;
}

export type ResolutionReason = "google" | "claimed" | "default" | "google_search";

export interface Resolution {
  /** The profile id that may serve this URL. */
  profile: string;
  reason: ResolutionReason;
  host: string;
  /** Host with its port, for the loopback literals used in testing. */
  host_port: string;
  /** Registrable domain, or null for an IP literal. */
  registrable: string | null;
}

export class UnusableUrlError extends Error {
  constructor(url: string) {
    super(`"${url}" is not an http or https URL`);
    this.name = "UnusableUrlError";
  }
}

export interface HostKeys {
  host: string;
  host_port: string;
  registrable: string | null;
  is_ip: boolean;
}

/**
 * The three ways a host can be written down, so that a `domains` entry can be a
 * registrable domain (`nytimes.com`, subdomains included), a bare IP
 * (`127.0.0.1`), or a host and port (`127.0.0.1:8101`).
 *
 * The last two exist because a fixture server used in testing has no registrable
 * domain, and two fixtures on one loopback address are told apart only by port.
 * An IP or a host:port entry matches exactly: there are no subdomains under it.
 */
export function hostKeys(url: string): HostKeys {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnusableUrlError(url);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnusableUrlError(url);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return {
    host,
    host_port: `${host}:${port}`,
    registrable: getDomain(host),
    is_ip: isIP(host) !== 0,
  };
}

/**
 * The registrable domain of a URL, or null when there is nothing to compare —
 * an empty URL, or one that is not http(s). Used to decide whether two things
 * are about the same site.
 */
export function registrableOf(url: string): string | null {
  if (!url.trim()) return null;
  try {
    const keys = hostKeys(url);
    return keys.registrable ?? keys.host;
  } catch {
    return null;
  }
}

/** True when `domain` from a profile's allowlist covers this host. */
export function domainMatches(domain: string, keys: HostKeys): boolean {
  const candidate = domain.trim().toLowerCase();

  // A host:port literal is exact, port included.
  if (candidate.includes(":")) return candidate === keys.host_port;

  // A bare IP is exact: nothing is "under" an address.
  if (isIP(candidate) !== 0) return candidate === keys.host;

  // A registrable domain covers itself and every subdomain. When tldts cannot
  // work out a registrable domain, fall back to comparing the host itself.
  if (keys.registrable) return keys.registrable === candidate;
  return keys.host === candidate || keys.host.endsWith(`.${candidate}`);
}

/** True when the host belongs to Google, whichever way it is written. */
export function isGoogleHost(keys: HostKeys): boolean {
  if (keys.is_ip) return false;
  return isGoogleDomain(keys.registrable ?? keys.host);
}

/**
 * The profiles whose claims count when `self` asks: those switched on, `self`, and `anon` whatever its switch. `anon` claims no domain, so it hides
 * nothing, and the resolver needs one to name: without it every question threw on the settings onebrowser writes for a new person, where `anon` is off.
 */
export function claimants<P extends ProfileFacts>(profiles: readonly P[], self: string): P[] {
  return profiles.filter((other) => other.enabled || other.class === "anon" || other.id === self);
}

export function resolveProfile(url: string, profiles: readonly ProfileFacts[]): Resolution {
  const keys = hostKeys(url);
  const anon = profiles.find((p) => p.class === "anon");
  if (!anon) throw new Error("no anon profile is configured");

  const base = { host: keys.host, host_port: keys.host_port, registrable: keys.registrable };

  /**
   * A `login: google` profile's own account page is that profile's, M22.
   *
   * Checked before the blanket Google rule, because otherwise the claim the
   * loader now accepts would be silently overridden here — a `domains` entry
   * that parses, shows on the card, and routes nowhere. That is worse than a
   * refusal, and it is what the first version of this did.
   *
   * Every other Google host still goes to `anon`, including the auth hosts a
   * profile passes through during SSO. The allowlist is in
   * `GOOGLE_ACCOUNT_HOSTS` and extending it is a commit.
   */
  if (isGoogleAccountHost(keys.host)) {
    /**
     * `login === "google"` as well as the claim, and both are load-bearing.
     *
     * The first version checked only the claim, and a `login: site` profile
     * that named this host would have been routed here while `decideNavigation`
     * refused it `google_on_subs` — the resolver and the enforcement check
     * disagreeing about one host, which is the shape of defect this codebase
     * keeps finding. The loader refuses that config now, and this refuses it
     * again, because a rule worth having is worth having in the place that acts
     * on it.
     */
    const owner = profiles.find(
      (p) =>
        p.class === "subs" &&
        p.enabled &&
        p.login === "google" &&
        domainsClaimedBy(p).includes(keys.host),
    );
    if (owner) return { profile: owner.id, reason: "claimed", ...base };
  }

  // Card G2: Google's results pages go to the search profile once the defaults line names it, enabled or not: a
  // profile switched off answers for itself rather than handing Google's results back to anon.
  if (isGoogleSearchUrl(url)) {
    const search = profiles.find((p) => p.google_search === true);
    if (search) return { profile: search.id, reason: "google_search", ...base };
  }

  if (isGoogleHost(keys)) {
    return { profile: anon.id, reason: "google", ...base };
  }

  for (const profile of profiles) {
    if (profile.class !== "subs") continue;
    /**
     * `domainsClaimedBy`, not `profile.domains` — **the fifth and last copy of
     * this union.**
     *
     * The argument is three paragraphs above, in this file, about the field
     * next door: *a `domains` entry that parses, shows on the card, and routes
     * nowhere is worse than a refusal, and it is what the first version of this
     * did.* A **site** entry that parses, shows on the card and routes nowhere
     * is the same sentence one field over, and it went unnoticed because the
     * resolver was the only one of five that disagreed.
     */
    if (domainsClaimedBy(profile).some((domain) => domainMatches(domain, keys))) {
      return { profile: profile.id, reason: "claimed", ...base };
    }
  }

  return { profile: anon.id, reason: "default", ...base };
}
