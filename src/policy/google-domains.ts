/**
 * Google is the one domain family that only the `anon` profile may serve. A
 * `subs` profile reaches Google auth hosts through the `google_sso` round trip
 * and never through its own `domains` list, so the config loader needs to know
 * what counts as Google before any policy code exists.
 *
 * These are registrable domains. Subdomain matching is the caller's job.
 */

import { getDomain } from "tldts";

/** Exact registrable domains that belong to Google, other than `google.<tld>`. */
export const GOOGLE_REGISTRABLE_DOMAINS: readonly string[] = [
  "youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "googleapis.com",
  "googleusercontent.com",
  "gstatic.com",
  "ggpht.com",
  "goo.gl",
  "withgoogle.com",
  "google-analytics.com",
  "googlesyndication.com",
  "googletagmanager.com",
  "chromium.org",
  "blogger.com",
  "gmail.com",
  "googlemail.com",
];

/**
 * The hosts a Sign in with Google round trip passes through. Short, fixed in
 * code, and exactly the list in plan section 7: these are the only Google hosts
 * a `subs` profile may reach, and only when its `google_sso` is enabled. Every
 * other Google host stays denied on `subs` — no search, no YouTube, no Gmail,
 * no Drive.
 */
export const GOOGLE_SSO_HOSTS: readonly string[] = [
  "accounts.google.com",
  "accounts.youtube.com",
  "oauth2.googleapis.com",
  "apis.google.com",
  "ssl.gstatic.com",
];

/**
 * Google hosts a `login: google` profile may claim, M22.
 *
 * The plan's rule is that only `anon` serves Google, and the reason is that
 * Google's consumer surfaces — search and YouTube above all — should only ever
 * be reached by a browser signed in to nothing. A `login: google` profile is a
 * browser signed in to Google by definition, and that reason does not reach its
 * own account page: visiting it establishes nothing about the owner that the
 * profile's whole existence does not already establish.
 *
 * So this is an allowlist and not a pattern. `myaccount.google.com` is the
 * account page; every other Google host stays anon's, including
 * `accounts.google.com`, which is an auth host a profile passes *through*
 * during SSO rather than a destination it sits on. Extending this list is a
 * commit somebody has to write and defend, which is the point of it being a
 * list.
 *
 * The second rail is in the loader: a profile claiming one of these can never
 * be `reachable_by_consumers`, so no consumer is ever handed a Google-signed-in
 * browser.
 */
export const GOOGLE_ACCOUNT_HOSTS: readonly string[] = ["myaccount.google.com"];

/**
 * The Google consumer surfaces a signed-in profile may open, M32, by name, and
 * the exact hosts each may load as a top-level document. One entry: the
 * owner's YouTube home page, read by the front page alone. These are never
 * a profile's `domains`; they are opened only through a grant held by the one
 * tab the front-page read creates (`decideNavigation`'s last argument).
 */
export const GOOGLE_SURFACE_HOSTS = {
  youtube: ["www.youtube.com", "youtube.com"],
} as const satisfies Record<string, readonly string[]>;

export type GoogleSurface = keyof typeof GOOGLE_SURFACE_HOSTS;

/** May a `login: google` profile name this Google host in `domains`? */
export function isGoogleAccountHost(host: string): boolean {
  return GOOGLE_ACCOUNT_HOSTS.includes(host.trim().toLowerCase().replace(/^\.+|\.+$/g, ""));
}

export function isGoogleSsoHost(host: string): boolean {
  return GOOGLE_SSO_HOSTS.includes(host.trim().toLowerCase());
}

/**
 * True for `google.com`, every `google.<cctld>` such as `google.co.uk`, the
 * `.google` TLD, and the properties listed above.
 */
/**
 * True for a cookie domain that belongs to Google. Cookie domains are hosts,
 * often with a leading dot and often a subdomain — `.google.com`,
 * `accounts.google.com` — so the registrable domain is what has to be tested,
 * not the string itself.
 */
export function isGoogleCookieDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (host === "") return false;
  return isGoogleDomain(host) || isGoogleDomain(getDomain(host) ?? host);
}

export function isGoogleDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (d === "") return false;
  if (d === "google" || d.endsWith(".google")) return true;
  if (d === "google.com" || d.startsWith("google.")) return true;
  return GOOGLE_REGISTRABLE_DOMAINS.includes(d);
}

/**
 * Gemini's host, M33: the one Google product a profile may use as the
 * owner, on a profile that says `google_product: gemini` and claims this
 * host alone. See SubsProfileConfig.google_product.
 */
export const GEMINI_HOST = "gemini.google.com";

export const GOOGLE_SEARCH_HOST = "www.google.com";

/**
 * Card G2d (the rule it serves): once signed in, the search profile's pages are seen only by the Google recipes'
 * parser, its keep-alive's two counts, its sign-in recipe and the owner's own live view. Every other path that
 * opens a page on a profile chosen by URL or by name refuses it in these words.
 */
export const SEARCH_PROFILE_PRIVATE =
  "the Google search profile's pages are seen only by the Google recipes, its keep-alive's two counts, its sign-in recipe and the owner's own live view";

/** Card G2d: whether a profile (resolved, or facts that carry its product) is the Google search profile. */
export function isSearchProfile(profile: { class?: string; google_product?: string } | null | undefined): boolean {
  return profile?.class === "subs" && profile.google_product === "search";
}

/**
 * The paths a search profile may open on its host, an allowlist like the account hosts: the home page (its sign-in
 * check), results (web, images, videos: one path, told apart by the query), `/url` (a result's redirect, which
 * `resolve` asks), and `/sorry/` (Google's own check page, so a challenge is seen and named, never walked past). Every
 * other path on www.google.com (Maps, Travel, Finance, Books and the rest) stays denied, as every other Google host does.
 */
export function isGoogleSearchPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/webhp" || pathname === "/search" || pathname === "/url" || pathname.startsWith("/sorry/");
}

/**
 * Card G2b (worker three's rv14, P1: two exact hosts let a trailing dot and every country domain through to anon once
 * the line moved): a Google results host is `google.<tld>` or `www.google.<tld>`, any of Google's country domains,
 * whose registrable domain is that whole name (so `google.example.org` is not one), trailing dots stripped.
 */
export function isGoogleResultsHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/\.+$/, "");
  const bare = name.startsWith("www.") ? name.slice(4) : name;
  if (!bare.startsWith("google.")) return false;
  return (getDomain(bare) ?? bare) === bare && isGoogleDomain(bare);
}

/** A URL on a Google results host and one of the results paths, by its host and path only (never its query). */
export function isGoogleSearchUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return isGoogleResultsHost(parsed.hostname) && isGoogleSearchPath(parsed.pathname);
}
