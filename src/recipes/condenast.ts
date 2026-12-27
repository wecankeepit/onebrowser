/**
 * Condé Nast's "continue with the same account", the manager's ruling of 30 October 2026.
 *
 * At 09:11Z wired's front-page read was sent to id.condenast.com/interaction/<id>/select-account, titled "Select an
 * account": "You're already signed in to WIRED with the email … Would you like to continue with the same account?",
 * one button, "Continue with same account", and reCAPTCHA's invisible badge in the corner. The badge made it a
 * CAPTCHA until the classifier learned better the same day; the page is a sign-in continuation, and the account is
 * still signed in on Condé Nast's side. The manager pressed the button in the live view and wired.com came up signed in.
 *
 * So this recipe presses that one button and nothing else on that page. It types nothing there: no email, no password, no code.
 * Anything other than that page — a password form, a code, a puzzle, a second control — is the owner's in the live view,
 * with where it stopped.
 *
 * **Card FS1 (23 December 2026), the entry.** A lapsed wired.com stays on wired.com: the select-account page comes only from the
 * site's own sign-in link (`/auth/initiate?redirectURL=…&source=VERSO_NAVIGATION`), which is why the 6 December run found "no
 * select-account page" with Condé Nast's session still alive. Measured 23 December on the mini's own `wired` profile, signed out
 * of the site since 21 December, nothing typed: that address, gone to once, lands on `id.condenast.com/interaction/<id>/select-account`,
 * "Select an account", with one `type=submit` "Continue with same account" (`#select-account-continue-with-same-account`) in a
 * `form--select-account-page`, a "Sign in another way" link (never pressed), fides consent buttons, and reCAPTCHA's invisible anchor
 * frame; no password box. So when the home page stays, the recipe reads that link's address from the page (never typed in, and only
 * on the site's own domain), goes to it once, and presses the same button. Only if that lands on something else, and the profile names
 * `account_email` and `account_password`, does it fall through to the password form (`passwordFormSignIn`, whose limits stand: one
 * attempt, stop at a code, a check, a passkey or a page it does not know). The form after the email is not measured.
 *
 * **Measured, by the manager in the live view, 30 October 2026:** the page's path, its title and the button's words.
 * Not measured: the button's markup, so it is found by role and exact name, which is what a person reads.
 */
