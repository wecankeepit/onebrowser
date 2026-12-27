/**
 * New York Times access through a Prince George's County library card.
 *
 * The sequence, as the owner does it by hand:
 *
 *   1. Sign in to the library catalog with a card number and a password.
 *   2. Open the library's news page, which lists the papers it unlocks.
 *   3. Follow the New York Times card to a redeem page with a code prefilled.
 *   4. Press REDEEM, and read the expiry off the confirmation.
 *
 * Access lasts 72 hours, so this runs again before it lapses.
 *
 * Two things are deliberately not assumed, because the owner's screenshots
 * cannot settle them: whether the news page has its own login, and whether
 * nytimes.com wants its own account signed in before it will redeem. Either
 * one shows up as a login page, and a login page at any step stops the run and
 * asks the owner rather than guessing.
 *
 * The New York Times card opens in a new tab: on the live page it is
 * `href="https://nytimes.com/subscription/redeem?gift_code=..." target="_blank"`.
 * A modern browser gives such a tab no opener, so it never reaches the opening
 * page as a popup, and waiting for one only wastes the wait — which is what the
 * second live run, on 6 September 2026, showed. The run follows the card's href
 * itself instead, with the news page as the referrer. That is the same request
 * the browser would make, without depending on how a tab is reported.
 *
 * Selectors are tried in order from most specific to most general, and every
 * step fails by name rather than by timeout wherever that is possible: "stopped
 * at news-suite: no New York Times link" is something an owner can act on,
 * and a thirty-second timeout is not.
 */
import { checkInsteadOfField } from "./check-frame.ts";
import type { Locator, Page, Response } from "playwright-core";
import type { Classification } from "../challenge/classify.ts";
import { parseExpiry } from "./expiry.ts";
import {
  blocked,
  HAND_OFF_NOT_TOLD,
  PRESS_NOT_TOLD,
  pressedWords,
  loginRequired,
  redactUrl,
  registerRecipe,
  couldNotOpen,
  stepFailed,
  type Recipe,
  type RecipeContext,
  type RefreshResult,
} from "./index.ts";
import {
  fillChecked,
  hasPasswordField,
  PASSWORD_FIELD,
  passwordFields,
  settleBeforeSubmit,
} from "./typing.ts";

/**
 * What a wrong submission costs here, in this site's own terms. Passed to the
 * shared typing helpers so their refusals say why stopping was worth it.
 */
const STAKES = "the library allows five attempts before it locks the card";

const CARD_FIELDS = [
  "#textboxBarcodeUsername",
  'input[name*="barcode" i]',
  'input[id*="barcode" i]',
  'input[name*="card" i]',
  'input[id*="card" i]',
  'input[name*="username" i]',
  'input[type="text"]:visible',
];

const SUBMIT_BUTTONS = [
  'input[type="submit"][value*="log in" i]',
  'button:has-text("Log In")',
  'button[type="submit"]',
  'input[type="submit"]',
];

const EMAIL_FIELDS = [
  'input[type="email"]',
  'input[name="email" i]',
  'input[id="email" i]',
  'input[name*="email" i]',
  'input[autocomplete="username"]',
];

const CONTINUE_BUTTONS = [
  'button:has-text("Continue")',
  'button[type="submit"]',
  'input[type="submit"]',
  'button:has-text("Next")',
];

const NYT_SUBMIT_BUTTONS = [
  'button:has-text("Log in")',
  'button:has-text("Sign in")',
  'button[type="submit"]',
  'input[type="submit"]',
];

const REDEEM_BUTTONS = [
  'button:has-text("REDEEM")',
  '[data-testid*="redeem" i]',
  'input[type="submit"][value*="redeem" i]',
  'a:has-text("REDEEM")',
];

const NYT_LINKS = [
  'a:has-text("New York Times")',
  'a[href*="nytimes" i]',
  '*:has-text("New York Times") a',
];

const LOGIN_ERRORS = /invalid|incorrect|not\s+recognized|try\s+again|unable\s+to\s+log/i;

/** What the New York Times says when it will not let you in. */
const NYT_LOGIN_ERRORS =
  /(incorrect|invalid|does\s+not\s+match|doesn'?t\s+match|could\s*n'?o?t\s+find|no\s+account|try\s+again)/i;


