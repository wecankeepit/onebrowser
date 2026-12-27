/**
 * Session grants, the CDP proxy, and post-grant enforcement, end to end.
 *
 * Two fixture servers stand in for two subscription sites. Chrome resolves any
 * host ending in `.localhost` to loopback, and tldts treats `localhost` as a
 * public suffix, so `a.localhost` and `b.localhost` are two distinct
 * registrable domains served from one machine — which is exactly the shape of
 * the thing being tested, without a real site or a single packet leaving the
 * host.
 */
import { createServer, type Server } from "node:http";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { chromium, type Browser } from "playwright-core";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { localAddresses } from "../src/net/bind.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { profileDataDir } from "../src/paths.ts";
import { removeTestProfileDir, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { VIOLATION_LIMIT } from "../src/sessions/index.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEARDOWN_MS } from "./helpers.ts";

const PROFILE_A = "e2esitea";
const PROFILE_B = "e2esiteb";
/**
 * A third profile that exists only to be switched off, M19. It claims a domain
 * and never launches, which is exactly the shape that broke anonymous LinkedIn
 * fetches on 13 September.
 */
const PROFILE_C = "e2esitec";
const CDP_PORT_A = 7910;
const CDP_PORT_B = 7911;
/** Never launched; it only has to be unique and inside the reserved range. */
const CDP_PORT_C = 7912;
const DAEMON_PORT = 7953;
const TOKEN = "examplement-e2e-token";

const logger = pino({ level: "silent" });

let serverA: Server;
let serverB: Server;
let serverC: Server;
let portA: number;
let portB: number;
let portC: number;
let hitsA: string[] = [];
let hitsB: string[] = [];
const hitsC: string[] = [];

let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let watcher: NavigationWatcher;
let profileA: ResolvedProfile;
let app: ReturnType<typeof buildApp>;
let httpServers: Awaited<ReturnType<typeof listenOn>> = [];
let configDir: string;
let lanAddress: string | null = null;

function page(title: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
}

const LOGIN_WALL = `<!doctype html><html><head><title>Sign in</title></head>
  <body><form><input name="email"><input type="password" name="password"></form></body></html>`;

function fixture(hits: string[], title: string): Server {
  return createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    hits.push(request.url ?? "/");
    if (path === "/wall") {
      response.writeHead(200, { "content-type": "text/html" }).end(LOGIN_WALL);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(page(title));
  });
}

function configText(): string {
  const doc = baseConfig() as any;
  doc.daemon.port = DAEMON_PORT;
  doc.profiles = [
    doc.profiles[0],
    { id: PROFILE_A, class: "subs", cdp_port: CDP_PORT_A, domains: ["a.localhost"] },
    { id: PROFILE_B, class: "subs", cdp_port: CDP_PORT_B, domains: ["b.localhost"] },
    // Configured, claiming a domain, and switched off.
    { id: PROFILE_C, class: "subs", cdp_port: CDP_PORT_C, domains: ["c.localhost"], enabled: false },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  serverA = fixture(hitsA, "Site A");
  serverB = fixture(hitsB, "Site B");
  serverC = fixture(hitsC, "Site C");
  await new Promise<void>((r) => serverA.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => serverB.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => serverC.listen(0, "127.0.0.1", r));
  portA = (serverA.address() as AddressInfo).port;
  portB = (serverB.address() as AddressInfo).port;
  portC = (serverC.address() as AddressInfo).port;

  const config = parseConfig(configText());
  profileA = config.profiles.find((p) => p.id === PROFILE_A)!;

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

  // Only profile A is launched. Profile B exists to claim a domain, which is
  // all it takes to make navigating there a violation.
  supervisor = new ChromeSupervisor({ profile: profileA, logger, windowIndex: 4, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  // Wired the way main.ts wires it, so the idle-tab exemption is under test
  // rather than only under discussion.
  watcher = new NavigationWatcher({
    registry,
    profile: profileA,
    logger,
    daemonOrigin: () => registry.daemonOriginFor(PROFILE_A),
  });
  await watcher.start(supervisor.cdp!);

  configDir = await mkdtemp(join(tmpdir(), "onebrowser-enforce-"));
  const file = join(configDir, "profiles.yaml");
  await writeFile(file, configText());
  const configStore = new ConfigStore(file);
  await configStore.load();

  lanAddress =
    localAddresses().find((a) => a.family === "IPv4" && !a.internal)?.address ?? null;

  app = buildApp({
    logger,
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    bindAddress: lanAddress ?? "127.0.0.1",
    port: DAEMON_PORT,
  });
  httpServers = await listenOn(app, lanAddress ? [lanAddress, "127.0.0.1"] : ["127.0.0.1"], DAEMON_PORT);
}, 90_000);

afterAll(async () => {
  await watcher?.stop();
  await Promise.all(httpServers.map(closeServer));
  await app?.close();
  await supervisor?.stop();
  store?.close();
  await closeServer(serverA!);
  await closeServer(serverB!);
  await closeServer(serverC!);
  await removeTestProfileDir(profileDataDir(PROFILE_A));
  if (configDir) await rm(configDir, { recursive: true, force: true });
}, 30_000);

const post = (url: string, body: unknown) =>
  app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
    payload: body as object,
  });

