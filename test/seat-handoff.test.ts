/**
 * The handoff way for a seat's files (card x1, plan 35f8cc7): the register of references, its route, the extension's
 * manifest and the page code that names a reference to it. No real site and no browser: the route is exercised with
 * injected requests, the page code in jsdom, the extension's files read as text.
 */
import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HANDOFF_EXTENSION_ID, HANDOFF_MAX_USES, HANDOFF_NAME_HEADER, HANDOFF_ORIGIN, HANDOFF_PATH, Handoffs, registerHandoffRoute } from "../src/seats/handoff.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { snippetsFor } from "../src/seats/snippets.ts";
import { attachWord, redactRefs } from "../src/seats/turn.ts";

const EXT = new URL("../extension/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, EXT), "utf8");
const REF = "0123456789abcdef0123456789abcdef";

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "handoff-test-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the register", () => {
  it("issues 128 random bits, serves a file while its turn runs (not past its uses), and not after its turn ended or its time ran out", () => {
    const file = join(dir, "1.mp4");
    writeFileSync(file, "clip bytes");
    let now = 1_000;
    const h = new Handoffs(() => now);
    const a = h.issue(file, "video/mp4");
    const b = h.issue(file, "video/mp4");
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(h.take(a)).toEqual({ file, name: "1.mp4", mime: "video/mp4", bytes: 10 });
    // Card x4c: again, for a frame that follows one the page removed; not past HANDOFF_MAX_USES, and not after the turn.
    for (let i = 1; i < HANDOFF_MAX_USES; i++) expect(h.take(a)).not.toBeNull();
    expect(h.take(a)).toBeNull();
    expect(h.standing).toBe(1);
    h.revoke([b]);
    expect(h.take(b)).toBeNull();
    const late = h.issue(file, "video/mp4", 5_000);
    now += 5_000;
    expect(h.take(late)).toBeNull();
    expect(h.standing).toBe(0);
    expect(h.counts).toMatchObject({ issued: 3, expired: 1 });
    expect(h.take("not a reference")).toBeNull();
  });

  it("serves nothing for a file that is gone, and spends the reference all the same", () => {
    const h = new Handoffs();
    const ref = h.issue(join(dir, "gone.mp4"), "video/mp4");
    expect(h.take(ref)).toBeNull();
    expect(h.standing).toBe(0);
  });
});

