/**
 * What the sign-in page looked like, recorded at the only moment it matters.
 *
 * The question behind five subscriptions is "plain form or bot check" — it
 * decides whether a site can have an autonomous sign-in recipe or has to be a
 * hand-off for ever. The plan's answer was four investigations: send `anon` to
 * look at each login page under `purpose: "investigation"`.
 *
 * Those could not run. Every one of those login URLs is on a domain its own
 * subs profile claims, so `anon` is refused `claimed_by_other` — section 7
 * working, not a hole, since the claims were written after the plan assigned
 * the look. And the alternative, cycling four live profiles off and on to lift
 * the claim for a minute, spends real disruption on an answer that only matters
 * at a lapse.
 *
 * **So the lapse is the look.** When a `login` wall is raised during a
 * keep-alive, the daemon is already sitting on that site's sign-in page, in a
 * browser that is genuinely signed out, having got there the way a real visitor
 * does. Everything the investigation wanted is on the screen. It costs nothing
 * until then, the answer arrives with the owner's phone ringing anyway, and
 * it is a recording of the real page rather than a guess from memory — which is
 * what put a broken selector into the live config on 15 September.
 *
 * It also answers the signed-out comparison owed for The Atlantic and the
 * Banner. Both markers were read off a signed-in page that also carries a
 * "Sign Up" button and a "login" button, and a marker that matches in both
 * states is worse than none. The count of the profile's own marker on this page
 * is the comparison, taken for free.
 *
 * ## Nothing is typed, and nothing is clicked
 *
 * Section 13, and it is worth saying in the file rather than only in the plan.
 * This reads the page. It does not fill a field, submit a form, press a
 * control, or answer a check. A bot check found here is recorded as a fact
 * about the site and never as a thing to get past.
 *
 * ## The same redaction as the candidate read
 *
 * A sign-in page is where an account identifier is most likely to be sitting in
 * an attribute — a "signed in as" line, a remembered address on a returning
 * visitor's form. So every string here goes through `safeText`, form actions
 * through `pathIsFurniture`, and a control whose name is not safe to print is
 * counted rather than named. The 15 September defect was one of two fields
 * describing one element being guarded; this file has no unguarded field.
 */
import { pathIsFurniture, pathOf, safeText, type Readable } from "./calibrate.ts";

/**
 * The vocabulary of a sign-in path, on top of the candidate read's furniture.
 *
 * `pathIsFurniture` was built for a different question: is this path safe to
 * write into a **selector** that goes into the owner's config and is matched
 * on every visit. Its word list is account-link vocabulary — `account`,
 * `profile`, `settings` — and it has no idea what a sign-in URL looks like, so
 * it withholds `/auth/login`, `/signin` and `/session`. Nearly every login form
 * posts to one of those, which would leave the field withholding everything and
 * saying nothing on any page — a guard that guards by never speaking.
 *
 * Kept here rather than added to `SAFE_WORDS`, because the shared list governs
 * what the candidate read proposes as a marker, and widening it would change
 * that for a reason that has nothing to do with markers. Same privacy bar, a
 * different vocabulary, in the file that needs it.
 */
const SIGN_IN_WORDS = new Set([
  "auth", "authenticate", "authentication", "authorize", "authorise",
  "login", "logon", "signin", "session", "sessions", "credentials",
  "identity", "sso", "oauth", "oidc", "callback", "continue", "next",
  "password", "email", "user", "users", "api", "v1", "v2", "web", "www",
  "gateway", "idp", "connect", "form", "submit", "post", "enter", "access",
  // The verbs a sign-in route hangs off. Generic by construction: none of them
  // is a thing a site would ever put a person's name or number in, and the
  // digit rule below catches the shapes that are.
  "new", "create", "start", "begin", "complete", "return", "step",
  "verify", "register", "signup", "signout", "logout", "redirect",
  // Not "code" or "token", deliberately. Those segments are usually followed by
  // the value, and a value with no digit in it would walk straight past the
  // only rule that would have stopped it.
]);

/**
 * Is this path safe to write into an event line?
 *
 * The candidate read's test first, then the sign-in vocabulary — and the digit
 * rule from `pathIsFurniture` is repeated rather than inherited, because it is
 * the half that actually catches an identifier and a path reaching this branch
 * has not been through it.
 */
