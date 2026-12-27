/**
 * Two overrides, two clears, and **two assertions that actually assert**.
 *
 * The manager required the touch clear to be asserted on its own rather than
 * folded into the viewport's. It is — in `live-view.e2e.test.ts`, "gives the
 * profile its own pointer back when the viewer leaves", which watches the real
 * page's media queries go back.
 *
 * **That end-to-end test passes with the clear deleted.** Found by breaking it:
 * Chrome appears to drop touch emulation when the CDP session detaches, so the
 * end state is right either way. `setDeviceMetricsOverride` does *not* behave
 * that way — deleting its clear fails its e2e — which is precisely why one
 * cannot be assumed from the other.
 *
 * So the end-state test is kept, because the end state is what matters to the
 * owner, and this file asserts the thing it cannot: that **the daemon sends
 * the call**. The alternative is depending on an undocumented detach behaviour
 * to protect a profile's keep-alive from a stale `(hover: none)` — which can
 * change what a site renders at all, so a marker in a hover menu would simply
 * not be there, the visit would answer `unknown`, the verification would
 * retire, and the profile would stop sleeping, hours later, with nothing
 * pointing back here.
 */
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { LiveView } from "../src/api/live-view.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** Every CDP call the view makes, in order, with the session it used. */
type Call = { method: string; params: Record<string, unknown>; sessionId?: string };

function viewOverAStubbedBrowser(options: { tabUrl?: string; forChallenge?: string; registry?: Registry } = {}): {
  view: LiveView;
  calls: Call[];
  registry: Registry;
  /** What the stubbed tab is showing; a navigate changes it, as a browser would. */
  showing: () => string;
} {
  const calls: Call[] = [];
  let url = options.tabUrl ?? "about:blank";
  const client = {
    on() {},
    off() {},
    async send(method: string, params: Record<string, unknown>, sessionId?: string) {
      calls.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      if (method === "Target.getTargets") {
        return { targetInfos: [{ targetId: "T1", type: "page", title: "t", url }] };
      }
      // A navigate moves the tab, the way one does. Without this the restore
      // could not tell "still where the daemon put it" from "somebody moved
      // it", which is the only thing it turns on.
      if (method === "Page.navigate") url = String(params["url"]);
      return {};
    },
  };
  const registry = options.registry ?? new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  const view = new LiveView({
    registry,
    logger: pino({ level: "silent" }),
    client: client as never,
    socket: { readyState: 1, send() {}, close() {}, on() {} } as never,
    profile: "anon",
    readOnly: false,
    forChallenge: options.forChallenge ?? null,
  });
  return { view, calls, registry, showing: () => url };
}

describe("what the view puts back before it lets go", () => {
  it("sends both clears, on the session it set them on", async () => {
    const { view, calls } = viewOverAStubbedBrowser();
    await view.attach("T1");
    await view.handleClientMessage(
      JSON.stringify({
        type: "viewport",
        width: 800,
        height: 1180,
        dpr: 2,
        touchPoints: 5,
        coarsePointer: true,
      }),
    );

    // It set both, or the clears below would be putting back nothing.
    expect(calls.map((c) => c.method)).toContain("Emulation.setDeviceMetricsOverride");
    expect(calls.map((c) => c.method)).toContain("Emulation.setTouchEmulationEnabled");

    calls.length = 0;
    await view.stop("test");

    const clearedMetrics = calls.find((c) => c.method === "Emulation.clearDeviceMetricsOverride");
    const clearedTouch = calls.find(
      (c) => c.method === "Emulation.setTouchEmulationEnabled" && c.params["enabled"] === false,
    );
    expect(clearedMetrics, "the viewport override was left behind").toBeDefined();
    expect(clearedTouch, "the touch override was left behind").toBeDefined();
    // On the session, not on the browser: an override set on a session and
    // cleared on the browser is not cleared at all.
    expect(clearedMetrics!.sessionId).toBe("S1");
    expect(clearedTouch!.sessionId).toBe("S1");
  });

  /**
   * And before the detach. A clear sent after `Target.detachFromTarget` goes to
   * a session that no longer exists, which throws into a `.catch` and does
   * nothing — the same silent-no-op shape as the sign-in read that sat forty
   * lines after `page.close()`.
   */
  it("clears before it detaches, not after", async () => {
    const { view, calls } = viewOverAStubbedBrowser();
    await view.attach("T1");
    await view.handleClientMessage(
      JSON.stringify({ type: "viewport", width: 800, height: 1180, coarsePointer: true }),
    );
    calls.length = 0;
    await view.stop("test");

    const methods = calls.map((c) => c.method);
    const detach = methods.indexOf("Target.detachFromTarget");
    expect(detach, "it never detached at all").toBeGreaterThan(-1);
    expect(methods.indexOf("Emulation.clearDeviceMetricsOverride")).toBeLessThan(detach);
    expect(
      methods.findIndex(
        (m, i) =>
          m === "Emulation.setTouchEmulationEnabled" && calls[i]!.params["enabled"] === false,
      ),
    ).toBeLessThan(detach);
  });
});

