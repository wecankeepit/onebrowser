/**
 * A socket upgrade the daemon refuses has its connection closed once it is answered; an accepted one is left open. What this file starts: the API in this
 * process on a loopback port of its own, an empty store in memory, a made-up token and one socket route of its own; no browser, nothing off this machine.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "MADEUP-xxxxn";
const dir = mkdtempSync(join(tmpdir(), "upgrade-refused-"));
let app: ReturnType<typeof buildApp>;
let servers: Server[] = [];
let port = 0;

beforeAll(async () => {
  writeFileSync(join(dir, "profiles.yaml"), configYaml());
  const configStore = new ConfigStore(join(dir, "profiles.yaml"));
  await configStore.load();
  const registry = new Registry({ config: configStore.current.config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null });
  app.register(async (scope) => {
    scope.get("/zz-open", { websocket: true }, (socket) => socket.send("open"));
  });
  servers = await listenOn(app, ["127.0.0.1"], 0);
  port = (servers[0]!.address() as { port: number }).port;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** An upgrade sent over a plain socket that never closes its own end: what was answered, and whether the server ended the connection. */
function upgrade(target: string, headers: string[] = []): Promise<{ status: number; closed: boolean; socket: Socket }> {
  return new Promise((done, fail) => {
    const lines = [`GET ${target} HTTP/1.1`, "Host: 127.0.0.1", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", ...headers];
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
    let data = "";
    const answer = (closed: boolean) => done({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0), closed, socket });
    socket.on("data", (chunk) => (data += chunk));
    socket.on("end", () => answer(true));
    socket.on("error", fail);
    setTimeout(() => answer(false), 1_000);
  });
}
const BEARER = `Authorization: Bearer ${TOKEN}`;

describe("a refused socket upgrade", () => {
  it.each([
    ["no token", "/api/live/anon", [], 401],
    ["no token, the debugger's socket", "/api/cdp/anon", [], 401],
    ["a wrong token", "/api/cdp/anon", ["Authorization: Bearer wrong"], 401],
    ["no such route", "/nothing-here", [], 404],
    ["a fixed part spelled another way", "/%61pi/live/anon", [], 404],
    ["a host in the address", "http://host/api/live/anon", [], 400],
    ["an address that cannot be read", "/api/live/%zz", [], 400],
    ["a route that is no socket", "/api/health", [], 404],
    ["a route that is no socket, a dashboard file", "/ui/app.js", [], 404],
    ["a route that is no socket, with the token", "/ui/app.js", [`Authorization: Bearer ${TOKEN}`], 404],
  ])("is answered and its connection closed: %s", async (_what, target, headers, status) => {
    const got = await upgrade(target, [...headers]);
    got.socket.destroy();
    expect(got).toMatchObject({ status, closed: true });
  });

  // Vitest fails the run on an unhandled error, which in the daemon is the end of the process: that is what these look for.
  it.each(["/api/live/anon", "/nothing-here", "/%61pi/live/anon", "http://host/api/live/anon", "/api/live/%zz", "/api/health", "/zz-open"])("may be cut off by its caller at any moment: %s", async (target) => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => unhandled.push(error);
    process.on("uncaughtExceptionMonitor", note);
    const lines = [`GET ${target} HTTP/1.1`, "Host: 127.0.0.1", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", ...(target === "/zz-open" ? [BEARER] : [])];
    const ask = (cut: "at once" | "when answered") =>
      new Promise<void>((done) => {
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(`${lines.join("\r\n")}\r\n\r\n`);
          if (cut === "at once") setImmediate(() => socket.resetAndDestroy());
        });
        socket.on("data", () => socket.resetAndDestroy());
        socket.on("error", () => {});
        socket.on("close", () => done());
      });
    for (let i = 0; i < 10; i++) await Promise.all([ask("at once"), ask("when answered")]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.off("uncaughtExceptionMonitor", note);
    expect(unhandled).toEqual([]);
    expect((await upgrade("/api/live/anon")).status).toBe(401);
  });

  // A profile of no such name: the socket is opened, then refused by the route itself, and no browser is started.
  it.each(["/api/live/nope", "/api/cdp/nope", "/api/cdp/nope/none"])("is not what a socket route with the token gets: %s", async (target) => {
    const got = await upgrade(target, [BEARER]);
    got.socket.destroy();
    expect(got.status).toBe(101);
  });

  it("does not hold up closing, and an accepted one is left open", async () => {
    const open = await upgrade("/zz-open", [BEARER]);
    expect(open).toMatchObject({ status: 101, closed: false });
    const refused = await upgrade("/api/live/anon");
    expect(refused.status).toBe(401);
    // With the accepted one cut, nothing is left to wait for, though neither side of the refused one was closed from here.
    open.socket.destroy();
    const closed = await Promise.race([Promise.all(servers.map(closeServer)).then(() => "closed"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 2_000))]);
    refused.socket.destroy();
    expect(closed).toBe("closed");
  });
});
