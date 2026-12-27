/**
 * The bitsin open mode's request and pages, M38 (12 October 2026): the URL
 * bitsin dedupes on, the filename, the date, the publication, the printed
 * document, the body, the POST and every answer to it, and what the device is
 * shown. The printing and the whole route against a fixture endpoint are in
 * bitsin.e2e.test.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { registrableOf } from "../src/policy/resolve.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import {
  assignCids,
  COLLECT_IMAGES_EXPRESSION,
  fitImages,
  rewriteImagesExpression,
  type BitsinImage,
  type FoundImage,
  bitsinBody,
  bitsinErrorPage,
  bitsinFilename,
  bitsinOffPage,
  bitsinPrintDocument,
  bitsinThinPage,
  publicationFor,
  publishedDay,
  sanitiseExpression,
  sendToBitsin,
  stripSourceUrl,
  viaLinks,
} from "../src/via/bitsin.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const STORY = "https://www.nytimes.com/2026/10/12/world/a-story.html";

describe("the source URL bitsin dedupes on", () => {
  it("drops the fragment and the tracking parameters, and keeps the rest", () => {
    expect(stripSourceUrl(`${STORY}?utm_source=x&utm_medium=y&id=7&fbclid=a&gclid=b#comments`)).toBe(`${STORY}?id=7`);
    expect(stripSourceUrl(`${STORY}?UTM_Campaign=z`)).toBe(STORY);
    expect(stripSourceUrl(STORY)).toBe(STORY);
  });
});

describe("the filename", () => {
  it("is <host>-<title>.pdf, without www", () => {
    expect(bitsinFilename(STORY, "A Story About Things")).toBe("nytimes.com-A-Story-About-Things.pdf");
  });

  it("carries no path, quote or control character, and stays bounded", () => {
    const name = bitsinFilename(STORY, `../../etc/"passwd"\n<b>|*?:\\ x`);
    expect(name).not.toMatch(/[/\\"<>|*?:\n]/);
    expect(name.startsWith("nytimes.com-")).toBe(true);
    expect(bitsinFilename(STORY, "word ".repeat(100)).length).toBeLessThanOrEqual("nytimes.com-".length + 120 + 4);
    expect(bitsinFilename(STORY, "  ")).toBe("nytimes.com-article.pdf");
    expect(bitsinFilename(STORY, "A story - The Times")).toBe("nytimes.com-A-story-The-Times.pdf");
  });
});

describe("the published date", () => {
  it("is the page's own day when it writes one, and nothing when it does not", () => {
    expect(publishedDay("2026-10-11T23:30:00-04:00")).toBe("2026-10-11");
    expect(publishedDay("October 11, 2026")).toMatch(/^2026-10-1[01]$/);
    expect(publishedDay(null)).toBeNull();
    expect(publishedDay("sometime")).toBeNull();
  });
});

describe("the publication", () => {
  const sources = [
    { label: "The New York Times", url: "https://www.nytimes.com/" },
    { label: "The Baltimore Banner", url: "https://www.thebaltimorebanner.com/" },
  ];
  it("is the front-page source's label for its site, else the host", () => {
    expect(publicationFor(STORY, sources, registrableOf)).toBe("The New York Times");
    expect(publicationFor("https://cooking.nytimes.com/recipes/1", sources, registrableOf)).toBe("The New York Times");
    expect(publicationFor("https://www.example.org/a", sources, registrableOf)).toBe("example.org");
  });
});

describe("the printed document", () => {
  const html = bitsinPrintDocument(
    { title: "A <story>", byline: "By A. Writer", content: "<p>The body.</p>" },
    { publication: "The New York Times", sourceUrl: STORY, publishedDay: "2026-10-12" },
  );

  it("opens with one top line, then the headline and the byline", () => {
    const doc = new JSDOM(html).window.document;
    expect(doc.querySelector(".onebrowser-top")!.textContent).toBe(`The New York Times · ${STORY} · 2026-10-12`);
    expect(doc.querySelector("h1")!.textContent).toBe("A <story>");
    expect(doc.querySelector(".onebrowser-byline")!.textContent).toBe("By A. Writer");
    expect(doc.querySelector("article")!.innerHTML).toBe("<p>The body.</p>");
    expect(doc.querySelector("base")!.getAttribute("href")).toBe(STORY);
    expect(html).toContain("@page{size:Letter");
  });

  it("leaves the date out of the top line when the page gave none", () => {
    const bare = bitsinPrintDocument({ title: "T", byline: null, content: "" }, { publication: "x.org", sourceUrl: "https://x.org/a", publishedDay: null });
    expect(new JSDOM(bare).window.document.querySelector(".onebrowser-top")!.textContent).toBe("x.org · https://x.org/a");
    expect(new JSDOM(bare).window.document.querySelector(".onebrowser-byline")).toBeNull();
  });
});

describe("sanitising before the document is loaded", () => {
  const run = (html: string) => {
    const window = new JSDOM("", { runScripts: "outside-only" }).window;
    return new JSDOM(window.eval(sanitiseExpression(html)) as string).window.document;
  };

  it("removes what could run or navigate, and promotes lazy images", () => {
    const doc = run(
      `<p onclick="x()">t</p><script>bad()</script><iframe src="https://ads.example/"></iframe>` +
        `<a href="javascript:alert(1)">l</a><img id="a" src="data:image/gif;base64,R0" data-src="/real.jpg" loading="lazy" onerror="y()">` +
        `<img id="b" data-srcset="/b.jpg 1x"><meta http-equiv="refresh" content="0;url=https://x/"><form><input></form>`,
    );
    expect(doc.querySelector("script, iframe, form, input, meta[http-equiv]")).toBeNull();
    for (const element of doc.querySelectorAll("*")) {
      for (const name of element.getAttributeNames()) expect(name.startsWith("on"), name).toBe(false);
    }
    expect(doc.querySelector("a")!.hasAttribute("href")).toBe(false);
    expect(doc.getElementById("a")!.getAttribute("src")).toBe("/real.jpg");
    expect(doc.getElementById("a")!.hasAttribute("loading")).toBe(false);
    expect(doc.getElementById("b")!.getAttribute("srcset")).toBe("/b.jpg 1x");
  });
});

describe("the request body", () => {
  const pdf = Buffer.from("%PDF-1.4 fixture");
  const base = {
    pdf,
    pageUrl: `${STORY}?utm_source=x#top`,
    title: "A Story",
    byline: "By A. Writer",
    publication: "The New York Times",
    readerHtml: '<p>r</p><img src="cid:img1">',
    images: [{ cid: "img1", contentType: "image/png", base64: "iVBORw0K", alt: "a photo", caption: "A caption.", width: 600, height: 360 }],
  };

  it("carries every field the contract names, from the stripped URL", () => {
    expect(bitsinBody({ ...base, publishedAt: "2026-10-12" })).toEqual({
      pdfBase64: pdf.toString("base64"),
      filename: "nytimes.com-A-Story.pdf",
      sourceUrl: STORY,
      title: "A Story",
      byline: "By A. Writer",
      publication: "The New York Times",
      publishedAt: "2026-10-12",
      readerHtml: '<p>r</p><img src="cid:img1">',
      // M39, contract v2: the images readerHtml refers to by cid, beside it; the PDF stays.
      images: [{ cid: "img1", contentType: "image/png", base64: "iVBORw0K", alt: "a photo", caption: "A caption.", width: 600, height: 360 }],
    });
  });

  it("carries no login: v1 sends no readerEmail", () => {
    expect(JSON.stringify(bitsinBody({ ...base, publishedAt: null }))).not.toMatch(/readerEmail|@example\.com/);
  });

  it("leaves publishedAt out when the page stated no date", () => {
    expect(bitsinBody({ ...base, publishedAt: null })).not.toHaveProperty("publishedAt");
  });
});

/** M39: the article's images, sent beside readerHtml by cid. */
describe("the images", () => {
  const found = (index: number, src: string, extra: Partial<FoundImage> = {}): FoundImage => ({ index, src, alt: "", caption: null, width: 10, height: 10, ...extra });

  it("gives each address one cid, in document order, and leaves out what is not http(s) or a data image", () => {
    const { byIndex, first } = assignCids([
      found(0, "https://cdn.example.test/a.jpg"),
      found(1, "blob:https://example.test/1"),
      found(2, "https://cdn.example.test/b.png"),
      found(3, "https://cdn.example.test/a.jpg"),
      found(4, "data:image/png;base64,iVBORw0K"),
      found(5, ""),
    ]);
    expect([...byIndex]).toEqual([
      [0, "img1"],
      [2, "img2"],
      [3, "img1"],
      [4, "img3"],
    ]);
    expect([...first.keys()]).toEqual(["img1", "img2", "img3"]);
    expect(first.get("img1")!.index).toBe(0);
  });

  it("reads each image's address, alt, nearest figcaption and natural size from the page", () => {
    const dom = new JSDOM(
      `<base href="https://pub.example.test/story/"><article>
        <figure><picture><source srcset="big.webp"><img src="pic.jpg" alt=" the photo "></picture><figcaption>
          A   caption, <em>in parts</em>.</figcaption></figure>
        <p>Text <img src="/inline.png"></p></article>`,
      { url: "https://pub.example.test/story/", runScripts: "outside-only" },
    );
    const read = dom.window.eval(COLLECT_IMAGES_EXPRESSION) as FoundImage[];
    expect(read.map(({ index, src, alt, caption }) => ({ index, src, alt, caption }))).toEqual([
      { index: 0, src: "https://pub.example.test/story/pic.jpg", alt: "the photo", caption: "A caption, in parts." },
      { index: 1, src: "https://pub.example.test/inline.png", alt: "", caption: null },
    ]);
    // jsdom loads no images, so their natural size reads 0 there; Chrome gives the real one (the e2e).
    expect(read.every((image) => typeof image.width === "number" && typeof image.height === "number")).toBe(true);
    dom.window.close();
  });

  it("refers to each image sent by cid, drops srcset, sizes and a picture's sources, and removes an image not sent", () => {
    const html = `<!doctype html><html><head><base href="https://pub.example.test/"></head><body>
      <figure><picture><source srcset="big.webp"><img src="a.jpg" srcset="a2.jpg 2x" sizes="100vw" loading="lazy" alt="first"></picture><figcaption>Cap</figcaption></figure>
      <img src="b.jpg" alt="second"><img src="a.jpg" alt="again"></body></html>`;
    const dom = new JSDOM("", { runScripts: "outside-only" });
    const out = dom.window.eval(rewriteImagesExpression(html, new Map([[0, "img1"], [2, "img1"]]))) as string;
    const doc = new JSDOM(out).window.document;
    expect([...doc.images].map((img) => [img.getAttribute("src"), img.getAttribute("alt"), img.getAttributeNames().sort().join(",")])).toEqual([
      ["cid:img1", "first", "alt,src"],
      ["cid:img1", "again", "alt,src"],
    ]);
    expect(doc.querySelectorAll("source")).toHaveLength(0);
    // The caption stays with the text; the image not sent is gone, with nothing pointing back at the publisher.
    expect(doc.querySelector("figcaption")!.textContent).toBe("Cap");
    expect(out).not.toContain("b.jpg");
    expect(out.startsWith("<!doctype html>\n")).toBe(true);
    dom.window.close();
  });

  it("drops the largest images, one at a time, until the rest fit the room the PDF leaves", () => {
    const image = (cid: string, bytes: number): BitsinImage => ({ cid, contentType: "image/jpeg", base64: "A".repeat(Math.ceil((bytes * 4) / 3)), alt: "", caption: null, width: 1, height: 1 });
    const parts = [image("img1", 300), image("img2", 900), image("img3", 500), image("img4", 100)];
    expect(fitImages(parts, 10_000)).toEqual({ kept: parts, dropped: [] });
    const tight = fitImages(parts, 950);
    expect(tight.dropped).toEqual(["img2"]);
    expect(tight.kept.map((part) => part.cid)).toEqual(["img1", "img3", "img4"]);
    expect(fitImages(parts, 450).dropped).toEqual(["img2", "img3"]);
    expect(fitImages(parts, 0)).toEqual({ kept: [], dropped: ["img2", "img3", "img1", "img4"] });
  });
});

