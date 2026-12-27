/**
 * Challenge classification, plan section 9.
 *
 * Rules are evaluated in the order section 9 lists them and the first match
 * wins: `cf_challenge`, `rate_limit`, `captcha`, `login`, `unknown`.
 *
 * `rate_limit` and `captcha` are the two that count as interstitials and feed
 * the circuit breaker, which is why they are ahead of `login`: a site that has
 * started rate-limiting a profile is a different problem from one that has
 * signed it out, and the breaker needs to hear about it first.
 *
 * A classification of null means the page is fine.
 */
import type { ChallengeKind } from "../store/index.ts";

export interface PageSnapshot {
  /** Where the visit was sent. A login wall is a redirect away from this. */
  requested_url: string;
  final_url: string;
  title: string;
  html: string;
  /** Status of the top-level response, when the navigation reported one. */
  status: number | null;
  /** Response headers, lowercased keys, when the navigation reported them. */
  headers?: Record<string, string>;
}

export interface ProfileFacts {
  class: "anon" | "subs";
  login_urls: readonly string[];
  /** A place added from the page: an account page's own password box is no wall there (docs/first-place.md). */
  password_is_no_wall?: boolean;
}

export interface Classification {
  kind: ChallengeKind;
  reason: string;
}

/** `https://host/auth/login*` matches the way an owner expects it to. */
export function matchesGlob(pattern: string, url: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(url);
}

export function matchesAnyGlob(patterns: readonly string[], url: string): boolean {
  return patterns.some((pattern) => matchesGlob(pattern, url));
}

