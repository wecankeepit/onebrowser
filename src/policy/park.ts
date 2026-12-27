/**
 * Parking a tab that is stuck on a wall, plan section 10's idea applied to one
 * page instead of the whole profile.
 *
 * On 6 September 2026 a Cloudflare check on auth.tapesearch.com reloaded itself
 * every eighteen seconds for forty-three minutes — forty requests to the same
 * host from the home IP — and nothing in the daemon would ever have stopped it.
 * The breaker did not, because a `cf_challenge` is not one of the interstitials
 * it counts, and correctly so: a site that always challenges would otherwise
 * rest a profile permanently. The challenge dedupe did not, because it only
 * ever produced one row; the tab kept reloading underneath it.
 *
 * So the third time the same wall appears on the same site, the tab is sent to
 * about:blank. The challenge stays open, the owner is still told, and the
 * live view puts the page back when they arrive. What stops is the asking.
 *
 * A live view suspends this entirely. If someone is looking at the tab, taking
 * it away from them is worse than any number of requests.
 */
import type { CdpClient } from "../chrome/cdp-client.ts";

/** How many times one wall may reappear before its tab is parked. */
export const PARK_AFTER = 3;

/**
 * Send every page in this browser to about:blank.
 *
 * Every page rather than the one that was challenged: the reload cycle can
 * outlive the target it started on, and a stuck tab that is not the active one
 * is exactly the one nobody notices.
 */
export async function parkTabs(client: CdpClient): Promise<number> {
  const { targetInfos } = (await client.send("Target.getTargets")) as {
    targetInfos: Array<{ targetId: string; type: string; url: string }>;
  };

  let parked = 0;
  for (const target of targetInfos) {
    if (target.type !== "page") continue;
    // Nothing to park; it is already where parking would put it.
    if (!target.url || target.url === "about:blank") continue;

    const attached = (await client
      .send("Target.attachToTarget", { targetId: target.targetId, flatten: true })
      .catch(() => null)) as { sessionId?: string } | null;
    if (!attached?.sessionId) continue;

    const ok = await client
      .send("Page.navigate", { url: "about:blank" }, attached.sessionId)
      .then(() => true)
      .catch(() => false);
    if (ok) parked += 1;

    await client
      .send("Target.detachFromTarget", { sessionId: attached.sessionId })
      .catch(() => undefined);
  }
  return parked;
}
