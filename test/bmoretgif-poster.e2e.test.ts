/**
 * Plan 90d8eab: a gig's poster drawn in a real Chrome, as the daemon's anon profile draws it: Arial measured there,
 * the words wrapped inside the margins, white on black, 1000×750.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { posterOn } from "../src/bmoretgif/poster.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const CDP_PORT = 7904;
let supervisor: ChromeSupervisor;
let page: Page;

beforeAll(async () => {
  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: "e2eposter", class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger: pino({ level: "silent" }), windowIndex: 21, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
}, TEARDOWN_MS);

/** The JPEG decoded in the page: its size, and how many lit pixels lie in each band of it. */
async function lit(base64: string): Promise<{ width: number; height: number; margins: number; inside: number; grey: number; corner: number[] }> {
  return page.evaluate(async (src) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = canvas.getContext("2d")!;
    g.drawImage(bitmap, 0, 0);
    const { data } = g.getImageData(0, 0, bitmap.width, bitmap.height);
    let margins = 0;
    let inside = 0;
    let grey = 0;
    for (let y = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++) {
        const i = (y * bitmap.width + x) * 4;
        const [r, gg, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
        if (r < 60 && gg < 60 && b < 60) continue;
        // A JPEG blurs an edge a pixel or two: the margin counted from 4 px in.
        if (x < 60 || x >= bitmap.width - 60 || y < 60 || y >= bitmap.height - 60) margins++;
        else inside++;
        if (r > 100 && r < 160 && Math.abs(r - gg) < 12 && Math.abs(r - b) < 12) grey++;
      }
    }
    return { width: bitmap.width, height: bitmap.height, margins, inside, grey, corner: [data[0]!, data[1]!, data[2]!] };
  }, `data:image/jpeg;base64,${base64}`);
}

describe("a gig's poster, in a real page (plan 90d8eab)", () => {
  it("draws run 36's Grail Vinyl Release wrapped inside its margins, white on black with its foot in grey, 1000×750", async () => {
    const out = await posterOn(page, { title: "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", acts: [], venue: "Waverly Brewing", when: "Fri 6p" });
    expect(out).toMatchObject({ width: 1000, height: 750 });
    const seen = await lit(out!.base64);
    expect(seen).toMatchObject({ width: 1000, height: 750, margins: 0 });
    expect(seen.corner.every((c) => c < 20)).toBe(true);
    expect(seen.inside).toBeGreaterThan(20_000);
    expect(seen.grey).toBeGreaterThan(200);
  });

  it("draws a title, acts and a foot each long, nothing past the margins", async () => {
    const out = await posterOn(page, { title: "Sema, Spiral Generation, Tromac, Starship Truth and a Very Long Supporting Bill of Friends", acts: ["Uncle Kunkel’s One Gram Band", "Eyeglasses String Music", "Visitor Center", "Collect My Pages"], venue: "Ottobar Upstairs at the Corner of Howard and 25th", when: "Sat 10:30p (also Sun 9p)" });
    const seen = await lit(out!.base64);
    expect(seen.margins).toBe(0);
    expect(seen.inside).toBeGreaterThan(20_000);
  });

  it("makes none of a word too long for the page, rather than cut it", async () => {
    expect(await posterOn(page, { title: "x".repeat(200), acts: [], venue: null, when: null })).toBeNull();
  });
});
