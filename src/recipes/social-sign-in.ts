/**
 * Sign-in recipes for the Tier 2 platforms: the page half, measured, and nothing
 * typed yet.
 *
 * The owner ruled on 29 September 2026 (plan, `5ea2b02`) that every Tier 2
 * account is class C, like the subscriptions: the credentials sit in `.env` by
 * key name, and a sign-in recipe keeps the account signed in. A platform that
 * wants a code, a phone or a passkey returns `auth_required` and the owner
 * finishes it in the live view; the daemon never types a code for any account.
 * Creating the accounts stays the owner's, and they will create them as
 * each recipe becomes ready.
 *
 * **What this file is, then.** Each platform's public login page, captured on
 * `anon` through scripts/capture-page.mjs (background tab; no focus row and no
 * notification for any of the seven that loaded), with the fields and the
 * control to press recorded as the page itself names them. The fixture for each
 * is under `test/fixtures/tier2-login/`, and a test holds every selector here to
 * exactly one element there.
 *
 * **Which of them type.** Facebook and Instagram since 3 October 2026, when
 * the owner made the accounts (see `metaSignIn` below); TikTok, Threads and
 * Nextdoor the same day, on the same run, ahead of their accounts and verified
 * only on their captured pages and a scripted one (see `TIKTOK` below). X does
 * not: its form has no control to press (see its note). FamilySearch is still
 * the skeleton, and ResearchGate is signed in by hand. A skeleton's run types
 * nothing and returns `login_required`, which is the daemon's existing way of
 * asking the owner to sign in through the live view, so a profile can be
 * configured and enabled without anything submitted in the owner's name.
 *
 * **Measured, 29 September 2026:** all seven pages that loaded serve an
 * identifier box and a password box on the first page, and none shows a
 * captcha, a code field or a phone step before anything is typed. What a
 * platform asks *after* a submission — a new-device code, a phone check, a
 * slider — cannot be seen from a public page and is not claimed here.
 * ResearchGate's login page answered a Cloudflare interstitial and was not
 * measured.
 */