describe("the POST", () => {
  const context = {
    config: () => ({ bitsin: { url: "value:https://bitsin.example/ingest_external", secret: "value:fixture-xxxxet", readers: ["owner@example.com"] } }),
    secrets: new SecretResolver(),
  };
  const body = bitsinBody({
    pdf: Buffer.from("%PDF"),
    pageUrl: STORY,
    title: "T",
    byline: null,
    publication: "p",
    publishedAt: null,
    readerHtml: "",
    images: [],
  });
  const answering = (status: number, payload: unknown, seen: { url?: string; init?: RequestInit } = {}) =>
    (async (url: string, init: RequestInit) => {
      seen.url = url;
      seen.init = init;
      return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status });
    }) as unknown as typeof fetch;

  it("posts JSON with the secret as a bearer, and goes on to the article on 202 or 200", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const created = await sendToBitsin(body, context, answering(202, { articleId: "a1", status: "processing", url: "https://bitsin.web.app/a/a1" }, seen));
    expect(created).toEqual({ ok: true, status: 202, url: "https://bitsin.web.app/a/a1", articleId: "a1" });
    expect(seen.url).toBe("https://bitsin.example/ingest_external");
    expect(seen.init!.method).toBe("POST");
    expect((seen.init!.headers as Record<string, string>).authorization).toBe("Bearer fixture-xxxxet");
    expect(JSON.parse(String(seen.init!.body))).toEqual(body);
    expect(await sendToBitsin(body, context, answering(200, { articleId: "a1", status: "exists", url: "https://bitsin.web.app/a/a1" }))).toMatchObject({ ok: true, status: 200 });
  });

  it("reports a refusal with bitsin's own error, and anything not JSON by its status", async () => {
    expect(await sendToBitsin(body, context, answering(400, { error: "sourceUrl is required" }))).toEqual({ ok: false, status: 400, error: "sourceUrl is required" });
    expect(await sendToBitsin(body, context, answering(401, { error: "bad secret" }))).toMatchObject({ ok: false, status: 401 });
    expect(await sendToBitsin(body, context, answering(413, { error: "too large" }))).toMatchObject({ ok: false, status: 413 });
    expect(await sendToBitsin(body, context, answering(502, "<html>bad gateway</html>"))).toEqual({ ok: false, status: 502, error: null });
    expect(await sendToBitsin(body, context, answering(202, { articleId: "a1" }))).toEqual({ ok: false, status: 202, error: "the answer carried no article address" });
    expect(await sendToBitsin(body, context, answering(202, { url: "javascript:alert(1)" }))).toMatchObject({ ok: false });
  });

  it("calls a dead endpoint unreachable and a slow one a timeout, and tries once", async () => {
    let calls = 0;
    const refused = (async () => {
      calls += 1;
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await sendToBitsin(body, context, refused)).toEqual({ ok: false, status: "unreachable", error: "fetch failed" });
    expect(calls).toBe(1);
    const slow = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    expect(await sendToBitsin(body, context, slow, 20)).toMatchObject({ ok: false, status: "timeout" });
  });

  it("names the missing .env key rather than calling, when the url is not set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bitsin-env-"));
    try {
      writeFileSync(join(dir, ".env"), "BITSIN_INGEST_URL=\nBITSIN_INGEST_SECRET=\n", { mode: 0o600 });
      let calls = 0;
      const answer = await sendToBitsin(
        body,
        {
          config: () => ({ bitsin: { url: "env:BITSIN_INGEST_URL", secret: "env:BITSIN_INGEST_SECRET", readers: [] } }),
          secrets: new SecretResolver({ envFile: join(dir, ".env") }),
        },
        (async () => {
          calls += 1;
          return new Response("{}");
        }) as unknown as typeof fetch,
      );
      expect(answer).toMatchObject({ ok: false, status: "unreachable", error: expect.stringContaining("BITSIN_INGEST_URL") });
      expect(calls).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("what the device is shown", () => {
  const links = viaLinks("/via/nytimes", STORY);

  it("links back to the story through via, as reader view or full page", () => {
    expect(links).toEqual({
      mirror: `/via/nytimes?url=${encodeURIComponent(STORY)}`,
      reader: `/via/nytimes?url=${encodeURIComponent(STORY)}&view=reader`,
    });
  });

  it("says reading service refused, with its status and error, and offers the reader view", () => {
    const html = bitsinErrorPage({ ok: false, status: 413, error: "too <large>" }, links.reader);
    expect(html).toContain("reading service refused: 413");
    expect(html).toContain("too &lt;large&gt;");
    expect(html).toContain("Nothing was retried");
    expect(html).toContain(`href="${links.reader.replace(/&/g, "&amp;")}"`);
    expect(bitsinErrorPage({ ok: false, status: "unreachable", error: "fetch failed" }, links.reader)).toContain("reading service unreachable: could not connect");
    expect(bitsinErrorPage({ ok: false, status: "timeout", error: null }, links.reader)).toContain("reading service unreachable: no answer in time");
  });

  it("says The reading service needs a readable article, with the full page one tap away", () => {
    const html = bitsinThinPage(links.mirror, links.reader);
    expect(html).toContain("The reading service needs a readable article");
    expect(html).toContain("nothing was sent");
    expect(html).toContain(`href="${links.mirror}"`);
  });

  it("says the mode is off, with the reader view one tap away", () => {
    expect(bitsinOffPage(links.reader)).toContain("No reading service is set up");
  });
});

describe("the route's gate", () => {
  const TOKEN = "test-token-exampleggggggggggggggggg";
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bitsin-route-"));
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(
      configFile,
      configYaml((doc: any) => (doc.bitsin = { url: "env:BITSIN_INGEST_URL", secret: "env:BITSIN_INGEST_SECRET", readers: ["owner@example.com"] })),
    );
    writeFileSync(join(dir, ".env"), "BITSIN_INGEST_URL=\nBITSIN_INGEST_SECRET=\n", { mode: 0o600 });
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const registry = new Registry({
      config: configStore.current.config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      secrets: new SecretResolver({ envFile: join(dir, ".env") }),
      whois: async () => null,
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers 404 with a line while the mode is off, before reading anything", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/via?url=${encodeURIComponent(STORY)}&view=bitsin`,
      headers: { authorization: `Bearer ${TOKEN}`, "sec-fetch-site": "same-origin" },
    });
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain("No reading service is set up");
    expect(response.body).toContain("view=reader");
  });

  it("keeps view=bitsin through the confirm step a link from elsewhere gets", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/via?url=${encodeURIComponent(STORY)}&view=bitsin`,
      headers: { authorization: `Bearer ${TOKEN}`, "sec-fetch-site": "cross-site" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<input type="hidden" name="view" value="bitsin">');
  });
});
