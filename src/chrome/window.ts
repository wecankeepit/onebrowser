/**
 * Where a profile's window sits, plan section 8, rewritten for M13.
 *
 * The daemon's Chrome is headed and always will be. Headed does not have to
 * mean in the way, and until now "out of the way" meant minimized: the window
 * was minimized at launch and the live view restored it when someone came to
 * look. Two measurements on 7 September 2026 retired that.
 *
 * The first one is settled, and it went against me. Two ad-hoc harnesses said
 * minimizing cost frames — one reported 1 against 149, the other returned zero
 * in every condition and was simply broken. The headed test, on a real window,
 * measured **13 frames in 2.5 s minimized and 13 parked**, which is exactly
 * what the comment this file used to carry claimed on an earlier macOS. It was
 * right and my rewrite of it would have been wrong. Parking is therefore not
 * justified by the frame rate at all; it is justified by the owner wanting
 * to watch, and by the second measurement below.
 *
 * The second: minimizing never addressed the actual problem. On the morning of
 * 7 September all three windows were minimized and the daemon's anon Chrome
 * was still the frontmost application — thirteen consecutive samples — because
 * it was activated when it launched and nothing ever handed focus back.
 * Minimizing hides a window; it does not stop the application receiving what
 * the owner types. See `launch.ts` for the half that does.
 *
 * So a window is now *parked*: normal state, a fixed rectangle on a chosen
 * display, never minimized. It keeps painting, the live view no longer has to
 * restore anything, and the owner can watch it work on the second screen —
 * which is what they asked for.
 */
import { runWithin } from "../run-within.ts";
import type { CdpClient } from "./cdp-client.ts";
import { fileURLToPath } from "node:url";

/** A rectangle in Chrome's top-left-origin virtual desktop coordinates. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Screen extends Rect {
  index: number;
  isMain: boolean;
}

/** Built at install by `tools/screens`; absent on a machine that never ran it. */
// fileURLToPath, not `.pathname`: a URL keeps the space in "Application
// Support" as %20, and from a snapshot under the data directory that is a path
// that does not exist (4 October 2026). See test/helper-paths.test.ts.
export const SCREENS_HELPER = fileURLToPath(new URL("../../tools/screens/screens", import.meta.url));

/**
 * The displays, or an empty list if the helper is not built.
 *
 * Empty is not an error: a profile with an explicit `rect` needs no helper at
 * all, and one without falls back to leaving the window where Chrome put it,
 * which is no worse than before parking existed.
 */
