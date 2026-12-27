/**
 * The first look at a new place (docs/first-place.md). Its browser is signed out by construction, so where the site sends it is where it sends somebody
 * signed out. One visit; what it shows is written down, and nothing is guessed past it.
 *
 * A password box by itself is no sign: an account page often has one for changing it. So what is written down is either the address the visit was sent to,
 * or, where it stayed, the form that holds the box, by what stands beside it.
 */
import type { KeepaliveResult } from "../api/status.ts";
import { samePage } from "../api/signin-tab.ts";
import { matchesAnyGlob } from "../challenge/classify.ts";
import { registrableOf } from "../policy/resolve.ts";
import type { Wall } from "./wall.ts";

export interface Visit extends Wall {
  result: KeepaliveResult;
  /** Where the visit ended up. */
  url: string;
}

export interface Look {
  /** The site's sign-in page, when the visit was sent to one. */
  loginUrl: string | null;
  /** The sign-in form, when the visit stayed where it asked and found one. */
  signedOutWhen: string | null;
  /** Whether a later visit can tell signed out from signed in. */
  calibrated: boolean;
}

const SIGN_IN_PATH = /log[-_]?[io]n|sign[-_]?[io]n|logon|(^|\/)(auth|sso)(\/|$)/i;
const NOTHING: Look = { loginUrl: null, signedOutWhen: null, calibrated: false };
/** The most of an address or a selector that is read or written; a longer one makes the pattern made of it fail. */
const MOST = 2_000;

/** `/account` answered at `/en/account`: the same page, which somebody signed in is sent to as well. */
function onlyPrefixed(address: string, landing: URL): boolean {
  const asked = new URL(address).pathname.replace(/\/$/, "");
  return asked !== "" && registrableOf(landing.href) === registrableOf(address) && !SIGN_IN_PATH.test(landing.pathname) && landing.pathname.replace(/\/$/, "").endsWith(asked);
}

export function readLook(address: string, visit: Visit | null): Look {
  if (!visit || visit.result === "error" || visit.url.length > MOST) return NOTHING;
  let landing: URL;
  try {
    landing = new URL(visit.url);
  } catch {
    return NOTHING;
  }
  // The page stayed where it was asked for, or only moved under a language or the like: only its sign-in form says anything.
  if (samePage(address, visit.url) || onlyPrefixed(address, landing)) return visit.form && visit.form.length <= MOST ? { loginUrl: null, signedOutWhen: visit.form, calibrated: true } : NOTHING;
  // Sent elsewhere: only landing there again means signed out, and a password box anywhere else means nothing.
  if (!visit.box && visit.result !== "login_required" && !SIGN_IN_PATH.test(landing.pathname)) return NOTHING;
  const glob = `${landing.origin}${landing.pathname}*`;
  // Never one that would also call the page asked for, or the whole site, a sign-in page.
  const usable = glob.length <= MOST && registrableOf(visit.url) === registrableOf(address) && landing.pathname !== "/" && !matchesAnyGlob([glob], address);
  return usable ? { loginUrl: glob, signedOutWhen: null, calibrated: true } : NOTHING;
}
