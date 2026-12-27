/**
 * Devices the owner has signed in for reading, plan section 14 (M11).
 *
 * A `/via/` page is a top-level navigation from a home-screen shortcut, so no
 * header reaches the daemon and `localStorage` is not something a server can
 * read. The token therefore has to arrive some other way, and the two candidates
 * are a query parameter and a cookie.
 *
 * `src/api/auth.ts` already ruled out the query parameter, and via is its worst
 * case: the token would have to be carried into every rewritten link on every
 * page, so it would sit in the page source, in the phone's history for every
 * article read, and one missed rewrite away from a site's referrer log.
 *
 * So: a cookie, and **the cookie is not the token**. Its value is a random id
 * with a row here. What a stolen phone gets is the ability to read pages
 * through the profiles — which is what having the unlocked phone already gets —
 * and not the ability to drive a browser or reach `/api`.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store/index.ts";

export const COOKIE_NAME = "onebrowser_via";
/** Sliding: a device that reads something keeps its place for another 180 days. */
export const COOKIE_MAX_AGE_S = 180 * 24 * 3600;

/**
 * The token that issued a device, in a form worth storing. A hash, so the file
 * a backup picks up does not contain the owner's token.
 */
export function fingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface ViaDevice {
  id: string;
  created_at: string;
  last_seen_at: string;
  label: string | null;
}

export function issueDevice(store: Store, token: string, label?: string): string {
  const id = randomBytes(32).toString("base64url");
  store.insertViaDevice({
    id,
    fingerprint: fingerprint(token),
    at: new Date().toISOString(),
    label: label ?? null,
  });
  return id;
}

/**
 * Is this cookie a device of the *current* token? Rotating the token changes
 * the fingerprint, so every device is revoked at once and no list is needed.
 */
export function checkDevice(
  store: Store,
  token: string,
  cookie: string | undefined,
  /**
   * Where the request came from, M15. Recorded so split DNS can tie a query —
   * which carries no cookie and no header, only a source address — back to the
   * device row that holds the mode. Optional, because every caller before M15
   * had no address to give and none of them need one.
   */
  address?: string,
): boolean {
  if (!cookie) return false;
  const stored = store.viaDeviceFingerprint(cookie);
  if (!stored) return false;

  const want = Buffer.from(fingerprint(token), "hex");
  const have = Buffer.from(stored, "hex");
  if (want.length !== have.length || !timingSafeEqual(want, have)) return false;

  store.touchViaDevice(cookie);
  if (address) store.noteViaDeviceAddress(cookie, address);
  return true;
}

/**
 * `Secure` is set only when the daemon has an https origin — `tailscale serve`
 * in front of it. Without one the daemon serves plain http on the tailnet,
 * where a Secure cookie would never be sent at all and the device would look
 * like it signed in and was immediately signed out. The wire is WireGuard
 * either way, which is the encryption this deployment actually has.
 *
 * `SameSite=Lax`, and the reasoning that said Strict was wrong about Android.
 *
 * The claim was that a home-screen shortcut, a share-sheet open and a
 * notification tap are all direct navigations and carry a Strict cookie. On
 * Chrome for Android they do not: a navigation that begins in another app —
 * the share sheet, a shortcut, a notification — is not treated as same-site,
 * and the cookie is omitted. The owner saw "This device is not signed in" at
 * 22:27Z while their `via_devices` row had been read seconds earlier. The
 * device was signed in; the browser simply declined to say so.
 *
 * Lax sends it on those navigations. What Strict was protecting — a link on
 * someone else's page silently spending pacing inside a signed-in profile — is
 * now protected by the request rather than the cookie: `GET /via?url=` reads
 * `Sec-Fetch-Site` and asks before fetching when the navigation came from a
 * foreign origin. That is a better place for the rule anyway, because it can
 * say what it wants instead of failing silently.
 */
export function setCookieHeader(id: string, publicOrigin?: string): string {
  return [
    `${COOKIE_NAME}=${id}`,
    "Path=/via",
    "HttpOnly",
    "SameSite=Lax",
    // Only when there is an https origin to be secure on. Set unconditionally
    // it would never be sent over the plain-http tailnet address and the device
    // would appear to sign in and immediately be signed out.
    ...(publicOrigin?.startsWith("https://") ? ["Secure"] : []),
    `Max-Age=${COOKIE_MAX_AGE_S}`,
  ].join("; ");
}

/** The one cookie this cares about, out of whatever else the browser sent. */
export function readCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE_NAME) return rest.join("=") || undefined;
  }
  return undefined;
}
