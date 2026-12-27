/**
 * Signing `social-linkedin` back in after its session lapses, M20.
 *
 * The purpose of this project is staying signed in without re-authenticating by
 * hand across devices, and a profile whose session lapses every few weeks is the
 * thing the owner built it to stop doing. So: one attempt, then a person.
 *
 * **This recipe is not scheduled.** It is triggered by the `login` challenge a
 * lapsed session raises, it answers that challenge rather than raising another,
 * and it runs at most once per lapse — see migration 015 and
 * `RunOptions.respondingTo`. There is no retry here and there must never be
 * one: LinkedIn restricts accounts that fail repeatedly, and the account is the
 * owner's real professional identity.
 *
 * **The four ways it gives up are the whole design.** They want opposite things
 * from the owner, and the fourth is the one most likely to be mistaken for
 * the others, because every case ends on a page that is not the one asked for:
 *
 *   a verification code   sent to mail or phone. Nothing here can read one and
 *                         nothing here will try. The owner finishes it.
 *   a passkey             there is nothing to type; they approve it on a device.
 *   a bot check           this daemon does not answer one, whoever is asking.
 *   a wrong password      a credential problem, and it must say so. Telling an
 *                         owner "a wall" sends them to the live view to fix
 *                         something that is not there.
 *
 * Every safeguard around typing lives in `./typing.ts` and is the same code the
 * library recipe uses, rather than a copy: the filled-length check, the focus
 * moved off the field before submitting, the read-back at the last free moment,
 * and the redaction that keeps values out of anything written down.
 */
import { checkInsteadOfField } from "./check-frame.ts";
import type { Locator, Page } from "playwright-core";
import {
  blocked,
  checkRequired,
  loginRequired,
  registerRecipe,
  stepFailed,
  type Recipe,
  type RecipeContext,
  type RefreshResult,
} from "./index.ts";
import { fillChecked, PASSWORD_FIELD, settleBeforeSubmit } from "./typing.ts";

/** What a wrong submission costs here, in this site's own terms. */
const STAKES = "LinkedIn restricts an account that fails repeatedly, and this one carries the owner's name";

/** Where a signed-in session lands, and the page the run checks first. */
const HOME = "https://www.linkedin.com/feed/";

/**
 * The fields, chosen from what the page actually has, M20.
 *
 * The first version of this file selected on `input#username`,
 * `[name="session_key"]` and `button[type="submit"]`, which is what LinkedIn's
 * sign-in used to be and is not what it serves. Captured on 15 September 2026
 * and saved as `test/fixtures/linkedin/login.html`: **no `<form>` element at
 * all**, generated ids (`«R77vusjksop9h9j6»` — React's `useId`), obfuscated
 * class names, and none of `session_key`, `session_password`, `login-submit` or
 * `csrf` anywhere in the document.
 *
 * What it does have is semantic, which is the kind of anchor that survives a
 * redesign: `autocomplete` on the inputs, and an accessible name on the button.
 * `:visible` matters rather than being decoration — the page carries two copies
 * of every field, and `.first()` without it can fill the hidden one.
 */
export const EMAIL_FIELD = 'input[type="email"][autocomplete*="username"]:visible';

/**
 * The control to press, by its accessible name, M20.
 *
 * Three selectors were tried against the real page before this one, and the two
 * that looked right were wrong:
 *
 *   `button[type="submit"]`        0 matches — every button is `type="button"`
 *   `button:text-is("Sign in")`    0 matches — the text is in a `<span>`, and
 *                                    `:text-is` matches the smallest element
 *                                    holding it, which is the span
 *   `button:has-text("Sign in")`   2 matches — **including Sign in with
 *                                    Apple**, which a run must never press
 *
 * The accessible name gets it right for the reason it exists: it is what a
 * screen reader would announce, so it resolves the span's text onto the button,
 * and `exact` keeps the Apple button out. It also solves the duplicate-fields
 * problem for free — the hidden copy is not in the accessibility tree, so this
 * matches one control without asking about visibility at all.
 */
export function submitControl(page: Page): Locator {
  return page.getByRole("button", { name: "Sign in", exact: true });
}

/**
 * A one-time code the site wants from mail or phone.
 *
 * Matched on the field and on LinkedIn's own checkpoint path rather than on
 * prose, for the reason the Google parser learned: wording changes and
 * structure does not. A `checkpoint` URL is LinkedIn saying "something else
 * first" whatever it decides to call it this month.
 */
const CODE_FIELD = [
  'input[name="pin"]',
  'input[autocomplete="one-time-code"]',
  'input[name*="verification" i]',
].join(",");

/** A passkey prompt: WebAuthn, with nothing to type. */
const PASSKEY = ['[data-test-id*="passkey" i]', 'button[aria-label*="passkey" i]'].join(",");