export function signInPathIsSafe(path: string): boolean {
  if (pathIsFurniture(path)) return true;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((segment) => {
    // Whole-segment names first, for the two version segments the list carries
    // — `v1` and `v2` are not identifiers in any API anywhere, and the digit
    // rule below would refuse them.
    if (SIGN_IN_WORDS.has(segment.toLowerCase())) return true;
    // An identifier is the thing being guarded against, and a digit in a
    // segment is the commonest shape one takes. Repeated from
    // `pathIsFurniture` rather than inherited, because a segment reaching this
    // branch has not been through it.
    if (/\d/.test(segment)) return false;
    const words = segment.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    if (words.length === 0) return false;
    // Either vocabulary. This **extends** the candidate read's list rather than
    // replacing it, so `/users/sign_in` — "users" from here, "sign" and "in"
    // from there — is one path and not two half-answers.
    return words.every((word) => SIGN_IN_WORDS.has(word) || pathIsFurniture(`/${word}`));
  });
}

/** What the page said about itself. Counts and shapes; never a value. */
export interface RawSignIn {
  password_fields: number;
  /** An email or username field — what a recipe would have to fill first. */
  identity_fields: number;
  /** Of those, how many are visible; a hidden field is not a form to fill. */
  visible_password_fields: number;
  visible_identity_fields: number;
  /** Which bot check is on the page, if any, by the name it is known by. */
  bot_check: string | null;
  /** Cloudflare's own challenge markup, which is a different thing again. */
  cf_marker: boolean;
  /** The action of the form holding the password field, as written. */
  form_action: string | null;
  /** Accessible names of the submit controls in that form. */
  submits: string[];
}

export interface LapseShape {
  url: string;
  raw: RawSignIn;
  /** How many elements the profile's own signed-in marker matches here. */
  marker: { selector: string; matches: number } | null;
  /** Could a recipe be written from this? See `verdictOf`. */
  verdict: "a plain form" | "a bot check in the way" | "no form on this page";
}

/**
 * Read in the page, one expression, `returnByValue`.
 *
 * Deliberately narrow. This is not the candidate read — it is not looking for
 * anything to propose, only describing what stands between the daemon and a
 * sign-in. Everything it returns is a count, a boolean, or a string that the
 * shaping step then puts through the redactor.
 */
export const READ_SIGN_IN = `(() => {
  const all = (s) => { try { return Array.from(document.querySelectorAll(s)); } catch { return []; } };
  const shown = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const passwords = all('input[type="password" i]');
  // What a recipe would fill first. Deliberately several spellings: sites are
  // inconsistent about this field and a recipe has to find it too.
  const identity = all(
    'input[type="email" i], input[autocomplete="username"], input[name*="email" i], ' +
    'input[name*="user" i], input[id*="email" i]'
  );

  let check = null;
  if (all('iframe[src*="google.com/recaptcha"], .g-recaptcha, [data-sitekey][class*="recaptcha" i]').length) check = 'reCAPTCHA';
  else if (all('iframe[src*="hcaptcha.com"], .h-captcha').length) check = 'hCaptcha';
  else if (all('iframe[src*="challenges.cloudflare.com"], .cf-turnstile').length) check = 'Cloudflare Turnstile';
  else if (all('[data-sitekey]').length) check = 'an unrecognised widget with a site key';

  let cf = false;
  try {
    cf = all('[id^="cf-chl"], [class*="cf-chl"]').length > 0 || typeof window._cf_chl_opt !== 'undefined';
  } catch {}

  // The form the password field is in, which is the form a recipe would submit.
  const form = passwords.length ? passwords[0].form : (identity.length ? identity[0].form : null);
  const submits = form
    ? Array.from(form.querySelectorAll('button, input[type="submit" i]'))
        .filter(shown)
        .map((el) => (el.getAttribute('aria-label') || el.value || el.innerText || '').trim())
        .filter((name) => name.length > 0)
        .slice(0, 6)
    : [];

  return {
    password_fields: passwords.length,
    identity_fields: identity.length,
    visible_password_fields: passwords.filter(shown).length,
    visible_identity_fields: identity.filter(shown).length,
    bot_check: check,
    cf_marker: cf,
    form_action: form ? (form.getAttribute('action') || '') : null,
    submits: submits,
  };
})()`;

const EMPTY: RawSignIn = {
  password_fields: 0,
  identity_fields: 0,
  visible_password_fields: 0,
  visible_identity_fields: 0,
  bot_check: null,
  cf_marker: false,
  form_action: null,
  submits: [],
};

/**
 * What the page would let a recipe do.
 *
 * Three answers and the order matters. A bot check wins over a form, because a
 * form behind a check is not a form this daemon will ever fill — section 13,
 * and the reason Wired and the New Yorker are hand-offs. A form needs both
 * halves visible: a password field with nowhere to put the address is a page
 * that asks for the address first, which is a two-step flow and a different
 * recipe.
 */
