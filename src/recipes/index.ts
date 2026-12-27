/**
 * Refresh recipes, plan section 13.
 *
 * Some subscriptions are not a login that persists but an entitlement that has
 * to be re-earned on a schedule. The owner's New York Times access is a
 * library benefit: a card number gets a code, the code is redeemed, and the
 * access expires 72 hours later. A keep-alive visit cannot do that. A recipe
 * can, and a recipe is the only place in onebrowser that types a password.
 *
 * Which is why the discipline is in the framework and not in each recipe: one
 * login attempt per run, no retries inside a run, and any surprise ends the run
 * and asks the owner. The library locks an account after five failed
 * attempts.
 *
 * One thing a recipe author has to be told, because four live runs went wrong
 * on it in four different ways: a navigation is not an answer, only the place
 * the answer will appear. Do not read a page because the click returned, or
 * because a load event fired, or because the body has some text in it — a page
 * that renders in the browser satisfies all three while still saying nothing,
 * and a one-line confirmation satisfies the last one least of all. Wait for the
 * answer itself: the words that mean it worked, or the field that means the
 * site wants something first. If neither arrives, say what the page was and
 * what was pressed, so whoever reads the failure can act on it.
 *
 * And neither is the first navigation of several. A site hands a request along
 * — a redeem page to an activate page to a sign-in — and a question asked at
 * the first hop is a question about a page whose only job is to send you
 * somewhere else. It will answer, and its answer will be true and useless. Ask
 * again at every hop, until something says where you have landed.
 */
import type { Page } from "playwright-core";
import type { Classification, PageSnapshot } from "../challenge/classify.ts";
import type { ChallengeKind } from "../store/index.ts";
import type { RenewalHold } from "./renewal-hold.ts";
import type { RedactingLogger } from "../secrets/redact.ts";
import type { BrowseOutcome, BrowseRequest } from "../browse/run.ts";

export type RefreshFailure = "login_required" | "step_failed" | "blocked";

export type RefreshResult =
  | {
      ok: true;
      /** When the site says the access runs out, if it says. */
      expires_at?: string;
      /**
       * With no expiry to go by, how soon the recipe should look again — for an
       * access it found already active but whose end the site did not give
       * (bcpl-wsj's "already have a subscription"). Shorter than
       * `refresh.fallback_every`, which is counted from a fresh grant. Given
       * with an expiry, the earlier of the two (bcpl-wsj's 6 h check of a pass
       * that runs 72 h, 3 November 2026).
       */
      recheck_in_ms?: number;
      /**
       * The run signed in to nothing: what it checked was working as it found it (bcpl-wsj's "the pass holds" with
       * the catalog already signed in and no fresh WSJ sign-in). On the profile's first visit after a start or a wake
       * that is the session surviving a dead process, and the run records `sleep_verified` (card y3, plan 869727b).
       */
      asFound?: true;
      detail: string;
    }
  | {
      ok: false;
      reason: RefreshFailure;
      /** Which step gave up, so the owner is told where to look. */
      step: string;
      detail: string;
      /** For `blocked`: what the classifier called it. */
      kind?: ChallengeKind;
      /**
       * The page the run gave up on, for the challenge to point the live view
       * at. Redacted of gift codes and tokens before it is recorded anywhere.
       */
      url?: string;
      /** Card RA1: the run ended at a check (a challenge, a code, a captcha, a bot check), which nothing here answers; set by `loginRequired` from its words and the page it stopped on. */
      check?: true;
      /**
       * Not raised as a challenge: the site failed and there is nothing for the owner to sign in to (bcpl-wsj's
       * partner page answering "Page not found", 30 October 2026). Logged and counted as `refresh.unraised`.
       */
      quiet?: true;
      /**
       * With `quiet`: tell the owner once per lapse (bcpl-wsj's bot-defence stop, 3 November 2026). Sent when no
       * notification with this title has gone since the last refresh that ended other than with `during` in its
       * detail; held back in quiet hours, so the next such run sends it.
       */
      notifyOnce?: { title: string; body: string; during: string };
      /**
       * Card LC4: this stop begins a renewal held for the owner (./renewal-hold.ts); a run that was already held does not say so. Card RF1: `local` is a
       * hold about this node's own session (no hand-off ran, no code was spent): it is not told to another node.
       */
      beginsHold?: true | "local";
      /**
       * Card WR1: the library's code was redeemed (the site said so) and the run did not end in a confirmed renewal, whatever stopped it: a wall, a sign-in, a page that did
       * not render, a throw, the run's own time limit. The pass is probably renewed, so its end is the time of the redemption plus the pass's length, and `finish` writes that
       * end into the row and the hold document on this failure and no other: the next check is then inside the pass, which never asks the library for a second code. The run
       * is still a failure, with its own step and words, its wall raised, nothing said to be good that nobody saw.
       */
      redeemed?: { expires_at: string };
      /** Card WR1: no page of the site was opened (nothing to check the pass with): the run was no look at a wall, so a try the wall's ladder noted for it is given back. */
      notReached?: true;
    };

