/**
 * M30's front page on the owner's screens: a Pixel Fold folded (375×812)
 * and a tablet (768×1024), in real Chrome against a fixture-fed /api/front —
 * a long caps splash, quick-fire rows, a walled source with its stale page.
 * Every request off this test's own server is aborted.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";

import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";

const PROFILE = "e2efrontview";
const CDP_PORT = 7917;
const logger = pino({ level: "silent" });
const link = (n: number, extra: Record<string, unknown>) => ({ n, url: `https://www.example.test/2026/10/04/a-long-story-slug-${n}`, text: `Story number ${n} as the page wrote it`, ...extra });
const SOURCE = (id: string, label: string, over: Record<string, unknown> = {}) => ({
  id,
  label,
  state: "ok",
  reason: null,
  readAt: "2026-10-04T09:03:00.000Z",
  outputDay: "2026-10-04",
  stale: false,
  stories: 29,
  newSinceYesterday: 12,
  articles: Array.from({ length: 6 }, (_, i) => link(i + 1, { line: "A plain sentence of the kind the editor writes, long enough to wrap at least once on a folded phone." })),
  woven: 5,
  narrative: [
    [
      { text: "The publication is writing about " },
      link(1, { text: "the council's vote on the harbour budget tonight" }),
      { text: ", " },
      link(2, { text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUSLY-UNBREAKABLE-WORD" }),
      { text: " and the harbour itself, where " },
      link(3, { text: "ferries return on Monday" }),
      { text: "." },
    ],
    [{ text: "Elsewhere: " }, link(4, { text: "a comet over the hills" }), { text: " and " }, link(5, { text: "a school board meeting" }), { text: "." }],
  ],
  drudge: {
    splash: [
      link(1, { headline: "COUNCIL VOTES TONIGHT ON HARBOUR BUDGET; NARROW VOTE EXPECTED AFTER WEEK OF HEARINGS" }),
      link(2, { headline: "SUPERCALIFRAGILISTICEXPIALIDOCIOUSLY-UNBREAKABLE-HEADLINE-WORD" }),
    ],
    rows: [
      [link(3, { headline: "Harbour Back In Business" }), link(4, { headline: "Comet Seen Over Hills" }), link(5, { headline: "Ferries Return Monday" })],
      [link(6, { headline: "Mayor Responds" }), link(7, { headline: "School Board Meets On Thursday Night" })],
    ],
    singles: [link(8, { headline: "quiet streets and their keepers", rank: "lower" }), link(9, { headline: "Title Case Single Headline", rank: "title" })],
  },
  ...over,
});
const PAGE = {
  day: "2026-10-04",
  enabled: true,
  running: false,
  // M38: bitsin offered, so the open-stories row is measured at its widest, four buttons.
  openModes: { bitsin: true },
  sources: [
    SOURCE("theverylongpublicationname", "The Very Long Name of a Publication That Wraps"),
    SOURCE("walled", "The Baltimore Banner", { state: "walled", reason: "a captcha on thebanner.com stopped the read before the page loaded", stale: true, outputDay: "2026-10-03", stories: 0 }),
  ],
};


const PAGES: Record<string, string> = {
  "/ui/front.html": readFileSync("src/ui/front.html", "utf8"),
  "/ui/front.js": readFileSync("src/ui/front.js", "utf8"),
  "/ui/front.css": readFileSync("src/ui/front.css", "utf8"),
  "/api/front": JSON.stringify(PAGE),
  "/api/front/status": JSON.stringify({ running: false, why: null, startedAt: null, current: null, sources: [] }),
  "/api/front/order": JSON.stringify({ order: [] }),
  "/api/front/calendar": JSON.stringify({
    from: "2025-09-28",
    to: "2026-10-04",
    today: "2026-10-04",
    days: [{ day: "2026-10-01", stories: 60, new: 20 }, { day: "2026-10-03", stories: 120, new: 30 }, { day: "2026-10-04", stories: 90, new: 60 }],
  }),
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
    const path = request.url ?? "";
    const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.startsWith("/api/") ? "application/json" : "text/html";
    response.writeHead(200, { "content-type": `${type}; charset=utf-8` }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const profile = parseConfig(yaml(doc)).profiles[0]!;
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 15, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  // Nothing but this server.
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


async function open(width: number, height: number, format: "drudge" | "articles" | "narrative") {
  await page.setViewportSize({ width, height });
  await page.goto(`${origin}/ui/front.html`, { waitUntil: "domcontentloaded" });
  await page.evaluate((f) => {
    localStorage.setItem("onebrowser.token", "a-token");
    localStorage.setItem("onebrowser.front.format", f);
  }, format);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("section.source");
}

/** Everything on the page that pokes out of the viewport, by selector-ish name. */
const overflowing = () =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > width + 0.5 || r.left < -0.5) out.push(`${el.tagName.toLowerCase()}.${el.className}: ${Math.round(r.left)}..${Math.round(r.right)}`);
      // And content wider than its own box: a word that will not break pokes out of a box that fits.
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "visible" && el.clientWidth > 0) {
        out.push(`${el.tagName.toLowerCase()}.${el.className}: content ${el.scrollWidth} in ${el.clientWidth}`);
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, width, out: out.slice(0, 8) };
  });

