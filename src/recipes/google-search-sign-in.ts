/**
 * Card G2, step three (approved 25 November 2026): the sign-in
 * of the Google search profile alone (`google_product: search`), from the separate Google account's address and
 * password that the owner keeps in .env (`secrets` names them; nothing here reads or says a value). The loader refuses this
 * recipe on any other profile, and the main Google account's password is never held or typed by anything of ours.
 *
 * **What it may do, and nothing else.** On Google's own sign-in host (`accounts.google.com`, top level, checked from
 * the page's own address before every keystroke and every press), in two shapes only: a page holding exactly one
 * visible email box and no password box, then a page holding exactly one visible password box. Each is submitted by
 * Google's own Next control for that step, exactly one of it. It types the address into the first, the password into
 * the second, bound to the element that passed the host check (typeAndPress; card G2c), with typing.ts's safeguards
 * (lengths read back, focus taken off before the press), and presses each once.
 *
 * **Every other page ends the run at once** and hands it to the owner in the live view, never retried: a 2-step
 * or code prompt, "verify it's you", a device or phone check, a passkey, a challenge frame, Google refusing the
 * browser, a rejected password, a page it does not recognise, or a step that does not come in time. Nothing of ours
 * changes how the browser presents itself to get past any of them. A stop is described by the step, the page's path
 * on its host (never the query), the counts of its input types and a challenge frame's host, and never its headings
 * or text, which on Google's pages carry the account's name or address.
 *
 * **Signed in** is the anchor Google draws only for a signed-in session (its href begins
 * `https://accounts.google.com/SignOutOptions`), counted on www.google.com's home page, never the account button.
 *
 * **How often:** the registry's one attempt per lapse, and at most one a day for this recipe (SIGN_IN_DAILY_CAP).
 * Without the two secrets the run types nothing and asks for a hand, as the NYT recipe does.
 */
import { CHECK_FRAME_HOSTS } from "../challenge/classify.ts";
import type { ElementHandle, Page } from "playwright-core";
import { loginRequired, registerRecipe, stepFailed, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { PASSWORD_FIELD } from "./typing.ts";
import { withoutQuery } from "../challenge/ladder.ts";

export const GOOGLE_SIGN_IN_HOST = "accounts.google.com";
export const GOOGLE_HOME = "https://www.google.com/";
/** Where the run starts its sign-in: Google's own sign-in page, returning to the home page. */
export const GOOGLE_SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fwww.google.com%2F";
/** The signed-in marker: an anchor Google draws only for a signed-in session. Counted, never read. */
export const GOOGLE_SIGNED_IN = 'a[href^="https://accounts.google.com/SignOutOptions"]';
const EMAIL_FIELD = 'input[type="email"]:not([readonly]):not([disabled]):visible';
/** Google's own Next control for each step, by its container's id. */
const NEXT = { email: "#identifierNext button:visible, #identifierNext [role=\"button\"]:visible", password: "#passwordNext button:visible, #passwordNext [role=\"button\"]:visible" } as const;
/** A frame that is a challenge widget, by its host. */
const CHALLENGE_FRAMES = CHECK_FRAME_HOSTS;
const STAKES = "this is the owner's own Google account, and sign-ins Google dislikes can flag it";

/** Whether the page's own top-level address is Google's sign-in host: asked before every keystroke and press. */
export function onSignInHost(page: Pick<Page, "url">): boolean {
  try {
    return new URL(page.url()).hostname === GOOGLE_SIGN_IN_HOST;
  } catch {
    return false;
  }
}

/** A page as a stop names it: its host and path (no query), counts of its input types, challenge frame hosts. */
export async function shapeOf(page: Page): Promise<string> {
  let where = "an address that is not one";
  try {
    const url = new URL(page.url());
    where = `${url.hostname}${url.pathname}`;
  } catch {
    /* not an address */
  }
  const types = await page
    .evaluate(() => {
      const shown = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
      const out: Record<string, number> = {};
      for (const input of document.querySelectorAll("input")) if (shown(input)) out[(input as HTMLInputElement).type] = (out[(input as HTMLInputElement).type] ?? 0) + 1;
      return out;
    })
    .catch(() => ({}) as Record<string, number>);
  const inputs = Object.entries(types).map(([type, n]) => `${n} ${type}`).join(", ") || "no inputs";
  const frames = await challengeFrames(page);
  return `${where}; ${inputs}${frames.length ? `; challenge frames from ${frames.join(", ")}` : ""}`;
}

/**
 * The hosts of the page's challenge frames: from each frame's loaded address, and from each iframe element's own
 * `src`, so a widget whose frame has not loaded yet is seen before anything is typed (the e2e's reCAPTCHA case).
 */
async function challengeFrames(page: Page): Promise<string[]> {
  const loaded = page
    .frames()
    .filter((frame) => frame !== page.mainFrame())
    .map((frame) => frame.url());
  const declared = await page.evaluate(() => [...document.querySelectorAll("iframe")].map((frame) => (frame as HTMLIFrameElement).src)).catch(() => [] as string[]);
  const hosts = [...loaded, ...declared]
    .map((url) => {
      try {
        return new URL(url).hostname;
      } catch {
        return "";
      }
    })
    .filter((host) => CHALLENGE_FRAMES.test(host));
  return [...new Set(hosts)];
}

async function count(page: Page, selector: string): Promise<number> {
  return page.isClosed() ? 0 : page.locator(selector).count().catch(() => 0);
}

/** Wait for one of the shapes the run may act on; anything else, at the end of the step's time, is "other". */
async function nextShape(page: Page, timeoutMs: number): Promise<"email" | "password" | "signed in" | "other"> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (page.isClosed()) return "other";
    if (onSignInHost(page) && (await challengeFrames(page)).length === 0) {
      const emails = await count(page, EMAIL_FIELD);
      const passwords = await count(page, PASSWORD_FIELD);
      if (emails === 1 && passwords === 0) return "email";
      if (passwords === 1 && emails === 0) return "password";
    }
    if (!onSignInHost(page) && (await count(page, GOOGLE_SIGNED_IN)) > 0) return "signed in";
    if (Date.now() >= deadline) return "other";
    await page.waitForTimeout(250);
  }
}

