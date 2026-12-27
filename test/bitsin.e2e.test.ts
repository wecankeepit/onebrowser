/**
 * The bitsin open mode end to end, M38 (12 October 2026), with a real Chrome:
 * a fixture article read through the profile, its reader view printed with
 * Page.printToPDF, posted to a fixture ingest endpoint that records the
 * request and answers 202, and the device sent on with a 303.
 *
 * The PDF is read back with poppler's pdftotext, pdfimages and pdfinfo, the
 * text layer being the thing bitsin reads: the top line and the headline are
 * there, nothing repeats on every page (no header or footer), the image is a
 * real image, and the file is under the budget. A budget too small for the
 * image drops it.
 *
 * Straight at fetchVia for the read, as via.e2e.test.ts is, because the
 * fixture is on a `*.localhost` name the route's guard refuses; the delivery is
 * the route's own `deliverToBitsin`.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { closeServer } from "../src/api/server.ts";
import { fetchVia } from "../src/via/fetch.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { BITSIN_PDF_BUDGET, deliverToBitsin, type PrintedPage } from "../src/via/bitsin.ts";
import {
  baseConfig,
  refuseIfQuiet,
  removeTestProfileDir,
  TEARDOWN_MS,
  TEST_HEADLESS,
  TEST_QUIET_FILE,
  yaml,
} from "./helpers.ts";

const PROFILE = "e2ebitsin";
const CDP_PORT = 7902;
const logger = pino({ level: "silent" });

/** A real PNG, a solid block of colour, so the PDF has an image to carry. */
function png(width: number, height: number): Buffer {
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
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x5a)]);
  const raw = Buffer.concat(Array.from({ length: height }, (_, y) => {
    const r = Buffer.from(row);
    for (let x = 0; x < width; x++) r[1 + x * 3] = (x * 255) / width;
    r[2 + ((y * 7) % width) * 3] = 0xff;
    return r;
  }));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PICTURE = png(600, 360);
/** M39: a second image, inline in the text rather than in a figure. */
const CHART = png(320, 200);
/** M39: a large photo of noise, which PNG cannot squeeze and JPEG can: what re-encoding is for. */
function noisyPng(width: number, height: number): Buffer {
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
  header[9] = 2;
  // Random bytes, each row behind its filter byte (0): nothing for deflate to find.
  const raw = randomBytes((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const NOISE = noisyPng(2000, 1200);
const PHOTO_FIGURE = `<figure><img src="/noise.png" alt="a big photo"><figcaption>Noise.</figcaption></figure>`;
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `storyword${from + i}`).join(" ");
const PARAGRAPHS = Array.from({ length: 24 }, (_, i) => `<p>${words(90, i * 90)}.</p>`).join("\n");
const STORY = `<!doctype html><html><head><title>A long story - The Fixture</title>
<meta property="article:published_time" content="2026-10-11T23:30:00-04:00">
<meta property="og:site_name" content="The Fixture"></head><body>
<nav>Site menu navigation <a href="/">Home</a></nav>
<article><h1>A long story</h1><p class="byline">By A. Writer</p>
<figure><img src="/pic.png" alt="the story photo" width="600" height="360"><figcaption>A caption.</figcaption></figure>
${PARAGRAPHS}
<p>The numbers, charted: <img src="/chart.png?v=2" alt="a chart"></p></article><footer>Footer copyright notice</footer></body></html>`;
function STORY_WITH(figure: string): string {
  return `<!doctype html><html><head><title>A photo story - The Fixture</title></head><body>
<article><h1>A photo story</h1><p class="byline">By A. Writer</p>${figure}${PARAGRAPHS}</article></body></html>`;
}
const THIN = `<!doctype html><html><head><title>Thin</title></head><body><nav>Menu</nav><p>Just a line.</p></body></html>`;

let publisher: Server;
let bitsin: Server;
let origin: string;
let ingestUrl: string;
let ingestAnswer: { status: number; body: unknown } = { status: 202, body: {} };
const ingested: { headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
let registry: Registry;
let store: Store;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;
let dir: string;

beforeAll(async () => {
  refuseIfQuiet();
  for (const tool of ["pdftotext", "pdfimages", "pdfinfo"]) {
    try {
      execFileSync(tool, ["-v"], { stdio: "ignore" });
    } catch {
      throw new Error(`${tool} is needed to read the PDF back: brew install poppler`);
    }
  }
  publisher = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    if (path === "/pic.png") return void response.writeHead(200, { "content-type": "image/png" }).end(PICTURE);
    if (path === "/chart.png") return void response.writeHead(200, { "content-type": "image/png" }).end(CHART);
    if (path === "/noise.png") return void response.writeHead(200, { "content-type": "image/png" }).end(NOISE);
    if (path === "/photo") return void response.writeHead(200, { "content-type": "text/html" }).end(STORY_WITH(PHOTO_FIGURE));
    if (path === "/thin") return void response.writeHead(200, { "content-type": "text/html" }).end(THIN);
    response.writeHead(200, { "content-type": "text/html" }).end(STORY);
  });
  bitsin = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      ingested.push({ headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> });
      response.writeHead(ingestAnswer.status, { "content-type": "application/json" }).end(JSON.stringify(ingestAnswer.body));
    });
  });
  await new Promise<void>((r) => publisher.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => bitsin.listen(0, "127.0.0.1", r));
  origin = `http://story.localhost:${(publisher.address() as AddressInfo).port}`;
  ingestUrl = `http://127.0.0.1:${(bitsin.address() as AddressInfo).port}/ingest_external`;

  const doc = baseConfig() as Record<string, unknown>;
  (doc["profiles"] as unknown[]).push({ id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["story.localhost"] });
  const config = parseConfig(yaml(doc));
  profile = config.profiles.find((p) => p.id === PROFILE)!;
  store = new Store(":memory:");
  registry = new Registry({
    config,
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7950,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();
  dir = await mkdtemp(join(tmpdir(), "onebrowser-bitsin-"));
}, 120_000);

