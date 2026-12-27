/**
 * The via reading proxy against a real Chrome and a local site.
 *
 * What the unit tests cannot show is the thing that matters: a page fetched by
 * the profile, rewritten, and served with every reference pointing back through
 * via — so the reader's device never talks to the site at all. That is the whole
 * safety property, and it needs a real browser to demonstrate.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { buildApp } from "../src/api/server.ts";
import { fetchVia, fetchViaAsset } from "../src/via/fetch.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  baseConfig,
  yaml,
  removeTestProfileDir,
  TEST_HEADLESS,
  refuseIfQuiet,
  TEST_QUIET_FILE,
} from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";
import { openBackgroundPage } from "../src/chrome/background-page.ts";
import { TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2evia";
const CDP_PORT = 7937;
const TOKEN = "via-e2e-xxxxn";
const logger = pino({ level: "silent" });

/** M36: a page shaped like a news article, for the reader view. */
const STORY_WORDS = Array.from({ length: 140 }, (_, i) => `storyword${i}`).join(" ");
const STORY = `<!doctype html><html><head><title>A story</title></head><body>
<nav>Site menu navigation <a href="/">Home</a> <a href="/sections">Sections</a></nav>
<article><h1>A story</h1><p class="byline">By A. Writer</p>
<p>${STORY_WORDS}</p><figure><img src="/pic.png" alt="the story photo"></figure>
<p>${STORY_WORDS} <a href="/next-story">the next story</a></p><p>${STORY_WORDS}</p></article>
<footer>Footer copyright notice and subscribe links</footer></body></html>`;

/** And one with too little to read. */
const THIN = `<!doctype html><html><head><title>Thin</title></head><body><nav>Menu</nav><p>Just a line.</p></body></html>`;

/** A body a script writes in 2.5 s after load, past the old fixed 1.2 s settle (9 October 2026). */
const LATE = `<!doctype html><html><head><title>Late</title></head><body><h1>Late</h1><div id="body"></div>
<script>setTimeout(() => { document.getElementById("body").innerHTML =
  "<p>The paragraph a subscriber check lets through.</p>"; }, 2500);</script></body></html>`;

/** A lazy, crossorigin image with a placeholder src, and a resizer-style srcset with a comma in its URL. */
const LAZY = `<!doctype html><html><head><title>Lazy</title></head><body><h1>Lazy</h1>
<picture><source id="src1" srcset="/pic.png?w=750&focal=10,20 750w, /pic.png?w=320 320w"></picture>
<img id="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/pic.png?lazy=1" loading="lazy" crossorigin="anonymous" alt="lazy">
</body></html>`;

const ARTICLE = `<!doctype html><html><head><title>An article</title>
  <link rel="stylesheet" href="/style.css"></head>
  <body>
    <h1>An article</h1>
    <p>Body text.</p>
    <a id="next" href="/next-page">next</a>
    <img id="pic" src="/pic.png" srcset="/pic.png 1x, /pic2x.png 2x">
    <script>document.body.dataset.ran = "yes";</script>
  </body></html>`;

let fixture: Server;
let origin: string;
let registry: Registry;
let supervisor: ChromeSupervisor;
let app: ReturnType<typeof buildApp>;
let dir: string;

beforeAll(async () => {
  refuseIfQuiet();
  fixture = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    if (path === "/style.css") {
      response.writeHead(200, { "content-type": "text/css" }).end("h1{color:red}");
      return;
    }
    if (path === "/story") {
      response.writeHead(200, { "content-type": "text/html" }).end(STORY);
      return;
    }
    if (path === "/thin") {
      response.writeHead(200, { "content-type": "text/html" }).end(THIN);
      return;
    }
    if (path === "/late") {
      response.writeHead(200, { "content-type": "text/html" }).end(LATE);
      return;
    }
    if (path === "/lazy") {
      response.writeHead(200, { "content-type": "text/html" }).end(LAZY);
      return;
    }
    if (path === "/pic.png") {
      response.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71]));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(ARTICLE);
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  origin = `http://article.localhost:${(fixture.address() as AddressInfo).port}`;
  allowHosts = ["article.localhost"];

  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const config = parseConfig(yaml(doc));
  profile = config.profiles[0] as ResolvedProfile;

  registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7966,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  dir = await mkdtemp(join(tmpdir(), "onebrowser-via-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(file, yaml(doc));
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
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await supervisor?.stop();
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(fixture!);
  await rm(dir, { recursive: true, force: true });
}, TEARDOWN_MS);