const PASSWORD_FIELD = /<input\b[^>]*\btype\s*=\s*["']?password\b/i;

export function hasPasswordField(html: string): boolean {
  return PASSWORD_FIELD.test(html);
}

const JUST_A_MOMENT = /just a moment/i;
/** Cloudflare's challenge markup carries these whatever the page looks like. */
/**
 * Cloudflare's challenge text in the document. Exported so the navigation
 * watch's in-page check applies this rule rather than a second one of its own:
 * they disagreed until 29 September 2026 (see src/policy/page-signals.ts).
 */
export const CF_MARKER = /cf[-_]chl/i;

export function headerOf(headers: Record<string, string> | undefined, name: string): string {
  const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
  return key ? String((headers ?? {})[key]) : "";
}

export function header(snapshot: PageSnapshot, name: string): string {
  return headerOf(snapshot.headers, name);
}

/**
 * Cloudflare's interstitial. The title and the `cf-chl` marker are what an
 * ordinary managed challenge looks like; a 403 served by Cloudflare is the
 * blocked variant, which has no marker to find.
 */
export function isCloudflareChallenge(snapshot: PageSnapshot): Classification | null {
  const found = classifySignals(signalsFromSnapshot(snapshot), { class: "anon", login_urls: [] });
  return found?.kind === "cf_challenge" ? found : null;
}

/** The interstitial path Google serves when it thinks a client is a robot. */
export function isSorryPath(url: string): boolean {
  try {
    // Host-independent on purpose: only anon ever reaches Google, so the host
    // check would add nothing, and this way a fixture can prove the rule.
    return new URL(url).pathname.startsWith("/sorry/");
  } catch {
    return false;
  }
}

const UNUSUAL_TRAFFIC = /unusual traffic/i;

/**
 * The hosts a bot check's frame is served from, the one list (card LS1): the page's frames as a browser reports them (a recipe's own look at a
 * sign-in page, `src/recipes/check-frame.ts` and the password-form recipe) and the `<iframe src>` patterns below are the same set. DataDome's check is
 * served from `captcha-delivery.com` (`geo.captcha-delivery.com`). `google.com` and `recaptcha.net` serve more than the widget: a reader asks its path.
 */
export const CHECK_FRAME_HOSTS = /(^|\.)(challenges\.cloudflare\.com|hcaptcha\.com|captcha-delivery\.com)$|^(www\.)?(google|recaptcha)\.(com|net)$/i;

const CAPTCHA_FRAMES = [
  /<iframe\b[^>]*\bsrc\s*=\s*["']?[^"'>]*google\.com\/recaptcha/i,
  /<iframe\b[^>]*\bsrc\s*=\s*["']?[^"'>]*hcaptcha\.com/i,
  /<iframe\b[^>]*\bsrc\s*=\s*["']?[^"'>]*challenges\.cloudflare\.com/i,
  /<iframe\b[^>]*\bsrc\s*=\s*["']?[^"'>]*captcha-delivery\.com/i,
];

/**
 * A frame nobody can see is not standing in front of anything.
 *
 * A bot check that blocks a page has to be shown to the person it is checking.
 * A frame declared zero-sized or hidden cannot be — it is scoring the visit, or
 * it is furniture the ad stack brought — so it is not a wall, whoever served
 * it. Found on familytreenow on 29 September 2026: a 0×0 `display: none`
 * `recaptcha/api2/aframe` injected by the ads into one load of the zero-results
 * page and not into the results page two minutes earlier, which made an empty
 * people search an intermittent captcha. The Verge's invisible reCAPTCHA of M22
 * is the same shape, and the whole-page guard below was answering it by proxy;
 * this answers it by the cause, and the guard stays for widgets that are shown.
 *
 * Read off the tag only. A frame hidden by an ancestor or a stylesheet still
 * counts here, which errs the old way — toward calling it a check — and the
 * in-page signal (src/policy/page-signals.ts), which can ask the layout, does
 * not have that gap.
 */
/**
 * The attributes of one tag, names lowercased. Parsed rather than matched
 * against the raw tag, because a pattern over the tag also matches inside a
 * value — `title="hidden gem"` read as the `hidden` attribute, which the first
 * version did and its own test caught.
 */
export function frameAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const body = tag.replace(/^<[a-z][a-z0-9-]*/i, "").replace(/\/?>$/, "");
  const pair = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  for (const match of body.matchAll(pair)) {
    const name = match[1]!.toLowerCase();
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

const ZERO = /^\s*0(?:px)?\s*$/i;
const HIDDEN_STYLE =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|(?:width|height)\s*:\s*0(?:px)?\s*(?:!important\s*)?)(?:;|$)/i;

export function isHiddenFrameTag(tag: string): boolean {
  const attributes = frameAttributes(tag);
  if (attributes.has("hidden")) return true;
  if (ZERO.test(attributes.get("width") ?? "x") || ZERO.test(attributes.get("height") ?? "x")) return true;
  return HIDDEN_STYLE.test(attributes.get("style") ?? "");
}

/**
 * reCAPTCHA's invisible badge is not a check (the manager's ruling, 30 October 2026).
 *
 * Condé Nast's select-account page ("You're already signed in to WIRED … continue with the same account?", one
 * button) carries only the badge in its corner, and both paths called it a CAPTCHA, so a sign-in continuation rang the
 * phone and walled wired. The badge is the invisible widget's anchor: measured in the captured
 * test/fixtures/strava/athlete-in-place-wall.html, a 256×60 frame titled reCAPTCHA, position: fixed in
 * `div.grecaptcha-badge`, at `…/recaptcha/enterprise/anchor?…&size=invisible&badge=bottomright` (`api2` on the free
 * tier). It scores the visit and asks nothing; when it does ask, the puzzle is a second frame, `…/bframe`, which
 * still counts.
 */
export const RECAPTCHA_BADGE_SRC = /\/recaptcha\/(?:api2|enterprise)\/anchor\?(?:[^#]*[?&;])?size=invisible(?:[&#]|$)/i;

export function isRecaptchaBadgeTag(tag: string): boolean {
  return RECAPTCHA_BADGE_SRC.test(frameAttributes(tag).get("src") ?? "");
}

/** The frames on the page that a person could actually see, as their opening tags; reCAPTCHA's badge is not one that asks. */
function visibleFrameTags(html: string): string[] {
  return (html.match(/<iframe\b[^>]*>/gi) ?? []).filter((tag) => !isHiddenFrameTag(tag) && !isRecaptchaBadgeTag(tag));
}

/**
 * Bot checks a site hosts itself, which the iframe rules above cannot see.
 *
 * reCAPTCHA, hCaptcha and Turnstile are third-party widgets in an iframe, so
 * looking for the iframe finds them. The newer shape is a self-hosted
 * proof-of-work widget — no third party, no iframe, often a web component and
 * a script served from the site's own origin — and being invisible to a check
 * written for iframes is close to the point of it.
 *
 * ALTCHA is the one met in the wild: scholar.archive.org put one in front of
 * every first search, and because nothing recognised it, four searches came
 * back to googlong as `parse_failed` — reported as markup drift, which would
 * have sent somebody to fix a parser that was working perfectly.
 *
 * Matched on the widget rather than on the page's prose: the wording of an
 * explanation changes, a form field named `altcha` and a custom element do not.
 */
const SELF_HOSTED_CHECKS = [
  /<altcha-widget\b/i,
  /<input\b[^>]*\bname\s*=\s*["']?altcha\b/i,
  /\baltcha(\.min)?\.js\b/i,
];

/**
 * A bot check standing in front of the content. "Dominant content" is
 * approximated as "not part of a login form": a captcha next to a password
 * field is a login page being careful, which is a `login` challenge and not an
 * interstitial.
 *
 * Recognising one is where the daemon stops. It never answers a check — not a
 * puzzle, not a proof of work, not a captcha — whoever is asking and however
 * easy it would be. It raises a challenge, and a person decides.
 */
export function hasCaptchaFrame(html: string): boolean {
  const frames = visibleFrameTags(html);
  return frames.some((tag) => CAPTCHA_FRAMES.some((pattern) => pattern.test(tag))) ||
    SELF_HOSTED_CHECKS.some((pattern) => pattern.test(html));
}

/**
 * Which widget matched, for the message.
 *
 * "A bot check outside a login form" left nobody able to say what had matched
 * without re-fetching the page, and the page is not kept anywhere. Two people
 * spent an exchange guessing between reCAPTCHA, Turnstile and a consent script
 * on a page neither could see.
 */
export function captchaKind(html: string): string | null {
  const named: Array<[string, RegExp]> = [
    ["reCAPTCHA", CAPTCHA_FRAMES[0]!],
    ["hCaptcha", CAPTCHA_FRAMES[1]!],
    ["Cloudflare Turnstile", CAPTCHA_FRAMES[2]!],
    ["DataDome", CAPTCHA_FRAMES[3]!],
    ["ALTCHA", SELF_HOSTED_CHECKS[0]!],
    ["ALTCHA", SELF_HOSTED_CHECKS[1]!],
    ["ALTCHA", SELF_HOSTED_CHECKS[2]!],
  ];
  for (const [name, pattern] of named) if (pattern.test(html)) return name;
  return null;
}

/**
 * Is this a whole page of the site's own, or is it the challenge?
 *
 * The Verge, 15 September 2026. The owner signed in by hand-off, the first
 * keep-alive answered `captcha: a bot check outside a login form`, and the
 * owner looked at the same page in the live view: the ordinary signed-in
 * homepage, "ACCOUNT" in the header, stories rendered, no puzzle anywhere. The
 * only overlay was a Penske consent banner. The candidate read, on that same
 * visit, found a rendered navigation with an "Open Notifications" button.
 *
 * The rule was "a captcha widget and no password field". An invisible
 * reCAPTCHA, a Turnstile behind a newsletter box, a bot check on a comment
 * form — all of those are widgets on pages that are not walls, and they are on
 * an enormous number of ordinary pages. The rule could not tell "this page
 * contains a check" from "this page **is** a check".
 *
 * So: a page that arrived with its own navigation and a substantial number of
 * its own links is a page, whatever else it also contains. An interstitial has
 * almost nothing else — the three fixtures in this repo have a title saying
 * "Verify you are human" and zero links. The measure is deliberately crude and
 * structural rather than a list of site titles or widget shapes, because the
 * thing being distinguished is structural: content that is there versus
 * content that has been replaced.
 *
 * **Links and navigation alone are not enough, and the repo already held the
 * counterexample.** scholar.archive.org's ALTCHA page — met live on 11
 * September, and the reason self-hosted checks are recognised at all — has a
 * navigation and seventeen links. It is the site's own chrome wrapped around a
 * challenge, and a measure of "does this look like a page" waves it through.
 *
 * What separates it from the Verge's homepage is not how much page there is. It
 * is that the challenge **replaced what was asked for**: the request was
 * `/search?q=...` and the page that came back was `/verify`. The Verge was
 * asked for `/` and answered `/`. So the question is not only "is this a page"
 * but "is this the page we asked for", and both have to hold before a widget is
 * treated as furniture.
 *
 * Wrong in the safe direction if it is still wrong: a missed interstitial shows
 * up as a keep-alive that cannot find its marker and answers `unknown`, while a
 * false captcha gates a live profile, opens an attention row every tick and
 * rings the owner's phone — which is what it did twice tonight.
 */
/** Exported for the same reason as CF_MARKER: one definition of "a page" on both paths. */
export const NAVIGATION = /<(?:nav|header)\b|role\s*=\s*["']?(?:navigation|banner)\b/i;

/** How many of its own links a page needs before it counts as a whole page. */
export const OWN_LINKS_FOR_A_PAGE = 10;

export function looksLikeAWholePage(html: string): boolean {
  if (!NAVIGATION.test(html)) return false;
  const links = html.match(/<a\b[^>]*\bhref\s*=/gi)?.length ?? 0;
  return links >= OWN_LINKS_FOR_A_PAGE;
}

/**
 * Did the page that came back replace the one that was asked for?
 *
 * Path only. A query string or a fragment changing is ordinary — sites add
 * tracking parameters and strip them — and a redirect from `/` to `/` with
 * `?utm=` on it is not a challenge. A different **path** is the site sending us
 * somewhere else, which is what an interstitial does and what
 * scholar.archive.org's `/search` → `/verify` is.
 */
export function contentWasReplaced(requested: string, final: string): boolean {
  try {
    return new URL(requested).pathname !== new URL(final).pathname;
  } catch {
    // A URL that will not parse is not evidence of anything.
    return false;
  }
}

/** The two kinds that count as interstitials and feed the breaker. */
export function isInterstitial(kind: ChallengeKind): boolean {
  return kind === "rate_limit" || kind === "captcha";
}

/**
 * What the navigation watch can tell from a URL alone. It sees every top-level
 * navigation but never the page body, so `/sorry/` is the one rule it can
 * apply.
 */
export function classifyUrl(url: string): Classification | null {
  if (isSorryPath(url)) {
    return { kind: "rate_limit", reason: "navigated to a /sorry/ interstitial" };
  }
  return null;
}

/**
 * The four things about a page that the rules actually look at, plus the
 * response. A keep-alive visit derives them from the HTML it already has; the
 * navigation watch gets them from one `Runtime.evaluate` on the page, which is
 * why the rules take signals rather than a document.
 */
export interface PageSignals {
  requested_url: string;
  final_url: string;
  title: string;
  status: number | null;
  headers?: Record<string, string>;
  has_password_field: boolean;
  has_captcha_frame: boolean;
  /**
   * M22: did this arrive as a whole page of the site's own, navigation and all?
   *
   * Optional so every hand-built signals object in the tests keeps compiling,
   * and absent reads as "not a whole page" — which **withholds nothing and
   * grants nothing new**: it leaves the old behaviour. The direction matters,
   * as it did for `ProfileFacts.login`.
   */
  is_whole_page?: boolean;
  /**
   * M22: did the site send us somewhere other than where we asked?
   *
   * Absent reads as "no", which is the old behaviour paired with
   * `is_whole_page` absent — together they leave the rule exactly as it was.
   */
  content_replaced?: boolean;
  /** M22: which widget matched, so a verdict can be argued with. */
  captcha_kind?: string;
  has_cf_marker: boolean;
  mentions_unusual_traffic: boolean;
}

export function signalsFromSnapshot(snapshot: PageSnapshot): PageSignals {
  return {
    requested_url: snapshot.requested_url,
    final_url: snapshot.final_url,
    title: snapshot.title,
    status: snapshot.status,
    ...(snapshot.headers ? { headers: snapshot.headers } : {}),
    has_password_field: hasPasswordField(snapshot.html),
    has_captcha_frame: hasCaptchaFrame(snapshot.html),
    is_whole_page: looksLikeAWholePage(snapshot.html),
    content_replaced: contentWasReplaced(snapshot.requested_url, snapshot.final_url),
    ...(captchaKind(snapshot.html) ? { captcha_kind: captchaKind(snapshot.html)! } : {}),
    has_cf_marker: CF_MARKER.test(snapshot.html),
    mentions_unusual_traffic: UNUSUAL_TRAFFIC.test(snapshot.html),
  };
}

/** The section 9 rule table, in order, first match wins. */
/** What the classifier is told of a profile. */
export const factsOf = (profile: { class: ProfileFacts["class"]; login_urls: readonly string[]; place?: boolean }): ProfileFacts => ({
  class: profile.class,
  login_urls: profile.login_urls,
  ...(profile.place ? { password_is_no_wall: true } : {}),
});

export function classifySignals(
  signals: PageSignals,
  profile: ProfileFacts,
): Classification | null {
  if (JUST_A_MOMENT.test(signals.title)) {
    return { kind: "cf_challenge", reason: 'the title is "Just a moment..."' };
  }
  if (signals.has_cf_marker) {
    /**
     * Unless the page is a page — the same defect as the Verge's captcha, one
     * rule up, found live on The Atlantic on 15 September 2026.
     *
     * The rule was "a cf-chl element is in the document", which cannot tell a
     * Cloudflare element **on** a page from a Cloudflare page served **instead
     * of** one. The Atlantic's signed-in homepage carries one, so the same
     * keep-alive visit that answered `ok in 2328ms: signed in; the marker is
     * there` also raised a `cf_challenge` on that page and rang the owner's
     * phone. It gated the profile for 58 seconds and then retired itself under
     * the amended §9 rule, which is the self-healing working and not an excuse
     * for the classification.
     *
     * Both halves are needed, for exactly the reasons the captcha rule
     * established. `is_whole_page` alone waves through a challenge served at a
     * different path that happens to have furniture — scholar.archive.org's
     * ALTCHA page has a navigation and seventeen links and is a wall.
     * `content_replaced` alone says nothing about a real interstitial served in
     * place.
     *
     * Cloudflare's own interstitial is unaffected, and checked rather than
     * assumed: the real captured one in `test/fixtures/tapesearch/` is caught
     * by the title rule above it, and both cf fixtures answer `false` to
     * `looksLikeAWholePage` — a challenge page is minimal, which is what makes
     * it recognisable.
     *
     * The residual edge is the same one already written down for the captcha
     * rule: a genuine Cloudflare interstitial served in place, at the requested
     * URL, that also looks like a whole page. That costs `unknown` on a visit
     * rather than a profile gated on a page that was fine.
     */
    if (signals.is_whole_page && !signals.content_replaced) return null;
    return { kind: "cf_challenge", reason: "a cf-chl marker in the document" };
  }
  if (signals.status === 403 && /cloudflare/i.test(headerOf(signals.headers, "server"))) {
    return { kind: "cf_challenge", reason: "HTTP 403 served by Cloudflare" };
  }

  if (signals.status === 429) return { kind: "rate_limit", reason: "HTTP 429" };

  if (isSorryPath(signals.final_url) && signals.mentions_unusual_traffic) {
    return { kind: "rate_limit", reason: "a /sorry/ page saying unusual traffic" };
  }

  if (signals.has_captcha_frame && !signals.has_password_field) {
    /**
     * Unless the page is a page, M22's Verge false positive. See
     * `looksLikeAWholePage`: a check *on* a page is not a check *instead of*
     * one, and the old rule could not tell those apart.
     */
    if (signals.is_whole_page && !signals.content_replaced) return null;
    return {
      kind: "captcha",
      // Which widget, because "a bot check" left nobody able to say what had
      // matched without re-fetching the page — and the page is not kept.
      reason: `a bot check outside a login form (${signals.captcha_kind ?? "unrecognised widget"})`,
    };
  }

  // login: the profile's own login URLs, or a password prompt on a page that
  // was not asked for as a login page.
  if (matchesAnyGlob(profile.login_urls, signals.final_url)) {
    return { kind: "login", reason: "the final URL matches one of the profile's login_urls" };
  }

  if (
    profile.class === "subs" &&
    !profile.password_is_no_wall &&
    signals.has_password_field &&
    !matchesAnyGlob(profile.login_urls, signals.requested_url)
  ) {
    return {
      kind: "login",
      reason: "a password field is present on a page that was not requested as a login page",
    };
  }

  if (signals.status === 403) {
    return { kind: "unknown", reason: "HTTP 403, not otherwise classified" };
  }

  return null;
}

export function classify(snapshot: PageSnapshot, profile: ProfileFacts): Classification | null {
  return classifySignals(signalsFromSnapshot(snapshot), profile);
}

/**
 * Challenge ids sort by time, which is what makes the attention list and the
 * event log line up when reading them side by side.
 */
export function challengeId(at: number = Date.now()): string {
  const time = at.toString(36).padStart(9, "0");
  const random = Math.floor(Math.random() * 36 ** 6)
    .toString(36)
    .padStart(6, "0");
  return `ch_${time}${random}`.toUpperCase().replace("CH_", "ch_");
}
