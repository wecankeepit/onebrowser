/**
 * The fields and the control the TikTok, Threads and Nextdoor recipes use,
 * against the pages those sites serve — in a real browser, because jsdom has no
 * accessible names and no `:visible`. The same check as
 * meta-sign-in-selectors.e2e.test.ts, for the three made to type on 3 October
 * 2026, plus the other ways in each page offers.
 *
 * The captured pages load scripts and post their forms to their own sites. **Every request that is not to this test's own server is
 * aborted**, so nothing here reaches either site, and nothing is typed or
 * pressed: the test only asks the recipe's own selectors whether they find the
 * page.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { NEXTDOOR, THREADS, TIKTOK, submitFor, type MetaSignIn } from "../src/recipes/social-sign-in.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";

const PROFILE = "e2etier2";
const CDP_PORT = 7931;
const logger = pino({ level: "silent" });
const PAGES: Record<string, string> = {
  "/tiktok": readFileSync("test/fixtures/tier2-login/tiktok.html", "utf8"),
  "/threads": readFileSync("test/fixtures/tier2-login/threads.html", "utf8"),
  "/nextdoor": readFileSync("test/fixtures/tier2-login/nextdoor.html", "utf8"),
};

let server: Server;
let supervisor: ChromeSupervisor;
let page: Page;
let origin: string;
const leftTheMachine: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const body = PAGES[request.url ?? ""];
    if (!body) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const profile = parseConfig(yaml(doc)).profiles[0]!;
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 13, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  // Nothing but this server: the pages would otherwise fetch from their own CDNs.
  await context.route("**/*", (route) => {
    if (route.request().url().startsWith(origin)) return route.continue();
    leftTheMachine.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

describe.each([
  ["tiktok", TIKTOK, "/tiktok"],
  ["threads", THREADS, "/threads"],
  ["nextdoor", NEXTDOOR, "/nextdoor"],
] as const)("%s's captured login page", (_name, spec: MetaSignIn, path) => {
  it("has exactly one visible identifier box and one visible password box, the ones the recipe fills", async () => {
    await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
    expect(await page.locator(`${spec.page.identifier!}:visible`).count()).toBe(1);
    expect(await page.locator(`${spec.page.password!}:visible`).count()).toBe(1);
    expect(await page.locator(spec.page.identifier!).first().isVisible()).toBe(true);
    expect(await page.locator(spec.page.password!).first().isVisible()).toBe(true);
  }, 60_000);

  it("has exactly one control named exactly as the recipe presses, and it names no other way in", async () => {
    await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
    const submit = await submitFor(page, spec);
    expect(typeof submit, typeof submit === "string" ? submit : "").not.toBe("string");
  }, 60_000);
});

/** The other ways in, each on its page, and none of them the control the recipe finds. */
describe.each([
  ["tiktok", TIKTOK, "/tiktok", /log in with phone/i],
  ["threads", THREADS, "/threads", /continue with instagram/i],
  ["nextdoor", NEXTDOOR, "/nextdoor", /continue with (google|facebook|apple)/i],
] as const)("%s's other ways in", (_name, spec: MetaSignIn, path, other) => {
  it("are on the page, and are not what the recipe presses", async () => {
    await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
    expect(await page.getByText(other).count()).toBeGreaterThan(0);
    const submit = await submitFor(page, spec);
    if (typeof submit === "string") throw new Error(submit);
    expect(await submit.innerText()).not.toMatch(spec.neverPress!);
  }, 60_000);
});

it("sent nothing to any real site", () => {
  // Aborted, every one: listed so a failure says what the page tried.
  for (const url of leftTheMachine) expect(url.startsWith(origin), url).toBe(false);
});
