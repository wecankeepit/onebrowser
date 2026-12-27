/**
 * Aeon's sign-in, M32 (5 October 2026): the owner's account, an email and a password (no code), one attempt per lapse, like
 * `metaSignIn`; anything else is the owner's in the live view.
 *
 * **Measured on anon, 5 October 2026, nothing typed.** aeon.co's header carries
 * a button reading exactly SIGN IN; pressing it goes to
 * account.aeonmedia.co/sign-in?site=aeon, which shows one email box
 * (`input[type="email"][name="email"]`) and one control reading exactly
 * Continue. The step after Continue cannot be seen without submitting an
 * address, so it is not claimed: this recipe types the password only if a
 * password box appears, and hands over on a code, an emailed link or anything
 * else it does not recognise.
 *
 * **Signed in** is read on aeon.co: no visible control reading exactly SIGN IN.
 * That is the signed-out page's own marker, measured; the signed-in page has not
 * been seen, so a layout that drops the button reads as signed in. That fails
 * towards no attempt rather than a second one, and Aeon's essays are public, so
 * the front page still reads.
 */
import { checkInsteadOfField } from "./check-frame.ts";
import type { Locator, Page } from "playwright-core";
import { checkRequired, loginRequired, registerRecipe, stepFailed, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { fillChecked, settleBeforeSubmit } from "./typing.ts";

export interface AeonSignIn {
  /** The page whose header says SIGN IN when signed out. */
  readonly home: string;
  /** The account host's sign-in page for this site. */
  readonly signIn: string;
  readonly email: string;
  readonly password: string;
  /** The first page's control, by its exact name. */
  readonly continueLabel: string;
  /** The header's sign-in control, by its exact name. */
  readonly signedOutMarker: string;
}

export const AEON: AeonSignIn = {
  home: "https://aeon.co/",
  signIn: "https://account.aeonmedia.co/sign-in?site=aeon",
  email: 'input[type="email"][name="email"]',
  password: 'input[type="password"]',
  continueLabel: "Continue",
  signedOutMarker: "SIGN IN",
};

const STAKES = "Aeon's account is the owner's, and a run of failed sign-ins can lock it";
/** A control on either page that is another way in: never pressed. */
export const NEVER_PRESS = /google|apple|facebook|magic|link|code|passkey|create|register|sign up/i;
/** A step that wants something this recipe does not have. */
export const CODE_STEP = 'input[autocomplete="one-time-code"],input[name*="code" i],input[inputmode="numeric"]';
export const EMAILED = /check your (e-?mail|inbox)|we(’|')ve sent|we sent (you )?(a|an) (link|code|e-?mail)|sign-in link/i;

export async function visible(page: Page, selector: string, timeoutMs: number): Promise<boolean> {
  if (page.isClosed()) return false;
  return page
    .locator(selector)
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

async function signedOut(page: Page, spec: AeonSignIn): Promise<boolean> {
  const marker = page.getByRole("button", { name: spec.signedOutMarker, exact: true }).or(page.getByRole("link", { name: spec.signedOutMarker, exact: true }));
  return marker
    .first()
    .waitFor({ state: "visible", timeout: 4_000 })
    .then(() => true)
    .catch(() => false);
}

/** The one control: exactly one, and never another way in. */
async function control(scope: Locator | Page, name: string | null): Promise<Locator | string> {
  const found = name ? scope.getByRole("button", { name, exact: true }) : scope.locator('button[type="submit"]');
  const count = await found.count().catch(() => 0);
  if (count !== 1) return `found ${count} controls${name ? ` named exactly "${name}"` : " to submit"}, not one`;
  const text = `${await found.getAttribute("aria-label").catch(() => "")} ${await found.innerText().catch(() => "")}`;
  const other = NEVER_PRESS.exec(text);
  if (other) return `the control reads "${text.trim()}", which mentions ${other[0]}, and that one is never pressed`;
  return found;
}

export async function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
}

export function aeonSignIn(spec: AeonSignIn = AEON): Recipe {
  const forOperator = (step: string, detail: string, url: string): RefreshResult =>
    loginRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  /** Card RA1: where the site certainly put a check in the way (see `checkRequired`). */
  const checking = (step: string, detail: string, url: string): RefreshResult =>
    checkRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  return {
    name: "aeon",
    requiredSecrets: ["account_email", "account_password"],
    async run(context: RecipeContext): Promise<RefreshResult> {
      const { page, secrets } = context;
      const email = secrets["account_email"] ?? "";
      const pass = secrets["account_password"] ?? "";

      context.step("check");
      await page.goto(spec.home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await signedOut(page, spec))) return { ok: true, detail: "already signed in; the session was not lapsed after all" };

      context.step("email");
      await page.goto(spec.signIn, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await visible(page, spec.email, context.stepTimeoutMs))) {
        return (await checkInsteadOfField(page, "email", "Aeon")) ?? forOperator("email", `Aeon's sign-in page offered no email box (${page.url()}).`, page.url());
      }
      const emailBox = page.locator(spec.email).first();
      const next = await control(page, spec.continueLabel);
      if (typeof next === "string") return forOperator("email", `not submitting: ${next}.`, page.url());
      const badEmail = await fillChecked(emailBox, email, "email", STAKES);
      if (badEmail) return stepFailed("email", badEmail, page.url());
      const disturbedEmail = await settleBeforeSubmit(context, page, next, [[emailBox, email, "email"]], STAKES);
      if (disturbedEmail) return stepFailed("email", disturbedEmail, page.url());
      await next.click({ timeout: context.stepTimeoutMs });

      context.step("password");
      const asked = await Promise.race([
        visible(page, spec.password, context.stepTimeoutMs).then((shown) => (shown ? "password" : "nothing")),
        visible(page, CODE_STEP, context.stepTimeoutMs).then((shown) => (shown ? "code" : "nothing")),
      ]);
      // A password page may offer "email me a link instead"; only without a password box is that the step.
      if (asked === "code" || (asked !== "password" && EMAILED.test(await bodyText(page)))) {
        return checking("password", `Aeon asked for a code or sent a sign-in link (${page.url()}); nothing here reads one.`, page.url());
      }
      if (asked !== "password") {
        return forOperator("password", `no password box came after Continue (${page.url()}); Aeon wants something this recipe does not recognise.`, page.url());
      }
      const passwordBox = page.locator(spec.password).first();
      const form = page.locator(`form:has(${spec.password})`);
      const submit = await control((await form.count()) === 1 ? form : page, null);
      if (typeof submit === "string") return forOperator("password", `not submitting: ${submit}.`, page.url());
      const badPassword = await fillChecked(passwordBox, pass, "password", STAKES);
      if (badPassword) return stepFailed("password", badPassword, page.url());
      const disturbed = await settleBeforeSubmit(context, page, submit, [[passwordBox, pass, "password"]], STAKES);
      if (disturbed) return stepFailed("password", disturbed, page.url());

      // One attempt. There is no second, here or anywhere above.
      await submit.click({ timeout: context.stepTimeoutMs });

      context.step("answer");
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
      // A rejected password stays put; a session leaves. Give it the step's time to leave.
      const left = await page
        .waitForURL((url) => !url.pathname.startsWith(new URL(spec.signIn).pathname), { timeout: context.stepTimeoutMs })
        .then(() => true)
        .catch(() => false);
      const landed = page.url();
      if (await visible(page, CODE_STEP, 2_000)) {
        return checking("answer", `Aeon is asking for a code (${landed}); nothing here reads one.`, landed);
      }
      const seen = context.classify({
        requested_url: spec.signIn,
        final_url: landed,
        title: await page.title().catch(() => ""),
        html: await page.content().catch(() => ""),
        status: 200,
        headers: {},
      });
      if (seen && (seen.kind === "captcha" || seen.kind === "cf_challenge" || seen.kind === "rate_limit")) {
        return checking("answer", `Aeon put a ${seen.kind} in front of the sign-in (${landed}); this daemon does not answer one.`, landed);
      }
      if (!left || (await visible(page, spec.password, 2_000))) {
        return forOperator(
          "answer",
          `the sign-in page was still there after submitting (${landed}): the password in .env may have been rejected, or Aeon wants something this recipe does not recognise.`,
          landed,
        );
      }

      // Confirm on aeon.co rather than trust where it landed.
      await page.goto(spec.home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await signedOut(page, spec))) return { ok: true, detail: `signed in; ${landed} and then aeon.co without SIGN IN` };
      return forOperator("answer", `the sign-in was submitted and landed on ${landed}, but aeon.co still says SIGN IN.`, page.url());
    },
  };
}

registerRecipe(aeonSignIn());