let profile: ResolvedProfile;
let allowHosts: string[];

/**
 * Straight at `fetchVia` rather than through the route, because the fixture is
 * served from a `*.localhost` name and the guard refuses those — correctly.
 * `allowHosts` exempts this one host and nothing else, and no route passes it.
 * The route's own refusals are pinned in test/server.test.ts against the real
 * handler, including that `.localhost` is still refused there.
 */
const read = async (url: string) =>
  fetchVia(registry, profile, url, { allowHosts, allowAddresses: ["127.0.0.1", "::1"] });

describe("a page fetched by the profile and read on another device", () => {
  /** The outcome, when it is a page; a failure here fails loudly rather than
   *  producing an empty string that every later assertion would pass on. */
  const html = async (url: string) => {
    const outcome = await read(url);
    if (outcome.kind !== "page") {
      throw new Error(`expected a page, got ${outcome.kind}: ${JSON.stringify(outcome)}`);
    }
    return outcome.html;
  };

  it("serves the rendered document", async () => {
    const body = await html(`${origin}/article`);
    expect(body).toContain("An article");
    expect(body).toContain("Body text.");
  }, 60_000);

  it("puts a banner on it naming the profile and the way out", async () => {
    const body = await html(`${origin}/article`);
    expect(body).toContain("onebrowser-via-banner");
    expect(body).toContain(PROFILE);
    expect(body).toContain("open in live view");
  }, 60_000);

  /**
   * The safety property. Every reference must come back through via, or the
   * reader's device fetches it from the site — from its own address, without
   * the session.
   */
  it("leaves no reference pointing at the site", async () => {
    const body = await html(`${origin}/article`);

    // The links and images are rewritten...
    expect(body).toContain(`/via/${PROFILE}?url=`);
    // ...and nothing outside the banner still points at the origin.
    const withoutBanner = body.replace(/<details id="onebrowser-via-banner"[\s\S]*?<\/details>/, "");
    expect(withoutBanner).not.toContain("onebrowser-via-banner");
    expect(withoutBanner).not.toContain(`href="${origin}`);
    expect(withoutBanner).not.toContain(`src="${origin}`);
  }, 60_000);

  it("marks the image as an asset and the link as a link", async () => {
    const body = await html(`${origin}/article`);
    const img = /<img[^>]*id="pic"[^>]*>/.exec(body)?.[0] ?? "";
    const link = /<a[^>]*id="next"[^>]*>/.exec(body)?.[0] ?? "";

    expect(img).toContain("as=asset");
    expect(link).not.toContain("as=asset");
    // Both srcset candidates too.
    expect(img.match(/as=asset/g)?.length).toBeGreaterThan(1);
  }, 60_000);

  it("runs nothing the site sent", async () => {
    const body = await html(`${origin}/article`);
    expect(body).not.toContain("<script");
    expect(body).not.toContain("dataset.ran");
  }, 60_000);

  it("fetches an asset with the profile's cookies and no navigation", async () => {
    const before = registry.status().profiles[0]!.navigations_today;

    const asset = await fetchViaAsset(registry, profile, `${origin}/style.css`, { allowHosts });

    if (asset.kind !== "asset") throw new Error(`expected an asset, got ${JSON.stringify(asset)}`);
    expect(asset.contentType).toContain("text/css");
    expect(asset.body.toString()).toContain("color:red");

    // A page with forty images is one page load, not forty-one.
    expect(registry.status().profiles[0]!.navigations_today).toBe(before);
  }, 60_000);

  it("refuses an address that would be a door into the network", async () => {
    // Even with the fixture host exempted, a class is a class.
    const outcome = await fetchVia(registry, profile, "http://192.168.1.1/", { allowHosts });
    expect(outcome.kind).toBe("refused");
  }, 60_000);
});