/**
 * The site's own words for a rejected credential.
 *
 * Read from an error container rather than from the whole page, because
 * "password" appears on a sign-in page whether or not anything was wrong with
 * the one submitted.
 *
 * **Unverified against a real rejection, and deliberately broad because of
 * that.** The saved page carries none of these — an error container on a
 * client-rendered page exists only once there is an error to put in it — and
 * seeing one would mean submitting a wrong password to the owner's own
 * account, which costs an attempt at a site that restricts accounts. So this is
 * the one branch of the four whose selector has not been seen working, and the
 * first real rejection is what confirms it. Until then the fall-through below
 * is what catches it, and says so rather than guessing.
 */
export const ERROR_BOX = ['[role="alert"]', "[aria-live]", '[id*="error" i]', '[class*="error" i]'].join(",");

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
 * Which of the four walls this page is, or null if it is none of them.
 *
 * Asked after the submit and only then. Asking earlier would answer about the
 * sign-in page itself, which is the mistake the recipe framework's own header
 * warns about: a navigation is not an answer, only the place one will appear.
 */
/**
 * Which of the four walls this page is, or null if it is none of them.
 *
 * Asked after the submit and only then. Asking earlier would answer about the
 * sign-in page itself, which is the mistake the recipe framework's own header
 * warns about: a navigation is not an answer, only the place one will appear.
 *
 * ## The order, which is the whole design
 *
 * M20's claim is that the four fall-backs want opposite things from the
 * owner, so the one that speaks has to be the one that is actually true.
 * Every rearrangement below was paid for:
 *
 *   1. a one-time-code field   positive and specific
 *   2. a passkey prompt        positive and specific
 *   3. a rejected credential   **before** the checkpoint clause: a wrong
 *                              password can render on a `/checkpoint/` URL, and
 *                              testing the URL first answered "theirs to clear"
 *                              for a password the owner could have fixed
 *   4. a checkpoint URL        LinkedIn saying "something else first"
 *   5. the classifier          **after** all of them. On 15 September it called
 *                              a 2-step verification page a `captcha`, and the
 *                              owner was told to solve a puzzle that was not
 *                              there: it offered a check by text message or another device. §9 is right about pages
 *                              nothing else recognises and wrong about this
 *                              one, so it speaks last
 *
 * Specific before general, and positive before inferred, in both directions.
 */
export async function wallOn(
  page: Page,
  context: Pick<RecipeContext, "classify" | "stepTimeoutMs">,
  snapshot: { url: string; title: string; html: string; text: string },
): Promise<RefreshResult | null> {
  if (await visible(page, CODE_FIELD, 2_000)) {
    return checkRequired(
      "sign-in",
      "LinkedIn wants a verification code sent to your mail or phone. Nothing here can read one, " +
        "so the tab is left open: finish it in the live view.",
      snapshot.url,
    );
  }

  if (await visible(page, PASSKEY, 1_000)) {
    return checkRequired(
      "sign-in",
      "LinkedIn is asking for a passkey. There is nothing to type: approve it on your device.",
      snapshot.url,
    );
  }

  /**
   * The rejected credential, **before** the checkpoint clause.
   *
   * A wrong password can render on a `/checkpoint/` URL — LinkedIn's sign-in
   * posts somewhere under it — and the checkpoint clause tested first answered
   * "LinkedIn sent this to a checkpoint, theirs to clear". That is precisely
   * the wall-instead-of-credential reading this branch exists to prevent, and
   * it would have sent the owner to the live view to fix something that was
   * not there.
   *
   * `count()` before `innerText()`, and not for tidiness: `first().innerText()`
   * on a selector matching nothing waits out the whole locator timeout before
   * throwing, and `ERROR_BOX` matches nothing on every page that is not a
   * rejection. That cost up to thirty seconds of the run's budget on each
   * attempt reaching here, and delayed the owner's notification by the same.
   */
  const boxes = page.locator(ERROR_BOX);
  const complaint =
    (await boxes.count().catch(() => 0)) === 0
      ? ""
      : await boxes
          .first()
          .innerText({ timeout: 2_000 })
          .catch(() => "");
  if (complaint.trim()) {
    return stepFailed(
      "sign-in",
      `LinkedIn rejected the credential: "${complaint.replace(/\s+/g, " ").trim().slice(0, 160)}". ` +
        "That is the password in .env rather than a wall — fix it there and the daemon will try once more.",
      snapshot.url,
    );
  }

  if (/\/checkpoint\//.test(snapshot.url)) {
    return checkRequired(
      "sign-in",
      `LinkedIn sent the sign-in to a checkpoint (${snapshot.url}) — a verification step rather than a ` +
        "puzzle. That is theirs to clear, in the live view.",
      snapshot.url,
    );
  }

  /**
   * And last, the general verdict, for a page none of the above recognised.
   *
   * A bot check is section 9's business as much as this recipe's, and its word
   * is the one the rest of the daemon acts on — but it is a verdict about
   * page *shape*, and a verification step has the same shape as a puzzle. It
   * speaks for what nothing more specific claimed.
   */
  const seen = context.classify({
    requested_url: snapshot.url,
    final_url: snapshot.url,
    title: snapshot.title,
    html: snapshot.html,
    status: 200,
    headers: {},
  });
  if (seen && (seen.kind === "captcha" || seen.kind === "cf_challenge" || seen.kind === "rate_limit")) {
    return blocked(
      "sign-in",
      seen.kind,
      "LinkedIn put a bot check in front of the sign-in, and this daemon does not answer one. " +
        "Open the live view and finish it yourself.",
      snapshot.url,
    );
  }

  return null;
}

