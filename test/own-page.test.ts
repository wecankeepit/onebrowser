/**
 * A pass by who is at the device (a Tailscale login, the reading cookie) counts for our own pages and for no page elsewhere (src/api/own-page.ts).
 * Asked over a plain socket, so that `Host` and `Origin` arrive as written. What this file starts: the API in this process on a loopback port of its
 * own, an empty store in memory, a made-up token and login; no browser, no Tailscale, nothing off this machine. The test's own connections stand for
 * serve's, so the look at who holds them is a stand-in (test/far-end.test.ts has the look itself).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { identify } from "../src/api/identity.ts";
import { sentFromElsewhere } from "../src/api/own-page.ts";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { COOKIE_NAME, issueDevice } from "../src/via/devices.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "MADEUP-xxxxn";
const dir = mkdtempSync(join(tmpdir(), "own-page-"));
const store = new Store(":memory:");
let app: ReturnType<typeof buildApp>;
let servers: Server[] = [];
let port = 0;
const taken = new Set<Socket>();

beforeAll(async () => {
  writeFileSync(join(dir, "profiles.yaml"), configYaml((doc: any) => {
    doc.daemon.ui_identity = { tailscale_user: "operator@example.com" };
    doc.daemon.public_origin = "https://onebrowser.example.net";
    doc.readers = ["reader@example.com"];
  }));
  const configStore = new ConfigStore(join(dir, "profiles.yaml"));
  await configStore.load();
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, farEnd: { others: async () => false } });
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

function status(method: string, target: string, headers: string[]): Promise<number> {
  return new Promise((done, fail) => {
    const body = method === "POST" ? ["Content-Type: application/x-www-form-urlencoded", "Content-Length: 0"] : [];
    const socket = connect(port, "127.0.0.1", () => socket.write(`${[`${method} ${target} HTTP/1.1`, ...headers, ...body].join("\r\n")}\r\n\r\n`));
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

/** As `tailscale serve` hands a request on: from loopback, with the login it established. */
const serve = (login: string) => ["X-Forwarded-For: 100.64.0.9", `Tailscale-User-Login: ${login}`];
const OPERATOR = serve("operator@example.com");
const READER = serve("reader@example.com");
const UPGRADE = ["Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13"];
const NAME = "mini.example.ts.net";
/** A write that does nothing: there is no such profile. 404 is an answer from behind the guard. */
const WRITE = "/api/profiles/nobody/breaker/close";

describe("the operator's own ways in go on, without a token", () => {
  it.each([
    ["the Tailscale name", NAME, `https://${NAME}`],
    ["the Tailscale name with its port written", `${NAME}:443`, `https://${NAME}`],
    ["the public name in the config", "onebrowser.example.net", "https://onebrowser.example.net"],
    ["an address", "100.64.0.1:7700", "http://100.64.0.1:7700"],
    ["an IPv6 address", "[fd7a::1]:7700", "http://[fd7a::1]:7700"],
    ["the short name", "mini:7700", "http://mini:7700"],
    ["localhost", "localhost:7700", "http://localhost:7700"],
  ])("by %s", async (_, host, origin) => {
    const from = [`Host: ${host}`, ...OPERATOR];
    expect(await status("GET", "/api/status", from)).toBe(200);
    expect(await status("POST", WRITE, [...from, `Origin: ${origin}`])).toBe(404);
    expect(await status("GET", "/api/live/nobody", [...from, `Origin: ${origin}`, ...UPGRADE])).toBe(101);
  });

  it("where the browser says the page is ours, or that no page sent it", async () => {
    for (const site of ["same-origin", "none"]) expect(await status("POST", WRITE, [`Host: ${NAME}`, ...OPERATOR, `Sec-Fetch-Site: ${site}`]), site).toBe(404);
  });

  it("by a link from anywhere", async () => {
    expect(await status("GET", "/api/status", [`Host: ${NAME}`, ...OPERATOR, "Sec-Fetch-Site: cross-site", "Sec-Fetch-Mode: navigate"])).toBe(200);
  });

  it("where no browser sent it", async () => {
    expect(await status("POST", WRITE, [`Host: ${NAME}`, ...OPERATOR])).toBe(404);
  });
});

