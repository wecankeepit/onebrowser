/**
 * Plan 359c0b6: bmoreTGIF's public page (hosting/tgif) on a folded Pixel Fold (375×812) and a tablet (768×1024), in
 * real Chrome against a hand-built archive: no horizontal scroll, nothing poking out, every link a 44 px target, a
 * long quote and source wrapping, the pages inside the column, the archive two across a phone and more on a tablet.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2etgifpublic";
const CDP_PORT = 7905;
const logger = pino({ level: "silent" });
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

/** Twelve Fridays of issues, the newest with its pages; one with a quote and a source that will not break. */
const INDEX = {
  issues: Array.from({ length: 12 }, (_, k) => {
    const at = new Date(Date.UTC(2026, 2, 27 - 7 * k));
    const friday = at.toISOString().slice(0, 10);
    const day = friday.replace(/-/g, "");
    return {
      friday,
      name: `bmoreTGIF.example.org ${day}`,
      from: "archive",
      pdf: `https://drive.google.com/file/d/${day}`,
      thumb: { src: `thumbs/${day}.png`, width: 400, height: 518 },
      pages: k === 0 ? [`pages/${day}/page-001.png`, `pages/${day}/page-002.png`] : null,
      counts: { oneWeekend: 40 - k, multiWeekend: 9, soldOut: k % 3, standing: 14, upcoming: 2 },
      quote: k === 1 ? "Anunbrokenquotethatwouldpushthecolumnwiderthanthescreenifitcouldandthensomemore." : "Happiness rhymes with happening.",
      sources: k === 1 ? ["baltimorecityhistoricalsocietyandfriendsofthemountvernonplace.org"] : ["BmoreArt", "The Banner", "Balt Show Place"],
    };
  }),
};

let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    if (path === "/index.json") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(INDEX));
    if (path.startsWith("/thumbs/") || path.startsWith("/pages/")) return void response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    const file = path === "/" ? "index.html" : path.slice(1);
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
    let body: Buffer;
    try {
      body = readFileSync(`hosting/tgif/${file}`);
    } catch {
      return void response.writeHead(404).end();
    }
    response.writeHead(200, { "content-type": `${type}; charset=utf-8` }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 22, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  // Nothing leaves the page's own origin: the PDFs and the Group are only linked.
  await context.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort("blockedbyclient")));
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

describe.each([
  ["a folded Pixel Fold", 375, 812, 2],
  ["a tablet", 768, 1024, 4],
] as const)("bmoreTGIF's public page on %s (%i×%i)", (_name, width, height, across) => {
  it("scrolls no wider than the screen, keeps its gutter, gives every link a 44 px target, and lays the archive out across", async () => {
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/?at=${width}`, { waitUntil: "load" });
    await page.waitForSelector("#issues > li");
    const seen = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const out = [...document.querySelectorAll("body *")]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && (box.right > w + 0.5 || box.left < -0.5);
        })
        .map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`);
      const main = document.querySelector("main")!.getBoundingClientRect();
      const tops = [...document.querySelectorAll("#issues > li")].slice(0, 6).map((li) => Math.round(li.getBoundingClientRect().top));
      return { scroll: document.documentElement.scrollWidth, width: w, out, gutter: document.querySelector("h1")!.getBoundingClientRect().left - main.left, tops, bg: getComputedStyle(document.body).backgroundColor, font: getComputedStyle(document.body).fontFamily };
    });
    expect(seen.scroll).toBeLessThanOrEqual(seen.width);
    expect(seen.out).toEqual([]);
    expect(seen.gutter).toBeGreaterThanOrEqual(16);
    // The issue's type on its black page.
    expect(seen.bg).toBe("rgb(0, 0, 0)");
    expect(seen.font).toMatch(/^Arial/);
    // Across: as many in the first row as the width allows, two on a phone.
    expect(seen.tops.filter((top) => top === seen.tops[0]).length).toBe(across);
    for (const selector of [".button", "#issues a"]) {
      const handles = await page.locator(selector).all();
      expect(handles.length, selector).toBeGreaterThan(0);
      for (const handle of handles) {
        if (!(await handle.isVisible())) continue;
        const box = (await handle.boundingBox())!;
        expect(box.height, selector).toBeGreaterThanOrEqual(44);
        expect(box.width, selector).toBeGreaterThanOrEqual(44);
      }
    }
    // The latest's pages inside the column, as tall as a page is for its width.
    const pages = await page.locator("#latest-pages img").all();
    expect(pages).toHaveLength(2);
    const box = (await pages[0]!.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.height / box.width).toBeCloseTo(792 / 612, 1);
  });
});