/**
 * The access is already on. Signing in to the New York Times can finish the
 * redemption by itself — the login's redirect carries the code — so a run can
 * arrive to find the thing it came to do already done. That is a success, not a
 * page that failed to confirm.
 *
 * "This code has already been redeemed" is the same news in the site's least
 * encouraging words. Run 10 on 6 September 2026 met it, and it meant run 9 had
 * succeeded: the sign-in went through, its redirect carried the code, and the
 * redemption completed while the run was busy reporting a failure. A spent code
 * is what a redeemed code looks like afterwards.
 */
const ALREADY_ACTIVE =
  /(already\s+(have|has|been)\s+[^.]{0,40}\b(access|activated|subscription)|access\s+is\s+already\s+active|you\s+already\s+have|already\s+been\s+redeemed|code\s+already\s+redeemed)/i;

/** The words that mean it worked, either way round. */
const ACTIVATED = /successfully\s+activated/i;

/** Only bounds the wait for a tab a scripted card opens; a tab opens at once. */
const TAB_WAIT_MS = 5_000;

/** How long REDEEM gets to do something visible before the run gives up on it. */
const REDEEM_SETTLE_MS = 15_000;

/**
 * Watch a page until it says something, after the redeem is pressed.
 *
 * "Has the page finished?" has no general answer, and every guess that suggests
 * itself is wrong here. A load event fires before a page that renders in the
 * browser has said anything. "The body has some text in it" is true of a
 * footer-only shell and false of a one-line confirmation. And a single look,
 * however well timed, is a look at one hop of several: redeeming bounces from
 * the redeem page to an activate-access page to myaccount.nytimes.com/auth/
 * login, and run 8 on 6 September 2026 asked the classifier once, at the first
 * change. It answered "nothing unusual", correctly, about a URL nobody cared
 * about — and the run then waited fifteen seconds for a password field on a
 * sign-in that asks for an email first.
 *
 * So: wait for one of the three things that actually end the wait, and ask
 * again at every hop.
 */
async function watchAfterRedeem(
  context: RecipeContext,
  page: Page,
  requestedUrl: string,
  timeoutMs: number,
): Promise<{ answer: "activated" | "login" | null; blocked: Classification | null }> {
  const deadline = Date.now() + timeoutMs;
  let lastSeenUrl = "";

  while (Date.now() < deadline) {
    // Only on a hop: a snapshot copies the whole document, and the URL is what
    // changes while a redemption is being handed along.
    const url = page.url();
    if (url !== lastSeenUrl) {
      lastSeenUrl = url;
      const seen = context.classify(await snapshotOf(page, requestedUrl, null));
      if (seen?.kind === "login") return { answer: "login", blocked: null };
      if (seen) return { answer: null, blocked: seen };
    }

    if ((await passwordFields(page)) > 0) {
      return { answer: "login", blocked: null };
    }

    const text = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    if (ACTIVATED.test(text) || ALREADY_ACTIVE.test(text)) {
      return { answer: "activated", blocked: null };
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { answer: null, blocked: null };
}

/** What was clicked, for a failure that has to be acted on by someone else. */
async function describeControl(locator: Locator): Promise<string> {
  return locator
    .evaluate((node) => {
      const el = node as HTMLElement;
      const type = el.getAttribute("type");
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      return `<${el.tagName.toLowerCase()}${type ? ` type="${type}"` : ""}>${text ? ` "${text}"` : ""}`;
    })
    .catch(() => "the REDEEM control");
}

/**
 * How a link is described in a failure message. The query string is dropped
 * except for the presence of a gift code: which code was on the page is not
 * something an event needs to carry.
 */
function describeLink(href: string | null, target: string | null, base: string): string {
  if (!href) return "the link had no href";
  let shown = href;
  try {
    const url = new URL(href, base);
    shown = url.origin + url.pathname + (url.searchParams.get("gift_code") ? "?gift_code=..." : "");
  } catch {
    /* an href that is not a URL is worth showing as it is */
  }
  return `href="${shown}"${target ? ` target="${target}"` : ""}`;
}

/** The first of these that is actually on the page, or null. */
async function firstVisible(page: Page, selectors: readonly string[]): Promise<Locator | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) {
      return locator;
    }
  }
  return null;
}


/** Everything the classifier needs, from a page that has already loaded. */
async function snapshotOf(
  page: Page,
  requestedUrl: string,
  response: Response | null,
): Promise<Parameters<RecipeContext["classify"]>[0]> {
  return {
    requested_url: requestedUrl,
    final_url: page.url(),
    title: await page.title().catch(() => ""),
    html: await page.content().catch(() => ""),
    status: response?.status() ?? null,
    headers: response?.headers() ?? {},
  };
}