import { checkInsteadOfField } from "./check-frame.ts";
import type { Locator, Page } from "playwright-core";
import { checkRequired, loginRequired, registerRecipe, stepFailed, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { fillChecked, settleBeforeSubmit } from "./typing.ts";

export interface LoginPage {
  /** The profile, as node2bio's table names it, and the recipe's name. */
  readonly profile: string;
  readonly recipe: string;
  /** Where the capture was sent, and where it landed when that differed. */
  readonly requested: string;
  readonly landed: string;
  /** The fixture, under test/fixtures/tier2-login/, or null if the page did not load. */
  readonly fixture: string | null;
  /** The identifier box, the password box, and the control's own label. */
  readonly identifier: string | null;
  readonly password: string | null;
  readonly submit: string | null;
  /** Anything the page itself showed that bears on the sign-in, in a line. */
  readonly note: string;
  /**
   * Signed in by the owner and adopted, permanently: the recipe never types,
   * however it is later finished, and the profile holds nothing in `.env`.
   * ResearchGate, ruled 29 September 2026: its login page is behind a
   * Cloudflare interstitial, and no daemon route through one exists or will.
   */
  readonly byHand?: true;
}

export const LOGIN_PAGES: readonly LoginPage[] = [
  {
    profile: "social-facebook",
    recipe: "facebook",
    requested: "https://www.facebook.com/login/",
    landed: "https://www.facebook.com/login/",
    fixture: "facebook.html",
    identifier: 'input[name="email"]',
    password: 'input[name="pass"]',
    submit: "Log In",
    note: "one page; the identifier box also offers passkeys (autocomplete \"username webauthn\")",
  },
  {
    profile: "social-instagram",
    recipe: "instagram",
    requested: "https://www.instagram.com/accounts/login/",
    landed: "https://www.instagram.com/accounts/login/",
    fixture: "instagram.html",
    identifier: 'input[name="email"]',
    password: 'input[name="pass"]',
    submit: "Log In",
    note: "one page, the same field names as Facebook's; also offers \"Log in with Facebook\", which a run must never press",
  },
  {
    profile: "social-tiktok",
    recipe: "tiktok",
    requested: "https://www.tiktok.com/login/phone-or-email/email",
    landed: "https://www.tiktok.com/login/phone-or-email/email",
    fixture: "tiktok.html",
    identifier: 'input[name="username"]',
    password: 'input[type="password"]',
    submit: "Log in",
    note:
      "one page; the password box has no name and is found by type; also offers \"Log in with phone\". " +
      "**Unmeasured until the first live run, which is to be read as the measurement:** the session cookie (`sessionid`) and the verification paths in TIKTOK, taken from public sources with no account to check them against. Every miss fails toward the owner",
  },
  {
    profile: "social-x",
    recipe: "x",
    requested: "https://x.com/i/flow/login",
    landed: "https://x.com/i/jf/onboarding/web?mode=login",
    fixture: "x.html",
    identifier: 'input[name="username_or_email"]',
    password: 'input[name="password"]',
    submit: null,
    note:
      "the login moved to /i/jf/onboarding/web. A second capture read Chrome's accessibility tree: the visible " +
      "\"Continue\" is text in a <p> with no role, tabindex or pointer cursor in five ancestors, and is not a control; " +
      "the only textbox exposed is \"Email or username\", and the password box, visible, is not in the tree. So there " +
      "is no control to name, only text to click, and the flow reads as email first. **Measured again 3 October " +
      "2026, and why it still does not type:** one form holds both boxes, both visible, and has no submit control at " +
      "all — its three buttons are type=button (one unlabelled, \"Continue with phone\", \"Continue with Apple\"); the " +
      "visible \"Continue\" is a <p> whose only roled ancestor is the dialog itself, tabindex -1, with an ordinary " +
      "cursor; and with two text boxes and no submit button, HTML will not submit the form on Enter. " +
      "So what pressing that text does — submit both boxes, submit the email and ask for the password next, or " +
      "nothing — cannot be seen without typing an account into it, and there is no account. The page also offers " +
      "\"Continue with Google\" (Google's own button iframe), phone and Apple, never to be pressed",
  },
  {
    profile: "social-threads",
    recipe: "threads",
    requested: "https://www.threads.net/login",
    landed: "https://www.threads.com/login",
    fixture: "threads.html",
    identifier: 'input[autocomplete="username"]',
    password: 'input[autocomplete="current-password"]',
    submit: "Log in",
    note:
      "threads.net redirects to threads.com; the boxes have no name and are found by autocomplete; also offers " +
      "\"Continue with Instagram\". **Unmeasured until the first live run, which is to be read as the measurement:** the session cookie (`sessionid`) and the verification paths in THREADS, taken from public sources with no account to check them against. Every miss fails toward the owner",
  },
  {
    profile: "social-nextdoor",
    recipe: "nextdoor",
    requested: "https://nextdoor.com/login/",
    landed: "https://nextdoor.com/login/",
    fixture: "nextdoor.html",
    identifier: 'input[name="email"]',
    password: 'input[name="password"]',
    submit: "Log in",
    note:
      "one page; a second <form> is Facebook's pixel, and only the first is the login; also offers Google, " +
      "Facebook and Apple. **Unmeasured until the first live run, which is to be read as the measurement:** the session cookie (`ndbr_at`) and the verification paths in NEXTDOOR, taken from public sources with no account to check them against. Every miss fails toward the owner",
  },
  {
    profile: "social-familysearch",
    recipe: "familysearch",
    requested: "https://www.familysearch.org/auth/familysearch/login",
    landed: "https://ident.familysearch.org/en/identity/login/",
    fixture: "familysearch.html",
    identifier: 'input[name="username"]',
    password: 'input[name="password"]',
    submit: "Sign In",
    note: "signs in on ident.familysearch.org; takes a username rather than an email; also offers \"Use My Phone\"",
  },
  {
    profile: "social-researchgate",
    recipe: "researchgate",
    requested: "https://www.researchgate.net/login",
    landed: "https://www.researchgate.net/login",
    fixture: null,
    identifier: null,
    password: null,
    submit: null,
    note:
      "answered a Cloudflare interstitial (403, \"Just a moment…\") on anon; not measured, and the daemon does not " +
      "answer one. Ruled by hand, adopted: the owner signs in, the daemon keeps the session, and nothing is in .env",
    byHand: true,
  },
];

/**
 * The skeleton: registered so the profile's `sign_in` names something real, and
 * typing nothing. `login_required` is the daemon's way of asking the owner.
 */
function skeleton(page: LoginPage): Recipe {
  if (page.byHand) {
    return {
      version: 0,
      name: page.recipe,
      async run(context) {
        context.step("by hand");
        return loginRequired(
          "by hand",
          `${page.recipe} is signed in by the owner and adopted: its login page is behind a Cloudflare check the daemon does not answer; sign in through the live view`,
          page.landed,
        );
      },
    };
  }
  return {
    version: 0,
    name: page.recipe,
    requiredSecrets: ["account_email", "account_password"],
    async run(context) {
      context.step("not verified");
      return loginRequired(
        "not verified",
        `the ${page.recipe} sign-in is measured on its public page but has not been run against a real account, so it types nothing; sign in through the live view`,
        page.landed,
      );
    },
  };
}

/**
 * Facebook and Instagram, made to type, 3 October 2026.
 *
 * The owner created both accounts, put the credentials in `.env`, and asked
 * for these two to keep the sessions the way LinkedIn's does (M20): **one
 * attempt on a lapsed session, then a person.** The fields are the measured
 * ones above — `input[name="email"]`, `input[name="pass"]`, a control named
 * exactly "Log In" — and every safeguard around the typing is `./typing.ts`'s,
 * shared with the library and LinkedIn recipes, not a copy.
 *
 * **Stricter than LinkedIn about how it gives up.** Anything after the submit
 * that is not a confirmed signed-in session returns `login_required` with the
 * address it landed on, for the operator: a checkpoint or challenge path, a
 * code, device or phone step, a CAPTCHA, the sign-in page coming back (a
 * rejected password among other things), or a page nobody recognised. It never
 * retries and types nothing but the two secrets. Both platforms restrict an
 * account that fails repeatedly, and both carry the owner's real name.
 *
 * Instagram's page also offers "Log in with Facebook". The submit is found by
 * its exact accessible name, and its text is checked once more before the click
 * for the word Facebook — a second lock on a door that must never open.
 */
export interface MetaSignIn {
  readonly page: LoginPage;
  /** The page a signed-in session sits on, checked first and last. */
  readonly home: string;
  /** Paths that mean "a step for the owner", whatever the page says. */
  readonly challenge: RegExp;
  /** Paths a session lands on just after signing in, before home. */
  readonly afterSignIn: RegExp | null;
  readonly stakes: string;
  /** The sign-in pages' paths. Facebook's and Instagram's when absent. */
  readonly signInPath?: RegExp;
  /**
   * Words the one control pressed must not carry: the third-party sign-ins
   * beside it. `/facebook/i` when absent, which is all Instagram's page offers.
   */
  readonly neverPress?: RegExp;
  /**
   * The cookie a signed-in session holds, for a platform whose signed-out home
   * page shows no password box and so cannot say "signed out" on its own.
   * Required for a session to be confirmed when set. Absent for Facebook and
   * Instagram, whose signed-out home is the sign-in form.
   */
  readonly sessionCookie?: string;
}

const page = (recipe: string): LoginPage => LOGIN_PAGES.find((p) => p.recipe === recipe)!;

export const FACEBOOK: MetaSignIn = {
  page: page("facebook"),
  home: "https://www.facebook.com/",
  challenge: /\/(checkpoint|two_step_verification|two_factor|login\/device-based|login\/identify|recover)(\/|$|\?)/,
  afterSignIn: /\/login\/save-device(\/|$|\?)/,
  stakes: "Facebook locks an account that fails repeatedly, and this one carries the owner's name",
};

export const INSTAGRAM: MetaSignIn = {
  page: page("instagram"),
  home: "https://www.instagram.com/",
  challenge: /\/(challenge|accounts\/login\/two_factor|accounts\/suspended|accounts\/disabled|auth_platform)(\/|$|\?)/,
  afterSignIn: /\/accounts\/onetap(\/|$|\?)/,
  stakes: "Instagram locks an account that fails repeatedly, and this one carries the owner's name",
};

/** A code, device or phone step, by the fields such a step asks for. */
const CODE_STEP = [
  'input[name="approvals_code"]',
  'input[autocomplete="one-time-code"]',
  'input[name="verificationCode"]',
  'input[name*="code" i][inputmode="numeric"]',
].join(",");

const META_SIGN_IN = /^\/(login|accounts\/login)(\/|$|\?)/;

/** Where a URL leaves a sign-in, by path alone. */
export function landing(spec: MetaSignIn, url: string): "challenge" | "sign-in" | "after-sign-in" | "elsewhere" {
  let path: string;
  try {
    path = new URL(url).pathname + new URL(url).search;
  } catch {
    return "elsewhere";
  }
  if (spec.challenge.test(path)) return "challenge";
  // Card RA1: a reCAPTCHA page is a check wherever the site puts it (Instagram's `/auth_platform/recaptcha/`, 13:37Z on 24 December 2026, was read as an unknown answer).
  if (/\/(recaptcha|captcha)(\/|$|\?)/i.test(path)) return "challenge";
  if (spec.afterSignIn?.test(path)) return "after-sign-in";
  if ((spec.signInPath ?? META_SIGN_IN).test(path)) return "sign-in";
  return "elsewhere";
}

/** The one control to press: named exactly, once, and never one that names a third-party sign-in. */
export async function submitFor(page: Page, spec: MetaSignIn): Promise<Locator | string> {
  const control = page.getByRole("button", { name: spec.page.submit!, exact: true });
  const count = await control.count().catch(() => 0);
  if (count !== 1) return `found ${count} controls named exactly "${spec.page.submit}", not one`;
  const text = `${await control.getAttribute("aria-label").catch(() => "")} ${await control.innerText().catch(() => "")}`;
  const third = (spec.neverPress ?? /facebook/i).exec(text);
  if (third) return `the control named "${spec.page.submit}" mentions ${third[0]}, and that one is never pressed`;
  return control;
}

async function visible(page: Page, selector: string, timeoutMs: number): Promise<boolean> {
  if (page.isClosed()) return false;
  return page
    .locator(selector)
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

/**
 * Signed in, as far as the page can say: not on a sign-in or challenge path, no
 * password box, and — where the platform names one — its session cookie set.
 */
async function signedIn(page: Page, spec: MetaSignIn): Promise<boolean> {
  const where = landing(spec, page.url());
  if (where === "challenge" || where === "sign-in") return false;
  if (await visible(page, spec.page.password!, 2_000)) return false;
  if (!spec.sessionCookie) return true;
  const cookies = await page.context().cookies(spec.home).catch(() => []);
  return cookies.some((cookie) => cookie.name === spec.sessionCookie && cookie.value !== "");
}

/** How long the address must hold still before a landing is judged. */
export const LANDING_STILL_MS = 1_500;
const LANDING_POLL_MS = 250;

/**
 * Where a submission came to rest, rather than where it was a moment after.
 *
 * The first live Facebook run (3 October 2026, 23:56:18Z) read the address two
 * seconds after the click, saw `/login/`, and reported "the sign-in page came
 * back" — while Facebook was on its way to `/two_step_verification/`, a step
 * this recipe has its own words for. A submission answers through a redirect
 * chain, and the first link of it is not the answer.
 *
 * So: while the page is still on the sign-in path, keep waiting, up to the
 * step's budget — a rejected password stays there and costs the whole wait,
 * which is the right price for not mislabelling a verification step. Once it
 * has left, wait until the address has held still for `LANDING_STILL_MS`, so
 * an intermediate hop is not taken for the destination.
 */
export async function settledLanding(page: Page, spec: MetaSignIn, budgetMs: number): Promise<string> {
  let spent = 0;
  let last = page.url();
  let stillFor = 0;
  while (spent < budgetMs) {
    await page.waitForTimeout(LANDING_POLL_MS);
    spent += LANDING_POLL_MS;
    const now = page.url();
    if (now !== last) {
      last = now;
      stillFor = 0;
      continue;
    }
    stillFor += LANDING_POLL_MS;
    if (landing(spec, now) !== "sign-in" && stillFor >= LANDING_STILL_MS) return now;
  }
  return page.url();
}

export function metaSignIn(spec: MetaSignIn): Recipe {
  const name = spec.page.recipe;
  const forOperator = (step: string, detail: string, url: string): RefreshResult =>
    loginRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  /** Card RA1: where the site certainly put a check in the way (see `checkRequired`). */
  const checking = (step: string, detail: string, url: string): RefreshResult =>
    checkRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  return {
    name,
    requiredSecrets: ["account_email", "account_password"],
    async run(context: RecipeContext): Promise<RefreshResult> {
      const { page, secrets } = context;

      context.step("check");
      await page.goto(spec.home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (landing(spec, page.url()) === "challenge") {
        return checking("check", `${name} is already at a verification step (${page.url()}).`, page.url());
      }
      if (await signedIn(page, spec)) return { ok: true, detail: "already signed in; the session was not lapsed after all" };

      context.step("sign-in");
      await page.goto(spec.page.requested, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await visible(page, spec.page.password!, context.stepTimeoutMs))) {
        return (await checkInsteadOfField(page, "sign-in", name)) ?? forOperator("sign-in", `${name}'s sign-in page offered no password box (${page.url()}).`, page.url());
      }
      const identifier = page.locator(spec.page.identifier!).first();
      const password = page.locator(spec.page.password!).first();
      const submit = await submitFor(page, spec);
      if (typeof submit === "string") return forOperator("sign-in", `not submitting: ${submit}.`, page.url());

      const email = secrets["account_email"] ?? "";
      const pass = secrets["account_password"] ?? "";
      const badEmail = await fillChecked(identifier, email, "email", spec.stakes);
      if (badEmail) return stepFailed("sign-in", badEmail, page.url());
      const badPassword = await fillChecked(password, pass, "password", spec.stakes);
      if (badPassword) return stepFailed("sign-in", badPassword, page.url());
      const disturbed = await settleBeforeSubmit(
        context,
        page,
        submit,
        [
          [identifier, email, "email"],
          [password, pass, "password"],
        ],
        spec.stakes,
      );
      if (disturbed) return stepFailed("sign-in", disturbed, page.url());

      // One attempt. There is no second, here or anywhere above.
      await submit.click({ timeout: context.stepTimeoutMs });

      context.step("answer");
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
      const landed = await settledLanding(page, spec, context.stepTimeoutMs);
      const where = landing(spec, landed);
      if (where === "challenge") {
        return checking("answer", `${name} sent the sign-in to a verification step (${landed}).`, landed);
      }
      if (await visible(page, CODE_STEP, 2_000)) {
        return checking("answer", `${name} is asking for a code, a device or a phone (${landed}); nothing here reads one.`, landed);
      }
      const seen = context.classify({
        requested_url: spec.page.requested,
        final_url: landed,
        title: await page.title().catch(() => ""),
        html: await page.content().catch(() => ""),
        status: 200,
        headers: {},
      });
      if (seen && (seen.kind === "captcha" || seen.kind === "cf_challenge" || seen.kind === "rate_limit")) {
        return checking("answer", `${name} put a ${seen.kind} in front of the sign-in (${landed}); this daemon does not answer one.`, landed);
      }
      if (where === "sign-in" || (await visible(page, spec.page.password!, 2_000))) {
        return forOperator(
          "answer",
          `the sign-in page came back after submitting (${landed}): the password in .env may have been rejected, or ${name} wants something this recipe does not recognise.`,
          landed,
        );
      }

      // Somewhere that is not a sign-in: confirm on the home page rather than trust it.
      await page.goto(spec.home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (await signedIn(page, spec)) return { ok: true, detail: `signed in; ${landed} and then home loaded without a sign-in form` };
      return forOperator("answer", `the sign-in was submitted and landed on ${landed}, but home still asks to sign in (${page.url()}).`, page.url());
    },
  };
}

/**
 * TikTok, Threads and Nextdoor, made to type, 3 October 2026 — the same run as
 * Facebook's and Instagram's, on the fields measured on their public pages
 * (above, and held to those pages by test/social-sign-in-selectors.e2e.test.ts).
 * No account exists for any of them yet, so none has been run for real.
 *
 * **Two things differ from Meta's.** Their signed-out home pages are browsable
 * and show no password box, so "no password box at home" cannot mean "signed
 * in": each names the cookie a session holds, and a session is confirmed only
 * with it. And each page offers other ways in — "Log in with phone" (TikTok),
 * "Continue with Instagram" (Threads), Google, Facebook and Apple (Nextdoor) —
 * none of which is ever pressed: the control is found by its exact name and
 * its text is checked once more against `neverPress`.
 *
 * **What is not measured, and why it is safe.** The cookie names and the
 * verification paths come from each platform's public help pages and its own
 * sister apps, not from a signed-in account, since there is none. A wrong
 * cookie name means no session is ever confirmed and every lapse goes to the
 * owner; a verification path these lists miss still ends with the owner,
 * because nothing short of the cookie on the home page is taken as signed in.
 * Both fail towards a person, never towards a second attempt.
 */
const THIRD_PARTY = /facebook|instagram|google|apple|phone|passkey|qr code/i;

export const TIKTOK: MetaSignIn = {
  page: page("tiktok"),
  home: "https://www.tiktok.com/",
  challenge: /\/(login\/(2sv|verify|verification)|verify|verification|2sv|account\/(suspended|banned|locked))(\/|$|\?)/,
  afterSignIn: null,
  signInPath: /^\/login(\/|$|\?)/,
  neverPress: THIRD_PARTY,
  sessionCookie: "sessionid",
  stakes: "TikTok restricts an account that fails repeatedly, and this one carries the owner's name",
};

export const THREADS: MetaSignIn = {
  page: page("threads"),
  home: "https://www.threads.com/",
  challenge: /\/(challenge|checkpoint|login\/two_factor|accounts\/(suspended|disabled|login\/two_factor))(\/|$|\?)/,
  afterSignIn: null,
  signInPath: /^\/(login|accounts\/login)(\/|$|\?)/,
  neverPress: THIRD_PARTY,
  sessionCookie: "sessionid",
  stakes: "Threads signs in with the Instagram account, which locks one that fails repeatedly and carries the owner's name",
};

export const NEXTDOOR: MetaSignIn = {
  page: page("nextdoor"),
  home: "https://nextdoor.com/news_feed/",
  challenge: /\/(login\/(verify|mfa|two_factor|2fa)|verify|verification|mfa|account\/(suspended|disabled|locked)|suspended|deactivated)(\/|$|\?)/,
  afterSignIn: null,
  signInPath: /^\/login(\/|$|\?)/,
  neverPress: THIRD_PARTY,
  sessionCookie: "ndbr_at",
  stakes: "Nextdoor ties an account to the owner's real address, and locks one that fails repeatedly",
};

/** The recipes that type; every other Tier 2 recipe is still the skeleton. */
export const TYPING: ReadonlyMap<string, MetaSignIn> = new Map([
  ["facebook", FACEBOOK],
  ["instagram", INSTAGRAM],
  ["tiktok", TIKTOK],
  ["threads", THREADS],
  ["nextdoor", NEXTDOOR],
]);

for (const page of LOGIN_PAGES) {
  const spec = TYPING.get(page.recipe);
  registerRecipe(spec ? metaSignIn(spec) : skeleton(page));
}
