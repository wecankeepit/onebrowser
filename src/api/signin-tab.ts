/**
 * Which tab an owner's sign-in uses — at most one, and the right one.
 *
 * Measured on social-facebook, 3 October 2026: every press of Sign in opened a
 * fresh background tab at the login page and raised the challenge on it; the
 * recipe then signed in in a tab of its own and handed over there, at
 * /two_step_verification/. The live view opened on the challenge's tab — a
 * blank login page — while the step the owner had to finish sat one tab
 * over, and every tab was titled "Facebook". The manager closed two leftover
 * login tabs by hand so the owner could carry on.
 *
 * So: when the profile's recipe is about to attempt the sign-in, the route
 * opens nothing — the recipe's tab is the one that matters, and the challenge
 * is pointed at it when the recipe hands over (`Registry.noteHandover`). When
 * no recipe will try, a tab already on that page is reused before a new one
 * is opened, so pressing twice does not leave two.
 */
import type { Browser, BrowserContext, Page } from "playwright-core";
import { openBackgroundPage } from "../chrome/background-page.ts";

/** Same host and path: a query a site adds does not make it another page. */
export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.host === y.host && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
}

export async function signInPage(
  browser: Browser,
  context: BrowserContext,
  url: string,
  recipeWillAttempt: boolean,
): Promise<{ tab: "none" | "reused" | "opened"; page: Page | null }> {
  if (recipeWillAttempt) return { tab: "none", page: null };
  const already = context.pages().find((page) => !page.isClosed() && samePage(page.url(), url));
  if (already) return { tab: "reused", page: already };
  const page = await openBackgroundPage(browser, context);
  // Left open: it is the page the owner is about to be looking at.
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return { tab: "opened", page };
}
