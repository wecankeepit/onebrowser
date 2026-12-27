/**
 * The breaker, end to end, against a fixture that behaves like a site which has
 * decided this profile is a robot.
 *
 * The fixture serves `/sorry/` pages saying "unusual traffic" on an unclaimed
 * `*.localhost` name, which resolves to `anon` exactly as any other unclaimed
 * domain does. Three of them trip the breaker, which resets the profile,
 * refuses further work, and shows itself on the dashboard — all without a
 * single packet leaving the machine.
 */
import { createServer, type Server } from "node:http";
import { existsSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { chromium, type Browser } from "playwright-core";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { profileDataDir } from "../src/paths.ts";
import { removeTestProfileDir, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";
import { setGoogleSearchProfile } from "../src/engines/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { TEARDOWN_MS } from "./helpers.ts";

/**
 * Deliberately not "anon": that profile id belongs to the daemon the owner
 * may have running, whose Chrome holds a lock on that directory and whose data
 * this test would otherwise delete on the way out.
 */
const PROFILE = "e2ebreaker";
const CDP_PORT = 7907;
const DAEMON_PORT = 7951;
const TOKEN = "breaker-e2e-xxxxn";
const TRIP_AFTER = 3;
/** A file the reset must delete, which is how "a fresh directory" is proved. */
const SENTINEL = "onebrowser-e2e-sentinel";

const logger = pino({ level: "silent" });

let fixture: Server;
let port: number;
let sorryHits = 0;

let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let watcher: NavigationWatcher;
let profile: ResolvedProfile;
let app: ReturnType<typeof buildApp>;
let httpServers: Awaited<ReturnType<typeof listenOn>> = [];
let configDir: string;
let firstPid: number | null = null;
let consumer: Browser | null = null;

function configText(): string {
  const doc = baseConfig() as any;
  doc.daemon.port = DAEMON_PORT;
  doc.defaults.pacing.min_interval_ms = 0;
  doc.defaults.pacing.jitter_ms = 0;
  doc.defaults.breaker = { trip_after: TRIP_AFTER, within_minutes: 30, cooldown_minutes: 180 };
  doc.profiles = [
    {
      id: PROFILE,
      class: "anon",
      cdp_port: CDP_PORT,
      reset: { every: "7d", on_breaker_trip: true },
    },
  ];
  return yaml(doc);
}

const sorryUrl = (n: number) => `http://sorry.localhost:${port}/sorry/index?n=${n}`;

async function status(): Promise<StatusDocument> {
  return (
    await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json();
}

const post = (url: string, body?: unknown) =>
  app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
    ...(body ? { payload: body as object } : {}),
  });

/** The reset that follows a trip is fire-and-forget, so wait it out. */
async function waitForReset(timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const done =
      registry.store.resetState(PROFILE).last_at !== null &&
      supervisor.state === "running" &&
      supervisor.pid !== firstPid;
    if (done) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the profile did not finish resetting: state=${supervisor.state}`);
}

function watch(): void {
  const client = supervisor.cdp;
  if (client) void watcher.start(client).catch(() => {});
}

beforeAll(async () => {
  refuseIfQuiet();
  // Google searches go to this test's own profile, as main.ts sets it from the settings.
  setGoogleSearchProfile(PROFILE);
  fixture = createServer((request, response) => {
    if ((request.url ?? "").startsWith("/sorry/")) {
      sorryHits += 1;
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(
          "<!doctype html><title>Sorry...</title><p>Our systems have detected unusual traffic from your computer network.</p>",
        );
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Fine</title>");
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  port = (fixture.address() as AddressInfo).port;

  const config = parseConfig(configText());
  profile = config.profiles[0]!;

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

  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 6, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
  // The daemon re-attaches enforcement whenever Chrome comes back, which after
  // a reset it does.
  supervisor.on("state", (state) => {
    if (state === "running") watch();
  });
  await supervisor.start();
  watch();
  firstPid = supervisor.pid;
  writeFileSync(join(supervisor.userDataDir, SENTINEL), "before the reset");

  configDir = await mkdtemp(join(tmpdir(), "onebrowser-breaker-"));
  const file = join(configDir, "profiles.yaml");
  await writeFile(file, configText());
  const configStore = new ConfigStore(file);
  await configStore.load();

  app = buildApp({
    logger,
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
  });
  httpServers = await listenOn(app, ["127.0.0.1"], DAEMON_PORT);
}, 90_000);

afterAll(async () => {
  setGoogleSearchProfile("anon");
  await consumer?.close().catch(() => {});
  await watcher?.stop();
  await Promise.all(httpServers.map(closeServer));
  await app?.close();
  await supervisor?.stop();
  store?.close();
  await closeServer(fixture!);
  await removeTestProfileDir(profileDataDir(PROFILE));
  if (configDir) await rm(configDir, { recursive: true, force: true });
}, 30_000);

describe("interstitials trip the breaker", () => {
  it("counts each /sorry/ navigation and opens the breaker on the third", async () => {
    const grant = await post("/api/sessions", { url: `http://sorry.localhost:${port}/` });
    expect(grant.statusCode).toBe(200);
    expect(grant.json().profile).toBe(PROFILE);

    consumer = await chromium.connectOverCDP(grant.json().cdp_http_url, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const page = await consumer.contexts()[0]!.newPage();

    /**
     * A navigation that never reaches the fixture is a lost test rather than a
     * lost detection, and one goes missing here about once in twenty full runs
     * — most likely the first one on a brand-new tab, which is the navigation
     * the enforcement attach is racing. Wait for each to land and drive it
     * again if it did not, so the assertion below is about the breaker rather
     * than about whether three requests happened to get out.
     */
    const landed = async (before: number): Promise<boolean> => {
      for (let waited = 0; waited < 20 && sorryHits === before; waited += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return sorryHits > before;
    };

    for (let i = 0; i < TRIP_AFTER; i++) {
      const before = sorryHits;
      // The last one trips the breaker, which resets the profile out from under
      // this connection, so a rejection here is expected rather than a failure.
      await page.goto(sorryUrl(i), { waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => {});
      if (!(await landed(before))) {
        await page.goto(sorryUrl(i), { waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => {});
        await landed(before);
      }
    }
    await page.close().catch(() => {});
    await waitForReset();

    /**
     * The fixture really was visited, so this is a detection rather than a
     * guess — but not necessarily three times, and that is not a flaw.
     *
     * A `/sorry/` interstitial is recognised from the URL when the request is
     * allowed, before it has been made. So the third navigation trips the
     * breaker, which resets the profile and takes Chrome with it, and its HTTP
     * request may never reach the fixture at all. Two hits and three detections
     * is the system working.
     *
     * This assertion used to demand three, and spent a day being called a flaky
     * lost navigation: it failed about one run in twenty, whenever the reset won
     * the race. A soak of 2300 navigations found none missing, because a soak
     * has no breaker in it.
     *
     * Then it demanded two, and failed again — because how many of the three
     * requests get out before the reset arrives is a race, and a race has no
     * floor worth asserting. Under load it can be one. The fixture being
     * visited at all is what makes this a detection rather than a guess; how
     * many times is the breaker's business, and what follows is the thing worth
     * asserting.
     */
    expect(sorryHits).toBeGreaterThanOrEqual(1);

    const document = await status();
    const anon = document.profiles.find((p) => p.id === PROFILE)!;
    expect(anon.interstitials_today).toBeGreaterThanOrEqual(TRIP_AFTER);
    expect(anon.breaker.state).toBe("open");
    expect(new Date(anon.breaker.until!).getTime()).toBeGreaterThan(Date.now());

    const types = document.events.map((e) => e.type);
    expect(types).toContain("challenge.detected");
    expect(types).toContain("policy.breaker_tripped");
  }, 60_000);

  it("shows a breaker row on the dashboard with the close action", async () => {
    const document = await status();
    const row = document.attention.find((item) => item.type === "breaker")!;
    expect(row).toMatchObject({
      id: `breaker:${PROFILE}`,
      type: "breaker",
      profile: PROFILE,
      action: "close_breaker",
      kind: null,
      url: null,
      live_url: null,
    });
    expect(row.until).not.toBeNull();
  });

  it("resets the profile: a new pid and a directory that lost its sentinel", async () => {
    expect(supervisor.state).toBe("running");
    expect(supervisor.pid).not.toBe(firstPid);
    expect(existsSync(join(supervisor.userDataDir, SENTINEL))).toBe(false);

    const state = registry.store.resetState(PROFILE);
    expect(state.last_trigger).toBe("breaker");
    expect(state.last_at).not.toBeNull();

    const document = await status();
    const reset = document.events.find((e) => e.type === "profile.reset");
    expect(reset?.msg).toContain("breaker");
    expect(document.profiles[0]!.reset).toMatchObject({ last_at: state.last_at });
  }, 60_000);
}, TEARDOWN_MS);

describe("an open breaker refuses work", () => {
  it("refuses a search with 503 breaker_open, without contacting anything", async () => {
    const before = sorryHits;
    const response = await post("/api/search", { q: "this must not run" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "breaker_open" });
    expect(response.json().until).not.toBeNull();
    expect(sorryHits).toBe(before);
  });

  it("refuses a session with 503 breaker_open", async () => {
    const response = await post("/api/sessions", { url: `http://sorry.localhost:${port}/` });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "breaker_open" });
  });
});

