/**
 * Nothing under `/via` may run a script on the daemon's origin.
 *
 * A via answer carries what a stranger wrote, and is served from the same
 * origin as the dashboard. These pin the three layers: the headers on every
 * answer, which assets go out at all, and what the rewriter takes away.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { pino } from "pino";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { rewriteDocument, type RewriteOptions } from "../src/via/rewrite.ts";
import { sanitiseExpression } from "../src/via/bitsin.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

/** What the "site" answered is named in the address: `?type=…`. No browser is asked. */
vi.mock("../src/via/fetch.ts", async (original) => ({
  ...(await original<typeof import("../src/via/fetch.ts")>()),
  fetchViaAsset: async (_registry: unknown, _profile: unknown, target: string) => ({
    kind: "asset",
    body: Buffer.from("upstream bytes"),
    contentType: new URL(target).searchParams.get("type")!,
  }),
  fetchVia: async () => ({ kind: "page", html: "<!doctype html><p>read</p>", url: "https://example.com/", title: "t" }),
}));

const TOKEN = "via-policy-xxxxn";
const PAGE_POLICY = "script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";
const ASSET_POLICY = "sandbox; default-src 'none'";

let dir: string;
let app: ReturnType<typeof buildApp>;
let store: Store;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "via-policy-"));
  const text = yaml(baseConfig());
  const file = join(dir, "profiles.yaml");
  await writeFile(file, text);
  const configStore = new ConfigStore(file);
  await configStore.load();
  store = new Store(":memory:");
  const registry = new Registry({
    config: parseConfig(text),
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
  });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

const authed = { authorization: `Bearer ${TOKEN}` };
const read = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { ...authed, ...headers } });
const asset = (type: string, dest?: string) =>
  read(
    `/via/anon?url=${encodeURIComponent(`https://example.com/f?type=${encodeURIComponent(type)}`)}&as=asset`,
    dest ? { "sec-fetch-dest": dest } : {},
  );