export function verdictOf(raw: RawSignIn): LapseShape["verdict"] {
  if (raw.bot_check || raw.cf_marker) return "a bot check in the way";
  if (raw.visible_password_fields > 0 && raw.visible_identity_fields > 0) return "a plain form";
  return "no form on this page";
}

/** The pure half, so the shaping and the redaction are tested without a browser. */
export function summariseSignIn(url: string, read: Partial<RawSignIn> | null): LapseShape {
  const raw: RawSignIn = {
    ...EMPTY,
    ...(read ?? {}),
    // A control whose name is not safe to print is kept as a count rather than
    // dropped: "three submit controls, one withheld" is a fact, and silently
    // losing it would make the page look simpler than it is.
    submits: (read?.submits ?? []).map((name) => safeText(name)).filter((name) => name.length > 0),
  };

  /**
   * The action path only, and only when it is furniture.
   *
   * A form action can carry a session token, a return URL with an account in
   * it, or a per-user endpoint. `pathIsFurniture` is the same test the
   * candidate read uses on a link's path, and a path that fails it is not
   * written down at all.
   */
  if (raw.form_action !== null) {
    const path = pathOf(raw.form_action);
    // Three outcomes and they are three different facts. `null` means there was
    // no form at all; a path means here is where it posts; `withheld` means
    // there is a form and its action is not safe to write down. Collapsing the
    // last two into `null` would make a page with a per-user endpoint look like
    // a page with no form on it — an absence standing in for a fact, which is
    // the mistake this codebase keeps making.
    raw.form_action = path !== null && signInPathIsSafe(path) ? path : "(withheld)";
  }

  return { url, raw, marker: null, verdict: verdictOf(raw) };
}

/**
 * Read the sign-in page's shape, and count the profile's own marker on it.
 *
 * The marker count is the signed-out comparison: a marker that matches on a
 * page where the profile is demonstrably signed out is a marker that proves
 * nothing, and this is the one moment the daemon is standing on such a page.
 *
 * Never throws, for the reason `capture` does not: a keep-alive that failed
 * because its note-taking failed would be a worse daemon than one that takes no
 * notes. A wall is being raised either way.
 */
export async function captureSignIn(page: Readable, marker: string | null): Promise<LapseShape> {
  const url = page.url();
  let read: Partial<RawSignIn> | null = null;
  try {
    read = (await page.evaluate(READ_SIGN_IN)) as Partial<RawSignIn>;
  } catch {
    read = null;
  }

  const shape = summariseSignIn(url, read);
  if (!marker || !page.count) return shape;

  // Counted through Playwright rather than described, for the reason the
  // candidate read counts: a selector is a sentence in Playwright's language
  // and asking the DOM is asking a different one.
  const matches = await page.count(marker).catch(() => null);
  return matches === null ? shape : { ...shape, marker: { selector: marker, matches } };
}

/**
 * One line for the event log, in the words the owner and the manager will
 * read when they decide whether this site gets a recipe.
 */
export function describeSignIn(shape: LapseShape, profile: string): string {
  const raw = shape.raw;
  const parts: string[] = [];

  parts.push(
    raw.visible_identity_fields > 0
      ? `${raw.visible_identity_fields} visible email or username field(s)`
      : "no visible email or username field",
  );
  parts.push(
    raw.visible_password_fields > 0
      ? `${raw.visible_password_fields} visible password field(s)`
      : "no visible password field",
  );
  if (raw.bot_check) parts.push(`${raw.bot_check} on the page`);
  if (raw.cf_marker) parts.push("Cloudflare challenge markup");
  if (raw.form_action === "(withheld)") parts.push("a form whose action is per-account and not written down");
  else if (raw.form_action) parts.push(`the form posts to ${raw.form_action}`);
  if (raw.submits.length > 0) parts.push(`submit control(s) named ${raw.submits.map((s) => `"${s}"`).join(", ")}`);

  /**
   * The marker line, which is the signed-out comparison.
   *
   * Said in full either way. A zero here is the good news — the marker means
   * signed in, as intended — and a non-zero is the thing the caveat was about,
   * so both deserve a sentence rather than one being an absence.
   */
  const markerLine = shape.marker
    ? shape.marker.matches === 0
      ? `; its signed-in marker matches nothing here, which is the signed-out comparison and it holds`
      : `; **its signed-in marker still matches ${shape.marker.matches} element(s) on this signed-out page**, so the marker does not distinguish the two states and wants replacing`
    : "";

  return (
    `${profile} hit a sign-in wall at ${shape.url}; the page shows ${parts.join(", ")} — ` +
    `${shape.verdict}${markerLine}. Nothing was typed and nothing was clicked.`
  );
}
