/**
 * Whether a profile's window draws at all, read on the daemon's own idle page.
 *
 * On 23 December 2026 most hidden windows on linuxbox got no frame from the compositor while `document.visibilityState` said "visible". Pages
 * still loaded and could be read, so every check passed; only a click hung, 30 s at a time, and looked like a slow site. Counted here once
 * after each start, so that a desktop setting that has gone missing is named as itself.
 */
import type { CdpClient } from "./cdp-client.ts";

/** At or under this many in a second is not drawing: a window that has stopped was seen to give 0 or 1, one that draws about 60. */
export const STILL_FRAMES = 2;

/** Linux alone: on a Mac a sleeping display stops the frames at night, and every start would warn. */
export const checksDrawing = (platform: NodeJS.Platform, headless: boolean): boolean => platform === "linux" && !headless;

/**
 * Frames the daemon's own idle page draws in `ms`, or null when it could not be asked: no tab is on it, or it went elsewhere meanwhile. Not known
 * is not "none". **No other page is attached to**: a tab Chrome restored is a site's, and on `gsearch` a private one.
 */
export async function framesDrawn(cdp: Pick<CdpClient, "send">, idleUrl: string, ms = 1_000): Promise<number | null> {
  let sessionId: string | undefined;
  try {
    const targets = (await cdp.send("Target.getTargets", {})) as { targetInfos?: { targetId?: string; type?: string; url?: string }[] };
    const page = targets.targetInfos?.find((t) => t.type === "page" && t.targetId && t.url === idleUrl);
    if (!page?.targetId) return null;
    ({ sessionId } = (await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })) as { sessionId?: string });
    if (!sessionId) return null;
    const expression = `new Promise((r) => { let n = 0; const f = () => { n++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => r(n), ${ms}); })`;
    const answer = (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)) as { result?: { value?: unknown } };
    return typeof answer.result?.value === "number" ? answer.result.value : null;
  } catch {
    return null;
  } finally {
    if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }
}

/** The warning's words, or null. Two looks: a window can miss its first second while the browser is still starting. */
export async function notDrawing(look: () => Promise<number | null>, pause: () => Promise<void>): Promise<string | null> {
  const first = await look();
  if (first === null || first > STILL_FRAMES) return null;
  await pause();
  const second = await look();
  if (second === null || second > STILL_FRAMES) return null;
  return `this profile's window does not draw (${second} frames in a second, twice): pages load, but a click will hang. Check the desktop's rule for hidden windows (chrome_workspace), then restart the profile`;
}
