/**
 * `/via` in a real Chromium, on a made-up hostile page from a server of this
 * test's own: nothing runs on the daemon's origin, and pictures, styles and
 * fonts still show.
 */
import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp, closeServer } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  baseConfig,
  yaml,
  removeTestProfileDir,
  TEST_HEADLESS,
  refuseIfQuiet,
  TEST_QUIET_FILE,
  TEARDOWN_MS,
} from "./helpers.ts";
import { answerLocalhostNames } from "./helpers/localhost-names.ts";

/** The routes as they are, with this test's own `.localhost` site let past the address guard. */
vi.mock("../src/via/fetch.ts", async (original) => {
  const real = await original<typeof import("../src/via/fetch.ts")>();
  const own = { allowHosts: ["article.localhost"], allowAddresses: ["127.0.0.1", "::1"] };
  return {
    ...real,
    fetchVia: (...[registry, profile, target, options]: Parameters<typeof real.fetchVia>) =>
      real.fetchVia(registry, profile, target, { ...options, ...own }),
    fetchViaAsset: (...[registry, profile, target, options]: Parameters<typeof real.fetchViaAsset>) =>
      real.fetchViaAsset(registry, profile, target, { ...options, ...own }),
  };
});

const PROFILE = "e2eviap";
const CDP_PORT = 7921;
const TOKEN = "via-xxxxcy-e2e-token";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+fhWwAAAABJRU5ErkJggg==",
  "base64",
);
const OWNED = `<script>try { localStorage.setItem("owned", (localStorage.getItem("owned") || "") + location.search.slice(0, 80) + " ") } catch (e) {}</script>`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/>
<script>localStorage.setItem("owned", "svg")</script></svg>`;

const fontDir = join(dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "lib/vite/traceViewer");
const FONT = readFileSync(join(fontDir, readdirSync(fontDir).find((name) => name.endsWith(".ttf"))!));

let fixture: Server;
let origin: string;
let daemon: string;
let supervisor: ChromeSupervisor;
let app: ReturnType<typeof buildApp>;
let dir: string;
let device: Browser;
let page: Page;

const through = (path: string) => `/via/${PROFILE}?url=${encodeURIComponent(`${origin}${path}`)}`;

let askTheSystemAgain = () => {};

beforeAll(async () => {
  refuseIfQuiet();
  askTheSystemAgain = answerLocalhostNames();
  fixture = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    const send = (type: string, body: string | Buffer) => response.writeHead(200, { "content-type": type }).end(body);
    if (path === "/style.css") return send("text/css", "h1{color:rgb(1,2,3)}");
    if (path === "/pic.png") return send("image/png", PNG);
    if (path === "/untyped") return send("application/octet-stream", PNG);
    if (path === "/pic.svg") return send("image/svg+xml", SVG);
    if (path === "/font") return send("font/ttf", FONT);
    if (path === "/frame") return send("text/html", `<!doctype html><p>inside</p>${OWNED}`);
    return send(
      "text/html",
      `<!doctype html><html><head><title>Made up</title><link rel="stylesheet" href="/style.css">
<style>@font-face{font-family:made;src:url("${through("/font")}&as=asset")} p{font-family:made}</style></head><body>
<h1>Made up</h1><p>words</p>
<img id="png" src="/pic.png"><img id="svg" src="/pic.svg"><img id="untyped" src="/untyped">
<iframe src="/frame"></iframe>
<iframe srcdoc="${OWNED.replace(/"/g, "&quot;")}"></iframe>
<a id="link" href="javascript:void(localStorage.setItem('owned','link'))">a link</a>
</body></html>`,
    );
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  origin = `http://article.localhost:${(fixture.address() as AddressInfo).port}`;

  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const config = parseConfig(yaml(doc));
  const logger = pino({ level: "silent" });
  const registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7938,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile: config.profiles[0]!, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  dir = await mkdtemp(join(tmpdir(), "onebrowser-viap-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(file, yaml(doc));
  const configStore = new ConfigStore(file);
  await configStore.load();
  app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date() });
  daemon = await app.listen({ host: "127.0.0.1", port: 0 });

  // The reader's device: its own browser, signed in the way a phone signs in.
  device = await chromium.launch({ headless: true, channel: "chrome" });
  page = await device.newPage();
  await page.goto(`${daemon}/via/signin`);
  await page.fill('input[name="token"]', TOKEN);
  await page.click('button[type="submit"]');
  await page.waitForSelector("text=This device can read now");
}, 120_000);

afterAll(async () => {
  askTheSystemAgain();
  await device?.close();
  await app?.close();
  await supervisor?.stop();
  if (supervisor) await removeTestProfileDir(supervisor.userDataDir);
  if (fixture) await closeServer(fixture);
  if (dir) await rm(dir, { recursive: true, force: true });
}, TEARDOWN_MS);

/** What a script on the daemon's origin would have left behind. */
const owned = () => page.evaluate(() => localStorage.getItem("owned"));
const rest = () => page.waitForTimeout(500);

describe("a made-up hostile page, read through /via in Chromium", () => {
  it("shows its pictures, style and font, and runs nothing", async () => {
    await page.goto(`${daemon}${through("/article")}`, { waitUntil: "load" });
    await rest();
    expect(await page.title()).toBe("Made up");
    const widths = await page.$$eval("img", (imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth));
    expect(widths).toEqual([2, 8, 2]);
    expect(await page.$eval("h1", (h) => getComputedStyle(h).color)).toBe("rgb(1, 2, 3)");
    const fonts = await page.evaluate(async () => (await document.fonts.load("16px made")).map((f) => f.status));
    expect(fonts).toEqual(["loaded"]);
    await page.click("#link");
    await rest();
    expect(await owned()).toBeNull();
  }, 60_000);

  it("blocks a script and a handler that got into the page anyway", async () => {
    await page.goto(`${daemon}${through("/article")}`, { waitUntil: "load" });
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = 'localStorage.setItem("owned", "injected")';
      document.body.append(script);
      const button = document.createElement("button");
      button.setAttribute("onclick", 'localStorage.setItem("owned", "handler")');
      document.body.append(button);
      button.click();
    });
    await rest();
    expect(await owned()).toBeNull();
  }, 60_000);

  it("does not run a page or a drawing fetched as an asset and opened on its own", async () => {
    for (const path of ["/frame", "/pic.svg"]) {
      await page.goto(`${daemon}${through(path)}&as=asset`, { waitUntil: "load" });
      await rest();
      expect(await page.content(), path).not.toContain("inside");
    }
    await page.goto(`${daemon}/via/`);
    expect(await owned()).toBeNull();
  }, 60_000);

  it("asks about a link from another site, and takes the answer from its own form", async () => {
    await page.goto(`${origin}/elsewhere`);
    await page.setContent(`<a href="${daemon}${through("/article")}&confirmed=1">go</a>`);
    await page.click("text=go");
    await page.waitForSelector("text=This link came from another page");
    await page.click('button[type="submit"]');
    await page.waitForSelector("h1:text('Made up')");
  }, 60_000);
});