const linkedin: Recipe = {
  name: "linkedin",
  requiredSecrets: ["account_email", "account_password"],

  async run(context: RecipeContext): Promise<RefreshResult> {
    const { page, secrets } = context;

    /**
     * Are we actually signed out? The challenge said so, but a challenge can be
     * minutes old and the run is about to type a password.
     */
    context.step("check");
    await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
    /**
     * The URL test decides only whether to *skip* the sign-in as unnecessary.
     * It never decides to type: that is gated below on a **visible password
     * field**, so a healthy session sent through a `/checkpoint/` interstitial
     * falls to `wallOn` and asks the owner rather than typing at a session
     * that had not lapsed. Two facts have to agree before this returns early —
     * the URL is not a sign-in path, and no sign-in field is on the page.
     */
    if (!/\/(login|checkpoint|uas)\b/.test(page.url()) && !(await visible(page, EMAIL_FIELD, 2_000))) {
      return { ok: true, detail: "already signed in; the session was not lapsed after all" };
    }

    context.step("sign-in");
    const emailField = page.locator(EMAIL_FIELD).first();
    const passwordField = page.locator(PASSWORD_FIELD).first();
    if (!(await visible(page, PASSWORD_FIELD, context.stepTimeoutMs))) {
      // No password field on a page that wanted a sign-in: the site is asking
      // for something else, and `wallOn` is the thing that knows what.
      const early = await wallOn(page, context, await snapshotOf(page));
      return (
        early ??
        (await checkInsteadOfField(page, "sign-in", "LinkedIn")) ??
        loginRequired("sign-in", "the sign-in page offered no password field", page.url())
      );
    }

    const email = secrets["account_email"] ?? "";
    const password = secrets["account_password"] ?? "";

    const badEmail = await fillChecked(emailField, email, "email", STAKES);
    if (badEmail) return stepFailed("sign-in", badEmail, page.url());
    const badPassword = await fillChecked(passwordField, password, "password", STAKES);
    if (badPassword) return stepFailed("sign-in", badPassword, page.url());

    const submit = submitControl(page);
    const disturbed = await settleBeforeSubmit(
      context,
      page,
      submit,
      [
        [emailField, email, "email"],
        [passwordField, password, "password"],
      ],
      STAKES,
    );
    if (disturbed) return stepFailed("sign-in", disturbed, page.url());

    // One attempt. There is no second, here or anywhere above.
    await submit.click({ timeout: context.stepTimeoutMs });

    context.step("answer");
    /**
     * Wait for an answer rather than for the click to return. A navigation is
     * not an answer, only the place one will appear — and on this site the
     * answer is one of five things, four of which are walls.
     */
    await page
      .waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs })
      .catch(() => {});
    await page.waitForTimeout(1_500);

    const after = await snapshotOf(page);
    const wall = await wallOn(page, context, after);
    if (wall) return wall;

    /**
     * Signed in is a positive fact, not the absence of a login form. The feed
     * is what a signed-in session lands on, and asking for it again is cheap
     * next to being wrong about whether a credential worked.
     */
    if (/\/feed\b/.test(after.url)) {
      return { ok: true, detail: "signed in; the session landed on the feed" };
    }

    await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
    if (/\/feed\b/.test(page.url()) && !(await visible(page, EMAIL_FIELD, 2_000))) {
      return { ok: true, detail: "signed in; the feed loaded without a sign-in form" };
    }

    /**
     * Submitted, no wall recognised, and not signed in. The likeliest cause is
     * a rejected credential whose error container none of `ERROR_BOX` matched —
     * that branch has never been seen against a real rejection — so this says
     * both possibilities rather than choosing the flattering one.
     */
    return loginRequired(
      "answer",
      `the sign-in was submitted and the session still lands on ${page.url()}. ` +
        "Either LinkedIn wants something this daemon did not recognise, or the password in .env " +
        "was rejected and its error was not where we looked — the live view will show which.",
      page.url(),
    );
  },
};

async function snapshotOf(page: Page): Promise<{ url: string; title: string; html: string; text: string }> {
  return {
    url: page.url(),
    title: await page.title().catch(() => ""),
    html: await page.content().catch(() => ""),
    text: await page
      .locator("body")
      .innerText()
      .catch(() => ""),
  };
}

registerRecipe(linkedin);

export { linkedin };