/**
 * The DNS gap, closed from the other end.
 *
 * `refuse` checks the URL before anything opens, so it cannot catch a public
 * name that resolves to a private address — a real class of attack, and one
 * this daemon documented as open rather than pretending otherwise. Chrome does
 * the resolving; once the response is in, the address is a fact.
 *
 * The fixture is exactly that case: a hostname the guard has been told to allow
 * which resolves to loopback. Only the name is exempted here, so if the address
 * check does nothing this test serves a page from 127.0.0.1 and fails.
 */
describe("a name that resolves somewhere it should not", () => {
  it("refuses it after the connection, not before", async () => {
    const outcome = await fetchVia(registry, profile, `${origin}/article`, { allowHosts });

    expect(outcome.kind).toBe("refused");
    if (outcome.kind !== "refused") throw new Error("unreachable");
    expect(outcome.status).toBe(403);
    // The same sentence the pre-check gives, so the reader cannot tell which
    // guard caught it and does not need to.
    expect(outcome.reason).toMatch(/loopback|this computer itself/i);
  }, 60_000);

  it("still serves a page whose address is allowed, or the guard is just off", async () => {
    // The control. Without this, the test above passes just as well when
    // fetchVia is broken in some entirely different way.
    const outcome = await read(`${origin}/article`);
    expect(outcome.kind).toBe("page");
  }, 60_000);
});

/**
 * 9 October 2026: a Baltimore Banner article reached the tablet with its header,
 * no body and a broken lead image. The body can arrive after the old 1.2 s
 * settle, and the lead image was a <picture> whose resizer srcset was cut at a
 * comma. The tablet runs no scripts, so the snapshot is all it gets.
 */
describe("a page that fills in late, with lazy images", () => {
  const page = async (url: string) => {
    const outcome = await read(url);
    if (outcome.kind !== "page") throw new Error(`expected a page, got ${outcome.kind}: ${JSON.stringify(outcome)}`);
    return outcome.html;
  };

  it("waits for a body written by script after the old fixed settle", async () => {
    const body = await page(`${origin}/late`);
    expect(body).toContain("The paragraph a subscriber check lets through.");
  }, 60_000);

  it("serves a lazy, crossorigin image by its real address, once, with the cookie", async () => {
    const body = await page(`${origin}/lazy`);
    const lazy = /<img[^>]*id="lazy"[^>]*>/.exec(body)![0];
    expect(lazy).not.toContain("crossorigin");
    expect(lazy).not.toContain("loading=");
    expect(decodeURIComponent(lazy)).toContain(`${origin}/pic.png?lazy=1`);
    expect(lazy).toContain("as=asset");
    const source = /<source[^>]*id="src1"[^>]*>/.exec(body)![0];
    expect(decodeURIComponent(source)).toContain(`${origin}/pic.png?w=750&focal=10,20`);
    expect(source).toContain(" 750w");
  }, 60_000);
});

