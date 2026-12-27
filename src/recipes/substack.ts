/**
 * Substack's sign-in, M32 (8) (9 October 2026): the owner's reader account
 * for their inbox, an email and Substack's own password (never a Google one),
 * one attempt per lapse, on the aeon pattern; anything else is the owner's
 * in the live view.
 *
 * **Measured signed out, 9 October 2026, on a scratch profile, nothing typed.**
 * substack.com/sign-in is headed "Sign in to Substack" and shows one email box
 * (`input[type="email"][name="email"]`, autocomplete email) and one submit
 * control reading exactly Continue, which on its own would email a sign-in
 * link. A link reading exactly "Sign in with password" reveals, on the same
 * page, one password box (`input[type="password"][name="password"]`,
 * autocomplete current-password); the same Continue then submits both. Beside
 * them: Back, "Show password", "Set a new password", "Sign in with email" and
 * "Create an account" — none of them ever pressed.
 *
 * **Signed out** is read on substack.com/inbox: signed out, it draws a sample
 * feed behind a dialog whose heading (an h2) reads exactly "Sign in to
 * Substack". No such dialog is signed in; the signed-in inbox has not been
 * seen, so a slow page that never draws the dialog reads as signed in, which
 * fails towards no attempt rather than a second one.
 *
 * **Typing only on the sign-in form, judged by its boxes** (the WSJ lesson of
 * 6 October 2026): before the email and again before the password, the page
 * must be headed "Sign in to Substack" and its visible boxes must be exactly
 * one email box and, once revealed, one password box — nothing for a name,
 * nothing else to type in. Any other page stops the run, having typed nothing.
 */
