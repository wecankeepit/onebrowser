/**
 * One Google lapse is one challenge, M22.
 *
 * A `google` profile is one Chrome holding one identity, and every site under
 * it signs in through that identity. So when the Google session goes, every
 * site goes at once — and each site's next keep-alive lands on its own sign-in
 * page, on its own domain, and looks to the challenge machinery like its own
 * separate wall. `raiseChallenge` de-duplicates by registrable domain, which is
 * the right rule everywhere else and is exactly wrong here: five sites on five
 * domains are five rows, five notifications, and five hand-offs to fix one
 * thing.
 *
 * The fix is not to de-duplicate harder. It is to raise the challenge **where
 * the problem actually is**: the profile's own Google account page. Every
 * site's lapse then names the same host, the existing same-site rule collapses
 * them into one row without being taught anything new, and the hand-off opens
 * the page where signing in fixes all of them.
 *
 * This is also why a site's `login_required` never overwrites the profile's
 * `last_result` (see `finish`). The two halves are the same rule seen from
 * either end: a site being signed out is not evidence about the session, and
 * the session being gone is not five separate facts about five sites.
 */
import type { ResolvedProfile, ResolvedSite } from "../config/load.ts";
import { profileCheckGood } from "../challenge/lapse.ts";
import { GOOGLE_ACCOUNT_HOSTS, isGoogleCookieDomain } from "../policy/google-domains.ts";
import type { Store } from "../store/index.ts";

/**
 * Where the hand-off should land when the shared session lapses.
 *
 * The profile's own keep-alive URL when that is an account host, because that
 * is the page the owner chose and the page the profile's marker is written
 * against. Otherwise the first host on the allowlist — a fall-back rather than
 * a default, for a `login: google` profile that has no keep-alive of its own
 * yet.
 */
export function accountPageFor(profile: ResolvedProfile): string {
  if (profile.class === "subs" && profile.keepalive) {
    try {
      const host = new URL(profile.keepalive.url).hostname;
      if (GOOGLE_ACCOUNT_HOSTS.includes(host)) return profile.keepalive.url;
    } catch {
      // A keep-alive URL that does not parse is the config loader's problem,
      // not this one's; fall through to the allowlist.
    }
  }
  return `https://${GOOGLE_ACCOUNT_HOSTS[0]}/`;
}

/**
 * How the account is named, and how it is not.
 *
 * **Not by address.** The address lives in `.env` behind `env:GOOGLE_EMAIL`,
 * and printing it here would put it in the event store, the dashboard, the
 * attention row and a phone notification — which is the same mistake as the
 * aria-label selector on 15 September, arriving by a different door and with a
 * better excuse. The key's *name* identifies the account exactly as well for
 * the person reading it, points at the one file where the address is written,
 * and discloses nothing.
 *
 * A profile with no `account_email` gets the profile's id, which is still an
 * answer to "which account" when there is only one Google profile.
 */
export function nameOfAccount(profile: ResolvedProfile): string {
  if (profile.class !== "subs") return profile.id;
  const reference = profile.secrets["account_email"];
  return reference ? `the account named by ${reference}` : `the account on ${profile.id}`;
}

export interface GoogleLapse {
  /** Where to raise it, and where the hand-off opens. */
  url: string;
  reason: string;
}

/**
 * Should this site's login wall be raised as the profile's Google lapse?
 *
 * Only for a login wall, only on a `login: google` profile, and only for a
 * *site's* visit. The profile's own keep-alive already lands on the account
 * page, so its wall is raised there without any of this; and a `captcha` or a
 * `cf_challenge` on one site is that site's, not the session's — redirecting
 * those to the account page would file a Cloudflare check on Reddit as a Google
 * problem and send the owner to the wrong page.
 */
export function googleLapseFor(
  profile: ResolvedProfile,
  site: ResolvedSite | undefined,
  kind: string,
): GoogleLapse | null {
  if (!site) return null;
  if (kind !== "login") return null;
  if (profile.class !== "subs" || profile.login !== "google") return null;

  return {
    url: accountPageFor(profile),
    reason:
      `the Google session this browser holds has lapsed (${nameOfAccount(profile)}); ` +
      `${site.id}'s keep-alive was asked to sign in. ` +
      "One sign-in here restores every site on this profile",
  };
}

/**
 * Card GS1 (23 December 2026): the reverse of SO1. A site's login wall on a `login: google` profile is **that site's own** when the profile's own last check
 * was good and nothing since says otherwise: RunPod's own sign-in page, met by RunPod's keep-alive on a browser nobody had signed in to RunPod on, said
 * nothing about the Google session (which works), yet it was filed as "the Google session has lapsed": a login card on the profile, the hold sent to the
 * other node, every site's session refused. Then the site's state is "signed out" (its own row; the card shows "sign in"), no `login` card is raised on
 * the profile, and nothing says the profile is signed out.
 *
 * Not when Google's own page is met in that visit (the visit ended on a Google host: it asks for the account or the password): that is the session lapsing,
 * as before. And not when the profile has no good check to stand on (a lapse known from 20 December, say, whose card was abandoned): then a site's wall is
 * filed as the lapse as it always was.
 */
export function siteWallIsItsOwn(
  store: Pick<Store, "keepalive" | "latestLoginChallenge" | "openChallenges">,
  profile: ResolvedProfile,
  site: ResolvedSite | undefined,
  kind: string,
  finalUrl: string,
): boolean {
  if (googleLapseFor(profile, site, kind) === null) return false;
  try {
    if (isGoogleCookieDomain(new URL(finalUrl).hostname)) return false;
  } catch {
    return false;
  }
  return profileCheckGood(store, profile);
}