/** Card WR1: what a failure says of a redemption it followed (set once; the words say it in the owner's terms and never claim the confirmed renewal's). */
export const REDEEMED_WORDS = "redeemed in the owner's Chrome, not confirmed on";
export function redeemedFailure(failed: Extract<RefreshResult, { ok: false }>, endsAt: string, profile: string): RefreshResult {
  if (failed.redeemed) return failed;
  const said = failed.detail.includes("redeemed in the owner's Chrome") ? failed.detail : `${REDEEMED_WORDS} ${profile}: ${failed.detail}`;
  return { ...failed, detail: said, redeemed: { expires_at: endsAt } };
}

export interface RecipeContext {
  /** A new tab on the profile's own connection, closed when the run ends. */
  page: Page;
  /** The profile's `refresh.params` from config. */
  params: Readonly<Record<string, string>>;
  /** Resolved secret values, in memory for this run only. */
  secrets: Readonly<Record<string, string>>;
  /** The section 9 rules, so a recipe can stop on a captcha rather than a timeout. */
  classify(snapshot: PageSnapshot): Classification | null;
  /** Redacts every secret value from anything it writes. */
  logger: RedactingLogger;
  /**
   * Say which step is starting, before doing it.
   *
   * A recipe that throws — a timeout, a page that went away — cannot name the
   * step in the error, so the framework remembers the last one announced. "The
   * sign-in timed out" is something an owner can act on; "the run failed" is
   * not. A result that still says "run" after the recipe has navigated
   * anywhere means a step went unannounced, and that is a bug in the recipe.
   */
  step(name: string): void;
  /**
   * Say that a field changed between being filled and being submitted.
   *
   * On 6 September 2026 a password arrived at the fixture catalog with a
   * lowercase `o` on the end. Nothing in this codebase types, so it came from
   * someone touching the keyboard while a headed window had focus. The owner
   * should see that on the dashboard rather than infer it from a login that
   * failed for no reason.
   */
  focusStolen(detail: string): void;
  /** How long any one step should be given before it is called a failure. */
  stepTimeoutMs: number;
  /**
   * Card RV3b: asked right before a sign-in recipe's first keystroke (and again before the next typing): false where the machine may not type any more (it no longer holds the
   * profile), and the recipe then ends without typing. Absent: nothing to ask.
   */
  mayType?: () => Promise<boolean>;
  /** This profile's refresh state before the run: when the access was last said to run out. */
  previous?: {
    expires_at: string | null;
    last_at: string | null;
    /** Card LC4: a renewal held for the owner, as this node and the last holder know it (./renewal-hold.ts). */
    hold?: RenewalHold;
    /** Card WR3: when a redeem control was pressed and nothing since has said whether it took (an ISO time), or null: while it stands, a due run reads the access before it asks for a new code. */
    redeemPressedAt?: string | null;
  };
  /**
   * A call in the owner's own Chrome through the browse runner (bcpl-wsj's partner leg, 3 November 2026), its
   * `secrets` masked in everything the runner writes; null when browse is not configured. Absent, no hand-off.
   */
  browse?: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  /**
   * Card HO1 (contract multi-node §14.1): said before anything that draws or spends a one-time code. The next try is set to the usual wait after a failed run and
   * the hold document written with it, so that if this machine stops here, neither it nor the one that takes over tries again at once. False: it could not be told,
   * and nothing may be drawn or spent. Absent (a sign-in recipe, a test): not asked.
   */
  beginsHandOff?: () => Promise<boolean>;
  /**
   * Card WR3 (contract §14.1): said right BEFORE a redeem control is pressed (or the browse call that presses it starts): the time is kept, and the hold document written with it, so
   * that a machine that stops from here on, or the one that takes over, reads the access before it draws another code. False: it could not be told, and nothing may be pressed.
   * Absent (a sign-in recipe, a test): not asked.
   */
  pressing?: () => Promise<boolean>;
  /**
   * Card WR3: after `pressing`, certainly nothing was pressed (the browse call was not configured, or came back complete naming no press): the mark this run made is taken back (one that
   * stood before stays) and the run's words say "not pressed". Absent in a test.
   */
  unpressed?: () => void;
  /**
   * Card WR1: said at once when the library's code has been redeemed (the site said so), with the pass's new end. Whatever then ends the run other than a confirmed
   * success, a throw and the time limit included (when the recipe returns nothing), the run carries that end (`redeemed` on its failure). Absent in a test.
   */
  redeemed?: (endsAt: string) => void;
  /** Card WR1: the run has ended (its result is written, or being written; its time limit may have won): a recipe that goes on types and signs in to nothing more. Absent in a test. */
  ended?: () => boolean;
  /** The addresses of a front-page source's latest indexed read, in its order (the entitlement check's article). */
  frontPageLinks?: (source: string) => string[];
  /** Card LS2 (contract §14.1): the article address the last holder's document carried (public, the site's own host, at most 7 days old), for a node with no read of its own. */
  carriedArticle?: () => string | null;
}