import { checkInsteadOfField } from "./check-frame.ts";
import type { Locator, Page } from "playwright-core";
import { checkRequired, loginRequired, registerRecipe, stepFailed, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { fillChecked, settleBeforeSubmit } from "./typing.ts";

export interface SubstackSignIn {
  /** The inbox, which shows the sign-in dialog when signed out. */
  readonly inbox: string;
  readonly signIn: string;
  readonly email: string;
  readonly password: string;
  /** The sign-in page's heading, and the signed-out dialog's. */
  readonly heading: string;
  /** The link that reveals the password box, by its exact words. */
  readonly passwordPath: string;
  /** The one submit control, by its exact words. */
  readonly continueLabel: string;
}

export const SUBSTACK: SubstackSignIn = {
  inbox: "https://substack.com/inbox",
  signIn: "https://substack.com/sign-in",
  email: 'input[type="email"][name="email"]',
  password: 'input[type="password"][name="password"]',
  heading: "Sign in to Substack",
  passwordPath: "Sign in with password",
  continueLabel: "Continue",
};

const STAKES = "the Substack account is the owner's, and a run of failed sign-ins can lock it";
/** A control that is another way in, or makes an account: never pressed. */
const NEVER_PRESS = /google|apple|facebook|magic|link|code|passkey|create|register|sign up|with email|new password/i;
const CODE_STEP = 'input[autocomplete="one-time-code"],input[name*="code" i],input[inputmode="numeric"]';
const EMAILED = /check your (e-?mail|inbox)|we(’|')ve sent|we sent (you )?(a|an) (link|code|e-?mail)|sign-in link|magic link/i;
const REJECTED = /incorrect|invalid|wrong|does(n’t|n't| not) match|not recogni[sz]ed|try again|too many/i;

async function visible(page: Page, selector: string, timeoutMs: number): Promise<boolean> {
  if (page.isClosed()) return false;
  return page
    .locator(selector)
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

/** The signed-out inbox's dialog, given the page's render time to draw. */
async function signedOut(page: Page, spec: SubstackSignIn, timeoutMs = 8_000): Promise<boolean> {
  return page
    .locator(`[role="dialog"] h2:text-is("${spec.heading}"), dialog h2:text-is("${spec.heading}")`)
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

/**
 * Is this Substack's sign-in form, and only that? Its heading, and as boxes to
 * type in exactly one email box and `passwords` password boxes. Null when it
 * is; otherwise what it is not.
 */
async function notTheSignInForm(page: Page, spec: SubstackSignIn, passwords: 0 | 1): Promise<string | null> {
  const headed = await page.getByRole("heading", { name: spec.heading, exact: true }).first().isVisible().catch(() => false);
  if (!headed) return `it is not headed "${spec.heading}"`;
  const boxes = await page
    .locator("input, textarea, select")
    .evaluateAll((elements) =>
      elements.flatMap((el) => {
        const type = el.tagName === "INPUT" ? ((el as HTMLInputElement).type || "text").toLowerCase() : el.tagName.toLowerCase();
        if (["hidden", "checkbox", "radio", "submit", "button", "image", "reset"].includes(type)) return [];
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") return [];
        return [type];
      }),
    )
    .catch(() => [] as string[]);
  const emails = boxes.filter((type) => type === "email").length;
  const passwordBoxes = boxes.filter((type) => type === "password").length;
  const other = boxes.filter((type) => type !== "email" && type !== "password");
  if (emails !== 1 || passwordBoxes !== passwords || other.length > 0) {
    return `its boxes are ${boxes.length ? boxes.join(", ") : "none"}, not one email box${passwords ? " and one password box" : ""}`;
  }
  return null;
}

/** Exactly one visible control by its exact words, never another way in. */
async function control(scope: Locator | Page, name: string, roles: readonly ("button" | "link")[]): Promise<Locator | string> {
  const found: Locator[] = [];
  for (const role of roles) {
    const all = scope.getByRole(role, { name, exact: true });
    for (let i = 0; i < (await all.count().catch(() => 0)); i++) {
      if (await all.nth(i).isVisible().catch(() => false)) found.push(all.nth(i));
    }
  }
  if (found.length !== 1) return `found ${found.length} controls reading exactly "${name}", not one`;
  const text = `${await found[0]!.getAttribute("aria-label").catch(() => "")} ${await found[0]!.innerText().catch(() => "")}`;
  const other = name === SUBSTACK.passwordPath ? null : NEVER_PRESS.exec(text);
  if (other) return `the control reads "${text.trim()}", which mentions ${other[0]}, and that one is never pressed`;
  return found[0]!;
}

async function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
}

function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + parsed.pathname;
  } catch {
    return "";
  }
}

export function substackSignIn(spec: SubstackSignIn = SUBSTACK): Recipe {
  const forOperator = (step: string, detail: string, url: string): RefreshResult =>
    loginRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  /** Card RA1: where the site certainly put a check in the way (see `checkRequired`). */
  const checking = (step: string, detail: string, url: string): RefreshResult =>
    checkRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  const signInPath = new URL(spec.signIn).pathname;
  return {
    name: "substack",
    requiredSecrets: ["account_email", "account_password"],
    async run(context: RecipeContext): Promise<RefreshResult> {
      const { page, secrets, logger } = context;
      const email = secrets["account_email"] ?? "";
      const pass = secrets["account_password"] ?? "";

      context.step("check");
      await page.goto(spec.inbox, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await signedOut(page, spec))) return { ok: true, detail: "already signed in; the inbox shows no sign-in dialog" };
      // Before anything is typed: an empty secret is the owner's to fill, not a sign-in to fail.
      if (!email.trim() || !pass) {
        return stepFailed("check", `the ${!email.trim() ? "account_email" : "account_password"} secret is empty (SUBSTACK_${!email.trim() ? "EMAIL" : "PASSWORD"} in .env); nothing was typed`, page.url());
      }

      context.step("sign-in");
      await page.goto(spec.signIn, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await visible(page, spec.email, context.stepTimeoutMs))) {
        return (await checkInsteadOfField(page, "sign-in", "Substack")) ?? forOperator("sign-in", `Substack's sign-in page offered no email box (${pathOf(page.url())}); nothing was typed.`, page.url());
      }
      const first = await notTheSignInForm(page, spec, 0);
      if (first) return forOperator("sign-in", `${pathOf(page.url())} is not the sign-in form (${first}); nothing was typed.`, page.url());
      // The password path, revealed before anything is typed: Continue alone would email a link.
      const path = await control(page, spec.passwordPath, ["link", "button"]);
      if (typeof path === "string") return forOperator("sign-in", `no single way to sign in with a password: ${path}; nothing was typed.`, page.url());
      await path.click({ timeout: context.stepTimeoutMs });
      if (!(await visible(page, spec.password, context.stepTimeoutMs))) {
        const said = EMAILED.exec(await bodyText(page));
        return forOperator(
          "sign-in",
          said
            ? `Substack offers only an emailed sign-in link here ("${said[0]}"); nothing here reads one, and nothing was typed.`
            : `no password box came after "${spec.passwordPath}" (${pathOf(page.url())}); nothing was typed.`,
          page.url(),
        );
      }
      const second = await notTheSignInForm(page, spec, 1);
      if (second) return forOperator("sign-in", `${pathOf(page.url())} is not the sign-in form once the password box came (${second}); nothing was typed.`, page.url());
      const emailBox = page.locator(spec.email).first();
      const passwordBox = page.locator(spec.password).first();
      const form = page.locator(`form:has(${spec.password})`);
      const submit = await control((await form.count()) === 1 ? form : page, spec.continueLabel, ["button"]);
      if (typeof submit === "string") return forOperator("sign-in", `not submitting: ${submit}; nothing was typed.`, page.url());

      logger.info({ step: "sign-in", page: pathOf(page.url()) }, "Substack's sign-in form, its boxes one email and one password: typing them");
      const badEmail = await fillChecked(emailBox, email, "email", STAKES);
      if (badEmail) return stepFailed("sign-in", badEmail, page.url());
      const badPassword = await fillChecked(passwordBox, pass, "password", STAKES);
      if (badPassword) return stepFailed("sign-in", badPassword, page.url());
      const disturbed = await settleBeforeSubmit(context, page, submit, [[emailBox, email, "email"], [passwordBox, pass, "password"]], STAKES);
      if (disturbed) return stepFailed("sign-in", disturbed, page.url());

      // One attempt. There is no second, here or anywhere above.
      await submit.click({ timeout: context.stepTimeoutMs });

      context.step("answer");
      const deadline = Date.now() + context.stepTimeoutMs;
      let left = false;
      while (Date.now() < deadline) {
        if (await page.locator(CODE_STEP).first().isVisible().catch(() => false)) {
          return checking("answer", `Substack is asking for a code (${pathOf(page.url())}); nothing here reads one.`, page.url());
        }
        let path: string;
        try {
          path = new URL(page.url()).pathname;
        } catch {
          path = signInPath;
        }
        if (!path.startsWith(signInPath)) {
          left = true;
          break;
        }
        const text = await bodyText(page);
        const emailed = EMAILED.exec(text);
        if (emailed) return checking("answer", `Substack sent a sign-in link instead ("${emailed[0]}"); nothing here reads one.`, page.url());
        const rejected = (await page.locator(spec.password).first().isVisible().catch(() => false)) ? REJECTED.exec(text) : null;
        if (rejected) return forOperator("answer", `Substack did not accept that email and password ("${rejected[0]}"); not trying again.`, page.url());
        await page.waitForTimeout(300);
      }
      const landed = page.url();
      const seen = context.classify({
        requested_url: spec.signIn,
        final_url: landed,
        title: await page.title().catch(() => ""),
        html: await page.content().catch(() => ""),
        status: 200,
        headers: {},
      });
      if (seen && (seen.kind === "captcha" || seen.kind === "cf_challenge" || seen.kind === "rate_limit")) {
        return checking("answer", `Substack put a ${seen.kind} in front of the sign-in (${pathOf(landed)}); this daemon does not answer one.`, landed);
      }
      if (!left) {
        return forOperator("answer", `the sign-in page was still there after submitting (${pathOf(landed)}), without saying why: the password in .env may have been rejected, or Substack wants something this recipe does not recognise.`, landed);
      }

      // Confirm on the inbox rather than trust where it landed.
      await page.goto(spec.inbox, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      if (!(await signedOut(page, spec))) return { ok: true, detail: `signed in; landed on ${pathOf(landed)}, and the inbox shows no sign-in dialog` };
      return forOperator("answer", `the sign-in was submitted and landed on ${pathOf(landed)}, but the inbox still shows "${spec.heading}".`, page.url());
    },
  };
}

registerRecipe(substackSignIn());