describe("a page elsewhere, open on the operator's device, gets nothing by it", () => {
  const from = [`Host: ${NAME}`, ...OPERATOR];
  it.each([
    ["another site", "https://news.example.org"],
    ["another port of this machine", `https://${NAME}:8443`],
    ["another Tailscale machine", "https://other.example.ts.net"],
    ["a page that hides where it is", "null"],
    ["no address at all", "nonsense"],
  ])("%s: no write and no socket", async (_, origin) => {
    expect(await status("POST", WRITE, [...from, `Origin: ${origin}`])).toBe(401);
    expect(await status("GET", "/api/live/nobody", [...from, `Origin: ${origin}`, ...UPGRADE])).toBe(401);
    expect(await status("GET", "/api/cdp/nobody", [...from, `Origin: ${origin}`, ...UPGRADE])).toBe(401);
  });

  it("no write where the browser names another site, whatever the origin says", async () => {
    for (const site of ["cross-site", "same-site"]) expect(await status("POST", WRITE, [...from, `Origin: https://${NAME}`, `Sec-Fetch-Site: ${site}`]), site).toBe(401);
  });

  it("no picture or script tag", async () => {
    expect(await status("GET", "/api/status", [...from, "Sec-Fetch-Site: cross-site", "Sec-Fetch-Mode: no-cors"])).toBe(401);
  });

  it("nothing under a name that somebody else pointed here, reading included", async () => {
    for (const host of ["news.example.org", "news.example.org:7700", "mini.ts.net.example.org", "ts.net.example.org."]) {
      expect(await status("GET", "/api/status", [`Host: ${host}`, ...OPERATOR]), host).toBe(401);
      expect(await status("GET", "/api/live/nobody", [`Host: ${host}`, `Origin: http://${host}`, ...OPERATOR, ...UPGRADE]), host).toBe(401);
    }
  });

  it("nor by the address, where whois names the operator: a page in one of the daemon's own browsers", async () => {
    const whois = async () => ({ machine: "mini", user: "operator@example.com" });
    const asked = (headers: Record<string, string>, method = "POST") => identify({ ip: "100.64.0.1", method, headers: { host: "100.64.0.1:7700", ...headers } }, whois);
    expect(await asked({ origin: "https://news.example.org" })).toBeNull();
    expect(await asked({ origin: "https://news.example.org", upgrade: "websocket" }, "GET")).toBeNull();
    expect(await asked({ origin: "http://100.64.0.1:7700" })).toMatchObject({ user: "operator@example.com" });
  });
});

describe("the same for a reader and for the reading cookie", () => {
  it("a reader", async () => {
    // Behind the guard there is no front page here: anything but 401.
    expect(await status("GET", "/api/front", [`Host: ${NAME}`, ...READER])).not.toBe(401);
    expect(await status("GET", "/api/front", ["Host: news.example.org", ...READER])).toBe(401);
    expect(await status("GET", "/api/front", [`Host: ${NAME}`, ...READER, "Sec-Fetch-Site: cross-site", "Sec-Fetch-Mode: no-cors"])).toBe(401);
    // The form that remembers a reader's device, which proves itself outside the guard.
    expect(await status("POST", "/via/signin", [`Host: ${NAME}`, ...READER, "Origin: https://news.example.org"])).toBe(401);
    expect(await status("POST", "/via/signin", [`Host: ${NAME}`, ...READER, `Origin: https://${NAME}`])).not.toBe(401);
  });

  it("the cookie, for a write: another port of this machine is the same site to a browser", async () => {
    const cookie = `Cookie: ${COOKIE_NAME}=${issueDevice(store, TOKEN)}`;
    const write = (more: string[]) => status("POST", "/via/nobody", ["Host: mini:7700", cookie, ...more]);
    expect(await write(["Origin: http://mini:8080"])).toBe(401);
    expect(await write(["Origin: http://mini:7700"])).not.toBe(401);
    expect(await status("GET", "/via/nobody?url=https://example.org/", ["Host: mini:7700", cookie])).not.toBe(401);
  });
});

describe("a right token", () => {
  it("counts whoever sends it and under any name", async () => {
    const bearer = `Authorization: Bearer ${TOKEN}`;
    expect(await status("GET", "/api/status", ["Host: news.example.org", bearer])).toBe(200);
    expect(await status("POST", WRITE, ["Host: news.example.org", "Origin: https://news.example.org", "Sec-Fetch-Site: cross-site", bearer])).toBe(404);
  });
});

it("a request whose method isn't known is judged as a write", () => {
  expect(sentFromElsewhere({ headers: { host: "mini", origin: "https://news.example.org" } })).toBe("page");
  expect(sentFromElsewhere({ headers: { host: "mini", origin: "https://news.example.org" }, method: "GET" })).toBeNull();
});