export async function readScreens(helper = SCREENS_HELPER): Promise<Screen[]> {
  try {
    const { stdout } = await runWithin(helper, [], { timeout: 5000 });
    const parsed = JSON.parse(stdout) as Screen[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export interface WindowPlacement {
  /**
   * How the windows share the display.
   *
   * `tucked` is the default: every window keeps its full size and slides off
   * the bottom-right corner until only its title bar shows. The owner wants
   * the screen back and expects many more profiles than three, and a title bar
   * is enough because the title carries "profile · state · activity".
   *
   * Shrinking them was rejected and rightly: the window is the viewport sites
   * see. A thumbnail hands every site a phone layout, breaks the desktop
   * parsers, and an outer/inner size mismatch from emulation is a bot signal.
   * So the window stays exactly the size it was and moves instead.
   */
  mode?: "tucked" | "tiled";
  /** Display index, "main", or "last" for the one furthest from the main display. */
  display?: number | "last";
  /** An explicit rectangle, which wins over everything else. */
  rect?: Rect;
}

/** How much of a tucked window stays on screen: a title bar and no more. */
export const TUCK_STRIP = 30;

/**
 * Turn a placement and the machine's displays into a rectangle.
 *
 * Tiled, not cascaded. The first version stepped each window 36 px down and
 * right, which from across the desk is three overlapping rectangles with two
 * title bars peeking out — the owner could see that something was there and
 * nothing about what. Side by side, each profile has its own column and can be
 * read at a glance, which is the entire point of parking them somewhere
 * visible rather than minimizing them.
 *
 * Columns are chosen from the display's shape: side by side while that leaves
 * each window wider than MIN_TILE_WIDTH, stacked into rows otherwise. Two
 * profiles on a 2560-wide screen get half each; five would get rows.
 */
export const MIN_TILE_WIDTH = 520;
export const TILE_GAP = 12;
export const TILE_INSET = 40;

export function placementRect(
  placement: WindowPlacement | undefined,
  screens: readonly Screen[],
  windowIndex = 0,
  windowCount = 1,
): Rect | null {
  if (placement?.rect) return placement.rect;
  if (screens.length === 0) return null;

  const wanted = placement?.display ?? "last";
  const screen =
    wanted === "last"
      ? (screens.find((s) => !s.isMain) ?? screens.at(-1)!)
      : (screens.find((s) => s.index === wanted) ?? screens.at(-1)!);

  const count = Math.max(1, windowCount);
  const index = Math.min(Math.max(0, windowIndex), count - 1);
  const usableWidth = screen.width - TILE_INSET * 2;
  const usableHeight = screen.height - TILE_INSET * 2;

  if ((placement?.mode ?? "tucked") === "tucked") {
    /**
     * Full size, pushed off the bottom-right corner until only a strip shows.
     *
     * The size is the one a tile would have had, so switching modes does not
     * change what a site sees — the whole point of tucking rather than
     * shrinking. Each window sits one strip higher than the one in front of it,
     * so every title stays readable whatever the stacking order turns out to
     * be, and the rest hangs off the bottom of the display.
     */
    const width = Math.min(1100, usableWidth);
    const height = Math.min(820, usableHeight);
    return {
      left: screen.left + screen.width - width - TILE_INSET,
      top: screen.top + screen.height - TUCK_STRIP * (count - index),
      width,
      height,
    };
  }

  // As many columns as fit while staying readable; the rest become rows.
  const columns = Math.max(1, Math.min(count, Math.floor((usableWidth + TILE_GAP) / (MIN_TILE_WIDTH + TILE_GAP))));
  const rows = Math.ceil(count / columns);
  const column = index % columns;
  const row = Math.floor(index / columns);

  const width = Math.floor((usableWidth - TILE_GAP * (columns - 1)) / columns);
  const height = Math.floor((usableHeight - TILE_GAP * (rows - 1)) / rows);

  return {
    left: screen.left + TILE_INSET + column * (width + TILE_GAP),
    top: screen.top + TILE_INSET + row * (height + TILE_GAP),
    width,
    height,
  };
}

interface TargetList {
  targetInfos?: Array<{ targetId?: string; type?: string }>;
}

/** The window holding this profile's first page, or null if there is not one yet. */
async function windowIdFor(cdp: CdpClient): Promise<number | null> {
  const targets = (await cdp.send("Target.getTargets", {})) as TargetList;
  const page = targets.targetInfos?.find((t) => t.type === "page" && t.targetId);
  if (!page?.targetId) return null;

  const found = (await cdp.send("Browser.getWindowForTarget", { targetId: page.targetId })) as {
    windowId?: number;
  };
  return found.windowId ?? null;
}

/**
 * Open the profile's first window, in the background, where it will be parked.
 *
 * Chrome is launched with `--no-startup-window` (flags.ts), because a Chrome
 * that opens its own first window raises itself about 0.43 s after launch,
 * `open -g` or not (measured 4 October 2026). A window opened over CDP with
 * `background: true` did not. The bounds are the park rectangle, so the window
 * never spends a moment on the owner's display; a Chrome that ignores them
 * is parked straight afterwards anyway.
 *
 * A page that is already there — a Chrome that restored one — is used rather
 * than a second window opened beside it. Never throws: a profile with no window
 * still has its CDP port, and the parker and the idle page both say so.
 */
export async function openFirstWindow(cdp: CdpClient, rect: Rect | null): Promise<string | null> {
  try {
    const targets = (await cdp.send("Target.getTargets", {})) as TargetList;
    const existing = targets.targetInfos?.find((t) => t.type === "page" && t.targetId);
    if (existing?.targetId) return existing.targetId;
    const created = (await cdp.send("Target.createTarget", {
      url: "about:blank",
      newWindow: true,
      background: true,
      ...(rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : {}),
    })) as { targetId?: string };
    return created.targetId ?? null;
  } catch {
    return null;
  }
}

/**
 * Put the profile's window where it belongs and leave it there.
 *
 * Never worth failing a launch over: a window in the wrong place is untidy,
 * and a daemon that refuses to start because it could not place one is worse.
 * The two-step — normal first, then bounds — is required, because Chrome
 * ignores a rectangle sent in the same call as a state change.
 */
export async function parkProfileWindow(
  cdp: CdpClient,
  rect: Rect | null,
): Promise<boolean> {
  try {
    const windowId = await windowIdFor(cdp);
    if (windowId === null) return false;
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    if (rect) {
      await cdp.send("Browser.setWindowBounds", {
        windowId,
        bounds: { ...rect, windowState: "normal" },
      });
    }
    return true;
  } catch {
    return false;
  }
}
