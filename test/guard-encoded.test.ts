/**
 * The token guard, asked with addresses as they can be written (src/api/address.ts). `inject` and `fetch` tidy an address before they send it, so
 * these go over a plain socket to the app on a loopback port of its own. What this file starts: the API in this process, an empty store in memory, a
 * made-up token, stand-ins that answer nothing for the parts a route needs to be registered at all; no browser, nothing off this machine.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, closeServer, listenOn, type ServerOptions } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "MADEUP-xxxxn";
const dir = mkdtempSync(join(tmpdir(), "guard-encoded-"));
let app: ReturnType<typeof buildApp>;
let servers: Server[] = [];
let port = 0;
/** Every connection taken, to be cut at the end: a refused upgrade is left open by the server, and closing would wait for it. */
const taken = new Set<Socket>();

/** Answers any name with itself: enough for a route to be registered. No route behind the token reaches it here. */
const nothing: any = new Proxy(function () {}, { get: (_, name) => (name === "then" ? undefined : nothing), apply: () => nothing });
const OPTIONAL = ["peerNodes", "feeds", "browse", "seats", "handoffs", "pageLine", "bridge", "payments", "gateCheck", "nodeKeys", "frontPage", "pages", "bmoretgif"] as const;

beforeAll(async () => {
  writeFileSync(join(dir, "profiles.yaml"), configYaml());
  const configStore = new ConfigStore(join(dir, "profiles.yaml"));
  await configStore.load();
  const registry = new Registry({ config: configStore.current.config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const stands = Object.fromEntries(OPTIONAL.map((name) => [name, nothing])) as unknown as Partial<ServerOptions>;
  app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, ...stands });
  servers = await listenOn(app, ["127.0.0.1"], 0);
  servers[0]!.on("connection", (socket) => taken.add(socket));
  port = (servers[0]!.address() as { port: number }).port;
});
afterAll(async () => {
  for (const socket of taken) socket.destroy();
  await Promise.all(servers.map(closeServer));
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The status answered to a request line sent exactly as written. */
function status(method: string, target: string, headers: string[] = []): Promise<number> {
  return new Promise((done, fail) => {
    const upgrade = headers.some((line) => line.startsWith("Upgrade:"));
    const lines = [`${method} ${target} HTTP/1.1`, "Host: 127.0.0.1", ...(upgrade ? [] : ["Connection: close"]), ...(method === "POST" ? ["Content-Type: application/x-www-form-urlencoded", "Content-Length: 0"] : []), ...headers];
    const socket = connect(port, "127.0.0.1", () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      const answered = /^HTTP\/1\.1 (\d{3})/.exec(data);
      if (!answered) return;
      socket.destroy();
      done(Number(answered[1]));
    });
    socket.on("error", fail);
    socket.on("close", () => fail(new Error(`closed without an answer: ${method} ${target}`)));
    socket.setTimeout(5_000, () => socket.destroy());
  });
}
const BEARER = `Authorization: Bearer ${TOKEN}`;
const UPGRADE = ["Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13"];

/** The same path with one letter at a time written as `%xx`, in both cases of the hex. */
const eachLetter = (path: string): string[] =>
  [...path].flatMap((letter, at) => {
    if (!/[a-z]/i.test(letter)) return [];
    const hex = letter.charCodeAt(0).toString(16);
    return [...new Set([hex.toLowerCase(), hex.toUpperCase()])].map((code) => `${path.slice(0, at)}%${code}${path.slice(at + 1)}`);
  });

describe("a fixed part written as %xx under /api or /via", () => {
  it.each(["/api/status", "/api/config", "/api/events"])("is answered 404 at every letter, with the token or without: %s", async (path) => {
    expect(await status("GET", path)).toBe(401);
    expect(await status("GET", path, [BEARER])).toBe(200);
    for (const spelled of eachLetter(path)) {
      expect(await status("GET", spelled), spelled).toBe(404);
      expect(await status("GET", spelled, [BEARER]), spelled).toBe(404);
    }
  });

  it("is answered 404 for a POST, as a form on another page would send it", async () => {
    expect(await status("POST", "/api/quiet")).toBe(401);
    for (const spelled of ["/%61pi/quiet", "/api/qui%65t", "/%61pi/profiles/anon/breaker/close", "/api/profiles/anon/break%65r/close"]) expect(await status("POST", spelled), spelled).toBe(404);
  });

  it("is answered 404 under /via", async () => {
    expect(await status("GET", "/via/anon?url=https://example.org/")).toBe(401);
    for (const spelled of eachLetter("/via/")) expect([401, 404], spelled).toContain(await status("GET", `${spelled}anon?url=https://example.org/`));
    expect(await status("GET", "/%76ia/anon?url=https://example.org/")).toBe(404);
  });

  it("is answered 404 to a socket upgrade", async () => {
    for (const path of ["/api/live/anon", "/api/cdp/anon"]) {
      expect(await status("GET", path, UPGRADE), path).toBe(401);
      for (const spelled of eachLetter(path.slice(0, path.lastIndexOf("/")))) expect(await status("GET", `${spelled}/anon`, UPGRADE), spelled).toBe(404);
    }
  });

  it("leaves a parameter and the query free to be written any way", async () => {
    expect(await status("POST", "/api/profiles/an%6Fn/breaker/close")).toBe(401);
    expect([401, 404]).not.toContain(await status("POST", "/api/profiles/an%6Fn/breaker/close", [BEARER]));
    expect(await status("GET", "/api/status?x=%30&y=/%61pi", [BEARER])).toBe(200);
  });
});

describe("an address written another way still", () => {
  it.each([
    "http://host/api/status",
    "http://127.0.0.1/api/status",
    "http://host/%61pi/status",
    "https://host:7700/api/config",
    "\\api\\status",
  ])("is refused outright where it does not begin with a slash: %s", async (target) => {
    expect(await status("GET", target)).toBe(400);
    expect(await status("GET", target, [BEARER])).toBe(400);
  });

  it.each(["//api/status", "/api//status", "/./api/status", "/api/./status", "/x/../api/status", "/ui/../api/status", "/api\\status", "/api/status;x", "/api/status#x", "/API/status"])("reaches nothing without the token: %s", async (target) => {
    // 403 is the pages' own file server refusing to climb out of its folder.
    expect([400, 401, 403, 404]).toContain(await status("GET", target));
  });
});

describe("every route there is", () => {
  /** What may answer somebody without the token. A route added without it fails here until it is written in. */
  const OPEN = new Set([
    // Pages and their files: they hold nothing until a token reaches them.
    "GET /",
    "GET /manifest.webmanifest",
    "GET /ui",
    "GET /ui/",
    "GET /ui/*",
    "GET /ui/index.html",
    "GET /ui/front.html",
    "GET /ui/payments.html",
    "GET /ui/feed.html",
    "GET /ui/bmoretgif.html",
    "GET /ui/keys.html",
    "GET /ui/chrome.html",
    "GET /ui/idle",
    "GET /ui/live/:profile",
    "GET /ui/reading/:session",
    "GET /ui/vendor/rrweb.css",
    "GET /ui/vendor/rrweb.js",
    // Each of these proves who asks in its own handler, or says nothing about anyone.
    "GET /api/health",
    "POST /api/reading/close",
    "GET /api/reading/:session/item/:id",
    "POST /api/handoff",
    "POST /api/seat-page",
    // On this computer, from our own page there, with a code that is good once and for a minute (api/sign-in.ts).
    "POST /api/sign-in/redeem",
    "GET /via/",
    "GET /via/signin",
    "POST /via/signin",
    "POST /via/share",
  ]);

  it("asks for the token unless it is written in here", async () => {
    const routes = [...(app as unknown as { routesRegistered: Set<string> }).routesRegistered];
    // The walk saw the whole daemon, sockets and the optional parts included.
    expect(routes.length).toBeGreaterThan(100);
    for (const route of ["GET /api/cdp/:profile", "GET /api/live/:profile", "POST /api/handoff", "GET /api/status"]) expect(routes).toContain(route);
    const open: string[] = [];
    for (const route of routes) {
      const [method = "", pattern = ""] = route.split(" ");
      const target = pattern.replace(/:[A-Za-z]+/g, "x").replace("*", "x") || "/";
      const answered = await status(method, target);
      if (answered !== 401) open.push(`${method === "HEAD" || method === "OPTIONS" ? "GET" : method} ${pattern}`);
    }
    expect([...new Set(open)].filter((route) => !OPEN.has(route)).sort()).toEqual([]);
  }, 60_000);
});