/**
 * Card G2c (worker three's rv17, P1: a locator re-resolves, so a navigation during the fill's wait could have taken the
 * value into another host's box): one step's typing and press, bound to the element. The box and its Next are taken
 * as element handles after the host check, in the page's main frame; the host is checked again before each of the
 * two fill attempts and before the press, and a handle that has gone (the document changed under it) ends the step.
 * Lengths are read back, never values, and focus is taken off the box before the press (typing.ts's two safeguards,
 * here on the element itself). A stop for the owner, a failure of our own, or null where the press was made.
 */
/** Card G2d (rv18's low): the hostname of the document an element itself sits in, or "" where it has gone. */
async function documentHost(handle: ElementHandle): Promise<string> {
  return handle.evaluate((element) => element.ownerDocument?.location?.hostname ?? "").catch(() => "");
}

export async function typeAndPress(context: RecipeContext, page: Page, field: string, next: string, value: string, name: "email" | "password"): Promise<{ stop: string } | { failed: string } | null> {
  if (!onSignInHost(page)) return { stop: `the page left Google's sign-in host before the ${name} was typed` };
  const box = await page.locator(field).first().elementHandle({ timeout: 1_000 }).catch(() => null);
  const press = await page.locator(next).first().elementHandle({ timeout: 1_000 }).catch(() => null);
  try {
    if (!box || !press) return { stop: `the ${name} box or its Next went away before anything was typed` };
    if ((await box.ownerFrame()) !== page.mainFrame() || (await press.ownerFrame()) !== page.mainFrame()) return { stop: `the ${name} box is not in the page's own document` };
    let held = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!onSignInHost(page)) return { stop: `the page left Google's sign-in host while the ${name} was being typed` };
      // Card G2d: a challenge frame that came after the first attempt ends it too.
      if ((await challengeFrames(page)).length > 0) return { stop: `a challenge frame came while the ${name} was being typed` };
      // Card G2d: the box's own document, read right before each fill: the page's address can say Google while the
      // element taken in the window after that check sits in another host's document.
      if ((await documentHost(box)) !== GOOGLE_SIGN_IN_HOST) return { stop: `the ${name} box is not in a document on Google's sign-in host` };
      try {
        await box.fill(value, { timeout: context.stepTimeoutMs });
      } catch {
        return { stop: `the ${name} box went away while it was being typed` };
      }
      held = (await box.inputValue().catch(() => "")).length;
      if (held === value.length) break;
    }
    if (held !== value.length) return { failed: `the ${name} field holds ${held} characters after being given ${value.length}, twice; not pressing, because ${STAKES}` };
    await press.focus().catch(async () => {
      await box.evaluate((element) => (element as HTMLElement).blur()).catch(() => {});
    });
    const now = (await box.inputValue().catch(() => "")).length;
    if (now !== value.length) {
      const detail = `the ${name} field held ${now} characters at the moment of pressing, having been filled with ${value.length}`;
      context.focusStolen(detail);
      return { failed: `${detail}; not pressing, because ${STAKES}` };
    }
    if (!onSignInHost(page)) return { stop: `the page left Google's sign-in host before the ${name}'s press` };
    if ((await documentHost(press)) !== GOOGLE_SIGN_IN_HOST) return { stop: `Google's Next for the ${name} is not in a document on Google's sign-in host` };
    try {
      await press.click({ timeout: context.stepTimeoutMs });
    } catch {
      return { stop: `Google's Next for the ${name} went away before the press` };
    }
    return null;
  } finally {
    await box?.dispose().catch(() => {});
    await press?.dispose().catch(() => {});
  }
}

