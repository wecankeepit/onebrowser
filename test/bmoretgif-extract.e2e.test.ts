/**
 * M40 piece 1: bmoreTGIF's in-page extraction in a real Chrome (layout and
 * visibility have no jsdom), on a fixture events page. Nothing here touches a
 * real source.
 *
 * Pinned: every visible http(s) link numbered in reading order, on any host,
 * one number per address, `/events/…` included (the front page's extraction
 * treats it as furniture); hidden links and javascript: ones left out; every
 * picture large enough to be one numbered with its alt, an icon left out; the
 * text carrying both kinds of marker; and the expression, sent as function
 * source, running in the page as the daemon sends it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { datedListingsShownExpression, finishTgif, hasDatedListings, ICON_LOAD_MS, signatureOf, tgifExtractExpression, type TgifExtracted } from "../src/bmoretgif/extract.ts";
import { reencodeOn } from "../src/bmoretgif/reencode.ts";
import { imageSize } from "../src/bmoretgif/image-size.ts";
import { crc32, deflateSync } from "node:zlib";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2etgif";
const CDP_PORT = 7903;
const logger = pino({ level: "silent" });

/** A 1×1 PNG, drawn at whatever size the page asks. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

const EVENTS = () => `<!doctype html><html><head><title>Events — The Venue</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a> <img src="/icon.png" width="16" height="16" alt="logo"></nav>
<main>
  <h1>This weekend</h1>
  <article><img src="/poster-a.png" width="600" height="400" alt="A poster for the opening">
    <h2><a href="/events/opening-night">Opening night</a></h2><p>Fri Oct 23, 7pm · <a href="https://tickets.example.test/opening">Tickets</a></p></article>
  <article><img src="/poster-b.png" width="300" height="300" alt="">
    <h2><a href="/events/artist-talk#top">Artist talk</a></h2><p>Sat Oct 24, 2 p.m.</p></article>
  <article><h2><a href="/events/opening-night">Opening night, again</a></h2><p>Sun Oct 25, noon</p></article>
  <p style="display:none"><a href="/events/hidden">A hidden one</a></p>
  <p><a href="javascript:void(0)">Load more</a></p>
</main></body></html>`;

/** An event's own page, declaring itself in JSON-LD as many do: a graph, an offer, a postal address, a sub-event; and a broken block. */
const EVENT_PAGE = `<!doctype html><html><head><title>Photograph 51</title>
<meta property="og:image" content="/media/photograph-51.jpg">
<link rel="icon" href="data:,"><link rel="Shortcut Icon" href="/media/icon-32.png"><link rel="apple-touch-icon" href="/media/touch-180.png">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"CCBC"},
 {"@type":"TheaterEvent","name":"Photograph 51","startDate":"2026-10-23T19:00:00-04:00","endDate":"2026-10-23T21:00:00-04:00","image":[{"@type":"ImageObject","url":"/media/p51-poster.jpg"}],
  "location":{"@type":"Place","name":"Essex Theatre","address":{"@type":"PostalAddress","streetAddress":"7201 Rossville Blvd","addressLocality":"Baltimore","addressRegion":"MD"}},
  "offers":[{"@type":"Offer","url":"https://tickets.example.test/p51"}],
  "subEvent":[{"@type":"TheaterEvent","name":"Photograph 51","startDate":"2026-10-25T15:00","location":"Essex Theatre"}]}]}</script>
<script type="application/ld+json">{ not json</script>
</head><body><h1>Photograph 51</h1><p>7–9 p.m.</p>
<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0" width="560" height="315"></iframe>
<iframe data-src="//www.youtube.com/embed/lazyloaded1" width="560" height="315"></iframe>
<iframe src="https://player.vimeo.com/video/123" width="560" height="315"></iframe>
<nav><a href="https://tix.example.test/app">Our season</a> <a href="/group-sales">Tickets &amp; group sales info</a></nav>
<p><a href="https://tix.example.test/app">Buy Tickets →</a> <a href="https://rsvp.example.test/55">RSVP</a></p>
</body></html>`;

