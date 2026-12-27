/**
 * The supervisor opens a profile's first window itself, in the background.
 *
 * 4 October 2026, measured with a 50 ms watch of the frontmost application: a
 * Chrome that opened its own first window raised itself about 0.43 s after
 * `open -g` (and `-j`), before CDP was up. Launched with `--no-startup-window`
 * it stayed in the background, and so did a window opened over CDP with
 * `background: true`. These tests hold what is sent; the end-to-end suite runs
 * headless and never reaches this path.
 */
import { describe, expect, it } from "vitest";
import { openFirstWindow } from "../src/chrome/window.ts";

type Call = { method: string; params: Record<string, unknown> };

function fakeCdp(pages: string[], options: { fail?: boolean } = {}) {
  const calls: Call[] = [];
  const cdp = {
    async send(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (options.fail) throw new Error("no answer");
      if (method === "Target.getTargets") {
        return { targetInfos: pages.map((targetId) => ({ targetId, type: "page", url: "about:blank" })) };
      }
      if (method === "Target.createTarget") return { targetId: "NEW" };
      return {};
    },
  };
  return { cdp: cdp as never, calls };
}

const PARK = { left: -1140, top: 1050, width: 1100, height: 820 };

describe("the first window", () => {
  it("is opened in the background, in a new window, at the park rectangle", async () => {
    const { cdp, calls } = fakeCdp([]);
    expect(await openFirstWindow(cdp, PARK)).toBe("NEW");
    const created = calls.find((c) => c.method === "Target.createTarget");
    expect(created?.params).toEqual({ url: "about:blank", newWindow: true, background: true, ...PARK });
  });

  it("is opened without bounds when there is nowhere to park it", async () => {
    const { cdp, calls } = fakeCdp([]);
    await openFirstWindow(cdp, null);
    expect(calls.find((c) => c.method === "Target.createTarget")?.params).toEqual({
      url: "about:blank",
      newWindow: true,
      background: true,
    });
  });

  it("is the page already there when Chrome brought one, rather than a second window", async () => {
    const { cdp, calls } = fakeCdp(["RESTORED"]);
    expect(await openFirstWindow(cdp, PARK)).toBe("RESTORED");
    expect(calls.map((c) => c.method)).not.toContain("Target.createTarget");
  });

  it("is nothing, not a thrown launch, when Chrome does not answer", async () => {
    const { cdp } = fakeCdp([], { fail: true });
    expect(await openFirstWindow(cdp, PARK)).toBeNull();
  });
});