export interface Recipe {
  readonly name: string;
  /**
   * Raised by hand, and only when the recipe has changed so that a sign-in which failed is worth one more try: the next lapse then types the
   * credentials once. Absent: 1. Never for a comment, a renaming or a change that does not touch the sign-in.
   */
  readonly version?: number;
  /** Which `secrets` keys the recipe needs, so a missing one fails early. */
  readonly requiredSecrets?: readonly string[];
  /**
   * Keys the recipe uses when they are there and does without when they are
   * not. A missing one is absent, not an error: the run takes the other path.
   */
  readonly optionalSecrets?: readonly string[];
  /** A run's time limit when it is not RUN_TIMEOUT_MS (bcpl-wsj's hand-off waits on a browse call). */
  readonly runTimeoutMs?: number;
  /** How long a pass this recipe renews lasts, in ms: an end further ahead than that and a day is not kept, told or adopted (card WR1, repair 12). Absent: no limit. */
  readonly passMs?: number;
  run(context: RecipeContext): Promise<RefreshResult>;
}

const RECIPES = new Map<string, Recipe>();

/**
 * Recipes register themselves when their module is imported, so the daemon
 * imports them once here and nothing else has to know the list.
 */
export async function loadRecipes(): Promise<void> {
  await import("./pgcmls-nytimes.ts");
  await import("./linkedin.ts");
  await import("./social-sign-in.ts");
  await import("./aeon.ts");
  await import("./bcpl-wsj.ts");
  await import("./substack.ts");
  await import("./password-form.ts");
  await import("./condenast.ts");
  await import("./google-search-sign-in.ts");
}

/**
 * Recipes register under their names.
 *
 * What a recipe is, for re-arming (`Registry.signInAllowed`), is its name and its `version`. On 3 October 2026 Facebook's skeleton recipe
 * spent the attempt by typing nothing, the real recipe replaced it, and the rule did not re-arm, because the only thing it watched was
 * `.env`: a recipe that has changed since the attempt is a new attempt's worth of new information. Which change is worth that is the
 * writer's to say, by raising `version`. It was a hash of the module's file, so that a changed comment sent a site the credentials again.
 */
export function registerRecipe(recipe: Recipe): void {
  RECIPES.set(recipe.name, recipe);
}

/** The recipe's name and version as `name@n`, or null where no recipe has the name. */
export function recipeIdentity(name: string): string | null {
  const recipe = RECIPES.get(name);
  return recipe ? `${recipe.name}@${recipe.version ?? 1}` : null;
}

export function recipeFor(name: string): Recipe | undefined {
  return RECIPES.get(name);
}

export function recipeNames(): string[] {
  return [...RECIPES.keys()].sort();
}

/** A step that failed, phrased the way the owner will read it. */
/** Card HO1: the hold document could not be written, so the other machine would not know that a code is being spent. */
/** Card WR3: what a failure after the press says, so that the words of the run say whether a redeem was pressed ("redeem" fails before the press too). */
export const PRESSED_NO_ANSWER = "pressed, no answer";
export const NOT_PRESSED = "not pressed";
/** Card WR3: not told in the hold document first, so nothing was pressed. */
export const PRESS_NOT_TOLD = "the press was not begun: it could not be told in the hold document first";
export function pressedWords(failed: Extract<RefreshResult, { ok: false }>, pressed: boolean): RefreshResult {
  if (failed.detail.includes(PRESSED_NO_ANSWER) || failed.detail.includes(NOT_PRESSED)) return failed;
  return { ...failed, detail: `${failed.detail}; ${pressed ? PRESSED_NO_ANSWER : NOT_PRESSED}` };
}

export const HAND_OFF_NOT_TOLD = "the hand-off was not begun: it could not be told in the hold document first";