/** A results page as YouTube draws one: the thumbnail's link (its words the length) before the title's, the same address. */
const RESULTS_PAGE = `<!doctype html><html><head><title>Results</title></head><body>
<div><a href="/watch?v=aaaaaaaaaaa&pp=x"><img src="/thumb.png" width="360" height="202" alt=""><span>3:45</span></a>
<h3><a href="/watch?v=aaaaaaaaaaa&pp=x" title="Kut Klose - Lovely Thang">Kut Klose - Lovely Thang</a></h3>
<a href="/@KutKlose">Kut Klose</a><span>2.1M views</span></div></body></html>`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    // An icon answered after a delay (/delayed/<ms>/…), for the page's own load of its declared icon.
    const delayed = /^\/delayed\/(\d+)\//.exec(path);
    if (delayed) return void setTimeout(() => response.writeHead(200, { "content-type": "image/png" }).end(PIXEL), Number(delayed[1]));
    if (path.endsWith(".png")) return void response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    if (path === "/results") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(RESULTS_PAGE);
    if (path === "/event") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(EVENT_PAGE);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(EVENTS());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 19, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  await context.route("**/*", (route) => (route.request().url().startsWith(origin) || route.request().url().startsWith("https://tickets.example.test") ? route.continue() : route.abort("blockedbyclient")));
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