describe("closing the breaker", () => {
  it("clears it and empties the attention row", async () => {
    const response = await post(`/api/profiles/${PROFILE}/breaker/close`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ closed: true, breaker: { state: "closed" } });

    const document = await status();
    expect(document.profiles[0]!.breaker).toEqual({ state: "closed", until: null });
    expect(document.attention.filter((item) => item.type === "breaker")).toEqual([]);
    expect(document.events.map((e) => e.type)).toContain("policy.breaker_closed");
  }, 30_000);

  it("hands the refusal back to the next gate, which is the open interstitials", async () => {
    // Closing the breaker does not resolve the challenges those interstitials
    // raised, so the profile is still not handing out sessions — just for a
    // different, and more specific, reason.
    const grant = await post("/api/sessions", { url: `http://sorry.localhost:${port}/` });
    expect(grant.statusCode).toBe(409);
    expect(grant.json()).toMatchObject({ error: "challenge_pending" });
  });

  it("lets work through once the challenges are resolved too", async () => {
    for (const challenge of registry.store.openChallenges(PROFILE)) {
      registry.store.resolveChallenge(challenge.id, "human");
    }
    const grant = await post("/api/sessions", { url: `http://sorry.localhost:${port}/` });
    expect(grant.statusCode).toBe(200);
  }, 30_000);

  it("is idempotent", async () => {
    const response = await post(`/api/profiles/${PROFILE}/breaker/close`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ closed: false });
  });
});

