/**
 * M40 piece 4: bmoreTGIF's page on a folded Pixel Fold (375×812) and a tablet
 * (768×1024), in real Chrome against a stub /api/bmoretgif: no horizontal
 * scroll, nothing poking out, the buttons and links 44 px targets, a long
 * title and hostname wrapping, pictures inside the column; v2's runs and the
 * owner's left-out list inside it too. Phase 3 (plan 40e2dc3): each of the
 * shell's views, its weekend and its chip, the same. Plan 3d9f028: the shell
 * fixed at the top, one row (two on a phone), an anchor landing below it, and
 * nothing `hidden` shown: a reader sees no shell and no chip.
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

const PROFILE = "e2etgifpage";
const CDP_PORT = 7906;
const logger = pino({ level: "silent" });
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

const happening = (id: string, title: string, image: boolean) => ({
  id,
  title,
  start: "2026-10-23T19:00",
  dayLabel: "Fri 7p (also Sat noon, Sun noon)",
  venue: "The Very Long Name of a Venue That Will Not Fit on One Line at All",
  mapUrl: "https://www.google.com/maps/search/?api=1&query=x",
  primaryUrl: "https://www.an-extremely-long-hostname-for-an-event-venue-in-baltimore.example.test/events/opening",
  ticketUrl: "https://ccbctickets.universitytickets.example.test/w/event.aspx?SeriesID=135",
  place: { name: "The F. Scott Black Theatre at the Community College of Baltimore County, Essex Campus", address: null, mapsUrl: "https://maps.google.com/?cid=1", inCity: true },
  secondary: [],
  image: image ? { path: "/x.jpg", width: 1000, height: 1400, from: "primary", source: "primary" } : null,
  blurb: "Six printmakers open a big new show with a band, drinks and a long evening of looking at prints in a converted warehouse by the harbor.",
  sources: ["bmoreart", "baltimorefishbowl", "baltimorebanner"],
  section: "one-weekend",
});
const STATE = {
  enabled: true,
  hour: 4,
  timezone: "America/New_York",
  operator: true,
  // The Make tab's sources as the daemon lists them (fc6c544), one with a last read too long for a phone's line.
  sources: [
    { id: "bmoreart", label: "BmoreArt", kind: "page", url: "https://bmoreart.test/events", home: null, enabled: true, starred: true, lastRead: "https://www.an-extremely-long-hostname-for-an-event-venue-in-baltimore.example.test/events/this-weekend/?when=2026-10-23&category=all-the-things", lastReadHops: [], lastReadAt: "2026-10-23T09:58:00.000Z", lastReadRun: 46 },
    { id: "baltimorefishbowl", label: "Baltimore Fishbowl", kind: "article-list", url: "https://fishbowl.test/weekend", home: null, enabled: false, starred: false, lastRead: null, lastReadHops: [], lastReadAt: null, lastReadRun: null },
  ],
  weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
  status: { running: true, why: "preview", friday: "2026-10-23", startedAt: "x", stage: { name: "lay out", done: 3, total: 12 } },
  latest: { id: 1, friday: "2026-10-23", started: "x", finished: "2026-10-23T08:30:00.000Z", state: "ok", why: "schedule", reason: null, doc_url: "https://docs.google.com/document/d/abc", pdf_url: "https://drive.google.com/file/d/def", counts: null },
  issue: {
    weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
    assembledAt: "x",
    sources: [{ id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.test/events", state: "ok", creditUrl: "https://bmoreart.test/events" }],
    happenings: [
      {
        ...happening("2026-10-23-a", "Supercalifragilisticexpialidociousoverlongwordthatnevereverbreaks opening night", true),
        registryId: 1,
        flags: [{ kind: "check-unresolved", reason: "place: Anunbrokenreasonthatwouldpushthecolumnwiderthanthescreenifitcould", tried: ["check venue lookup"] }, { kind: "picture-drawn", reason: "none", tried: [] }],
      },
      {
        ...happening("2026-10-23-b", "A second happening", false),
        // Row 1 as collation sets it (plan d14be3c): long enough to wrap on a phone.
        row1: [
          { label: "everymantheatre.org", url: "https://everymantheatre.org/shows/different-words", kind: "primary" },
          { label: "etix.com", url: "https://www.etix.com/ticket/p/1/different-words", kind: "tickets" },
          { label: "bloody crying twinks on youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" },
          { label: "315 w fayette st", url: "https://maps.google.com/?cid=2", kind: "place" },
        ],
      },
      { ...happening("2026-10-23-run", "A run with a long title that goes on for some time", false), section: "multi-weekend", dayLabel: "Fri 7:30p, Sat 3p & 7:30p, Sun 3p through Nov 8", through: "2026-11-08" },
    ],
    excluded: [{ title: "Anunbrokenwordthatwouldpushthecolumnwiderthanthescreenifitcould", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["bmoreart"] }],
  },
};

/** What the stub daemon answers: the owner's state, unless a test says otherwise. */
let served: Record<string, unknown> = STATE;
let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const json = (body: unknown) => void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (path === "/api/bmoretgif") return json(served);
    if (path === "/api/bmoretgif/2026-10-23/preview") return json({ friday: "2026-10-23", preview: { n: 1, at: "2026-10-25T17:05:00.000Z", pages: 2, issueHash: "h", published: null, current: true } });
    if (path === "/api/bmoretgif/publishes") return json({ publishes: [{ id: 1, friday: "2026-10-23", at: "2026-10-24T12:00:00.000Z", doc_url: "https://docs.google.com/document/d/abc", pdf_url: "https://drive.google.com/file/d/def", issue_hash: "h", preview_n: 1 }] });
    if (path.startsWith("/api/bmoretgif/images/") || path.includes("/preview/pages/")) return void response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    const file = path.replace(/^\/ui\//, "");
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
    let body: Buffer;
    try {
      body = readFileSync(`src/ui/${file}`);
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
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 20, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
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
  ["a folded Pixel Fold", 375, 812],
  ["a tablet", 768, 1024],
] as const)("bmoreTGIF's page on %s (%i×%i)", (_name, width, height) => {
  /** Nothing wider than the screen, and every target in the view 44 px. */
  const fits = async (view: string, targets: string[]) => {
    const seen = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const out = [...document.querySelectorAll("body *")].filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && (box.right > w + 0.5 || box.left < -0.5);
      }).map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`);
      return { scroll: document.documentElement.scrollWidth, width: w, out };
    });
    expect(seen.scroll, view).toBeLessThanOrEqual(seen.width);
    expect(seen.out, view).toEqual([]);
    for (const selector of targets) {
      const handles = await page.locator(selector).all();
      expect(handles.length, `${view} ${selector}`).toBeGreaterThan(0);
      for (const handle of handles) {
        if (!(await handle.isVisible())) continue;
        const box = (await handle.boundingBox())!;
        expect(box.height, `${view} ${selector}`).toBeGreaterThanOrEqual(44);
        expect(box.width, `${view} ${selector}`).toBeGreaterThanOrEqual(44);
      }
    }
  };

  it("scrolls no wider than the screen, keeps a 16 px gutter, and gives every control a 44 px target", async () => {
    await page.setViewportSize({ width, height });
    // Each size its own load: a view is the address's hash, which another goto would only change.
    await page.goto(`${origin}/ui/bmoretgif.html?at=${width}#review`, { waitUntil: "load" });
    await page.waitForSelector(".happening");
    const shell = ["#friday", "#shell .views a", "#run-chip"];
    await fits("review", [...shell, ".wordmark", ".happening .row1 a", ".foot a.credit", ".thanks a", ".contents a", "#flagged > li > a", "#gaps a"]);
    // One row of the shell, two on a phone, the chip on it, and it stays at the top (plan 3d9f028).
    const bar = (await page.locator("#shell").boundingBox())!;
    expect(bar.height).toBeLessThanOrEqual(width < 600 ? 96 : 48);
    const chipBox = (await page.locator("#run-chip").boundingBox())!;
    expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(bar.y + bar.height);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect((await page.locator("#shell").boundingBox())!.y).toBe(0);
    // A card's anchor lands below it.
    await page.evaluate(() => document.getElementById("h-2026-10-23-a")!.scrollIntoView({ block: "start" }));
    const card = (await page.locator("#h-2026-10-23-a").boundingBox())!;
    expect(card.y).toBeGreaterThanOrEqual(bar.height);
    expect(card.y).toBeLessThan(bar.height + 24);
    // The gaps line's list of cards, opened, inside the column too (plan 55590a9).
    await page.locator('#gaps a[data-gap="picture-drawn"]').click();
    await fits("review, a gap's cards", ["#gap-cards a"]);
    // The run is the same card (0860600).
    expect(await page.locator("#runs .happening.card").count()).toBe(1);
    expect(await page.locator("#left-out").isVisible()).toBe(true);
    const column = (await page.locator(".happening").first().boundingBox())!;
    expect(column.x).toBeGreaterThanOrEqual(16);
    expect(column.x + column.width).toBeLessThanOrEqual(width - 16 + 0.5);
    const picture = (await page.locator(".happening img.picture").first().boundingBox())!;
    expect(picture.width).toBeLessThanOrEqual(column.width + 0.5);
    // A card tapped opens its controls, inside the column too.
    await page.locator(".happening .blurb").first().click();
    await fits("review, a card's controls", [".editor:not([hidden]) summary", ".editor:not([hidden]) button"]);
    await page.goto(`${origin}/ui/bmoretgif.html?at=${width}#make`, { waitUntil: "load" });
    await page.waitForSelector("#run:not([hidden])");
    await page.locator("#run-options summary").click();
    await fits("make", [...shell, "#run-start", "#run-options summary", "#run-all", "#run-source-list .handle", "#run-source-list .star", "#run-source-list label"]);
    await page.goto(`${origin}/ui/bmoretgif.html?at=${width}#publish`, { waitUntil: "load" });
    await page.waitForSelector("#pages img.page");
    await fits("publish", [...shell, "#make-preview", "#publish", "#doc-link", "#pdf-link", "#history a"]);
    const pageImage = (await page.locator("#pages img.page").first().boundingBox())!;
    expect(pageImage.x).toBeGreaterThanOrEqual(16);
    expect(pageImage.x + pageImage.width).toBeLessThanOrEqual(width - 16 + 0.5);
    await page.goto(`${origin}/ui/bmoretgif.html?at=${width}#settings`, { waitUntil: "load" });
    await page.waitForSelector("#settings:not([hidden])");
    await fits("settings", [...shell, "#source-health a"]);
  }, 60_000);

  /** Plan d14be3c: rows 1 and 2 one tight block at the printed pitch, each link still 44 px, no line opening with "|". */
  it("sets row 1 at the printed pitch, its links still 44 px, and never opens a line with a separator", async () => {
    await page.setViewportSize({ width, height });
    served = STATE;
    await page.goto(`${origin}/ui/bmoretgif.html?rows=${width}#review`, { waitUntil: "load" });
    await page.waitForSelector("#h-2026-10-23-b .row1 a");
    const seen = await page.evaluate(() => {
      const row = document.querySelector("#h-2026-10-23-b .row1")!;
      const row2 = document.querySelector("#h-2026-10-23-b .row2")!;
      const pitch = parseFloat(getComputedStyle(row).lineHeight);
      const centre = (r: DOMRect) => r.top + r.height / 2;
      const links = [...row.querySelectorAll("a")].map((a) => a.getBoundingClientRect());
      const separators = [...row.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => {
          const range = document.createRange();
          range.setStart(n, 1);
          range.setEnd(n, 2);
          return range.getBoundingClientRect();
        });
      return {
        pitch,
        lines: [...new Set(links.map((r) => Math.round(centre(r))))].sort((a, b) => a - b),
        heights: links.map((r) => r.height),
        // Each "|" on its item's line, just after it.
        joined: separators.map((sep, i) => ({ dy: Math.abs(centre(sep) - centre(links[i]!)), dx: sep.left - links[i]!.right })),
        gap: row2.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
        // A tap on the description's last line is the description's, though a link's room reaches under it.
        blurbTap: (() => {
          const blurb = document.querySelector("#h-2026-10-23-b .blurb")!;
          const b = blurb.getBoundingClientRect();
          blurb.scrollIntoView({ block: "center" });
          const c = blurb.getBoundingClientRect();
          return blurb.contains(document.elementFromPoint(c.left + c.width / 2, c.bottom - 2)) && b.height > 0;
        })(),
      };
    });
    expect(seen.pitch).toBeLessThan(20);
    for (const h of seen.heights) expect(h).toBeGreaterThanOrEqual(44 - 0.5);
    if (width < 600) expect(seen.lines.length).toBeGreaterThan(1);
    // The lines a pitch apart, never a tap target's.
    for (let i = 1; i < seen.lines.length; i++) expect(Math.abs(seen.lines[i]! - seen.lines[i - 1]! - seen.pitch)).toBeLessThanOrEqual(1.5);
    for (const j of seen.joined) {
      expect(j.dy).toBeLessThanOrEqual(1.5);
      expect(j.dx).toBeGreaterThanOrEqual(-0.5);
      expect(j.dx).toBeLessThanOrEqual(10);
    }
    expect(seen.gap).toBeLessThanOrEqual(0.5);
    expect(seen.blurbTap).toBe(true);
  }, 30_000);

  /** Plan 3d9f028, item 3: the stylesheet's own display never shows what `hidden` hides. */
  it("shows a reader no shell and no chip, and the owner no chip when no run goes", async () => {
    await page.setViewportSize({ width, height });
    try {
      served = { ...STATE, operator: false };
      await page.goto(`${origin}/ui/bmoretgif.html?reader=${width}#publish`, { waitUntil: "load" });
      await page.waitForSelector(".happening");
      expect(await page.locator("#shell").isVisible()).toBe(false);
      expect(await page.locator("#run-chip").isVisible()).toBe(false);
      expect(await page.locator("#review h1").isVisible()).toBe(true);
      expect((await page.locator("#review h1").boundingBox())!.y).toBeGreaterThanOrEqual(12);
      served = { ...STATE, status: { running: false, why: null, friday: null, startedAt: null } };
      await page.goto(`${origin}/ui/bmoretgif.html?idle=${width}#review`, { waitUntil: "load" });
      await page.waitForSelector(".happening");
      expect(await page.locator("#shell").isVisible()).toBe(true);
      expect(await page.locator("#run-chip").isVisible()).toBe(false);
      expect((await page.locator("#shell").boundingBox())!.height).toBeLessThanOrEqual(width < 600 ? 96 : 48);
    } finally {
      served = STATE;
    }
  }, 30_000);
});
