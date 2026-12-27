/**
 * Clearing a profile's Google session, plan section 7.
 *
 * `google_sso.clear_session_after_takeover` exists for an owner who does not
 * want a standing Google session sitting in a `subs` profile between round
 * trips. The scope is every cookie on a Google-owned domain rather than only
 * the auth hosts, because Google's session lives on the parent domain — an
 * `accounts.google.com` login writes cookies on `.google.com` — and a `subs`
 * profile has no other legitimate Google cookies to lose.
 *
 * The cost is that the next SSO round trip will not be silent. That is the
 * trade the flag is for, and it is off by default.
 */
import { isGoogleCookieDomain } from "./google-domains.ts";

export interface CookieDeleter {
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
}

export interface BrowserCookie {
  name: string;
  domain: string;
  path?: string;
}

export function googleCookies(cookies: readonly BrowserCookie[]): BrowserCookie[] {
  return cookies.filter((cookie) => isGoogleCookieDomain(cookie.domain));
}

/**
 * Delete every Google cookie in the browser. `sessionId` is a page session,
 * because that is where `Network.deleteCookies` lives; the cookies themselves
 * are the browser's.
 */
export async function clearGoogleCookies(
  client: CookieDeleter,
  sessionId: string,
): Promise<number> {
  const result = (await client.send("Storage.getCookies")) as { cookies?: BrowserCookie[] };
  const doomed = googleCookies(result.cookies ?? []);

  let deleted = 0;
  for (const cookie of doomed) {
    try {
      await client.send(
        "Network.deleteCookies",
        { name: cookie.name, domain: cookie.domain, path: cookie.path ?? "/" },
        sessionId,
      );
      deleted += 1;
    } catch {
      // One cookie that will not go is not worth abandoning the rest.
    }
  }
  return deleted;
}