const status = async (): Promise<StatusDocument> =>
  (
    await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json();

async function grantOnA(): Promise<{ session_id: string; cdp_http_url: string }> {
  const response = await post("/api/sessions", { url: `http://a.localhost:${portA}/` });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe("granting a session", () => {
  it("403s a URL claimed by another profile when the hint names this one", async () => {
    const response = await post("/api/sessions", {
      url: `http://b.localhost:${portB}/`,
      profile: PROFILE_A,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "class_boundary" });
    expect(String(response.json().detail)).toContain(`served by "${PROFILE_B}"`);
    expect(hitsB).toEqual([]);
  });

  it("403s a Google URL asked for on a subs profile, and nothing leaves the machine", async () => {
    for (const url of [
      "https://www.google.com/search?q=onebrowser",
      "https://accounts.google.com/signin",
    ]) {
      const response = await post("/api/sessions", { url, profile: PROFILE_A });
      expect(response.statusCode, url).toBe(403);
      expect(String(response.json().detail)).toContain("Google-owned");
    }
    // The refusal is a decision, not a fetch: no navigation happened, so
    // navigations_today for either profile is untouched.
    const document = await status();
    for (const profile of document.profiles) {
      expect(profile.navigations_today, profile.id).toBe(0);
    }
  });

  /**
   * The regression that broke the daemon on 7 September 2026.
   *
   * The idle page refreshes itself every ten seconds. A meta refresh is a
   * top-level document navigation, the watch counts every top-level
   * navigation, and 360 an hour against a max_per_hour of 40 exhausted all
   * three profiles' hour and then their day within minutes of every restart —
   * refusing googlong's work and the owner's own reading from their phone.
   *
   * Pacing exists so the daemon does not look like a robot to a site. Loopback
   * is not a site.
   */
  it("does not count the daemon talking to itself in its own idle tab", async () => {
    const before = (await status()).profiles.find((p) => p.id === PROFILE_A)!;

    const targets = (await supervisor.cdp!.send("Target.getTargets", {})) as {
      targetInfos?: Array<{ targetId?: string; type?: string }>;
    };
    const page = targets.targetInfos!.find((t) => t.type === "page")!;
    registry.setIdleTarget(PROFILE_A, page.targetId!);

    const attached = (await supervisor.cdp!.send("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    })) as { sessionId: string };

    const idle = `http://127.0.0.1:${registry.config.daemon.port}/ui/idle?profile=${PROFILE_A}`;
    for (let i = 0; i < 10; i += 1) {
      await supervisor.cdp!.send("Page.navigate", { url: idle }, attached.sessionId);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await supervisor.cdp!
      .send("Target.detachFromTarget", { sessionId: attached.sessionId })
      .catch(() => undefined);
    registry.setIdleTarget(PROFILE_A, null);

    const after = (await status()).profiles.find((p) => p.id === PROFILE_A)!;
    expect(after.navigations_today).toBe(before.navigations_today);
    expect(after.pacing.next_allowed_at).toBeNull();
  }, 60_000);

  it("hands back a proxy URL and never Chrome's own port", async () => {
    const session = await grantOnA();
    expect(session.cdp_http_url).toContain(`/api/cdp/${PROFILE_A}/`);
    expect(JSON.stringify(session)).not.toContain(String(CDP_PORT_A));
  });
}, TEARDOWN_MS);

describe("a consumer driving Chrome through the proxy", () => {
  let browser: Browser;
  let sessionId: string;

  beforeAll(async () => {
    const session = await grantOnA();
    sessionId = session.session_id;
    // Connect the way a consuming project would: over the LAN address if this
    // host has one, which is what the proxy exists for.
    const endpoint = session.cdp_http_url.replace("127.0.0.1", lanAddress ?? "127.0.0.1");
    browser = await chromium.connectOverCDP(endpoint, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close().catch(() => {});
  });

  it("sees the fixture page it was granted", async () => {
    const context = browser.contexts()[0]!;
    const consumerPage = await context.newPage();
    await consumerPage.goto(`http://a.localhost:${portA}/`, { waitUntil: "domcontentloaded" });
    expect(await consumerPage.title()).toBe("Site A");
    expect(hitsA.length).toBeGreaterThan(0);
    await consumerPage.close();
  }, 30_000);

  it("is blocked before the request leaves when it navigates to another profile's domain", async () => {
    const context = browser.contexts()[0]!;
    const consumerPage = await context.newPage();
    // A page the daemon has already attached to, which is every page a consumer
    // works in after its first navigation.
    await consumerPage.goto(`http://a.localhost:${portA}/`, { waitUntil: "domcontentloaded" });

    const before = hitsB.length;
    await expect(
      consumerPage.goto(`http://b.localhost:${portB}/`, { waitUntil: "domcontentloaded" }),
    ).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT|net::/);

    // The request never left: the fixture on the other side saw nothing.
    expect(hitsB.length).toBe(before);

    const document = await status();
    const a = document.profiles.find((p) => p.id === PROFILE_A)!;
    expect(a.denials_today).toBeGreaterThan(0);

    const denial = document.events.find((e) => e.type === "policy.denied");
    expect(denial).toBeDefined();
    expect(denial!.profile).toBe(PROFILE_A);
    expect(denial!.msg).toContain("b.localhost");
    expect(denial!.msg).toContain(`claimed by profile "${PROFILE_B}"`);
    // The granting session's caller address is on the record.
    expect(denial!.msg).toMatch(/from \S+/);

    await consumerPage.close();
  }, 30_000);

  /**
   * The one the unit tests could not reach, M19.
   *
   * `decideNavigation` reads `enabled` so a switched-off `subs` profile claims
   * no domains — and `NavigationWatch` built its fact objects by hand, dropped
   * the field, and `enabled !== false` read the absence as "on". So the guard
   * held on every path that passed whole profiles and was invisible on this
   * one, which is the path that actually fails the request inside Chrome.
   *
   * Pasting the M19 block into the live config is what found it: anonymous
   * LinkedIn fetches answered `upstream, ERR_BLOCKED_BY_CLIENT` for about
   * twenty seconds. A unit test on `decideNavigation` passed throughout.
   *
   * So this one goes through a real Chrome with a real watch attached, and
   * checks the fixture on the other side actually saw the request — the same
   * evidence the denial test uses, read the other way round.
   */
  it("lets a page through to a domain claimed by a profile that is switched off", async () => {
    const context = browser.contexts()[0]!;
    const consumerPage = await context.newPage();
    await consumerPage.goto(`http://a.localhost:${portA}/`, { waitUntil: "domcontentloaded" });

    const before = hitsC.length;
    await expect(
      consumerPage.goto(`http://c.localhost:${portC}/`, { waitUntil: "domcontentloaded" }),
    ).resolves.toBeTruthy();

    // The request left the machine and the fixture answered it.
    expect(hitsC.length).toBeGreaterThan(before);
    expect(await consumerPage.title()).toBe("Site C");

    // And nothing was recorded against the profile for going there.
    const document = await status();
    const denial = document.events.find(
      (e) => e.type === "policy.denied" && String(e.msg).includes("c.localhost"),
    );
    expect(denial).toBeUndefined();

    await consumerPage.close();
  }, 30_000);

  it("bounces a brand-new tab that opens straight onto a denied domain", async () => {
    // Interception cannot cover the gap between a tab existing and the daemon
    // attaching to it, so section 7's backstop takes over: the tab is sent to
    // about:blank and the denial is recorded either way.
    const context = browser.contexts()[0]!;
    const consumerPage = await context.newPage();
    await consumerPage
      .goto(`http://b.localhost:${portB}/`, { waitUntil: "domcontentloaded" })
      .catch(() => {});
    await consumerPage.waitForURL("about:blank", { timeout: 10_000 }).catch(() => {});

    expect(consumerPage.url()).toBe("about:blank");
    const document = await status();
    expect(document.events.filter((e) => e.type === "policy.denied").length).toBeGreaterThan(1);
    await consumerPage.close();
  }, 30_000);

  it("closes the session after three violations", async () => {
    // Two violations happened above. The third closes the session, which drops
    // the proxy socket underneath this consumer, so nothing is driven after it.
    const context = browser.contexts()[0]!;
    const consumerPage = await context.newPage().catch(() => null);
    await consumerPage
      ?.goto(`http://b.localhost:${portB}/`, { waitUntil: "domcontentloaded", timeout: 5000 })
      .catch(() => {});

    const session = registry.sessions.get(sessionId)!;
    expect(session.violations).toBeGreaterThanOrEqual(VIOLATION_LIMIT);
    expect(registry.sessions.open(sessionId)).toBeUndefined();
    expect(session.closed_reason).toBe("violation_limit");

    const document = await status();
    expect(document.events.some((e) => e.type === "session.closed")).toBe(true);
    // An earlier grant in this file is still open, so the count is not zero;
    // what matters is that this session is no longer among them.
    expect(registry.sessions.openForProfile(PROFILE_A).map((s) => s.id)).not.toContain(sessionId);
  }, 30_000);

  it("records the session a challenge happened in", async () => {
    // Section 9's Challenge carries session_id; nothing was filling it in.
    const raised = registry.recordInterstitial({
      profile: PROFILE_A,
      kind: "rate_limit",
      url: `http://a.localhost:${portA}/sorry/x`,
      reason: "raised by this test",
      during: "session",
      sessionId: registry.sessions.currentSession(PROFILE_A)?.id ?? null,
    });
    expect(registry.store.challenge(raised.challenge.id)!.session_id).toBe(
      registry.sessions.currentSession(PROFILE_A)?.id ?? null,
    );
  });

  it("refuses a new proxy connection once the session is closed", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/cdp/${PROFILE_A}/${sessionId}/json/version`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "no_such_session" });
  });
});

describe("detection on a consumer's own navigation", () => {
  let browser: Browser;

  beforeAll(async () => {
    // Start from a clean profile: an open challenge would refuse the grant.
    for (const open of registry.store.openChallenges(PROFILE_A)) {
      registry.store.resolveChallenge(open.id, "human");
    }
    const grant = await post("/api/sessions", { url: `http://a.localhost:${portA}/` });
    expect(grant.statusCode).toBe(200);
    browser = await chromium.connectOverCDP(grant.json().cdp_http_url, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close().catch(() => {});
  });

  it("raises a login challenge when a page the consumer opened asks for a password", async () => {
    const consumerPage = await browser.contexts()[0]!.newPage();
    await consumerPage.goto(`http://a.localhost:${portA}/wall`, { waitUntil: "load" });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !registry.store.pendingChallenge(PROFILE_A)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const pending = registry.store.pendingChallenge(PROFILE_A)!;
    expect(pending).toBeDefined();
    expect(pending.kind).toBe("login");
    expect(pending.title).toBe("Sign in");
    expect(pending.url).toContain("/wall");
    expect(pending.detected_during).toBe("session");
    // Section 9: the challenge carries the session it happened in.
    expect(pending.session_id).not.toBeNull();

    const document = await status();
    expect(document.attention.some((item) => item.id === pending.id)).toBe(true);
    await consumerPage.close();
  }, 40_000);

  it("resolves it automatically when the next page is clean", async () => {
    const consumerPage = await browser.contexts()[0]!.newPage();
    await consumerPage.goto(`http://a.localhost:${portA}/`, { waitUntil: "load" });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && registry.store.pendingChallenge(PROFILE_A)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(registry.store.pendingChallenge(PROFILE_A)).toBeNull();
    const resolved = (await status()).events.find((e) => e.type === "challenge.resolved");
    expect(resolved).toBeDefined();
    // Nobody was watching, so it resolves itself rather than crediting a human.
    expect(resolved!.msg).toContain("auto");
    await consumerPage.close();
  }, 40_000);
});

describe("the daemon's own rules still hold", () => {
  it("refuses to launch Chrome with a data directory outside the profile root", () => {
    expect(
      () => new ChromeSupervisor({ profile: profileA, logger, userDataDir: "/tmp/elsewhere", headless: TEST_HEADLESS }),
    ).toThrow(/outside the onebrowser profile root/);
  });

  it("refuses to launch Chrome with no data directory at all", () => {
    expect(() => new ChromeSupervisor({ profile: profileA, logger, userDataDir: "", headless: TEST_HEADLESS })).toThrow(
      /without an explicit --user-data-dir/,
    );
  });
});