/** A real PNG with an alpha channel, wider than tall. */
function rgbaPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6; // RGBA
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 0)]);
  for (let x = 0; x < width; x++) row.writeUInt32BE(x % 2 ? 0xff000080 : 0x0000ff00, 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A picture red on its left half and blue on its right, to tell which part a crop took. */
function halvesPng(width: number, height: number): Buffer {
  const png = rgbaPng(width, height);
  const raw = Buffer.concat(
    Array.from({ length: height }, () => {
      const row = Buffer.alloc(1 + width * 4);
      for (let x = 0; x < width; x++) row.writeUInt32BE(x < width / 2 ? 0xff0000ff : 0x0000ffff, 1 + x * 4);
      return row;
    }),
  );
  // Same header, the IDAT replaced.
  const ihdrEnd = 8 + 4 + 4 + 13 + 4;
  const idat = Buffer.concat([Buffer.from("IDAT", "ascii"), deflateSync(raw)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(idat.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(idat));
  const iend = png.subarray(png.length - 12);
  return Buffer.concat([png.subarray(0, ihdrEnd), length, idat, crc, iend]);
}

describe("bmoreTGIF's re-encoding, in a real page", () => {
  it("makes a JPEG no longer than asked, keeping the shape, transparent parts on white; nothing for what is not an image", async () => {
    await page.goto(`${origin}/events`, { waitUntil: "load" });
    const out = await reencodeOn(page, rgbaPng(1600, 900), "image/png", 512, 0.8);
    expect(out).not.toBeNull();
    const jpeg = Buffer.from(out!.base64, "base64");
    expect(jpeg.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect([out!.width, out!.height]).toEqual([512, 288]);
    expect(imageSize(jpeg)).toEqual({ type: "jpeg", width: 512, height: 288 });
    // Already small: not enlarged.
    const small = await reencodeOn(page, rgbaPng(300, 200), "image/png", 1000, 0.85);
    expect([small!.width, small!.height]).toEqual([300, 200]);
    expect(await reencodeOn(page, Buffer.from("not an image"), "image/png", 512, 0.8)).toBeNull();
    // The card's crop (0860600): the middle half across, the whole height, then fitted.
    const cropped = await reencodeOn(page, rgbaPng(1600, 900), "image/png", 1000, 0.85, { x: 0.25, y: 0, w: 0.5, h: 1 });
    expect([cropped!.width, cropped!.height]).toEqual([800, 900]);
    expect(imageSize(Buffer.from(cropped!.base64, "base64"))).toEqual({ type: "jpeg", width: 800, height: 900 });
    // It takes the part it names: the right half of a red|blue picture is blue.
    const right = await reencodeOn(page, halvesPng(400, 200), "image/png", 1000, 0.95, { x: 0.5, y: 0, w: 0.5, h: 1 });
    const middle = await page.evaluate(async (src) => {
      const bitmap = await createImageBitmap(await (await fetch(src)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const drawing = canvas.getContext("2d")!;
      drawing.drawImage(bitmap, 0, 0);
      return [...drawing.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data];
    }, `data:image/jpeg;base64,${right!.base64}`);
    expect(middle[2]).toBeGreaterThan(200);
    expect(middle[0]).toBeLessThan(60);
    // A curator's icon (0860600): a PNG, its transparency kept rather than laid on white.
    const icon = await reencodeOn(page, rgbaPng(128, 128), "image/png", 64, 1, undefined, "image/png");
    const png = Buffer.from(icon!.base64, "base64");
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect([icon!.width, icon!.height]).toEqual([64, 64]);
    const alpha = await page.evaluate(async (src) => {
      const bitmap = await createImageBitmap(await (await fetch(src)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const drawing = canvas.getContext("2d")!;
      drawing.drawImage(bitmap, 0, 0);
      return [...drawing.getImageData(0, 0, 4, 1).data].filter((_, i) => i % 4 === 3);
    }, `data:image/png;base64,${icon!.base64}`);
    expect(Math.min(...alpha)).toBeLessThan(255);
    // A crop running off the edge is held to the picture.
    const edge = await reencodeOn(page, rgbaPng(1000, 500), "image/png", 1000, 0.85, { x: 0.8, y: 0.5, w: 0.5, h: 0.9 });
    expect([edge!.width, edge!.height]).toEqual([200, 250]);
  }, 60_000);
});

describe("bmoreTGIF's extraction, in a real page", () => {
  it("numbers visible links on any host and pictures by reading order, once each, and leaves out hidden links and icons", async () => {
    await page.goto(`${origin}/events`, { waitUntil: "load" });
    const raw = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    expect(raw.title).toBe("Events — The Venue");
    expect(raw.links.map((link) => [link.n, link.url.replace(origin, ""), link.text])).toEqual([
      [1, "/", "Home"],
      [2, "/about", "About"],
      [3, "/events/opening-night", "Opening night"],
      [4, "https://tickets.example.test/opening", "Tickets"],
      [5, "/events/artist-talk", "Artist talk"],
    ]);
    expect(raw.images.map((image) => [image.n, image.src.replace(origin, ""), image.alt, image.width, image.height])).toEqual([
      [1, "/poster-a.png", "A poster for the opening", 600, 400],
      [2, "/poster-b.png", "", 300, 300],
    ]);
    // The text carries both markers where they sit; the repeat keeps its first number; hidden and javascript: links are absent.
    expect(raw.text).toContain("⟦img 1⟧");
    expect(raw.text).toMatch(/⟦3⟧ Opening night[\s\S]*⟦img 2⟧[\s\S]*⟦5⟧ Artist talk[\s\S]*⟦3⟧ Opening night, again/);
    expect(raw.text).not.toContain("A hidden one");
    expect(raw.text).not.toContain("logo");

    const finished = finishTgif(raw, 120_000);
    expect(finished.links).toHaveLength(5);
    expect(finished.images).toHaveLength(2);
    expect(hasDatedListings(signatureOf(finished))).toBe(true);
  }, 60_000);

  /** Plan b3f2695: an event page's own dates, place and offers, as its JSON-LD declares them. */
  it("reads the page's schema.org events: dates, place, offers, sub-events; a broken block is no event", async () => {
    await page.goto(`${origin}/event`, { waitUntil: "load" });
    const raw = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    expect(raw.events).toEqual([
      { name: "Photograph 51", startDate: "2026-10-23T19:00:00-04:00", endDate: "2026-10-23T21:00:00-04:00", venue: "Essex Theatre", address: "7201 Rossville Blvd, Baltimore, MD", offers: ["https://tickets.example.test/p51"], url: null, image: `${origin}/media/p51-poster.jpg` },
      { name: "Photograph 51", startDate: "2026-10-25T15:00", endDate: null, venue: "Essex Theatre", address: null, offers: [], url: null, image: null },
    ]);
    expect(finishTgif(raw, 120_000).events).toEqual(raw.events);
    // Its picture for sharing, made absolute (fba954c); a page with none has none.
    expect(raw.ogImage).toBe(`${origin}/media/photograph-51.jpg`);
    expect(finishTgif(raw, 120_000).ogImage).toBe(raw.ogImage);
    // Its declared icon, absolute: the first http(s) rel icon or "shortcut icon" (a data: one passed over), before apple-touch-icon.
    expect(raw.icon).toBe(`${origin}/media/icon-32.png`);
    expect(finishTgif(raw, 120_000).icon).toBe(raw.icon);
    // The YouTube videos its frames play, a lazy one's too (by the page's own scheme), kept apart from its text (plan d14be3c); another player's not.
    expect(raw.videos).toEqual(["https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0", "http://www.youtube.com/embed/lazyloaded1"]);
    expect(raw.text).not.toContain("youtube");
    expect(finishTgif(raw, 120_000).videos).toEqual(raw.videos);
    // Every link any of whose words call for tickets, though it keeps its first words ("Our season"); never a mere mention.
    const called = raw.links.filter((l) => raw.ticketCalls!.includes(l.n)).map((l) => [l.url.replace(origin, ""), l.text]);
    expect(called).toEqual([
      ["https://tix.example.test/app", "Our season"],
      ["https://rsvp.example.test/55", "RSVP"],
    ]);
    expect(finishTgif(raw, 120_000).ticketCalls).toEqual(raw.ticketCalls);
    await page.goto(`${origin}/events`, { waitUntil: "load" });
    const plain = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    expect(plain.ogImage).toBeNull();
    expect(plain.icon).toBeNull();
    expect(finishTgif(plain, 120_000).icon).toBeNull();
    // Only an apple-touch-icon: that one.
    await page.setContent(`<html><head><link rel="apple-touch-icon" href="https://venue.example.test/touch.png"></head><body>x</body></html>`);
    expect(((await page.evaluate(tgifExtractExpression())) as TgifExtracted).icon).toBe("https://venue.example.test/touch.png");
    expect(plain.videos).toEqual([]);
  }, 60_000);

  /** The manager's ruling on run 45: the capture's page loads its own declared icon, so the tab's network holds it. */
  it("loads the declared icon in the page before answering, when asked, and waits for it at most ICON_LOAD_MS", async () => {
    const declaring = (path: string) => page.setContent(`<html><head><link rel="icon" href="${origin}${path}"></head><body>x</body></html>`);
    const timed = async (expression: string) => {
      const started = Date.now();
      const extracted = (await page.evaluate(expression)) as TgifExtracted;
      return { extracted, ms: Date.now() - started };
    };
    // Answered after 600 ms: the extraction waits for it, and the response is the page's own.
    await declaring("/delayed/600/icon-a.png");
    const seen: string[] = [];
    const onResponse = (response: { url(): string }) => void seen.push(response.url());
    page.on("response", onResponse);
    const loaded = await timed(tgifExtractExpression({ loadIcon: true }));
    page.off("response", onResponse);
    expect(loaded.extracted.icon).toBe(`${origin}/delayed/600/icon-a.png`);
    expect(loaded.ms).toBeGreaterThanOrEqual(500);
    expect(seen).toContain(`${origin}/delayed/600/icon-a.png`);
    // Not asked: no wait.
    await declaring("/delayed/600/icon-b.png");
    expect((await timed(tgifExtractExpression())).ms).toBeLessThan(400);
    // Answered too late: given up at ICON_LOAD_MS, the extraction answered all the same.
    await declaring("/delayed/6000/icon-c.png");
    const late = await timed(tgifExtractExpression({ loadIcon: true }));
    expect(late.extracted.icon).toBe(`${origin}/delayed/6000/icon-c.png`);
    expect(late.ms).toBeGreaterThanOrEqual(ICON_LOAD_MS - 100);
    expect(late.ms).toBeLessThan(ICON_LOAD_MS + 1_500);
    // No icon declared: no wait.
    await page.setContent("<html><body>x</body></html>");
    expect((await timed(tgifExtractExpression({ loadIcon: true }))).ms).toBeLessThan(400);
  }, 30_000);

  /** The manager's ruling on run 46: a late-drawing page's scroll stops once it shows dated listings, as the extraction judges them. */
  it("says whether the page as it stands shows dated listings, as the extraction would judge it", async () => {
    await page.goto(`${origin}/events`, { waitUntil: "load" });
    const extracted = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    expect(hasDatedListings(signatureOf(extracted))).toBe(true);
    expect(await page.evaluate(datedListingsShownExpression())).toBe(true);
    // A shell whose cards are not yet drawn: links, but no dates; then the cards arrive.
    await page.setContent(`<html><body><a href="${origin}/a">A</a> <a href="${origin}/b">B</a> <a href="${origin}/c">C</a> <div id="cards">Loading…</div></body></html>`);
    expect(await page.evaluate(datedListingsShownExpression())).toBe(false);
    await page.evaluate(() => void (document.getElementById("cards")!.textContent = "Fri Oct 23 7pm Demo. Sat Oct 24 2pm Talk."));
    expect(await page.evaluate(datedListingsShownExpression())).toBe(true);
  }, 30_000);

  /** Assembly 7: every video took its thumbnail's "3:45" for its words. */
  it("gives a link linked twice its fuller words, not a thumbnail's length", async () => {
    await page.goto(`${origin}/results`, { waitUntil: "load" });
    const raw = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    expect(raw.links.map((l) => [l.url.replace(origin, ""), l.text])).toEqual([
      ["/watch?v=aaaaaaaaaaa&pp=x", "Kut Klose - Lovely Thang"],
      ["/@KutKlose", "Kut Klose"],
    ]);
  }, 60_000);

  it("keeps only the links and pictures the capped text still shows", async () => {
    await page.goto(`${origin}/events`, { waitUntil: "load" });
    const raw = (await page.evaluate(tgifExtractExpression())) as TgifExtracted;
    // A limit inside the ⟦img 2⟧ marker: the cut falls before that marker, never through it.
    const cut = raw.text.indexOf("⟦img 2⟧") + 2;
    const capped = finishTgif(raw, Buffer.byteLength(raw.text.slice(0, cut), "utf8"));
    expect(capped.truncated).toBe(true);
    expect(capped.images.map((image) => image.n)).toEqual([1]);
    expect(capped.links.map((link) => link.n)).toEqual([1, 2, 3, 4]);
  }, 60_000);
});
