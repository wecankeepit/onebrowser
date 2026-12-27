/**
 * Does a consumer's first navigation on a fresh tab ever fail to arrive?
 *
 * The breaker end-to-end test lost one of three navigations about once in
 * twenty full runs. The suspect is the first navigation on a brand-new tab —
 * the one the enforcement attach is racing, and the reason the watch uses
 * `Target.setAutoAttach` with `waitForDebuggerOnStart` at all. The test was the
 * wrong place to answer it, so this asks the question directly and reports the
 * shape rather than asserting one.
 *
 * Every iteration: open a tab through a granted session, navigate once to a
 * path nothing else will ever request, close the tab. Then ask three things —
 * did the fixture receive it, did the watch count it, and did anything get
 * recorded while it happened.
 *
 * Not part of `pnpm check`. `pnpm test:soak`.
 */
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { pino } from "pino";
import { chromium, type Browser } from "playwright-core";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { profileDataDir } from "../src/paths.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { baseConfig, removeTestProfileDir, yaml, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";

const PROFILE = "e2esoak";
const CDP_PORT = 7915;
const DAEMON_PORT = 7956;
const TOKEN = "xxxx-token";

/** How many navigations, and how often to start again on a fresh connection. */
const ITERATIONS = Number(process.env["SOAK_ITERATIONS"] ?? 300);
const RECONNECT_EVERY = Number(process.env["SOAK_RECONNECT_EVERY"] ?? 25);

const logger = pino({ level: "silent" });

let server: Server;
let port: number;
const received = new Set<string>();
const receivedAt = new Map<string, number>();

let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let watcher: NavigationWatcher;
let profile: ResolvedProfile;
let app: ReturnType<typeof buildApp>;
let httpServers: Awaited<ReturnType<typeof listenOn>> = [];
let configDir: string;
let attachedAt = 0;

function configText(): string {
  const doc = baseConfig() as any;
  doc.daemon.port = DAEMON_PORT;
  // Pacing is not the question here, and a daily cap would answer a different
  // one. Everything is allowed so that a miss is a miss.
  doc.defaults.pacing = { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 100000, max_per_day: 100000,
    per_domain: { min_interval_ms: 0, max_per_hour: 100000, max_per_day: 100000 } };
  doc.profiles = [
    doc.profiles[0],
    { id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["soak.localhost"] },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0]!;
    received.add(path);
    receivedAt.set(path, Date.now());
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>soak</title><h1>soak</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;

  const config = parseConfig(configText());
  profile = config.profiles.find((p) => p.id === PROFILE)!;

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

  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
  await watcher.start(supervisor.cdp!);
  attachedAt = Date.now();

  configDir = await mkdtemp(join(tmpdir(), "onebrowser-soak-"));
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
}, 120_000);

afterAll(async () => {
  await watcher?.stop();
  await Promise.all(httpServers.map(closeServer));
  await app?.close();
  await supervisor?.stop();
  store?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await removeTestProfileDir(profileDataDir(PROFILE));
  if (configDir) await rm(configDir, { recursive: true, force: true });
}, 60_000);

const status = async (): Promise<StatusDocument> =>
  (
    await app.inject({ method: "GET", url: "/api/status", headers: { authorization: `Bearer ${TOKEN}` } })
  ).json();

async function grant(): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/sessions",
    headers: { authorization: `Bearer ${TOKEN}` },
    payload: { url: `http://soak.localhost:${port}/` },
  });
  if (response.statusCode !== 200) throw new Error(`grant failed: ${response.statusCode} ${response.body}`);
  return response.json().cdp_http_url;
}

interface Miss {
  iteration: number;
  firstTabOfConnection: boolean;
  msSinceAttach: number;
  msSinceConnect: number;
  navigationCounted: boolean;
  eventsDuring: string[];
  gotoError: string | null;
}

