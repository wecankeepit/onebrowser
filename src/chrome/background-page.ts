/**
 * A tab the owner never sees arrive.
 *
 * `context.newPage()` over CDP is `Target.createTarget` with `background`
 * unset, and a foreground tab activates the application. On 29 September 2026
 * the store held ten `focus.guard_returned` rows in two minutes — "fetch
 * <host> took focus 0.0–0.5 s in" — one per consumer `fetch`, while the
 * owner was typing. The guard handed the keyboard back each time, inside
 * half a second, and half a second of somebody else's keystrokes landing in a
 * page on the mini is the thing M13 says the daemon does not do.
 *
 * So the tab is made in the background, the way the live view has always made
 * its own (`api/live-view.ts`), and then found among Playwright's pages by its
 * target id — never by "the next page to appear", which on a busy profile could
 * be somebody else's.
 *
 * Nothing here activates, raises or brings anything to the front. That is the
 * whole contract of this file, and `test/background-page.test.ts` holds it to
 * that by recording every CDP method it sends.
 */
import type { Browser, BrowserContext, Page } from "playwright-core";

/** How long to wait for Playwright to attach to the target once it exists. */
export const ATTACH_TIMEOUT_MS = 10_000;

/** The one method, and the one argument that matters. */
export const CREATE_IN_BACKGROUND = { url: "about:blank", background: true } as const;

async function targetIdOf(context: BrowserContext, page: Page): Promise<string | null> {
  const session = await context.newCDPSession(page);
  try {
    const info = (await session.send("Target.getTargetInfo")) as { targetInfo?: { targetId?: string } };
    return info.targetInfo?.targetId ?? null;
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * Open a background tab on this browser and return Playwright's page for it.
 *
 * The waiter is set before the target is created, so a page that attaches
 * before `createTarget` answers is not missed; and the pages already open are
 * checked afterwards, for the same reason from the other side.
 */
export async function openBackgroundPage(browser: Browser, context: BrowserContext): Promise<Page> {
  const session = await browser.newBrowserCDPSession();
  let wanted: string | null = null;
  const matches = async (page: Page): Promise<boolean> =>
    wanted !== null && (await targetIdOf(context, page).catch(() => null)) === wanted;

  try {
    const arrival = context.waitForEvent("page", {
      predicate: (page) => matches(page),
      timeout: ATTACH_TIMEOUT_MS,
    });
    const created = (await session.send("Target.createTarget", CREATE_IN_BACKGROUND)) as { targetId?: string };
    if (!created.targetId) throw new Error("Chrome did not open a background tab");
    wanted = created.targetId;

    for (const page of context.pages()) {
      if (await matches(page)) {
        arrival.catch(() => {});
        return page;
      }
    }
    return await arrival;
  } catch (error) {
    // A tab Playwright never picked up is still a tab: close it rather than
    // leave a blank one in the owner's profile.
    if (wanted) await session.send("Target.closeTarget", { targetId: wanted }).catch(() => {});
    throw error;
  } finally {
    await session.detach().catch(() => {});
  }
}