import type { Page } from "playwright-core";
import { checkRequired, loginRequired, registerRecipe, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { CODE_STEP, NEVER_PRESS } from "./aeon.ts";
import { passwordFormSignIn, sameSiteAddress } from "./password-form.ts";
import { hasPasswordField } from "./typing.ts";

export interface CondeNastContinue {
  /** The site's page that sends a lapsed visit to Condé Nast's account host. */
  readonly home: string;
  /** The site's own sign-in link on `home`, by selector: its address is where a lapsed visit is sent. Param `signin_link`. */
  readonly signInLink?: string;
  /** What only a signed-in page of the site shows (a selector), to confirm the answer. Param `signed_in`. */
  readonly signedIn?: string;
}

/** Wired: the link measured 23 December 2026, the marker its keep-alive's `signed_in_when` is. */
export const WIRED: CondeNastContinue = { home: "https://www.wired.com/", signInLink: 'a[href^="/auth/initiate"]', signedIn: 'a[href="/account/profile"]:visible' };

/** Condé Nast's select-account step, by path: any host, so a fixture can stand in for id.condenast.com. */
export const SELECT_ACCOUNT_PATH = /^\/interaction\/[^/]+\/select-account\/?$/;
const CONTINUE = /^continue with (the )?same account$/i;
/** Boxes a person would type into: none may be on the page this recipe presses. */
const TYPING = 'input:not([type="hidden" i]):not([type="submit" i]):not([type="button" i]):not([type="checkbox" i]):not([type="radio" i]), textarea';

async function onSelectAccount(page: Page, timeoutMs: number): Promise<boolean> {
  return page
    .waitForURL((url) => SELECT_ACCOUNT_PATH.test(url.pathname), { timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

export function condeNastContinue(spec: CondeNastContinue = WIRED, name = "condenast"): Recipe {
  const forOperator = (step: string, detail: string, url: string): RefreshResult =>
    loginRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  /** Card RA1: where the site certainly put a check in the way (see `checkRequired`). */
  const checking = (step: string, detail: string, url: string): RefreshResult =>
    checkRequired(step, `${detail} Finish it in the live view; the daemon will not try again for this lapse.`, url);
  return {
    name,
    // Card FS1: the password form is a way on only where the profile names both; the select-account path needs neither.
    optionalSecrets: ["account_email", "account_password"],
    async run(context: RecipeContext): Promise<RefreshResult> {
      const { page } = context;
      const home = context.params["home"] ?? spec.home;
      // The site's own link is the default only for the site the spec is for; a profile on another home names its own (`signin_link`, `signed_in`).
      const ownHome = context.params["home"] === undefined;
      const signInLink = context.params["signin_link"] ?? (ownHome ? spec.signInLink : undefined);
      const signedIn = context.params["signed_in"] ?? (ownHome ? spec.signedIn : undefined);

      context.step("check");
      await page.goto(home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
      // The account host's redirect lands after the first load; a page that stays is not asking.
      let selecting = await onSelectAccount(page, Math.min(context.stepTimeoutMs, 8_000));
      if (!selecting && signInLink && !(await hasPasswordField(page))) {
        // Card FS1: the page stayed, which is a site that waits to be asked: ask it the way a visitor does, through its own sign-in link, once.
        const links = page.locator(signInLink);
        const href = (await links.count().catch(() => 0)) > 0 ? await links.first().getAttribute("href", { timeout: 4_000 }).catch(() => null) : null;
        const entry = href ? sameSiteAddress(href, page.url(), home) : null;
        if (entry) {
          context.step("entry");
          await page.goto(entry, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
          selecting = await onSelectAccount(page, Math.min(context.stepTimeoutMs, 8_000));
          if (!selecting) {
            const email = context.secrets["account_email"] ?? "";
            const pass = context.secrets["account_password"] ?? "";
            // Not the select-account page, so Condé Nast's own session is gone too: its form, if both names are there and the site's marker is known.
            if (email && pass && signedIn) {
              return passwordFormSignIn({ name, site: "Condé Nast", home, signIn: home, signInLink, signedIn: /(?!)/, signedInSelector: signedIn, invisibleRecaptcha: true }).run(context);
            }
          }
        }
      }
      if (!selecting) {
        if (await hasPasswordField(page)) {
          return forOperator("check", `Condé Nast asked for a password (${page.url()}), not to continue an account; this recipe never types one.`, page.url());
        }
        // Nothing was pressed, so nothing was fixed: a page that stays is a lapse still open, not a success (6 December 2026).
        // wired's keep-alive found it signed out, the recipe said ok, and the run closed the challenge.
        const stayed = new URL(page.url());
        return forOperator("check", `no select-account page: ${home} stayed at ${stayed.host}${stayed.pathname}; nothing was pressed, so the sign-in is still open.`, page.url());
      }

      context.step("select-account");
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
      const at = page.url();
      const seen = context.classify({ requested_url: home, final_url: at, title: await page.title().catch(() => ""), html: await page.content().catch(() => ""), status: 200, headers: {} });
      if (seen && seen.kind !== "login") {
        return checking("select-account", `the select-account page has a ${seen.kind} on it (${seen.reason}); this daemon does not answer one.`, at);
      }
      if ((await hasPasswordField(page)) || (await page.locator(CODE_STEP).count().catch(() => 0)) > 0) {
        return forOperator("select-account", "the select-account page asks for a password or a code; this recipe types nothing.", at);
      }
      const boxes = await page.locator(TYPING).filter({ visible: true }).count().catch(() => 0);
      if (boxes > 0) return forOperator("select-account", `the select-account page has ${boxes} box(es) to type in; this recipe types nothing.`, at);
      const button = page.getByRole("button", { name: CONTINUE });
      const count = await button.count().catch(() => 0);
      if (count !== 1) return forOperator("select-account", `found ${count} controls reading "Continue with same account", not one.`, at);
      const words = `${await button.getAttribute("aria-label").catch(() => "")} ${await button.innerText().catch(() => "")}`.trim();
      const other = NEVER_PRESS.exec(words);
      if (other) return forOperator("select-account", `the control reads "${words}", which mentions ${other[0]}, and that one is never pressed.`, at);

      // One press. There is no second, here or anywhere below.
      await button.click({ timeout: context.stepTimeoutMs });

      context.step("answer");
      const left = await page
        .waitForURL((url) => !SELECT_ACCOUNT_PATH.test(url.pathname), { timeout: context.stepTimeoutMs })
        .then(() => true)
        .catch(() => false);
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
      const landed = page.url();
      if (!left) return forOperator("answer", `the select-account page was still there after "Continue with same account" (${landed}).`, landed);
      if (await hasPasswordField(page)) {
        return forOperator("answer", `"Continue with same account" led to a password form (${landed}); this recipe never types one.`, landed);
      }
      const after = context.classify({ requested_url: at, final_url: landed, title: await page.title().catch(() => ""), html: await page.content().catch(() => ""), status: 200, headers: {} });
      if (after) return checking("answer", `"Continue with same account" led to ${landed}, which reads as a ${after.kind} (${after.reason}).`, landed);
      const where = new URL(landed);
      const arrived = `continued as the same account on Condé Nast's select-account page; landed on ${where.host}${where.pathname}`;
      if (!signedIn) return { ok: true, detail: arrived };
      // Card FS1: said on the site's own page, not trusted where it landed (6 December: a recipe's ok closes the lapse's card).
      await page.goto(home, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs }).catch(() => {});
      const shown = await page.locator(signedIn).first().waitFor({ state: "attached", timeout: Math.min(context.stepTimeoutMs, 8_000) }).then(() => true).catch(() => false);
      if (!shown) return forOperator("answer", `${arrived}, but ${home} shows no ${signedIn}, so the site did not take it as a sign-in.`, page.url());
      return { ok: true, detail: `${arrived}; ${new URL(home).host} shows ${signedIn}` };
    },
  };
}

registerRecipe(condeNastContinue());
