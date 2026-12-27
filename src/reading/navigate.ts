/**
 * M28: driving the claiming profile to the address the owner typed.
 *
 * **This is the navigation M27 deliberately deferred**, and it is the only
 * place in the reading path where the daemon makes a page happen rather than
 * reading one that already had. Everything the publisher sees comes from here.
 *
 * Kept out of `reading/front.ts` on purpose: that module asserts, on its own
 * source, that it has nothing in it which could reach a publisher. **Putting
 * CDP calls there would make the assertion argue with itself** — front decides,
 * this drives, and the seam between them is what either can be tested without.
 */
import type { CdpLike } from "./record.ts";

/**
 * How long to wait for the page to finish loading before recording it.
 *
 * **Not a bound on the navigation** — `CdpClient.send` carries that now, at
 * thirty seconds, and a navigation that never commits fails there with the
 * method named. This is the wait for `readyState`, which is a different thing:
 * the page has committed and is still fetching, and recording it now would
 * snapshot a half-built document.
 *
 * Twelve seconds because **a reader is waiting**. A publisher slower than that
 * is better served by showing what loaded than by a blank tab, and the mirror
 * keeps recording after the snapshot, so a late-arriving element still arrives.
 */
export const LOAD_TIMEOUT_MS = 12_000;

/** How often `readyState` is asked, while waiting. */
export const READY_POLL_MS = 150;

/** Thrown when a profile could not be driven to the address asked for. */
export class NavigationFailed extends Error {}

export interface NavigateOptions {
  cdp: CdpLike;
  /** The tab to drive. Named by the caller — never guessed from tab order. */
  targetId: string;
  url: string;
  /** Injected so a test does not wait out a real load. */
  loadTimeoutMs?: number;
  pollMs?: number;
}

/**
 * Navigate `targetId` to `url` and return when the page has finished loading.
 *
 * **Every byte the publisher receives is this browser's**, which is the whole
 * design: the mini is signed in, the tablet is not, and no cookie ever leaves
 * the machine. *Nothing is disguised* — the browser talking to the site
 * genuinely is the browser that signed in.
 */
export async function navigateAndSettle(options: NavigateOptions): Promise<void> {
  const { cdp, targetId, url } = options;
  const within = options.loadTimeoutMs ?? LOAD_TIMEOUT_MS;

  const attached = (await cdp.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  })) as { sessionId?: string };
  const sessionId = attached.sessionId;
  if (!sessionId) throw new NavigationFailed(`could not attach to ${targetId}`);

  try {
    const navigated = (await cdp.send("Page.navigate", { url }, sessionId)) as {
      errorText?: string;
      frameId?: string;
    };
    /**
     * **Chrome's own words, and the reason they are forwarded.**
     *
     * `errorText` is `net::ERR_NAME_NOT_RESOLVED`, `net::ERR_BLOCKED_BY_CLIENT`
     * and the like — and `BLOCKED_BY_CLIENT` is *our* navigation watch
     * refusing, which is a thing the owner should be told rather than a
     * mystery. A reader who typed an address and got a blank page has nothing
     * to act on.
     */
    if (navigated.errorText) {
      throw new NavigationFailed(`the browser refused that address: ${navigated.errorText}`);
    }

    await settled(cdp, sessionId, within, options.pollMs ?? READY_POLL_MS);
  } finally {
    // Released whatever happened: an attached session is a thing the browser
    // holds until told otherwise.
    await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }
}

/**
 * Wait until the document says it has finished, or give up and record anyway.
 *
 * **Giving up is not a failure here.** A page that is still loading after the
 * budget has usually rendered its article and is waiting on something else —
 * analytics, a font, an ad — and a reader would rather have the piece than a
 * spinner. The recorder keeps running after the snapshot, so whatever arrives
 * late still arrives.
 */
async function settled(
  cdp: CdpLike,
  sessionId: string,
  withinMs: number,
  pollMs: number,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const result = (await cdp.send(
      "Runtime.evaluate",
      { expression: "document.readyState", returnByValue: true },
      sessionId,
    )) as { result?: { value?: unknown } };
    if (result.result?.value === "complete") return;
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