describe.each([
  ["a folded Pixel Fold", 375, 812],
  ["a tablet", 768, 1024],
] as const)("on %s (%i×%i)", (_name, width, height) => {
  it.each(["drudge", "articles", "narrative"] as const)("has no horizontal scroll in the %s format, nothing poking out", async (format) => {
    await open(width, height, format);
    const seen = await overflowing();
    expect(seen.scrollWidth, JSON.stringify(seen.out)).toBeLessThanOrEqual(seen.width);
    expect(seen.out).toEqual([]);
  }, 60_000);

  it("keeps a 16 px gutter either side of the column", async () => {
    await open(width, height, "drudge");
    const { left, right, width: w } = await page.evaluate(() => {
      const r = document.querySelector("main")!.getBoundingClientRect();
      return { left: r.left, right: r.right, width: document.documentElement.clientWidth };
    });
    expect(left).toBeGreaterThanOrEqual(16);
    expect(w - right).toBeGreaterThanOrEqual(16);
  }, 60_000);

  it("gives the source stack's opener and handles 44 px targets, inside the page", async () => {
    await open(width, height, "drudge");
    await page.evaluate(() => ((document.getElementById("stack-box") as HTMLDetailsElement).open = true));
    const summary = await page.locator("#stack-box summary").boundingBox();
    expect(summary!.height).toBeGreaterThanOrEqual(44);
    const handles = await page.locator("#stack .handle").all();
    expect(handles.length).toBe(2);
    for (const handle of handles) {
      const box = (await handle.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    const seen = await overflowing();
    expect(seen.out).toEqual([]);
  }, 60_000);

  /** M36: the three ways a story opens, on the Arrange line's own row: 44 px each, inside the gutters, never a scroll. */
  it("gives the open-stories control its four 44 px targets on the Arrange line, inside the gutters, with nothing poking out", async () => {
    await open(width, height, "drudge");
    const line = (await page.locator(".stack-line").boundingBox())!;
    const buttons = await page.locator("#open-mode button:visible").all();
    expect(await Promise.all(buttons.map((b) => b.textContent()))).toEqual(["Onebrowser reader-mode", "Onebrowser mirror", "Original source", "bitsin"]);
    for (const button of buttons) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(16);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 16);
      expect(box.y).toBeGreaterThanOrEqual(line.y);
      expect(box.y + box.height).toBeLessThanOrEqual(line.y + line.height + 0.5);
    }
    const seen = await overflowing();
    expect(seen.out).toEqual([]);
  }, 60_000);

  /** M31 piece 4: the calendar is a popover under whatever opened it, inside the page's gutters. */
  it.each(["compare", "dateline"] as const)("opens the calendar under %s, with 44 px targets, inside the gutters, and Escape closes it", async (opener) => {
    await open(width, height, "drudge");
    await page.waitForSelector("#cal-grid button", { state: "attached" });
    if (opener === "compare") await page.selectOption("#compare", "pick");
    else await page.click("#dateline");
    await page.waitForSelector("#calendar", { state: "visible" });
    const geometry = await page.evaluate((id) => {
      const cal = document.getElementById("calendar")!.getBoundingClientRect();
      const at = document.getElementById(id)!.getBoundingClientRect();
      return { calTop: cal.top, calLeft: cal.left, calRight: cal.right, openerBottom: at.bottom, width: document.documentElement.clientWidth };
    }, opener);
    expect(geometry.calTop).toBeGreaterThanOrEqual(geometry.openerBottom);
    expect(geometry.calLeft).toBeGreaterThanOrEqual(16);
    expect(geometry.width - geometry.calRight).toBeGreaterThanOrEqual(16);
    for (const selector of ["#dateline", "#cal-prev", "#cal-next", "#shade-stories", "#shade-new", "#cal-close"]) {
      const box = await page.locator(selector).boundingBox();
      expect(box!.height, selector).toBeGreaterThanOrEqual(44);
      expect(box!.width, selector).toBeGreaterThanOrEqual(44);
    }
    const cell = await page.locator("#cal-grid button").first().boundingBox();
    expect(cell!.width).toBeGreaterThanOrEqual(44);
    expect(cell!.height).toBeGreaterThanOrEqual(44);
    const seen = await overflowing();
    expect(seen.scrollWidth, JSON.stringify(seen.out)).toBeLessThanOrEqual(seen.width);
    expect(seen.out).toEqual([]);
    await page.keyboard.press("Escape");
    expect(await page.locator("#calendar").isVisible()).toBe(false);
    expect(await page.locator("#compare").inputValue()).toBe("yesterday");
    expect(await page.locator("#cal-place").count()).toBe(0);
  }, 60_000);

  /** Folding a source: the heading row is a 44 px target across the column, and a fold leaves nothing poking out. */
  it("gives the heading row and its controls 44 px targets, and folds a source without overflow", async () => {
    await open(width, height, "drudge");
    const head = (await page.locator("section.source .source-head").first().boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    expect(head.height).toBeGreaterThanOrEqual(44);
    expect(head.width).toBeGreaterThanOrEqual(main.width - 1);
    for (const selector of ["section.source .source-toggle", "section.source .disclosure"]) {
      const box = (await page.locator(selector).first().boundingBox())!;
      expect(box.height, selector).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width, selector).toBeLessThanOrEqual(width);
    }
    // One placement for every source: the read line under the name, the mark centred on the row.
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll("section.source .source-head")].map((head) => {
        const box = (sel: string) => head.querySelector(sel)?.getBoundingClientRect() ?? null;
        const row = head.getBoundingClientRect();
        const name = box("h2")!;
        const read = box(".read");
        const mark = box(".disclosure")!;
        return { readBelow: read ? read.top >= name.bottom - 0.5 : null, markOffCentre: Math.abs(mark.top + mark.height / 2 - (row.top + row.height / 2)) };
      }),
    );
    for (const row of rows) {
      if (row.readBelow !== null) expect(row.readBelow).toBe(true);
      expect(row.markOffCentre).toBeLessThanOrEqual(1);
    }
    await page.locator("section.source .source-toggle").first().click();
    expect(await page.locator("section.source .source-body").first().isVisible()).toBe(false);
    const seen = await overflowing();
    expect(seen.scrollWidth, JSON.stringify(seen.out)).toBeLessThanOrEqual(seen.width);
    expect(seen.out).toEqual([]);
    await page.evaluate(() => ((document.getElementById("stack-box") as HTMLDetailsElement).open = true));
    for (const id of ["collapse-all", "expand-all"]) {
      const box = (await page.locator(`#${id}`).boundingBox())!;
      expect(box.height, id).toBeGreaterThanOrEqual(44);
    }
    // The caret beside Arrange sources: on that line, 44 px, inside the page.
    await page.evaluate(() => ((document.getElementById("stack-box") as HTMLDetailsElement).open = false));
    const summary = (await page.locator("#stack-box summary").boundingBox())!;
    const caret = (await page.locator("#fold-all").boundingBox())!;
    expect(caret.height).toBeGreaterThanOrEqual(44);
    expect(caret.width).toBeGreaterThanOrEqual(44);
    expect(Math.abs(caret.y - summary.y)).toBeLessThanOrEqual(1);
    expect(caret.x).toBeGreaterThanOrEqual(summary.x + summary.width - 1);
    expect(caret.x + caret.width).toBeLessThanOrEqual(width);
    await page.evaluate(() => localStorage.removeItem("onebrowser.front.collapsed"));
  }, 60_000);

  it("shows no archive bar on today's page", async () => {
    await open(width, height, "drudge");
    expect(await page.locator("#archive").isVisible()).toBe(false);
    expect(await page.locator("#back-today").isVisible()).toBe(false);
  }, 60_000);

  it("gives the toggles and Refresh 44 px targets", async () => {
    await open(width, height, "drudge");
    for (const id of ["format-drudge", "format-articles", "format-narrative", "new-only", "compare", "refresh"]) {
      const box = await page.locator(`#${id}`).boundingBox();
      expect(box!.height, id).toBeGreaterThanOrEqual(44);
      expect(box!.width, id).toBeGreaterThanOrEqual(44);
    }
  }, 60_000);

  it("fits the source line, and keeps three columns inside the page at every width", async () => {
    await open(width, height, "drudge");
    const { line, grids, column } = await page.evaluate(() => {
      const main = document.querySelector("main")!.getBoundingClientRect();
      const read = document.querySelector(".read")!.getBoundingClientRect();
      return {
        line: { right: read.right },
        grids: [...document.querySelectorAll(".dg-grid")].map((grid) => [...grid.children].map((col) => {
          const r = col.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width };
        })),
        column: { left: main.left, right: main.right },
      };
    });
    expect(line.right).toBeLessThanOrEqual(column.right + 0.5);
    expect(grids.length).toBeGreaterThan(0);
    for (const cols of grids) {
      expect(cols).toHaveLength(3);
      // Side by side, left to right, each a real width, all inside the page.
      expect(cols[0]!.right).toBeLessThanOrEqual(cols[1]!.left + 0.5);
      expect(cols[1]!.right).toBeLessThanOrEqual(cols[2]!.left + 0.5);
      for (const c of cols) {
        expect(c.width).toBeGreaterThan(width / 5);
        expect(c.right).toBeLessThanOrEqual(column.right + 0.5);
      }
    }
  }, 60_000);

  /** The owner, 5 October 2026: links read as prose, marked by a hairline — in the narrative (and Drudge, below). */
  it.each(["narrative"] as const)("draws %s links in the text's own colour and weight, under a faint hairline", async (format) => {
    await open(width, height, format);
    const seen = await page.evaluate((selector) => {
      const a = document.querySelector(selector)!;
      const parent = a.parentElement!;
      const link = getComputedStyle(a);
      const around = getComputedStyle(format === "narrative" ? parent : a.closest("li")!);
      return {
        color: link.color,
        aroundColor: around.color,
        weight: link.fontWeight,
        aroundWeight: around.fontWeight,
        line: link.textDecorationLine,
        thickness: link.textDecorationThickness,
        decoration: link.textDecorationColor,
      };
    }, format === "narrative" ? ".narrative p a" : ".articles li a");
    expect(seen.color).toBe(seen.aroundColor);
    expect(seen.weight).toBe(seen.aroundWeight);
    expect(seen.line).toBe("underline");
    expect(seen.thickness).toBe("1px");
    const alpha = Number((/[\/,]\s*([\d.]+)\)\s*$/.exec(seen.decoration) ?? [])[1] ?? 1);
    expect(alpha, seen.decoration).toBeGreaterThan(0.15);
    expect(alpha, seen.decoration).toBeLessThan(0.4);
  }, 60_000);

  /** 6 October 2026: per article, the headline is a link as a browser draws one, set off from the line under it. */
  it("draws the per-article headline as a browser's own link, not the hairline", async () => {
    await open(width, height, "articles");
    const seen = await page.evaluate(() => {
      const a = document.querySelector(".articles li a")!;
      const line = document.querySelector(".articles li p")!;
      const link = getComputedStyle(a);
      return { color: link.color, lineColor: getComputedStyle(line).color, underline: link.textDecorationLine, thickness: link.textDecorationThickness, decoration: link.textDecorationColor };
    });
    expect(seen.color).not.toBe(seen.lineColor);
    expect(seen.underline).toBe("underline");
    expect(seen.thickness).not.toBe("1px");
    expect(seen.decoration).toBe(seen.color);
  }, 60_000);

  it("keeps Drudge's blue, and puts the same hairline under its column items", async () => {
    await open(width, height, "drudge");
    const seen = await page.evaluate(() => {
      const item = getComputedStyle(document.querySelector(".dg-item a")!);
      return { color: item.color, line: item.textDecorationLine, decoration: item.textDecorationColor };
    });
    expect(["rgb(0, 0, 238)", "rgb(108, 172, 250)"]).toContain(seen.color);
    expect(seen.line).toBe("underline");
    const alpha = Number((/[\/,]\s*([\d.]+)\)\s*$/.exec(seen.decoration) ?? [])[1] ?? 1);
    expect(alpha, seen.decoration).toBeLessThan(0.4);
  }, 60_000);

  it("puts the first splash in red", async () => {
    await open(width, height, "drudge");
    const colour = await page.evaluate(() => getComputedStyle(document.querySelector(".dg-splash-top a")!).color);
    expect(["rgb(255, 0, 0)", "rgb(255, 68, 68)"]).toContain(colour);
  }, 60_000);
});

