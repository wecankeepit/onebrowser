/**
 * A parked window is a working window, and the live view does not touch it.
 *
 * This file used to assert the opposite arrangement — minimize at launch,
 * restore for the live view — and it passed, which is the interesting part.
 * M13 retired that design for a reason the old tests could not see: minimizing
 * hides a window but does not stop the application receiving what the owner
 * types, and on the morning of 7 September 2026 all three windows were
 * minimized while the daemon's Chrome was frontmost anyway.
 *
 * So the assertions moved with the design. A window is parked: normal state, a
 * rectangle the owner chose, never minimized, never restored, never brought
 * to the front. What has to stay true is that the live view still works from
 * one — the live view is what the owner reaches for when a site asks for a
 * sign-in while they are out — and that the tab being watched does not have to
 * be activated to deliver frames, because activating it activates the app.
 *
 * The minimized-versus-parked frame counts are RECORDED, not asserted, and the
 * recording is why the design does not rest on them. Two ad-hoc harnesses had
 * disagreed on 7 September — one said 1 against 149, the other returned zero in
 * every condition — and this test, on a real window, printed 13 and 13. The
 * number that would not reproduce was mine, not the original measurement's.
 *
 * THIS FILE RUNS HEADED, on purpose, and is the only one that does: a headless
 * Chrome has no window to park, so running it headless would prove nothing
 * while passing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { parkProfileWindow, placementRect, readScreens } from "../src/chrome/window.ts";
import { profileDataDir } from "../src/paths.ts";
import { baseConfig, removeTestProfileDir, yaml, refuseIfQuiet } from "./helpers.ts";

const PROFILE = "e2ewindow";
const CDP_PORT = 7925;
const logger = pino({ level: "silent" });

let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;

function configText(): string {
  const doc = baseConfig() as any;
  doc.profiles = [
    doc.profiles[0],
    { id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["window.localhost"] },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  profile = parseConfig(configText()).profiles.find((p) => p.id === PROFILE)!;
  // headless: false deliberately. See the note at the top.
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 12, headless: false });
  await supervisor.start();
}, 120_000);

afterAll(async () => {
  await supervisor?.stop();
  await removeTestProfileDir(profileDataDir(PROFILE));
}, 60_000);

/**
 * Wait for a window state rather than read one. `Browser.setWindowBounds`
 * returns before the window manager has caught up, and opening a tab restores a
 * minimized window — which is worth knowing about rather than racing.
 */