/** Go somewhere and stop the run if what came back is a challenge. */
async function visit(
  context: RecipeContext,
  url: string,
  step: string,
): Promise<RefreshResult | null> {
  let response: Response | null = null;
  try {
    response = await context.page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: context.stepTimeoutMs,
    });
  } catch (error) {
    return couldNotOpen(step, url, error);
  }

  const classification = context.classify(await snapshotOf(context.page, url, response));
  if (classification && classification.kind !== "login") {
    return blocked(step, classification.kind, classification.reason);
  }
  return null;
}

/**
 * Sign in to the New York Times, at most once.
 *
 * The form asks for an email and a Continue, and only then a password — though
 * it sometimes shows both at once, and sometimes offers no password at all
 * because the account is a Google one. Each of those is a different answer for
 * the owner, so they are told apart rather than collapsed into "login
 * failed".
 *
 * There is no retry here and there must not be one. The same discipline as the
 * library's login: one attempt, and whatever comes back is the answer.
 */
async function signInToNyt(
  context: RecipeContext,
  page: Page,
): Promise<{ ok: true } | { ok: false; detail: string; check?: RefreshResult }> {
  const { secrets, logger } = context;
  const email = secrets["nyt_email"];
  const password = secrets["nyt_password"];
  if (!email || !password) {
    return {
      ok: false,
      detail:
        "no nyt_email and nyt_password in .env, so this one is yours: sign in through the live view, on the tab this run left open, and the session will persist",
    };
  }

  const emailField = await firstVisible(page, EMAIL_FIELDS);
  if (!emailField) {
    // Card LS1: a bot check standing on a page with no field is a check (a captcha card), not a login.
    const check = await checkInsteadOfField(page, "nyt-login", "the New York Times");
    return { ok: false, detail: "the sign-in form has no email field this run could fill", ...(check ? { check } : {}) };
  }

  logger.info({ step: "nyt-login" }, "signing in to the New York Times");
  const badEmail = await fillChecked(emailField, email, "email", STAKES);
  if (badEmail) return { ok: false, detail: badEmail };

  // The password may already be on screen; if it is not, Continue is what
  // brings it, and the page swaps it in without navigating.
  const passwordField = page.locator(PASSWORD_FIELD).first();
  if ((await passwordField.count()) === 0) {
    const proceed = await firstVisible(page, CONTINUE_BUTTONS);
    if (!proceed) {
      return { ok: false, detail: "the sign-in form has no Continue control this run could press" };
    }
    await proceed.click({ timeout: context.stepTimeoutMs });
    await passwordField
      .waitFor({ state: "visible", timeout: Math.min(context.stepTimeoutMs, 10_000) })
      .catch(() => {});
  }

  if ((await passwordField.count()) === 0) {
    // No password, ever: the account signs in through Google, and a Google
    // round trip is the owner's to make, not this run's.
    const check = await checkInsteadOfField(page, "nyt-login", "the New York Times");
    return {
      ok: false,
      detail:
        "the New York Times offered no password field, which means this account signs in through Google; that round trip is yours to make on the live view",
      ...(check ? { check } : {}),
    };
  }

  const badPassword = await fillChecked(passwordField, password, "password", STAKES);
  if (badPassword) return { ok: false, detail: badPassword };
  const submit = await firstVisible(page, NYT_SUBMIT_BUTTONS);
  if (!submit) {
    const check = await checkInsteadOfField(page, "nyt-login", "the New York Times");
    return { ok: false, detail: "the sign-in form has no submit control this run could press", ...(check ? { check } : {}) };
  }

  const disturbed = await settleBeforeSubmit(
    context,
    page,
    submit,
    [[passwordField, password, "password"]],
    STAKES,
  );
  if (disturbed) return { ok: false, detail: disturbed };

  await submit.click({ timeout: context.stepTimeoutMs });

  // One attempt, and then wait for there to be an answer before reading one.
  // The wait here used to include `waitForLoadState("load")`, which resolves at
  // once on a page that is already loaded — so run 9 on 6 September 2026
  // declared a password rejected 349ms after submitting it, having looked at
  // the form before the site had done anything with it. The answer is the
  // password field going away, or the site saying what was wrong.
  const settleMs = Math.min(context.stepTimeoutMs, REDEEM_SETTLE_MS);
  const deadline = Date.now() + settleMs;
  let saidWhy: string | null = null;

  while (Date.now() < deadline) {
    if ((await passwordFields(page)) === 0) {
      if (page.isClosed()) {
        return { ok: false, detail: "the page went away after the sign-in was submitted" };
      }
      logger.info({ step: "nyt-login" }, "signed in to the New York Times");
      return { ok: true };
    }
    const text = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    const complaint = NYT_LOGIN_ERRORS.exec(text);
    if (complaint) {
      saidWhy = complaint[0];
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return {
    ok: false,
    detail: saidWhy
      ? `the New York Times did not accept that email and password ("${saidWhy}"); not trying again`
      : `the New York Times was still asking for a password ${settleMs / 1000}s after one attempt, without saying why; not trying again`,
  };
}

export const pgcmlsNytimes: Recipe = {
  name: "pgcmls-nytimes",
  requiredSecrets: ["library_card", "library_password"],
  // The access lasts 72 hours (the header's own words).
  passMs: 72 * 3_600_000,
  // Present when the owner has put them in .env; the run signs in itself
  // then, and asks for a hand when they are absent.
  optionalSecrets: ["nyt_email", "nyt_password"],

  async run(context): Promise<RefreshResult> {
    const state = { pressed: false };
    const result = await pgcmlsRun(context, state);
    // Card WR3: the words of a failure at the redeem, the NYT login or the confirmation say whether the REDEEM was pressed: "redeem" fails before the press too.
    if (!result.ok && (result.step === "redeem" || result.step === "confirm" || result.step === "nyt-login")) return pressedWords(result, state.pressed);
    return result;
  },
};

async function pgcmlsRun(context: RecipeContext, state: { pressed: boolean }): Promise<RefreshResult> {
    const { params, secrets, logger } = context;
    // Not `const`: the New York Times card may open a tab, and the rest of the
    // run then happens in that tab. Every step before this one uses
    // `context.page`, which is the same object until the card is clicked.
    let page = context.page;

    const catalogUrl = params["catalog_url"];
    const newsSuiteUrl = params["news_suite_url"];
    if (!catalogUrl || !newsSuiteUrl) {
      return stepFailed("params", "catalog_url and news_suite_url are both required");
    }

    /* ---------- 1. the library catalog ---------- */

    context.step("catalog-login");
    const catalogProblem = await visit(context, catalogUrl, "catalog-login");
    if (catalogProblem) return catalogProblem;

    if (await hasPasswordField(page)) {
      const card = await firstVisible(page, CARD_FIELDS);
      const password = page.locator(PASSWORD_FIELD).first();
      const submit = await firstVisible(page, SUBMIT_BUTTONS);

      if (!card) return stepFailed("catalog-login", "no card number field on the login page");
      if (!submit) return stepFailed("catalog-login", "no Log In button on the login page");

      logger.info({ step: "catalog-login" }, "signing in to the catalog");
      // One attempt. The library locks the account after five failures, so a
      // retry here is the most expensive thing this recipe could do — and so is
      // submitting something that only half arrived in the field.
      const badCard = await fillChecked(card, secrets["library_card"] ?? "", "card number", STAKES);
      if (badCard) return stepFailed("catalog-login", badCard, page.url());
      const badPassword = await fillChecked(
        password,
        secrets["library_password"] ?? "",
        "password",
        STAKES,
      );
      if (badPassword) return stepFailed("catalog-login", badPassword, page.url());

      const disturbed = await settleBeforeSubmit(
        context,
        page,
        submit,
        [
          [card, secrets["library_card"] ?? "", "card number"],
          [password, secrets["library_password"] ?? "", "password"],
        ],
        STAKES,
      );
      if (disturbed) return stepFailed("catalog-login", disturbed, page.url());

      await Promise.all([
        page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {}),
        submit.click({ timeout: context.stepTimeoutMs }),
      ]);
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});

      const after = await snapshotOf(page, catalogUrl, null);
      const classification = context.classify(after);
      if (classification && classification.kind !== "login") {
        return blocked("catalog-login", classification.kind, classification.reason, page.url());
      }
      if (await hasPasswordField(page)) {
        const error = LOGIN_ERRORS.exec(after.html);
        return loginRequired(
          "catalog-login",
          error
            ? `the catalog rejected the card or password ("${error[0]}"); not trying again`
            : "the login form is still on screen after one attempt; not trying again",
          page.url(),
        );
      }
      logger.info({ step: "catalog-login" }, "signed in to the catalog");
    } else {
      logger.info({ step: "catalog-login" }, "already signed in to the catalog");
    }

    /* ---------- 2. the news page ---------- */

    // Card HO1: the news page's own link carries the one-time code, so it is told before that page is opened. A machine that stops from here on
    // leaves no pass that looks due at once.
    if (context.beginsHandOff && !(await context.beginsHandOff())) {
      return { ok: false, reason: "step_failed", step: "news-suite", detail: `${HAND_OFF_NOT_TOLD}; the news page was not opened, no code asked for`, quiet: true };
    }

    context.step("news-suite");
    const newsProblem = await visit(context, newsSuiteUrl, "news-suite");
    if (newsProblem) return newsProblem;

    if (await hasPasswordField(page)) {
      return loginRequired("news-suite", "the news page asked for a login of its own", page.url());
    }

    const nytLink = await firstVisible(page, NYT_LINKS);
    if (!nytLink) {
      return stepFailed("news-suite", "no New York Times link on the news page");
    }

    /* ---------- 3. the redeem page ---------- */

    context.step("redeem");
    const linkHref = await nytLink.getAttribute("href").catch(() => null);
    const linkTarget = await nytLink.getAttribute("target").catch(() => null);
    const clickedFrom = page.url();

    // Following the href is what a click on a link does, and it does not depend
    // on whether the browser answers with a tab, a popup, or a navigation in
    // place. The referrer is set to the page the card was on, because a redeem
    // page is entitled to want one.
    let destination: string | null = null;
    if (linkHref && !/^(javascript|mailto):/i.test(linkHref.trim())) {
      try {
        destination = new URL(linkHref, clickedFrom).toString();
      } catch {
        destination = null;
      }
    }

    try {
      if (destination) {
        logger.info({ step: "redeem" }, "following the New York Times card");
        await page.goto(destination, {
          waitUntil: "domcontentloaded",
          timeout: context.stepTimeoutMs,
          referer: clickedFrom,
        });
      } else {
        // A card with no href of its own is a scripted one, and the only way
        // through it is the click.
        logger.info({ step: "redeem" }, "the card has no link of its own; clicking it");
        const opening = page
          .context()
          .waitForEvent("page", { timeout: TAB_WAIT_MS })
          .catch(() => null);
        await nytLink.click({ timeout: context.stepTimeoutMs });
        await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
        if (page.url() === clickedFrom) {
          const opened = await opening;
          if (opened) {
            page = opened;
            await page
              .waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs })
              .catch(() => {});
          }
        }
      }
    } catch (error) {
      return couldNotOpen("redeem", destination ?? clickedFrom, error, "could not follow the New York Times link");
    }

    const redeemSnapshot = await snapshotOf(page, newsSuiteUrl, null);
    const redeemClassification = context.classify(redeemSnapshot);
    if (redeemClassification && redeemClassification.kind !== "login") {
      return blocked("redeem", redeemClassification.kind, redeemClassification.reason);
    }
    if (await hasPasswordField(page)) {
      // nytimes.com wants its own account. The owner does that once, by hand
      // through the live view, and the session then persists in this profile.
      return loginRequired(
        "nyt-login",
        "the New York Times asked for its own login; sign in once through the live view, on the tab this run left open, and the session will persist",
        page.url(),
      );
    }

    const redeemUrl = new URL(page.url());
    if (!redeemUrl.pathname.includes("/subscription/redeem")) {
      return stepFailed(
        "redeem",
        `the New York Times link led to ${redeemUrl.origin}${redeemUrl.pathname} rather than a redeem page (${describeLink(linkHref, linkTarget, clickedFrom)})`,
      );
    }
    if (!redeemUrl.searchParams.get("gift_code")) {
      return stepFailed("redeem", "the redeem page arrived without a gift code");
    }

    // The page may say the work is already done, in which case there is
    // nothing to press. Read it before looking for a button.
    const onArrival = await page
      .locator("body")
      .innerText()
      .catch(() => redeemSnapshot.html);
    if (ACTIVATED.test(onArrival) || ALREADY_ACTIVE.test(onArrival)) {
      return activated(onArrival, logger, detailFor(onArrival));
    }

    const redeemButton = await firstVisible(page, REDEEM_BUTTONS);
    if (!redeemButton) return stepFailed("redeem", "no REDEEM button on the redeem page");

    const redeemedFrom = page.url();
    const redeemControl = await describeControl(redeemButton);

    // Card WR3: told, and the hold document written, before the control is pressed; a press that cannot be told is not made.
    if (context.pressing && !(await context.pressing())) {
      return { ok: false, reason: "step_failed", step: "redeem", detail: PRESS_NOT_TOLD, quiet: true };
    }
    state.pressed = true;
    logger.info({ step: "redeem", control: redeemControl }, "redeeming the code");
    try {
      await redeemButton.click({ timeout: context.stepTimeoutMs });
    } catch (error) {
      return stepFailed("redeem", `the REDEEM button did not go through: ${(error as Error).message}`);
    }

    // Redeeming may navigate, or it may do its work in the page and ask for a
    // New York Times account first. Reading the page the instant the click
    // returns catches none of that: the third live run, on 6 September 2026,
    // read it 57ms later and saw the button it had just pressed. Wait for
    // whichever answer arrives.
    const settleMs = Math.min(context.stepTimeoutMs, REDEEM_SETTLE_MS);
    const settled = await watchAfterRedeem(context, page, redeemedFrom, settleMs);
    if (settled.blocked) {
      return blocked("redeem", settled.blocked.kind, settled.blocked.reason, page.url());
    }
    const answer = settled.answer;
    // Redacted: a redemption URL carries the code that redeems it, and this
    // line put one in the daemon's log on run 9.
    logger.info(
      { step: "redeem", landed: redactUrl(page.url()), answer: answer ?? "none" },
      "the redeem settled",
    );

    if (answer === "login") {
      // The redirect from a successful sign-in carries the code back, so this
      // is not only a login: it is often the redemption finishing itself.
      context.step("nyt-login");
      const signIn = await signInToNyt(context, page);
      if (!signIn.ok) {
        if (signIn.check) return signIn.check;
        return loginRequired(
          "nyt-login",
          `the New York Times asked for its own login before it would redeem: ${signIn.detail}`,
          page.url(),
        );
      }

      const afterSignIn = await watchAfterRedeem(context, page, redeemedFrom, settleMs);
      if (afterSignIn.answer === "login") {
        // Signed in and asked again. Whatever this is, it is not another
        // attempt's problem.
        return loginRequired(
          "nyt-login",
          "the New York Times asked to sign in again after accepting the password; not trying again",
          page.url(),
        );
      }
    }
    logger.info({ step: "confirm", answer: answer ?? "none" }, "read the page after redeeming");

    /* ---------- 4. the confirmation ---------- */

    context.step("confirm");
    const confirmation = await snapshotOf(page, redeemUrl.toString(), null);
    const confirmationClassification = context.classify(confirmation);
    if (confirmationClassification && confirmationClassification.kind !== "login") {
      return blocked("confirm", confirmationClassification.kind, confirmationClassification.reason, page.url());
    }
    if (await hasPasswordField(page)) {
      return loginRequired(
        "nyt-login",
        "the New York Times asked for its own login at the confirmation step; sign in on the tab this run left open",
        page.url(),
      );
    }

    const text = await page.locator("body").innerText().catch(() => confirmation.html);
    if (ALREADY_ACTIVE.test(text) && !ACTIVATED.test(text)) {
      return activated(text, logger, detailFor(text));
    }
    if (!ACTIVATED.test(text)) {
      const where = new URL(page.url());
      const title = await page.title().catch(() => "");
      return stepFailed(
        "confirm",
        `${where.origin}${where.pathname} did not say the access was activated after pressing ${redeemControl}` +
          `${answer ? `` : ` — and nothing on the page said anything in ${settleMs / 1000}s`}` +
          `${title ? ` [${title}]` : ""}` +
          ` (it said "${text.slice(0, 200).replace(/\s+/g, " ").trim()}")`,
      );
    }

    return activated(text, logger, "activated");
}

/** Which flavour of "already done" the page was saying. */
function detailFor(text: string): string {
  return /redeemed/i.test(text)
    ? "the code had already been redeemed, which is what a redeemed code looks like afterwards"
    : "the access was already active";
}

/**
 * A success, with the expiry if the page gives one. Without it the run still
 * succeeded — the access is on — and `refresh.fallback_every` decides when to
 * come back.
 */
function activated(
  text: string,
  logger: RecipeContext["logger"],
  detail: string,
): RefreshResult {
  const expiresAt = parseExpiry(text);
  if (!expiresAt) {
    logger.warn({ step: "confirm" }, "activated but no expiry date was found on the page");
    return { ok: true, detail: `${detail}; the page did not say when it expires` };
  }
  return { ok: true, expires_at: expiresAt, detail };
}

registerRecipe(pgcmlsNytimes);