describe("a consumer's first navigation on a fresh tab", () => {
  it(`arrives, ${ITERATIONS} times over`, async () => {
    let browser: Browser | null = null;
    let connectedAt = 0;
    let tabsOnThisConnection = 0;

    const misses: Miss[] = [];
    const connectFailures: Array<{ iteration: number; error: string }> = [];
    let counted = 0;
    let gotoErrors = 0;
    let done = 0;

    try {
    for (let i = 0; i < ITERATIONS; i += 1) {
      if (!browser || i % RECONNECT_EVERY === 0) {
        await browser?.close().catch(() => {});
        browser = null;
        // A connect that never completes is its own finding, so it is recorded
        // and the soak carries on rather than ending on it.
        for (let attempt = 0; attempt < 2 && !browser; attempt += 1) {
          try {
            browser = await chromium.connectOverCDP(await grant(), {
              headers: { authorization: `Bearer ${TOKEN}` },
              timeout: 20_000,
            });
          } catch (error) {
            connectFailures.push({ iteration: i, error: (error as Error).message.split("\n")[0]! });
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
        if (!browser) break;
        connectedAt = Date.now();
        tabsOnThisConnection = 0;
      }
      done = i + 1;

      const path = `/n/${i}`;
      const before = (await status()).profiles.find((p) => p.id === PROFILE)!.navigations_today;
      const eventsBefore = (await status()).events.length;
      const startedAt = Date.now();

      const page = await browser.contexts()[0]!.newPage();
      tabsOnThisConnection += 1;
      let gotoError: string | null = null;
      try {
        await page.goto(`http://soak.localhost:${port}${path}`, {
          waitUntil: "domcontentloaded",
          timeout: 15_000,
        });
      } catch (error) {
        gotoError = (error as Error).message.split("\n")[0]!;
        gotoErrors += 1;
      }
      await page.close().catch(() => {});

      const document = await status();
      const after = document.profiles.find((p) => p.id === PROFILE)!.navigations_today;
      if (after > before) counted += 1;

      if (!received.has(path)) {
        misses.push({
          iteration: i,
          firstTabOfConnection: tabsOnThisConnection === 1,
          msSinceAttach: startedAt - attachedAt,
          msSinceConnect: startedAt - connectedAt,
          navigationCounted: after > before,
          eventsDuring: document.events
            .slice(0, Math.max(0, document.events.length - eventsBefore))
            .map((event) => `${event.type}: ${event.msg}`),
          gotoError,
        });
      }
    }

    } finally {
    await browser?.close().catch(() => {});

    /* eslint-disable no-console */
    console.log("\n--- first-navigation soak ---");
    console.log(`iterations asked for    ${ITERATIONS}`);
    console.log(`iterations done         ${done}`);
    console.log(`reached the fixture     ${done - misses.length}`);
    console.log(`missed                  ${misses.length}`);
    console.log(`counted by the watch    ${counted}`);
    console.log(`goto threw              ${gotoErrors}`);
    if (misses.length > 0) {
      const firstTab = misses.filter((miss) => miss.firstTabOfConnection).length;
      console.log(`\nof the ${misses.length} misses:`);
      console.log(`  first tab of a connection   ${firstTab}`);
      console.log(`  a later tab                 ${misses.length - firstTab}`);
      console.log(`  counted by the watch anyway ${misses.filter((m) => m.navigationCounted).length}`);
      console.log(`  goto threw                  ${misses.filter((m) => m.gotoError).length}`);
      console.log(`  ms since attach   min ${Math.min(...misses.map((m) => m.msSinceAttach))} max ${Math.max(...misses.map((m) => m.msSinceAttach))}`);
      console.log(`  ms since connect  min ${Math.min(...misses.map((m) => m.msSinceConnect))} max ${Math.max(...misses.map((m) => m.msSinceConnect))}`);
      console.log("\neach miss:");
      for (const miss of misses) console.log(`  ${JSON.stringify(miss)}`);
    }
    if (connectFailures.length > 0) {
      console.log(`\nconnect failures        ${connectFailures.length}`);
      for (const failure of connectFailures) console.log(`  ${JSON.stringify(failure)}`);
    }
    console.log("--- end ---\n");
    /* eslint-enable no-console */
    }
  });
});