afterAll(async () => {
  await supervisor?.stop();
  await removeTestProfileDir(supervisor.userDataDir);
  store?.close();
  await closeServer(publisher);
  await closeServer(bitsin);
  await rm(dir, { recursive: true, force: true });
}, TEARDOWN_MS);

const read = (url: string, pdfBudget?: number) =>
  fetchVia(registry, profile, url, {
    allowHosts: ["story.localhost"],
    allowAddresses: ["127.0.0.1", "::1"],
    view: "bitsin",
    publication: () => "The Fixture",
    ...(pdfBudget ? { pdfBudget } : {}),
  });

async function printed(url: string, pdfBudget?: number): Promise<PrintedPage> {
  const outcome = await read(url, pdfBudget);
  if (outcome.kind !== "print") throw new Error(`expected a print, got ${outcome.kind}: ${JSON.stringify(outcome)}`);
  return outcome;
}

/** The PDF's text layer, its pages and its images, as poppler reads them. */
async function inspect(pdf: Buffer, name: string) {
  const file = join(dir, `${name}.pdf`);
  await writeFile(file, pdf);
  const text = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
  const pages = Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [file], { encoding: "utf8" }))![1]);
  const images = execFileSync("pdfimages", ["-list", file], { encoding: "utf8" }).trim().split("\n").slice(2).length;
  return { text, pages, images };
}

const gate = () => ({
  config: () => ({ bitsin: { url: `value:${ingestUrl}`, secret: "value:fixture-xxxxet", readers: ["owner@example.com"] } }),
  secrets: new SecretResolver(),
});