async function expectWindowState(want: string): Promise<void> {
  for (let waited = 0; waited < 40; waited += 1) {
    if ((await windowState()) === want) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(await windowState()).toBe(want);
}

async function windowIdOf(): Promise<number> {
  const targets = (await supervisor.cdp!.send("Target.getTargets", {})) as {
    targetInfos?: Array<{ targetId?: string; type?: string }>;
  };
  const page = targets.targetInfos!.find((t) => t.type === "page")!;
  const { windowId } = (await supervisor.cdp!.send("Browser.getWindowForTarget", {
    targetId: page.targetId,
  })) as { windowId: number };
  return windowId;
}

async function windowBounds(): Promise<{ windowState: string; left: number; top: number }> {
  const { bounds } = (await supervisor.cdp!.send("Browser.getWindowBounds", {
    windowId: await windowIdOf(),
  })) as { bounds: { windowState: string; left: number; top: number } };
  return bounds;
}

const windowState = async (): Promise<string> => {
  const targets = (await supervisor.cdp!.send("Target.getTargets", {})) as {
    targetInfos?: Array<{ targetId?: string; type?: string }>;
  };
  const page = targets.targetInfos!.find((t) => t.type === "page")!;
  const { windowId } = (await supervisor.cdp!.send("Browser.getWindowForTarget", {
    targetId: page.targetId,
  })) as { windowId: number };
  const bounds = (await supervisor.cdp!.send("Browser.getWindowBounds", { windowId })) as {
    bounds: { windowState: string };
  };
  return bounds.bounds.windowState;
};

/** Frames seen in a window of time, with the page changing so there is something to encode. */
async function framesIn(ms: number): Promise<number> {
  const page = await supervisor.browser!.contexts()[0]!.newPage();
  await page.goto("data:text/html,<h1 style=font-size:80px>hello</h1><input id=i>", {
    waitUntil: "domcontentloaded",
  });
  const cdp = await supervisor.browser!.contexts()[0]!.newCDPSession(page);
  let frames = 0;
  cdp.on("Page.screencastFrame", (payload: { sessionId: number }) => {
    frames += 1;
    void cdp.send("Page.screencastFrameAck", { sessionId: payload.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 50,
    maxWidth: 800,
    maxHeight: 600,
    everyNthFrame: 1,
  });
  const tick = setInterval(() => {
    void page
      .evaluate(() => (document.body.style.background = `hsl(${Date.now() % 360},50%,50%)`))
      .catch(() => {});
  }, 200);
  await new Promise((resolve) => setTimeout(resolve, ms));
  clearInterval(tick);
  await cdp.send("Page.stopScreencast").catch(() => {});
  await cdp.detach().catch(() => {});
  await page.close().catch(() => {});
  return frames;
}

describe("the window the daemon parks", () => {
  it("is parked at normal state once the profile is up, not minimized", async () => {
    await expectWindowState("normal");
  });

  it("sits where the placement says, on the display the owner chose", async () => {
    const screens = await readScreens();
    const rect = placementRect(undefined, screens, 12);
    if (!rect) {
      // A one-screen machine, or the helper is not built: there is nothing to
      // place against, and the daemon leaves the window where Chrome put it.
      expect(screens.length).toBeLessThan(2);
      return;
    }
    expect(await parkProfileWindow(supervisor.cdp!, rect)).toBe(true);
    const bounds = await windowBounds();
    expect(bounds.windowState).toBe("normal");
    expect(bounds.left).toBe(rect.left);

    /**
     * The top is asked for, not commanded.
     *
     * A tucked window is pushed off the bottom of the display until only a
     * title bar shows, and the window server will not let it go all the way:
     * asked for 1410 on a 1440-high screen it lands at 1399, keeping about
     * forty-one points on screen rather than the thirty requested. That is the
     * platform's floor, it is still a strip, and asserting the exact number
     * would be asserting a number macOS never agreed to.
     */
    expect(bounds.top).toBeLessThanOrEqual(rect.top);
    expect(rect.top - bounds.top).toBeLessThan(60);
  }, 60_000);

  /**
   * The claim the live view now rests on. It no longer calls
   * `Target.activateTarget`, because that activates the application — so the
   * tab it streams is whatever tab it attached to, foreground or not.
   */
  it("delivers screencast frames from a background tab, with nothing activated", async () => {
    await parkProfileWindow(supervisor.cdp!, placementRect(undefined, await readScreens(), 12));
    const frames = await framesIn(2500);
    expect(frames).toBeGreaterThan(2);
  }, 60_000);

  it("still accepts driven input while parked", async () => {
    const page = await supervisor.browser!.contexts()[0]!.newPage();
    try {
      await page.goto("data:text/html,<input id=i>", { waitUntil: "domcontentloaded" });
      const cdp = await supervisor.browser!.contexts()[0]!.newCDPSession(page);
      await page.evaluate(() => document.getElementById("i")!.focus());
      await cdp.send("Input.dispatchKeyEvent", { type: "char", text: "z" });
      await cdp.detach().catch(() => {});

      expect(await page.evaluate(() => (document.getElementById("i") as HTMLInputElement).value)).toBe("z");
    } finally {
      await page.close().catch(() => {});
    }
  }, 60_000);

  /**
   * Recorded, not asserted. If minimizing really does cost frames on this
   * macOS, this is where the number comes from; if it does not, the design
   * still stands, because parking was never chosen for the frame rate.
   */
  it("records what minimizing costs, without asserting it", async () => {
    await supervisor.cdp!.send("Browser.setWindowBounds", {
      windowId: await windowIdOf(),
      bounds: { windowState: "minimized" },
    });
    await expectWindowState("minimized");
    const minimized = await framesIn(2500);

    await parkProfileWindow(supervisor.cdp!, placementRect(undefined, await readScreens(), 12));
    await expectWindowState("normal");
    const parked = await framesIn(2500);

    console.log(`  frames in 2.5s — minimized ${minimized}, parked ${parked}`);
    expect(parked).toBeGreaterThan(2);
  }, 120_000);
});
