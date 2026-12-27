/**
 * How a via read arrived, and whether to fetch it or ask first.
 *
 * The device cookie was `SameSite=Strict`, on the reasoning that a share-sheet
 * open or a home-screen shortcut is a direct navigation and would carry it.
 * On Chrome for Android that is false — a navigation beginning in another app
 * is not same-site — and the owner was told "This device is not signed in"
 * seconds after their device row had been read. So the cookie is `Lax` now.
 *
 * That gives back what Strict was there for: a link on somebody else's page
 * could otherwise spend pacing inside a signed-in profile, silently, on a tap
 * the owner did not know was a fetch. The rule moves to the request, where
 * `Sec-Fetch-Site` says where the navigation came from:
 *
 *   none         the address bar, a bookmark, a shortcut, another app — fetch
 *   same-origin  a link inside a via page — fetch
 *   same-site    a foreign origin on the same site — ask first
 *   cross-site   somebody else's page — ask first
 *
 * Asking is a small page with a same-origin form button, so the fetch still
 * happens on one tap; what it cannot be is a fetch the owner never chose.
 * That is a better place for the rule than the cookie, because it can say what
 * it wants instead of failing silently — which is exactly how the cookie failed.
 */

import { randomBytes } from "node:crypto";

export type Arrival = "fetch" | "confirm";

export const CONFIRM_MARK_MS = 10 * 60_000;
export const CONFIRM_MARKS_MAX = 500;

/**
 * The mark in the "Open this?" form. A `confirmed=1` in an address proves
 * nothing, since whoever writes the link writes that too. A mark is made for one
 * address when the question is asked, only our own page can read it, and it is
 * good once. A browser that says `same-origin` needs none.
 */
export function confirmMarks(now: () => number = Date.now) {
  const open = new Map<string, { what: string; until: number }>();
  return {
    issue(what: string): string {
      const mark = randomBytes(18).toString("base64url");
      open.set(mark, { what, until: now() + CONFIRM_MARK_MS });
      if (open.size > CONFIRM_MARKS_MAX) open.delete(open.keys().next().value!);
      return mark;
    },
    take(mark: unknown, what: string): boolean {
      if (typeof mark !== "string") return false;
      const made = open.get(mark);
      if (!made || made.what !== what) return false;
      open.delete(mark);
      return made.until > now();
    },
  };
}

/**
 * Browsers have sent `Sec-Fetch-Site` since 2020, so its absence on a request
 * that also looks like a browser means something is off — a proxy stripping
 * headers, or a page trying not to say where it came from. Ask.
 *
 * A non-browser client (curl, a script, the daemon's own checks) never sends it
 * and is not the thing this protects against: it has to have the cookie or the
 * token already, and neither travels by accident.
 */
export function looksLikeBrowser(userAgent: string | undefined): boolean {
  if (!userAgent) return false;
  return /Mozilla\/|AppleWebKit|Chrome\/|Safari\/|Firefox\/|Edg\//.test(userAgent);
}

export function arrivalFor(
  secFetchSite: string | undefined,
  userAgent: string | undefined,
): Arrival {
  switch ((secFetchSite ?? "").toLowerCase()) {
    case "none":
    case "same-origin":
      return "fetch";
    case "same-site":
    case "cross-site":
      return "confirm";
    default:
      // Absent. A browser that will not say is asked; anything else is not a
      // browser and did not get here by following a link.
      return looksLikeBrowser(userAgent) ? "confirm" : "fetch";
  }
}
