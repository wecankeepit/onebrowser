/**
 * Enforcement on a freshly launched profile, with a real Chrome, 9 October 2026.
 *
 * Every headed launch logged "could not enforce on a new target" (41 lines on
 * the 9th), and the question was whether the first window's tab went
 * unenforced. Measured: it did not. The detached session was the supervisor's
 * own idle-page session, which the watch had taken for a new tab; the tab was
 * enforced on the auto-attached session throughout. The watch now enforces on
 * one session per tab and leaves the others to whoever attached them, and this
 * pins both halves against Chrome: every tab is enforced before its first
 * request, and somebody else's session on a tab changes nothing.
 *
 * Wired as src/main.ts wires it: the watch starts when the supervisor says
 * running. Headless by default (ONEBROWSER_HEADED=1 for the headed launch,
 * whose idle page is the session that used to detach); the other session is
 * attached here by hand either way.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { createLogger } from "../src/logging.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { closeServer } from "../src/api/server.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  baseConfig,
  refuseIfQuiet,
  removeTestProfileDir,
  TEARDOWN_MS,
  TEST_HEADLESS,
  TEST_QUIET_FILE,
  yaml,
} from "./helpers.ts";

const PROFILE = "e2elaunch";
const CDP_PORT = 7920;
const DAEMON_PORT = 7959;

let allowed: Server;
let denied: Server;
let allowedOrigin: string;
let deniedOrigin: string;
const deniedHits: string[] = [];
let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let watcher: NavigationWatcher;
const lines: { level: number; msg: string }[] = [];
let enforcedAfterMs = -1;

const page = (title: string) => `<!doctype html><title>${title}</title><h1>${title}</h1>`;

beforeAll(async () => {
  refuseIfQuiet();
  allowed = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html" }).end(page("Allowed")));
  denied = createServer((request, response) => {
    deniedHits.push(request.url ?? "/");
    response.writeHead(200, { "content-type": "text/html" }).end(page("Denied"));
  });
  await new Promise<void>((r) => allowed.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => denied.listen(0, "127.0.0.1", r));
  allowedOrigin = `http://a.localhost:${(allowed.address() as AddressInfo).port}`;
  deniedOrigin = `http://b.localhost:${(denied.address() as AddressInfo).port}`;

  const doc = baseConfig() as any;
  doc.daemon.port = DAEMON_PORT;
  doc.profiles = [
    doc.profiles[0],
    { id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["a.localhost"] },
    // Never started: here so b.localhost is another profile's, which this one is refused.
    { id: `${PROFILE}b`, class: "subs", cdp_port: CDP_PORT + 1, domains: ["b.localhost"] },
  ];
  const config = parseConfig(yaml(doc));
  const profile = config.profiles.find((p) => p.id === PROFILE) as ResolvedProfile;
  store = new Store(":memory:");
  registry = new Registry({
    config,
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
    quietFile: TEST_QUIET_FILE,
  });
  const logger = createLogger({
    level: "debug",
    destination: { write: (line: string) => void lines.push(JSON.parse(line)) } as never,
  });
  supervisor = new ChromeSupervisor({
    profile,
    logger,
    windowIndex: 9,
    headless: TEST_HEADLESS,
    idlePageUrl: `http://127.0.0.1:${DAEMON_PORT}/ui/idle?profile=${PROFILE}`,
    onIdleTarget: (targetId) => registry.setIdleTarget(PROFILE, targetId),
  });
  registry.attach(supervisor);
  watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(PROFILE) });
  registry.attachWatcher(PROFILE, watcher);
  supervisor.on("state", (state) => {
    if (state === "running") void watcher.start(supervisor.cdp!);
  });

  await supervisor.start();
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    const pages = await pageTargets();
    if (pages.length > 0 && pages.every((t) => watcher.enforces(t.targetId))) {
      enforcedAfterMs = Date.now() - started;
      break;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}, 60_000);

afterAll(async () => {
  await watcher?.stop();
  await supervisor?.stop();
  await removeTestProfileDir(supervisor.userDataDir);
  store?.close();
  await closeServer(allowed);
  await closeServer(denied);
}, TEARDOWN_MS);

async function pageTargets(): Promise<{ targetId: string; url: string }[]> {
  const list = (await supervisor.cdp!.send("Target.getTargets", {})) as { targetInfos: { targetId: string; type: string; url: string }[] };
  return list.targetInfos.filter((t) => t.type === "page");
}

const navigations = () => store.counters(PROFILE).navigations_today;
const warnings = () => lines.filter((l) => l.level >= 40).map((l) => l.msg);

describe("a freshly launched profile", () => {
  it("has every page tab enforced, and logs no failure to enforce", async () => {
    expect(enforcedAfterMs, "the launch's tabs were never all enforced").toBeGreaterThanOrEqual(0);
    const pages = await pageTargets();
    expect(pages.length).toBeGreaterThan(0);
    for (const target of pages) expect(watcher.enforces(target.targetId), target.url).toBe(true);
    expect(watcher.attachedTargets).toBe(pages.length);
    expect(warnings()).not.toContain("could not enforce on a new target");
  });

  it("enforces a new tab before its first request leaves", async () => {
    const browser = supervisor.browser!;
    const tab = await browser.contexts()[0]!.newPage();
    try {
      await expect(tab.goto(`${deniedOrigin}/first`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
      expect(deniedHits).toEqual([]);
      // Chrome commits its own error page for the refusal; let it land first.
      await tab.waitForURL(/^chrome-error:/).catch(() => undefined);
      await tab.goto(`${allowedOrigin}/`);
      expect(await tab.title()).toBe("Allowed");
    } finally {
      await tab.close();
    }
  }, 30_000);
});

describe("somebody else's session on an enforced tab", () => {
  /**
   * The idle page's, the live view's, parking's, the reading tools': each is a
   * `Target.attachToTarget` on this same connection.
   */
  it("is not taken for a new tab: one decision per request while it is held, and the tab stays enforced after it goes", async () => {
    const cdp = supervisor.cdp!;
    const [target] = await pageTargets();
    const tabs = watcher.attachedTargets;
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target!.targetId, flatten: true })) as { sessionId: string };
    await new Promise((r) => setTimeout(r, 200));
    expect(watcher.attachedTargets).toBe(tabs);

    const before = navigations();
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = new Promise<void>((resolve) => {
      const onEvent = (event: { method: string; sessionId?: string }) => {
        if (event.method === "Page.loadEventFired" && event.sessionId === sessionId) {
          cdp.off("event", onEvent);
          resolve();
        }
      };
      cdp.on("event", onEvent);
    });
    await cdp.send("Page.navigate", { url: `${allowedOrigin}/held` }, sessionId);
    await loaded;
    expect(navigations() - before, "the navigation was decided more than once").toBe(1);

    await cdp.send("Target.detachFromTarget", { sessionId });
    await new Promise((r) => setTimeout(r, 200));
    expect(watcher.enforces(target!.targetId)).toBe(true);
    expect(watcher.attachedTargets).toBe(tabs);
    expect(warnings()).not.toContain("could not enforce on a new target");

    // Still enforced in fact, not only in the watch's own account of it.
    const tab = (supervisor.browser!.contexts()[0]!.pages()).find((p) => p.url().startsWith(allowedOrigin))!;
    await expect(tab.goto(`${deniedOrigin}/after`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(deniedHits).toEqual([]);
  }, 30_000);
});