/** M31 piece 4: on a wide screen too, the calendar is a popover, not a margin: the page keeps its one column. */
it("opens the calendar under 'compared to a date…' on a wide screen, over the page, not beside it", async () => {
  await open(1280, 900, "drudge");
  await page.waitForSelector("#cal-grid button", { state: "attached" });
  expect(await page.locator("#calendar").isVisible()).toBe(false);
  await page.selectOption("#compare", "pick");
  const { cal, at, main } = await page.evaluate(() => {
    const r = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
    return { cal: r(document.getElementById("calendar")!), at: r(document.getElementById("compare")!), main: r(document.querySelector("main")!) };
  });
  expect(cal.top).toBeGreaterThanOrEqual(at.bottom);
  expect(Math.abs(cal.left - at.left)).toBeLessThanOrEqual(1);
  expect(cal.left).toBeGreaterThanOrEqual(main.left - 0.5);
  expect(cal.right).toBeLessThanOrEqual(main.right + 0.5);
  const seen = await overflowing();
  expect(seen.scrollWidth, JSON.stringify(seen.out)).toBeLessThanOrEqual(seen.width);
  await page.mouse.click(5, 890);
  expect(await page.locator("#calendar").isVisible()).toBe(false);
}, 60_000);

/** For the record: the layout at a desk and on a phone, when FRONT_SCREENSHOTS names a directory outside the repo. */
it("saves a 1200 px and a 375 px picture when asked", async () => {
  const dir = process.env["FRONT_SCREENSHOTS"];
  if (!dir) return;
  for (const [width, height] of [[1280, 1000], [375, 812]] as const) {
    await open(width, height, "drudge");
    await page.waitForSelector("#cal-grid button", { state: "attached" });
    await page.selectOption("#compare", "pick");
    await page.screenshot({ path: `${dir}/front-drudge-${width}.png`, fullPage: true });
  }
}, 60_000);

it("sent nothing to any real site", () => {
  for (const url of leftTheMachine) expect(url.startsWith(origin), url).toBe(false);
});