export const googleSearchSignIn: Recipe = {
  name: "google-search-sign-in",
  // Absent, the run types nothing and asks for a hand (the NYT pattern).
  optionalSecrets: ["account_email", "account_password"],
  async run(context: RecipeContext): Promise<RefreshResult> {
    const { page, secrets } = context;
    const email = secrets["account_email"] ?? "";
    const pass = secrets["account_password"] ?? "";
    // Card G2c (rv17): a stop's address by origin and path alone, in the challenge row and every event; Google's
    // sign-in addresses carry transaction ids and a continue=, which can be a results page with its query.
    const here = () => withoutQuery(page.url());
    const forOperator = async (step: string, what: string): Promise<RefreshResult> =>
      loginRequired(step, `${what} (${await shapeOf(page)}). Finish it in the live view; the daemon will not try again for this lapse, and at most once a day.`, here());

    context.step("check");
    await page.goto(GOOGLE_HOME, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
    if ((await count(page, GOOGLE_SIGNED_IN)) > 0) return { ok: true, detail: "already signed in; Google's home page shows the signed-in anchor, so the session was not lapsed after all" };
    if (!email || !pass) return loginRequired("check", "no address and password for the Google search profile in .env, so nothing is typed: sign it in from the live view", here());

    context.step("email");
    await page.goto(GOOGLE_SIGN_IN, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs });
    const first = await nextShape(page, context.stepTimeoutMs);
    if (first === "signed in") return { ok: true, detail: "already signed in; Google's sign-in page returned to a signed-in page" };
    if (first !== "email") return forOperator("email", "Google's sign-in page was not one email box and nothing else");
    if ((await count(page, NEXT.email)) !== 1) return forOperator("email", "the email step did not have exactly one Next control");
    // Card RV3b: the hold asked once more, directly, right before the first keystroke.
    if (context.mayType && !(await context.mayType())) return stepFailed("email", "this machine no longer holds the profile, so nothing was typed", here());
    const emailed = await typeAndPress(context, page, EMAIL_FIELD, NEXT.email, email, "email");
    if (emailed && "stop" in emailed) return forOperator("email", emailed.stop);
    if (emailed) return stepFailed("email", emailed.failed, here());

    context.step("password");
    const second = await nextShape(page, context.stepTimeoutMs);
    if (second !== "password") return forOperator("password", "after the address, Google did not ask for a password and nothing else");
    if ((await count(page, NEXT.password)) !== 1) return forOperator("password", "the password step did not have exactly one Next control");
    // One press. There is no second, here or anywhere above.
    if (context.mayType && !(await context.mayType())) return stepFailed("password", "this machine no longer holds the profile, so the password was not typed", here());
    const passed = await typeAndPress(context, page, PASSWORD_FIELD, NEXT.password, pass, "password");
    if (passed && "stop" in passed) return forOperator("password", passed.stop);
    if (passed) return stepFailed("password", passed.failed, here());

    context.step("answer");
    const answer = await nextShape(page, context.stepTimeoutMs);
    if (answer === "password") return forOperator("answer", "the password box was still there after the press: the password in .env may have been rejected");
    if (answer !== "signed in") {
      // A 2-step prompt, a "verify it's you", a device or phone check, a passkey, a refusal of the browser, or a page
      // that returned somewhere without the anchor: confirmed on the home page before it is called a stop.
      if (onSignInHost(page)) return forOperator("answer", "Google asked for more than the password");
      await page.goto(GOOGLE_HOME, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs }).catch(() => undefined);
      if ((await count(page, GOOGLE_SIGNED_IN)) === 0) return forOperator("answer", "the sign-in ended without Google's signed-in anchor");
    }
    return { ok: true, detail: "signed in; Google's home page shows the signed-in anchor" };
  },
};

registerRecipe(googleSearchSignIn);
