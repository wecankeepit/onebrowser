/**
 * Card LS1 (23 December 2026): a sign-in page with no field to fill and a bot check standing on it is a check, not a login. Seen on linuxbox: the
 * New York Times' `/auth/login` had no input, no visible button, and one visible frame from `geo.captcha-delivery.com` (DataDome), and the recipe
 * said "no email field this run could fill", a login card; a captcha card pauses the site on both machines, a login card does not.
 *
 * Before a recipe says a field is missing it asks here. The hosts are the wall reading's own list (`CHECK_FRAME_HOSTS`, src/challenge/classify.ts):
 * there is no second one. Nothing here touches the check: it reads the frames' addresses and whether their elements show, and presses nothing.
 */
import type { Page } from "playwright-core";
import { CHECK_FRAME_HOSTS, RECAPTCHA_BADGE_SRC } from "../challenge/classify.ts";
import { blocked, type RefreshResult } from "./index.ts";

/** The host of a visible frame of a known check on the page (the first), or null. A hidden frame, reCAPTCHA's invisible badge and Google's other frames are not one. */
export async function visibleCheckFrame(page: Page): Promise<string | null> {
  if (page.isClosed()) return null;
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    let url: URL;
    try {
      url = new URL(frame.url());
    } catch {
      continue;
    }
    if (!CHECK_FRAME_HOSTS.test(url.hostname)) continue;
    // Google's and reCAPTCHA's hosts serve more than the widget: only its path is one, and the invisible badge's anchor asks nothing.
    if (/^(www\.)?(google|recaptcha)\.(com|net)$/i.test(url.hostname)) {
      if (!url.pathname.startsWith("/recaptcha/") || RECAPTCHA_BADGE_SRC.test(`${url.pathname}${url.search}`)) continue;
    }
    const shown = await frame.frameElement().then((element) => element.isVisible()).catch(() => false);
    if (shown) return url.hostname;
  }
  return null;
}

/**
 * The result a recipe returns instead of "no field" when a check stands on the page: `blocked` as a `captcha`, which the run raises as an interstitial
 * (the site paused, the breaker told), with the step it stopped at. Null where there is none.
 */
export async function checkInsteadOfField(page: Page, step: string, site: string): Promise<RefreshResult | null> {
  const host = await visibleCheckFrame(page);
  if (host === null) return null;
  return blocked(step, "captcha", `${site} put a bot check (a frame from ${host}) on the sign-in page and no field to fill; this daemon does not answer one. Finish it in the live view.`, page.url());
}