describe("the other runtime actions over HTTP", () => {
  it("stops, starts, and restarts the profile", async () => {
    expect((await post(`/api/profiles/${PROFILE}/stop`)).statusCode).toBe(200);
    expect(supervisor.state).toBe("stopped");

    // A deliberately stopped profile stays stopped rather than being relaunched.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(supervisor.state).toBe("stopped");

    expect((await post(`/api/profiles/${PROFILE}/start`)).statusCode).toBe(200);
    expect(supervisor.state).toBe("running");

    expect((await post(`/api/profiles/${PROFILE}/restart`)).statusCode).toBe(200);
    expect(supervisor.state).toBe("running");
  }, 90_000);

  it("404s an unknown profile and 400s a bad resolve body", async () => {
    expect((await post("/api/profiles/nope/stop")).statusCode).toBe(404);
    const bad = await post("/api/challenges/ch_x/resolve", { resolution: "auto" });
    expect(bad.statusCode).toBe(400);
  });

  it("resolves and acknowledges a real challenge over HTTP", async () => {
    const raised = registry.recordInterstitial({
      profile: PROFILE,
      kind: "captcha",
      url: `http://sorry.localhost:${port}/captcha`,
      reason: "raised by this test",
    });
    const id = raised.challenge.id;
    expect((await status()).attention.some((item) => item.id === id)).toBe(true);

    expect((await post(`/api/challenges/${id}/acknowledge`)).statusCode).toBe(200);
    expect((await status()).attention.some((item) => item.id === id)).toBe(false);

    const resolved = await post(`/api/challenges/${id}/resolve`, { resolution: "human" });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toMatchObject({ resolution: "human" });
    expect(registry.store.challenge(id)!.resolved_at).not.toBeNull();
  });
});