/**
 * The reopen is the third override, and it was the only one without a clear.
 *
 * The viewport had one and touch emulation had one; this changed **which page a
 * profile sits on** and left it there for ever.
 *
 * Found by the manager failing to reproduce my own verification. Running the
 * "came for the wall" half reopened `id.condenast.com` on `anon`, and the
 * profile was still sitting on it ninety minutes later — so their reading of
 * the *other* half answered `["hello","frame"]` where mine had answered
 * `["idle","hello",…]`, correctly, because the profile genuinely was no longer
 * idle. **The test that proves the daemon puts a page back is also the test
 * that leaves it there**, and a verification that changes the thing it verifies
 * cannot be repeated by anybody, which is the standard.
 *
 * Tested here rather than end-to-end on purpose: that suite serves one origin,
 * so "the wall" and "where the tab was" are the same site and the distinction
 * this turns on cannot be expressed there. I wrote it that way first and it
 * fought the fixture for three runs.
 */
describe("putting the tab back after showing somebody a wall", () => {
  function walled(tabUrl: string): { registry: Registry; challenge: string } {
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const raised = registry.raiseChallenge({
      profile: "anon",
      kind: "login",
      url: "https://walled.example.invalid/sign-in",
      reason: "a wall this viewer came for",
    });
    void tabUrl;
    return { registry, challenge: raised.id };
  }

  it("restores what the tab was showing before the daemon moved it", async () => {
    const { registry, challenge } = walled("http://127.0.0.1:7700/ui/idle?profile=anon");
    const { view, showing } = viewOverAStubbedBrowser({
      registry,
      forChallenge: challenge,
      tabUrl: "http://127.0.0.1:7700/ui/idle?profile=anon",
    });

    await view.attach("T1");
    expect(showing(), "the wall was never opened, so there is nothing to put back").toBe(
      "https://walled.example.invalid/sign-in",
    );

    await view.stop("test");
    expect(showing()).toBe("http://127.0.0.1:7700/ui/idle?profile=anon");

    /**
     * **One close row for one view.**
     *
     * The put-back used to record its explanation as a second `live.closed`,
     * which was survivable only while it ran before the real one. `stop()` now
     * tells the viewer first, so it lands after — and two rows of that type for
     * one view read as a view that closed twice, with
     * `events.find(e => e.type === "live.closed")` taking whichever the
     * ordering happened to put first. Nothing asserted this row at all until
     * now, which is how a type stays wrong.
     */
    const rows = registry.store.recentEvents(50);
    expect(rows.filter((event) => event.type === "live.closed").length).toBe(1);
    expect(
      rows.find((event) => event.type === "live.tab_restored")?.msg,
      "the put-back left no trace of its own",
    ).toContain("put the tab back");
  });

  /**
   * Unless somebody moved it. If the owner signed in, the tab has gone on to
   * wherever that took them — and dragging it back to the wall they just
   * cleared would be the reopen's own defect in reverse: the daemon navigating
   * somebody's browser somewhere they did not ask to go.
   *
   * `sameSite` was the first version of this check and it is too loose by
   * exactly the margin that matters: a wall and the page somebody reaches after
   * clearing it are usually on one site, which is what signing in looks like.
   */
  it("leaves it alone when the viewer went somewhere with it", async () => {
    const { registry, challenge } = walled("about:blank");
    const { view, calls, showing } = viewOverAStubbedBrowser({
      registry,
      forChallenge: challenge,
      tabUrl: "about:blank",
    });

    await view.attach("T1");
    // The owner moves on, the way signing in does — and to the same site,
    // which is the case a same-site check gets wrong.
    await view.handleClientMessage(
      JSON.stringify({ type: "open", url: "https://walled.example.invalid/account" }),
    );
    expect(showing()).toBe("https://walled.example.invalid/account");

    calls.length = 0;
    await view.stop("test");
    expect(
      calls.some((c) => c.method === "Page.navigate"),
      "the daemon dragged the tab back from where they went",
    ).toBe(false);
    expect(showing()).toBe("https://walled.example.invalid/account");
  });

  /**
   * And a viewer who never triggered a reopen has nothing to put back. This is
   * the common case — every ordinary attach — and a restore firing there would
   * be a navigation nobody asked for, which is the defect this area is named
   * after.
   */
  it("navigates nothing when it never moved the tab", async () => {
    const { view, calls, showing } = viewOverAStubbedBrowser({ tabUrl: "https://example.test/" });
    await view.attach("T1");
    calls.length = 0;
    await view.stop("test");
    expect(calls.some((c) => c.method === "Page.navigate")).toBe(false);
    expect(showing()).toBe("https://example.test/");
  });
});
