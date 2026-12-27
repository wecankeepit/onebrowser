/**
 * One enforcing session per tab, 9 October 2026.
 *
 * Every `Target.attachToTarget` on the daemon's CDP connection announces itself
 * to the watch, whoever sent it: the supervisor's idle page, the live view,
 * parking, the reading tools. The watch took each for a new tab. The idle
 * page's session detached mid-enable and every headed launch logged "could not
 * enforce on a new target" while the tab was enforced all along; a live view's
 * session got a second interception on the same tab. These feed the watch the
 * events Chrome sends; launch-enforcement.e2e.test.ts does it with a real one.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/logging.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string };

function fakeCdp() {
  const handlers = new Map<string, ((event: unknown) => void)[]>();
  const sent: Sent[] = [];
  /** Sessions whose next getFrameTree fails because they were detached first. */
  const detachMidEnable = new Set<string>();
  const gone = new Set<string>();
  const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    for (const fn of handlers.get("event") ?? []) fn({ method, params, sessionId });
  };
  const client = {
    on(name: string, fn: (event: unknown) => void) {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
    async send(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
      sent.push({ method, params, sessionId });
      if (method === "Page.getFrameTree") {
        if (sessionId && detachMidEnable.has(sessionId)) {
          emit("Target.detachedFromTarget", { sessionId, targetId: "tab-1" });
          throw new Error(`the session for Page.getFrameTree was detached (session ${sessionId})`);
        }
        return { frameTree: { frame: { id: `root-${sessionId}` } } };
      }
      if (method === "Target.attachToTarget" && gone.has(String(params["targetId"]))) {
        throw new Error("No target with given id found");
      }
      return {};
    },
  };
  return { client: client as unknown as CdpClient, sent, emit, detachMidEnable, gone };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

let registry: Registry;
let lines: { level: number; msg: string }[];
let watcher: NavigationWatcher;
let cdp: ReturnType<typeof fakeCdp>;

beforeEach(async () => {
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  lines = [];
  const logger = createLogger({
    level: "debug",
    destination: { write: (line: string) => void lines.push(JSON.parse(line)) } as never,
  });
  watcher = new NavigationWatcher({ registry, profile: registry.profile("anon")!, logger, daemonOrigin: () => registry.daemonOriginFor("anon") });
  cdp = fakeCdp();
  await watcher.start(cdp.client);
});

const attach = (sessionId: string, targetId = "tab-1") =>
  cdp.emit("Target.attachedToTarget", { sessionId, targetInfo: { type: "page", targetId }, waitingForDebugger: false });
const enabledOn = (sessionId: string) =>
  cdp.sent.filter((s) => s.sessionId === sessionId && /^(Page|Fetch|Network)\.enable$/.test(s.method)).map((s) => s.method);
const warnings = () => lines.filter((l) => l.level >= 40).map((l) => l.msg);

describe("a second session on a tab the watch already enforces", () => {
  it("is left to whoever attached it: nothing enabled on it, one tab counted", async () => {
    attach("own");
    await settle();
    attach("idle-page");
    attach("live-view");
    await settle();
    expect(enabledOn("own")).toEqual(["Page.enable", "Fetch.enable", "Network.enable"]);
    expect(enabledOn("idle-page")).toEqual([]);
    expect(enabledOn("live-view")).toEqual([]);
    expect(watcher.attachedTargets).toBe(1);
    expect(watcher.enforces("tab-1")).toBe(true);
    // And it is still let go, in case it was waiting.
    expect(cdp.sent.some((s) => s.sessionId === "idle-page" && s.method === "Runtime.runIfWaitingForDebugger")).toBe(true);
  });

  it("is ignored even when it arrives while the first is still being enabled", async () => {
    attach("own");
    attach("idle-page");
    await settle();
    expect(enabledOn("idle-page")).toEqual([]);
    expect(watcher.enforces("tab-1")).toBe(true);
  });

  it("detaching leaves the tab enforced, says nothing, and attaches nothing new", async () => {
    attach("own");
    await settle();
    attach("idle-page");
    await settle();
    cdp.emit("Target.detachedFromTarget", { sessionId: "idle-page", targetId: "tab-1" });
    await settle();
    expect(watcher.enforces("tab-1")).toBe(true);
    expect(cdp.sent.filter((s) => s.method === "Target.attachToTarget")).toEqual([]);
    expect(warnings()).toEqual([]);
  });
});

describe("the session enforcing a tab going away while the tab stays", () => {
  /**
   * The order the launch can produce: somebody else's session arrives first,
   * is taken as the enforcing one, and detaches mid-enable (the idle page's
   * did, within 11 ms). The tab must not be left without enforcement.
   */
  it("re-attaches the tab and enforces it on the watch's own session, quietly", async () => {
    cdp.detachMidEnable.add("idle-page");
    attach("idle-page");
    attach("auto");
    await settle();
    expect(warnings()).toEqual([]);
    expect(lines.some((l) => l.msg.includes("detached before enforcement was on"))).toBe(true);
    const reattach = cdp.sent.filter((s) => s.method === "Target.attachToTarget");
    expect(reattach).toEqual([{ method: "Target.attachToTarget", params: { targetId: "tab-1", flatten: true }, sessionId: undefined }]);

    // Chrome answers the attach with the new session.
    attach("watch-own");
    await settle();
    expect(enabledOn("watch-own")).toEqual(["Page.enable", "Fetch.enable", "Network.enable"]);
    expect(watcher.enforces("tab-1")).toBe(true);
  });

  it("does not try once the tab is gone, beyond one quiet attempt", async () => {
    attach("own");
    await settle();
    cdp.gone.add("tab-1");
    cdp.emit("Target.detachedFromTarget", { sessionId: "own", targetId: "tab-1" });
    await settle();
    expect(watcher.enforces("tab-1")).toBe(false);
    expect(warnings()).toEqual([]);
  });

  it("does not re-attach after the watch was stopped", async () => {
    attach("own");
    await settle();
    await watcher.stop();
    cdp.emit("Target.detachedFromTarget", { sessionId: "own", targetId: "tab-1" });
    await settle();
    expect(cdp.sent.filter((s) => s.method === "Target.attachToTarget")).toEqual([]);
  });
});

describe("a failure that is not a detach", () => {
  it("still warns, because a tab that could not be enforced is a fault", async () => {
    const send = cdp.client.send.bind(cdp.client);
    (cdp.client as unknown as { send: typeof send }).send = async (method, params, sessionId) => {
      if (method === "Fetch.enable") throw new Error("Fetch.enable failed");
      return send(method, params, sessionId);
    };
    attach("own");
    await settle();
    expect(warnings()).toEqual(["could not enforce on a new target"]);
  });
});

/**
 * Card W1b (21 December 2026): linuxbox's not_found fetch of a public page left two navigation slots for one `page.goto`, 53 ms apart. The watch counts
 * every top-level document request the tab makes (the Fetch domain pauses each one, at the request stage), so a redirect hop is a second request the site
 * answered and is counted as one; a sub-frame's document is not. This pins that: the recipe's single goto is not counted twice by us, the page's own hop is.
 */
describe("what the watch counts as a navigation (card W1b)", () => {
  const paused = (requestId: string, url: string, frameId: string, more: Record<string, unknown> = {}) =>
    cdp.emit("Fetch.requestPaused", { requestId, frameId, request: { url }, ...more }, "own");

  it("counts one profile slot and one site slot for each top-level document request, a redirect hop included, and none for a sub-frame's", async () => {
    attach("own");
    await settle();
    const site = "https://www.example.com/places/one";
    paused("r1", site, "root-own");
    await settle();
    expect(registry.pacer("anon").navigationsThisHour).toBe(1);
    expect(registry.domainPacer("anon", site)!.navigationsThisHour).toBe(1);
    // The server answered r1 with a redirect; Chrome pauses the request it makes next, as a new one that names the first.
    paused("r2", "https://www.example.com/places/one/", "root-own", { redirectedRequestId: "r1" });
    await settle();
    expect(registry.pacer("anon").navigationsThisHour).toBe(2);
    expect(registry.domainPacer("anon", site)!.navigationsThisHour).toBe(2);
    // An embedded frame's document is not a navigation.
    paused("r3", "https://ads.example.net/frame", "child-frame");
    await settle();
    expect(registry.pacer("anon").navigationsThisHour).toBe(2);
    // Every one of them was let through.
    expect(cdp.sent.filter((s) => s.method === "Fetch.continueRequest").map((s) => s.params["requestId"])).toEqual(["r1", "r2", "r3"]);
  });
});