export function stepFailed(step: string, detail: string, url?: string): RefreshResult {
  return { ok: false, reason: "step_failed", step, detail, url: redactUrl(url) };
}

export function loginRequired(step: string, detail: string, url?: string): RefreshResult {
  return { ok: false, reason: "login_required", step, detail, url: redactUrl(url) };
}

/**
 * Card RA1: `loginRequired` where the site **certainly** put a check in the way: a code asked for, a passkey, a checkpoint or verification page by its address, a challenge frame that was seen, a
 * kind the classifier named (`captcha`, `cf_challenge`, `rate_limit`). Such an attempt is not tried again for `.env`'s time: a challenge stops that site. Never for a text that says "either the
 * password is wrong or the site wants a check" (LinkedIn's "Either LinkedIn wants something this daemon did not recognise, or the password in .env was rejected"): there the owner corrects the
 * password, `.env` changes, and the attempt has to be allowed once more.
 */
export function checkRequired(step: string, detail: string, url?: string): RefreshResult {
  return { ...loginRequired(step, detail, url), check: true } as RefreshResult;
}

export function blocked(
  step: string,
  kind: ChallengeKind,
  detail: string,
  url?: string,
): RefreshResult {
  return { ok: false, reason: "blocked", step, kind, detail, url: redactUrl(url) };
}

/**
 * A redemption URL carries the code that redeems it, and a challenge is written
 * to the store, shown on the dashboard, and put in a notification. The page is
 * worth recording; the code in its query string is not. A name that ends in
 * "token" or "tkn" is one too (plan 9deba59): NYT's purchase confirmation after
 * a library redemption carries `prtkn=…`, and the redeem step's "landed" line
 * wrote it whole to daemon.log on 4 November.
 */
const SECRET_QUERY = /^(gift_?code|code|token|access_?code|key|secret|password|pwd|auth|[a-z_]*tkn|[a-z_]*token)$/i;

/**
 * And it has to look inside the query values, not only at their names. Run 6 on
 * 6 September 2026 stopped on
 *
 *   myaccount.nytimes.com/auth/login?client_id=...&redirect_uri=<the whole
 *   activate-access URL, encoded, access_code and all>
 *
 * where nothing at the top level is named like a secret and the code is inside
 * redirect_uri. A login page saying where it will send you back to is normal,
 * and where it sends you back to is the redemption itself.
 */
const MAX_NESTING = 3;

export function redactUrl(url: string | undefined, depth = 0): string | undefined {
  if (!url) return undefined;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }

  for (const name of [...parsed.searchParams.keys()]) {
    if (SECRET_QUERY.test(name)) {
      parsed.searchParams.set(name, "...");
      continue;
    }
    if (depth >= MAX_NESTING) continue;
    const value = parsed.searchParams.get(name) ?? "";
    // A value that is itself a URL gets the same treatment, at any depth a
    // site cares to nest it.
    if (/^https?:\/\//i.test(value)) {
      const inner = redactUrl(value, depth + 1);
      if (inner && inner !== value) parsed.searchParams.set(name, inner);
    }
  }
  return parsed.toString();
}

/**
 * A path segment that reads like a code or a token — eight or more letters and
 * digits, both present — as WSJ's redemption path carries the library's code
 * (9 October 2026, `/p/<id>/enter-redemption-code/<code>`): never logged.
 */
export const CODE_SEGMENT = /^(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}$/;

/**
 * Card LC3: an address as a card and an event may carry it: secret query values blanked, and a path that holds a code cut before it, its query with it.
 */
export function openable(url: string): string | undefined {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const segments = parsed.pathname.split("/");
  const code = segments.findIndex((segment) => CODE_SEGMENT.test(segment));
  return code === -1 ? redactUrl(url) : `${parsed.origin}${segments.slice(0, code).join("/")}/`;
}

/**
 * Card LC3: a page that did not open, said with the address that was asked for. What the tab shows then is `about:blank`, Chrome's own error page or the
 * page before, and a card with no address stands in front of every site of the profile (challenge/pending.ts). Of the error only its first line is kept,
 * its addresses blanked the same way: Playwright quotes the whole one, and the library's link to WSJ has the redemption code in its path.
 */
export function couldNotOpen(step: string, url: string, error: unknown, what?: string): RefreshResult {
  const address = openable(url);
  const why = String((error as Error | null)?.message ?? error).split("\n")[0]!.replace(/https?:\/\/[^\s"']+/g, (found) => openable(found) ?? "...");
  return { ok: false, reason: "step_failed", step, detail: `${what ?? `could not open ${address ?? "the page"}`}: ${why}`, ...(address ? { url: address } : {}) };
}