/** M36: the reader view, through the same fetch and the same rewriter. */
describe("the reader view", () => {
  const view = async (url: string) => {
    const outcome = await fetchVia(registry, profile, url, { allowHosts, allowAddresses: ["127.0.0.1", "::1"], view: "reader" });
    if (outcome.kind !== "page") throw new Error(`expected a page, got ${outcome.kind}: ${JSON.stringify(outcome)}`);
    return outcome.html;
  };

  it("serves the article's body and its image, without the navigation or the footer", async () => {
    const html = await view(`${origin}/story`);
    expect(html).toContain("onebrowser-reader-site");
    expect(html).toContain("storyword139");
    expect(html).not.toContain("Site menu navigation");
    expect(html).not.toContain("Footer copyright notice");
    const img = /<img[^>]*alt="the story photo"[^>]*>/.exec(html)![0];
    expect(img).toContain("as=asset");
    expect(decodeURIComponent(img)).toContain(`${origin}/pic.png`);
    // And one line in the log with the numbers the thresholds judged.
    const line = registry.store.recentEvents(20).find((e) => e.type === "via.reader");
    expect(line?.msg).toMatch(/^article\.localhost: reader; extracted \d+ of \d+ characters, \d+ paragraph\(s\), \d+ bytes served; 0 promo block\(s\) pruned$/);
  }, 60_000);

  it("keeps a followed link in reader, offers the full page, and runs nothing", async () => {
    const html = await view(`${origin}/story`);
    const next = /<a[^>]*href="([^"]*next-story[^"]*)"/.exec(html)![1]!;
    expect(next).toMatch(/&(amp;)?view=reader$/);
    expect(html).toContain(">full page</a>");
    expect(html).not.toMatch(/<script/i);
  }, 60_000);

  it("serves the full page, saying so, when there is too little to read", async () => {
    const html = await view(`${origin}/thin`);
    expect(html).toContain("Just a line.");
    expect(html).toContain("found too little");
    expect(html).not.toContain("onebrowser-reader-site");
    expect(html).toContain(">reader view</a>");
    const line = registry.store.recentEvents(20).find((e) => e.type === "via.reader");
    expect(line?.msg).toContain("article.localhost: fell through to the full page");
  }, 60_000);

  /**
   * The window shade, 9 October 2026: on the owner's phone the toolbar
   * wrapped to seven sticky lines and the page got the lower half. Rendered at
   * a phone's width in the profile's own Chrome, from what via served.
   */
  it("leaves a phone its screen: the toolbar is one shut line and the article starts on the first screen", async () => {
    const PHONE = { width: 375, height: 812 };
    const mirror = await read(`${origin}/story`);
    if (mirror.kind !== "page") throw new Error(`expected a page, got ${mirror.kind}`);
    const pages = { reader: await view(`${origin}/story`), mirror: mirror.html };
    const browser = supervisor.browser!;
    const page = await openBackgroundPage(browser, browser.contexts()[0]!);
    try {
      await page.setViewportSize(PHONE);
      for (const [which, served] of Object.entries(pages)) {
        expect(served, which).not.toMatch(/<script/i);
        await page.setContent(served, { waitUntil: "domcontentloaded" });
        const shade = page.locator("#onebrowser-via-banner");
        expect(await shade.evaluate((d) => (d as HTMLDetailsElement).open), which).toBe(false);
        const shut = (await shade.boundingBox())!;
        expect(shut.height, which).toBeGreaterThanOrEqual(44);
        expect(shut.height, which).toBeLessThanOrEqual(48);
        expect(shut.width, which).toBeLessThanOrEqual(PHONE.width);
        const title = (await page.locator("h1").first().boundingBox())!;
        expect(title.y, which).toBeGreaterThanOrEqual(shut.height);
        expect(title.y + title.height, which).toBeLessThan(PHONE.height / 3);

        // A tap opens it, natively, and it holds what the toolbar always did.
        await page.locator("#onebrowser-via-banner > summary").dispatchEvent("click");
        expect(await shade.evaluate((d) => (d as HTMLDetailsElement).open), which).toBe(true);
        expect(await page.locator('#onebrowser-via-banner a[href^="/ui/live/"]').isVisible(), which).toBe(true);
        expect(await page.locator('#onebrowser-via-banner input[name="url"]').isVisible(), which).toBe(true);
      }
    } finally {
      await page.close();
    }
  }, 60_000);
});

/**
 * M35 (9 October 2026): a via read wakes a sleeping profile. Via never called
 * ensureAwake, and the front page's story links now go through it; the tablet
 * answered "the baltimorebanner profile is not running" for a profile the
 * memory saver had slept. Last in the file, because it sleeps the profile.
 */
describe("a page read through a profile that is asleep", () => {
  it("wakes the profile, as somebody looking, and serves the page", async () => {
    await registry.sleepProfile(PROFILE, "a test of the via wake");
    expect(registry.isSleeping(PROFILE)).toBe(true);
    expect(supervisor.browser).toBeFalsy();

    const outcome = await read(`${origin}/article`);
    expect(outcome.kind).toBe("page");
    expect(registry.isSleeping(PROFILE)).toBe(false);
    expect(registry.wokenFor(PROFILE)).toBe("look");
  }, 90_000);
});