describe("the reader view printed for bitsin", () => {
  it("has a text layer with the top line and the headline, the image, no header or footer, under the budget", async () => {
    const page = await printed(`${origin}/story?utm_source=front#top`);
    expect(page.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(page.pdf.length).toBeLessThan(BITSIN_PDF_BUDGET);
    expect(page.imagesDropped).toBe(0);

    const { text, pages, images } = await inspect(page.pdf, "story");
    const flat = text.replace(/\s+/g, " ");
    // The top line, once, with the stripped source URL and the page's own date.
    expect(flat).toContain(`The Fixture · ${origin}/story · 2026-10-11`);
    // The headline as Readability gave it (the page's title, site and all), then the byline.
    expect(page.title).toBe("A long story - The Fixture");
    expect(flat).toContain(`2026-10-11 ${page.title} By A. Writer`);
    expect(flat).toContain("storyword2159");
    // Long enough to span pages, so a per-page header or footer would repeat:
    // the URL, the title and a page number each appear once or not at all.
    expect(pages).toBeGreaterThan(1);
    expect(flat.split(`${origin}/story`).length - 1).toBe(1);
    expect(flat.split(page.title).length - 1).toBe(1);
    expect(flat).not.toMatch(/\b\d+\s*\/\s*\d+\b/);
    // The navigation and footer stayed behind, as in the reader view.
    expect(flat).not.toContain("Site menu navigation");
    expect(flat).not.toContain("Footer copyright notice");
    // The photo is a real image in the file.
    expect(images).toBeGreaterThanOrEqual(1);
    // And nothing on the reader document could have run.
    expect(page.readerHtml).not.toMatch(/<script/i);
  }, 90_000);

  it("drops the image rather than exceed the budget, and says so", async () => {
    const whole = await printed(`${origin}/story`);
    const tight = await printed(`${origin}/story`, whole.pdf.length - 1);
    expect(tight.pdf.length).toBeLessThan(whole.pdf.length);
    // Largest first: the photo goes, and the chart too if that was not enough.
    expect(tight.imagesDropped).toBeGreaterThanOrEqual(1);
    // M39: the PDF and the images sent beside it stay within the one budget together.
    const sentBytes = tight.imageParts.reduce((sum, part) => sum + Buffer.from(part.base64, "base64").length, 0);
    expect(tight.pdf.length + sentBytes).toBeLessThanOrEqual(whole.pdf.length - 1);
    const looked = await inspect(tight.pdf, "tight");
    expect(looked.images).toBe(2 - tight.imagesDropped);
    expect(looked.text).toContain("A long story");
  }, 90_000);

  /** M39: within the budget, the images are re-encoded smaller before any is dropped, and one dropped leaves no trace in the HTML. */
  it("sends the images beside the PDF within one budget: smaller first, then the largest dropped", async () => {
    const whole = await printed(`${origin}/story`);
    expect(whole.imageParts.map((part) => part.cid)).toEqual(["img1", "img2"]);
    const sizes = whole.imageParts.map((part) => Buffer.from(part.base64, "base64").length);
    // Room for the smaller image only, as sent: the photo is re-encoded, or else dropped.
    const tight = await printed(`${origin}/story`, whole.pdf.length + sizes[1]! + 64);
    const sent = tight.imageParts.reduce((sum, part) => sum + Buffer.from(part.base64, "base64").length, 0);
    expect(tight.pdf.length + sent).toBeLessThanOrEqual(whole.pdf.length + sizes[1]! + 64);
    for (const part of tight.imageParts) expect(tight.readerHtml).toContain(`src="cid:${part.cid}"`);
    const kept = new Set(tight.imageParts.map((part) => part.cid));
    for (const cid of ["img1", "img2"].filter((cid) => !kept.has(cid))) expect(tight.readerHtml).not.toContain(`cid:${cid}`);
    expect(tight.readerHtml).not.toMatch(/pic\.png|chart\.png/);
  }, 90_000);

  it("re-encodes a large photo smaller to fit beside the PDF, rather than drop it", async () => {
    const whole = await printed(`${origin}/photo`);
    expect(whole.imageParts).toHaveLength(1);
    expect(whole.imageParts[0]).toMatchObject({ cid: "img1", contentType: "image/png", width: 2000, height: 1200, caption: "Noise." });
    expect(Buffer.from(whole.imageParts[0]!.base64, "base64").equals(NOISE)).toBe(true);
    // Room for a third of the photo as it came: re-encoded, it stays, smaller, as a JPEG no longer than 1600 px.
    const budget = whole.pdf.length + Math.floor(NOISE.length / 3);
    const fitted = await printed(`${origin}/photo`, budget);
    expect(fitted.imageParts).toHaveLength(1);
    const part = fitted.imageParts[0]!;
    expect(part).toMatchObject({ cid: "img1", contentType: "image/jpeg", alt: "a big photo", caption: "Noise." });
    expect(Math.max(part.width, part.height)).toBeLessThanOrEqual(1600);
    const bytes = Buffer.from(part.base64, "base64");
    expect(bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect(fitted.pdf.length + bytes.length).toBeLessThanOrEqual(budget);
    expect(fitted.readerHtml).toContain('src="cid:img1"');
  }, 120_000);

  it("prints nothing and sends nothing for a page too thin to read", async () => {
    const before = ingested.length;
    expect(await read(`${origin}/thin`)).toEqual({ kind: "thin", url: `${origin}/thin` });
    expect(ingested.length).toBe(before);
  }, 60_000);
});

describe("the round trip to bitsin", () => {
  it("posts the request bitsin's contract names, and sends the device on with a 303", async () => {
    ingestAnswer = { status: 202, body: { articleId: "fx1", status: "processing", url: "https://bitsin.example/article/fx1" } };
    const page = await printed(`${origin}/story?utm_source=front&fbclid=x#top`);
    const events: { level: string; type: string; msg: string }[] = [];
    const before = ingested.length;
    const answer = await deliverToBitsin({
      printed: page,
      viaPrefix: `/via/${PROFILE}`,
      sources: [],
      gate: gate(),
      record: (event) => events.push(event),
      startedAt: Date.now(),
    });
    expect(answer).toEqual({ status: 303, location: "https://bitsin.example/article/fx1" });

    expect(ingested.length).toBe(before + 1);
    const sent = ingested.at(-1)!;
    expect(sent.headers.authorization).toBe("Bearer fixture-xxxxet");
    expect(sent.headers["content-type"]).toBe("application/json");
    expect(Object.keys(sent.body).sort()).toEqual(
      ["byline", "filename", "images", "pdfBase64", "publication", "publishedAt", "readerHtml", "sourceUrl", "title"].sort(),
    );
    // M39, contract v2: the two images beside readerHtml, each the bytes the publisher served, referred to by cid.
    const images = sent.body["images"] as { cid: string; contentType: string; base64: string; alt: string; caption: string | null; width: number; height: number }[];
    expect(images.map(({ base64: _, ...rest }) => rest)).toEqual([
      { cid: "img1", contentType: "image/png", alt: "the story photo", caption: "A caption.", width: 600, height: 360 },
      { cid: "img2", contentType: "image/png", alt: "a chart", caption: null, width: 320, height: 200 },
    ]);
    expect(Buffer.from(images[0]!.base64, "base64").equals(PICTURE)).toBe(true);
    expect(Buffer.from(images[1]!.base64, "base64").equals(CHART)).toBe(true);
    const html = String(sent.body["readerHtml"]);
    expect(html).toContain('src="cid:img1"');
    expect(html).toContain('src="cid:img2"');
    expect(html).not.toMatch(/pic\.png|chart\.png|srcset/);
    expect(html).toContain("A caption.");
    expect(sent.body).toMatchObject({
      sourceUrl: `${origin}/story`,
      filename: "story.localhost-A-long-story-The-Fixture.pdf",
      title: "A long story - The Fixture",
      publication: "story.localhost",
      publishedAt: "2026-10-11",
    });
    // No login leaves the machine (v1 sends no readerEmail).
    expect(JSON.stringify(sent.body)).not.toContain("owner@example.com");
    expect(Buffer.from(String(sent.body["pdfBase64"]), "base64").equals(page.pdf)).toBe(true);

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("via.bitsin");
    const imageBytes = PICTURE.length + CHART.length;
    expect(events[0]!.msg).toMatch(new RegExp(`^story\\.localhost: 202, \\d+ bytes, 2 image\\(s\\) ${imageBytes} bytes, \\d+ ms, article fx1$`));
    expect(events[0]!.msg).not.toContain("long story");
    expect(events[0]!.msg).not.toContain("owner@example.com");
  }, 90_000);

  it("shows a refusal with bitsin's error and the reader view one tap away, and does not retry", async () => {
    ingestAnswer = { status: 413, body: { error: "the PDF is too large" } };
    const page = await printed(`${origin}/story`);
    const before = ingested.length;
    const events: { level: string; type: string; msg: string }[] = [];
    const answer = await deliverToBitsin({
      printed: page,
      viaPrefix: `/via/${PROFILE}`,
      sources: [],
      gate: gate(),
      record: (event) => events.push(event),
      startedAt: Date.now(),
    });
    expect(answer.status).toBe(502);
    if (answer.status !== 502) return;
    expect(answer.html).toContain("reading service refused: 413");
    expect(answer.html).toContain("the PDF is too large");
    expect(answer.html).toContain("view=reader");
    expect(ingested.length).toBe(before + 1);
    expect(events[0]).toMatchObject({ level: "warn", type: "via.bitsin" });
    expect(events[0]!.msg).toContain(": 413,");
  }, 90_000);
});