describe("every answer under /via carries a policy", () => {
  const page = encodeURIComponent("https://example.com/");
  const form = { "content-type": "application/x-www-form-urlencoded" };
  const answers: [string, InjectOptions, number][] = [
    ["a page read through a profile", { method: "GET", url: `/via/anon?url=${page}`, headers: authed }, 200],
    ["the entry page", { method: "GET", url: "/via/", headers: authed }, 200],
    ["the entry page, not signed in", { method: "GET", url: "/via/" }, 200],
    ["the sign-in form", { method: "GET", url: "/via/signin" }, 200],
    ["the question", { method: "GET", url: `/via?url=${page}`, headers: { ...authed, "sec-fetch-site": "cross-site" } }, 200],
    ["no address", { method: "GET", url: "/via", headers: authed }, 400],
    ["no such profile", { method: "GET", url: `/via/nope?url=${page}`, headers: authed }, 404],
    ["no such route", { method: "GET", url: "/via/a/b/c", headers: authed }, 404],
    ["the hook's refusal", { method: "GET", url: `/via?url=${page}` }, 401],
    ["the hook's refusal page", { method: "GET", url: `/via?url=${page}`, headers: { accept: "text/html" } }, 401],
    ["mode, not signed in", { method: "POST", url: "/via/mode", headers: form, payload: "mode=direct" }, 401],
    ["a share with no link", { method: "POST", url: "/via/share", headers: form, payload: "text=hello" }, 400],
    ["a share, not signed in", { method: "POST", url: "/via/share", headers: form, payload: `url=${page}` }, 303],
    ["a wrong token", { method: "POST", url: "/via/signin", headers: form, payload: "token=no" }, 401],
    ["a sign-in", { method: "POST", url: "/via/signin", headers: form, payload: `token=${TOKEN}` }, 200],
  ];

  it.each(answers)("%s", async (_name, request, status) => {
    const response = await app.inject(request);
    expect(response.statusCode).toBe(status);
    const html = String(response.headers["content-type"] ?? "").startsWith("text/html");
    expect(response.headers["content-security-policy"]).toBe(html ? PAGE_POLICY : ASSET_POLICY);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  /** Whatever the guard makes of it: matched as `/via`, so it carries the policy. */
  it("covers an address spelled another way", async () => {
    const response = await app.inject({ method: "GET", url: "/%76ia/signin", headers: authed });
    expect(response.headers["content-security-policy"]).toBeDefined();
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("leaves the rest of the daemon alone", async () => {
    const response = await read("/api/status");
    expect(response.headers["content-security-policy"]).toBeUndefined();
  });
});

describe("which assets go out", () => {
  it.each(["image/png", "font/woff2", "text/css", "video/mp4"])("%s goes out, sandboxed", async (type) => {
    const response = await asset(type);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(type);
    expect(response.headers["content-security-policy"]).toBe(ASSET_POLICY);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it.each([
    "text/html",
    "TEXT/HTML; charset=utf-8",
    "application/xhtml+xml",
    "text/xml",
    "application/xml",
    "application/rss+xml",
    "multipart/x-mixed-replace; boundary=x",
  ])("%s does not", async (type) => {
    const response = await asset(type);
    expect(response.statusCode).toBe(415);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).not.toContain("upstream bytes");
  });

  it.each(["text/plain, text/html", "application/javascript", "nonsense"])("%s goes out as bytes", async (type) => {
    const response = await asset(type);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect(response.headers["content-security-policy"]).toBe(ASSET_POLICY);
  });

  it("sends an SVG as a picture and never as a page of its own", async () => {
    const picture = await asset("image/svg+xml", "image");
    expect(picture.statusCode).toBe(200);
    expect(picture.headers["content-type"]).toContain("image/svg+xml");
    expect(picture.headers["content-security-policy"]).toBe(ASSET_POLICY);
    for (const dest of ["document", "iframe", "object", "embed"]) {
      const response = await asset("image/svg+xml", dest);
      expect(response.statusCode, dest).toBe(403);
      expect(response.body, dest).not.toContain("upstream bytes");
    }
  });

  it("does not open a stylesheet or unknown bytes as a page, and does open a picture", async () => {
    expect((await asset("text/css", "iframe")).statusCode).toBe(403);
    expect((await asset("application/octet-stream", "document")).statusCode).toBe(403);
    expect((await asset("image/jpeg", "document")).statusCode).toBe(200);
  });

  it("leaves a PDF its own type and no sandbox, in a frame too, so Chrome's viewer opens it", async () => {
    for (const dest of [undefined, "document", "iframe", "embed"]) {
      const response = await asset("application/pdf", dest);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("application/pdf");
      expect(response.headers["content-security-policy"]).toBeUndefined();
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("asks no question inside a picture", async () => {
    const response = await read(
      `/via/anon?url=${encodeURIComponent("https://example.com/f?type=image/png")}&as=asset&confirmed=1`,
      { "sec-fetch-site": "cross-site", "user-agent": "Mozilla/5.0 Chrome/152" },
    );
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain("upstream bytes");
  });
});

const BASE = "https://www.example.com/a";
const options: RewriteOptions = { base: BASE, profile: "anon", viaPrefix: "/via/anon", fetchedAt: "2026-12-26T00:00:00Z" };

/** Everything that would run, written the ways a stranger might write it. */
const HOSTILE = `<!doctype html><html><body>
<iframe id="srcdoc" srcdoc="<script>steal()</script>"></iframe>
<a id="a1" href="  JaVaScRiPt:steal()">1</a>
<a id="a2" href="java&#9;script:steal()">2</a>
<a id="a3" href="java&#10;script:steal()">3</a>
<a id="a4" href="&#1;javascript:steal()">4</a>
<form id="f" action="javascript:steal()"><button id="b" formaction="javascript:steal()">go</button></form>
<object id="o" data="javascript:steal()"><param name="x" value="y"><p id="fallback">fallback</p></object>
<embed id="e" src="/x.swf">
<svg><a id="x" xlink:href="javascript:steal()"><text>t</text></a>
<a><animate id="an" attributeName="href" values="#;javascript:steal()"/><set id="set" attributeName="href" to="javascript:steal()"/><text>u</text></a></svg>
<iframe id="frame" src="javascript:steal()"></iframe>
<img id="img" src="/p.png" alt="JavaScript: the guide" onerror="steal()">
<template><script>steal()</script><img id="tpl" src="x" onerror="steal()"></template>
<meta http-equiv="REFRESH" content="0;url=javascript:steal()">
<base href="https://elsewhere.example/">
</body></html>`;

function disarmed(doc: Document) {
  const html = doc.documentElement.outerHTML;
  expect(html).not.toContain("steal()");
  for (const gone of ["embed", "object", "param", "base", "meta[http-equiv]", "[srcdoc]", "[formaction]"]) {
    expect(doc.querySelector(gone), gone).toBeNull();
  }
}

describe("the rewriter, as the second line", () => {
  it.each(["mirror", "reader"] as const)("takes away everything that would run, in the %s view", (view) => {
    const doc = new JSDOM(HOSTILE, { url: BASE }).window.document;
    rewriteDocument(doc, { ...options, view });
    disarmed(doc);
    expect(doc.getElementById("fallback")?.textContent).toBe("fallback");
    expect(doc.getElementById("img")!.getAttribute("alt")).toBe("JavaScript: the guide");
  });

  it("does the same to what bitsin is sent", () => {
    const window = new JSDOM("", { runScripts: "outside-only" }).window;
    const html = window.eval(sanitiseExpression(HOSTILE.replace(/<base[^>]*>/, ""))) as string;
    disarmed(new JSDOM(html).window.document);
  });
});