describe("the route", () => {
  const build = async (handoffs: Handoffs) => {
    const app = Fastify();
    registerHandoffRoute(app, handoffs);
    await app.ready();
    return app;
  };
  const post = (app: Awaited<ReturnType<typeof build>>, ref: string, over: { origin?: string | null; remoteAddress?: string } = {}) =>
    app.inject({ method: "POST", url: HANDOFF_PATH, payload: ref, headers: { "content-type": "text/plain", ...(over.origin === null ? {} : { origin: over.origin ?? HANDOFF_ORIGIN }) }, remoteAddress: over.remoteAddress ?? "127.0.0.1" });

  it("gives the bytes, name and type to the extension's own Origin from this Mac, and the rest from an offset where asked (card x4c)", async () => {
    const file = join(dir, "2 clip.mp4");
    writeFileSync(file, "the bytes of the clip");
    const h = new Handoffs();
    const app = await build(h);
    const ref = h.issue(file, "video/mp4");
    const got = await post(app, ref);
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe("the bytes of the clip");
    expect(got.headers["content-type"]).toBe("video/mp4");
    expect(got.headers["content-length"]).toBe("21");
    expect(decodeURIComponent(String(got.headers[HANDOFF_NAME_HEADER]))).toBe("2 clip.mp4");
    expect(got.headers["cache-control"]).toBe("no-store");
    expect(got.headers["x-onebrowser-offset"]).toBe("0");
    expect(got.headers["x-onebrowser-size"]).toBe("21");
    // The reference stands for the turn: the rest from an offset, with the whole file's size beside it.
    const rest = await post(app, `${ref}\n6`);
    expect(rest.statusCode).toBe(200);
    expect(rest.body).toBe("tes of the clip");
    expect(rest.headers["content-length"]).toBe("15");
    expect(rest.headers["x-onebrowser-offset"]).toBe("6");
    expect(rest.headers["x-onebrowser-size"]).toBe("21");
    expect((await post(app, `${ref}\n21`)).body).toBe("");
    // An offset past the end, or not a number, is refused, with nothing about why in the reference's place.
    const past = await post(app, `${ref}\n22`);
    expect(past.statusCode).toBe(416);
    expect(past.body).not.toContain(ref);
    expect((await post(app, `${ref}\nabc`)).statusCode).toBe(404);
    expect(h.counts).toMatchObject({ served: 3, resumed: 2, refused: 2 });
    // The turn ended: nothing is served.
    h.revoke([ref]);
    const again = await post(app, ref);
    expect(again.statusCode).toBe(404);
    expect(again.body).not.toContain(ref);
    await app.close();
  });

  it("counts the bytes it served, and the bytes it had sent when the client closed before the end, never a reference or a name (card x4a)", async () => {
    const file = join(dir, "big-clip.mp4");
    writeFileSync(file, Buffer.alloc(24 * 1024 * 1024, 5));
    const h = new Handoffs();
    const lines: string[] = [];
    const log = { info: (o: Record<string, number>, m: string) => void lines.push(`${m} ${JSON.stringify(o)}`), warn: (o: Record<string, number>, m: string) => void lines.push(`${m} ${JSON.stringify(o)}`) };
    const app = Fastify();
    registerHandoffRoute(app, h, undefined, log);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}${HANDOFF_PATH}`;
    const ask = (ref: string) => fetch(url, { method: "POST", body: ref, headers: { "content-type": "text/plain", origin: HANDOFF_ORIGIN } });
    // The client reads the whole body.
    const whole = await ask(h.issue(file, "video/mp4"));
    expect((await whole.arrayBuffer()).byteLength).toBe(24 * 1024 * 1024);
    for (let i = 0; i < 100 && h.counts.bytesServed === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(h.counts).toMatchObject({ bytesServed: 24 * 1024 * 1024, cut: 0, bytesCut: 0 });
    // The client closes after its first chunk.
    const ref = h.issue(file, "video/mp4");
    const early = await ask(ref);
    const reader = early.body!.getReader();
    await reader.read();
    await reader.cancel();
    for (let i = 0; i < 100 && h.counts.cut === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(h.counts.cut).toBe(1);
    expect(h.counts.bytesCut).toBeGreaterThan(0);
    expect(h.counts.bytesCut).toBeLessThan(24 * 1024 * 1024);
    expect(lines.some((l) => l.startsWith("handoff served") && l.includes(`"bytes":${24 * 1024 * 1024}`))).toBe(true);
    expect(lines.some((l) => l.startsWith("handoff closed before the end") && l.includes(`"of":${24 * 1024 * 1024}`))).toBe(true);
    expect(lines.join("\n")).not.toContain(ref);
    expect(lines.join("\n")).not.toContain("big-clip");
    await app.close();
  });

  it("refuses a page's own Origin, no Origin, another extension, a request from another host and one relayed by tailscale serve, without spending the reference", async () => {
    const file = join(dir, "3.png");
    writeFileSync(file, "png");
    const h = new Handoffs();
    const app = await build(h);
    const ref = h.issue(file, "image/png");
    for (const origin of ["https://gemini.google.com", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", null]) {
      const refused = await post(app, ref, { origin });
      expect(refused.statusCode).toBe(403);
      expect(refused.body).not.toContain(ref);
    }
    expect((await post(app, ref, { remoteAddress: "100.64.1.2" })).statusCode).toBe(403);
    expect(h.standing).toBe(1);
    // `tailscale serve` relays a tailnet request from 127.0.0.1 with forwarding headers: not this Mac, and the reference stands.
    for (const header of ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "forwarded"]) {
      const relayed = await app.inject({ method: "POST", url: HANDOFF_PATH, payload: ref, headers: { "content-type": "text/plain", origin: HANDOFF_ORIGIN, [header]: "100.64.1.2" }, remoteAddress: "127.0.0.1" });
      expect(relayed.statusCode).toBe(403);
      expect(relayed.body).not.toContain(ref);
    }
    expect(h.standing).toBe(1);
    expect((await post(app, ref)).statusCode).toBe(200);
    await app.close();
  });

  it("answers an unknown, a malformed and a revoked reference the same way, naming none", async () => {
    const h = new Handoffs();
    const app = await build(h);
    const file = join(dir, "4.png");
    writeFileSync(file, "png");
    const revoked = h.issue(file, "image/png");
    h.revoke([revoked]);
    for (const ref of [REF, "short", "../../etc/passwd", "", revoked]) {
      const answer = await post(app, ref);
      expect(answer.statusCode).toBe(404);
      expect(answer.body).toBe('{"error":"no_such_handoff"}');
    }
    await app.close();
  });
});

describe("the extension", () => {
  const manifest = JSON.parse(read("manifest.json")) as Record<string, unknown> & { key: string; content_scripts: { matches: string[]; js: string[] }[]; web_accessible_resources: { resources: string[]; matches: string[] }[] };
  const SITES = ["https://gemini.google.com/*", "https://chatgpt.com/*", "https://claude.ai/*"];

  it("has the id the daemon serves, derived from the manifest's key", () => {
    const der = createPublicKey({ key: Buffer.from(manifest.key, "base64"), format: "der", type: "spki" }).export({ format: "der", type: "spki" });
    const id = [...createHash("sha256").update(der).digest().subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join("");
    expect(id).toBe(HANDOFF_EXTENSION_ID);
    expect(HANDOFF_ORIGIN).toBe(`chrome-extension://${id}`);
  });

  it("asks for the smallest permissions: the three seat sites, Google's activity pages, the account pages, AI Studio's speech page, the daemon, and alarms and storage for the page driver's worker", () => {
    expect(manifest["manifest_version"]).toBe(3);
    expect(manifest["host_permissions"]).toEqual(["http://127.0.0.1:7700/*"]);
    // Storage holds one thing, the random name a Chrome gives itself; Chrome asks nobody for either.
    expect(manifest["permissions"]).toEqual(["alarms", "storage"]);
    expect(manifest).not.toHaveProperty("optional_permissions");
    expect(manifest["name"]).toBe("onebrowser");
    // The button has no popup: a press goes to the worker, which opens the page.
    expect(manifest["action"]).toEqual({ default_title: "Open onebrowser" });
    for (const file of Object.values(manifest["icons"] as Record<string, string>)) expect(readFileSync(new URL(`../extension/${file}`, import.meta.url)).subarray(1, 4).toString()).toBe("PNG");
    expect(manifest["background"]).toEqual({ service_worker: "worker.js" });
    // Absent, any other extension could speak to this one; so it is there and names nobody.
    expect(manifest["externally_connectable"]).toEqual({ ids: [] });
    expect(manifest.content_scripts).toEqual([
      // onebrowser's own page on this computer, which can ask for a look at once and nothing more.
      { matches: ["http://127.0.0.1:7700/ui/*"], js: ["here.js"], run_at: "document_idle", all_frames: false },
      { matches: SITES, js: ["content.js"], run_at: "document_idle", all_frames: false },
      { matches: SITES, js: ["markdown.js", "page.js"], run_at: "document_idle", all_frames: false },
      // The one look at how the history pages are built (test/prompt-look.test.ts).
      { matches: ["https://myactivity.google.com/product/*", "https://chatgpt.com/*", "https://claude.ai/*"], js: ["look.js"], run_at: "document_idle", all_frames: false },
      // The owner's own prompts, three trial days (test/prompt-reads.test.ts); claude.ai isn't among them.
      { matches: ["https://myactivity.google.com/product/*", "https://chatgpt.com/*"], js: ["prompts.js"], run_at: "document_idle", all_frames: false },
      // The account pages (test/page-code.test.ts holds the hosts to the catalog's).
      { matches: expect.any(Array), js: ["account.js"], run_at: "document_idle", all_frames: false },
      // The one page that reads a text aloud (test/speech.test.ts); tap.js alone runs in a page's own world.
      { matches: ["https://aistudio.google.com/generate-speech*"], js: ["tap.js"], run_at: "document_start", world: "MAIN", all_frames: false },
      { matches: ["https://aistudio.google.com/generate-speech*"], js: ["studio.js"], run_at: "document_idle", all_frames: false },
    ]);
    // The page's mark, by which a turn knows the extension, is the manifest's version.
    expect(read("content.js")).toContain(`const VERSION = "${String(manifest["version"])}"`);
    expect(manifest.web_accessible_resources).toEqual([{ resources: ["bridge.html"], matches: SITES }]);
  });

  it("uses no api that reads or changes more than its own frame and the page's file input", () => {
    for (const text of [read("content.js"), read("bridge.js")]) {
      expect(text).not.toMatch(/chrome\.(cookies|tabs|history|debugger|webRequest|scripting|storage|downloads)/);
      expect(text).not.toMatch(/console\./);
      expect(text).not.toMatch(/\buserAgent\b|webdriver/i);
    }
    // The page driver's worker opens and closes tabs, and asks for nothing else of Chrome; its page code only answers the worker.
    expect(new Set(read("worker.js").replaceAll("/ui/chrome.html", "").match(/chrome\.\w+/g))).toEqual(new Set(["chrome.tabs", "chrome.windows", "chrome.alarms", "chrome.runtime", "chrome.storage", "chrome.action"]));
    expect(new Set([read("page.js"), read("markdown.js")].join("\n").match(/chrome\.\w+/g))).toEqual(new Set(["chrome.runtime"]));
    expect(new Set(read("here.js").match(/chrome\.\w+/g))).toEqual(new Set(["chrome.runtime"]));
    for (const text of [read("worker.js"), read("page.js"), read("markdown.js")]) expect(text).not.toMatch(/console\.(?!cloud\.google\.com\/billing)|\buserAgent\b|webdriver/i);
    // The bridge fetches from the daemon alone, by a POST whose body is the reference, never a URL taken from the page.
    expect(read("bridge.js")).toContain('const DAEMON = "http://127.0.0.1:7700/api/handoff"');
    expect(read("bridge.js")).toMatch(/method: "POST"/);
    expect(read("content.js")).not.toMatch(/fetch\(/);
  });
});

describe("the page code", () => {
  const gemini = SITE_DRIVERS["gemini.google.com"];
  const page = (body: string) => {
    const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: "https://gemini.google.com/app", runScripts: "outside-only" });
    dom.window.Element.prototype.getClientRects = function (this: Element) {
      return [{}] as unknown as DOMRectList;
    };
    return dom;
  };
  const box = '<form><div class="ql-editor" contenteditable="true" role="textbox"></div></form>';

  it("posts the reference and the file's number to its own window, once, as one fixed code", () => {
    const dom = page(box);
    const posted: unknown[] = [];
    dom.window.postMessage = ((message: unknown, origin: string) => void posted.push([message, origin])) as typeof dom.window.postMessage;
    const code = snippetsFor(gemini).attach(REF, 2);
    expect(JSON.parse(String(dom.window.eval(code)))).toEqual({ seat: "attach", ok: true });
    expect(posted).toEqual([[{ onebrowser: "attach", ref: REF, n: 2 }, "https://gemini.google.com"]]);
    // Named, as a turn builds it, the same message.
    const named = snippetsFor(gemini, "__s_ab12cd34", ["found", "files", "attach"]);
    dom.window.eval(named.boot!);
    posted.length = 0;
    dom.window.eval(named.attach(REF, 1));
    expect(posted).toEqual([[{ onebrowser: "attach", ref: REF, n: 1 }, "https://gemini.google.com"]]);
    expect(named.attach(REF, 1)).toBe(named.attach(REF, 1));
  });

  it("builds a code only for a 32-digit reference and a file number", () => {
    const s = snippetsFor(gemini);
    for (const bad of ["", "abc", `${REF}0`, REF.toUpperCase(), `${REF.slice(1)}"`]) expect(() => s.attach(bad, 1)).toThrow(/32-digit reference/);
    expect(() => s.attach(REF, 0)).toThrow();
    expect(() => s.attach(REF, 100)).toThrow();
  });

  it("reads the extension's mark and its last word as short fixed text, null when absent", () => {
    const dom = page(box);
    const files = () => JSON.parse(String(dom.window.eval(snippetsFor(gemini).files))) as { ext: string | null; att: string | null; cuts: string | null };
    expect(files()).toMatchObject({ ext: null, att: null });
    dom.window.document.documentElement.setAttribute("data-onebrowser", "0.1.0");
    dom.window.document.documentElement.setAttribute("data-onebrowser-attach", "1:refused:no_input");
    expect(files()).toMatchObject({ ext: "0.1.0", att: "1:refused:no_input", cuts: null });
    dom.window.document.documentElement.setAttribute("data-onebrowser-cuts", "3,1");
    expect(files()).toMatchObject({ cuts: "3,1" });
    dom.window.document.documentElement.setAttribute("data-onebrowser-cuts", "9".repeat(40));
    expect(files().cuts).toHaveLength(16);
    dom.window.document.documentElement.removeAttribute("data-onebrowser-cuts");
    dom.window.document.documentElement.setAttribute("data-onebrowser-attach", "x".repeat(300));
    expect(files().att).toHaveLength(40);
  });

  it("reads the extension's word only in its own vocabulary and for the file asked", () => {
    expect(attachWord("1:working", 1)).toEqual({ state: "working", reason: null, mb: null });
    expect(attachWord("2:set", 2)).toEqual({ state: "set", reason: null, mb: null });
    expect(attachWord("1:refused:no_input", 1)).toEqual({ state: "refused", reason: "no_input", mb: null });
    // Card x4a: the megabytes a working or a broken transfer reached.
    expect(attachWord("1:working:35", 1)).toEqual({ state: "working", reason: null, mb: 35 });
    expect(attachWord("1:refused:stream:35", 1)).toEqual({ state: "refused", reason: "stream", mb: 35 });
    expect(attachWord("1:refused:frame_gone", 1)).toEqual({ state: "refused", reason: "frame_gone", mb: null });
    expect(attachWord("1:refused:stalled:16", 1)).toEqual({ state: "refused", reason: "stalled", mb: 16 });
    expect(attachWord("1:working:abc", 1)).toBeNull();
    expect(attachWord("1:refused:12", 1)).toBeNull();
    expect(attachWord("1:set", 2)).toBeNull();
    expect(attachWord("1:refused:<script>", 1)).toBeNull();
    expect(attachWord(null, 1)).toBeNull();
  });

  it("takes a reference out of any text bound for a record", () => {
    expect(redactRefs(`it began "(window.__s_ab.attach(\\"${REF}\\",1)" and a sum ${"f".repeat(64)}`)).toBe(`it began "(window.__s_ab.attach(\\"[ref]\\",1)" and a sum ${"f".repeat(64)}`);
  });
});
