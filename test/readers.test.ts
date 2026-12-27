/**
 * Tailnet readers, M37 (9 October 2026): a login on `readers:` reads the front
 * page and /via without the token, and reaches nothing else. The identity is
 * derived exactly as the owner's is (src/api/identity.ts): the serve header
 * only from loopback with forwarding headers, `whois` only for a tailnet
 * address, and a header on a direct request never. These run behind the real
 * auth hook through `inject`, with `whois` stood in.
 */
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities, readerIdentity, readerRoute } from "../src/api/identity.ts";
import { FrontPageFiles } from "../src/front-page/files.ts";
import type { RunStatus } from "../src/front-page/runner.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-examplerrrrrrrrrrrrrrrrr";
const READER = "reader@example.com";
const STRANGER = "stranger@example.com";
const PEER = "100.84.65.35";

/** Who `whois` says owns each tailnet address. */
const owners = new Map<string, string>();
const whois = async (ip: string) => {
  const user = owners.get(ip);
  return user ? { machine: "tab.example.ts.net", user } : null;
};

const relayed = (login: string) => ({
  remoteAddress: "127.0.0.1",
  headers: { "x-forwarded-for": PEER, "tailscale-user-login": login },
});
const direct = (ip = PEER, headers: Record<string, string> = {}) => ({ remoteAddress: ip, headers });

describe("the readers list in the config", () => {
  it("is empty by default", () => {
    expect(parseConfig(configYaml()).readers).toEqual([]);
  });

  it("is a list of logins at the top level, beside daemon:", () => {
    const config = parseConfig(configYaml((doc: any) => (doc.readers = ["Reader@Example.com"])));
    expect(config.readers).toEqual(["Reader@Example.com"]);
    expect(() => parseConfig(configYaml((doc: any) => (doc.readers = [""])))).toThrow();
  });
});

describe("which routes a reader reaches", () => {
  it("is the front page's reads and /via, and nothing else", () => {
    for (const path of ["/api/front", "/api/front/calendar", "/api/front/status"]) {
      expect(readerRoute("GET", path), path).toBe(true);
      expect(readerRoute("POST", path), path).toBe(false);
    }
    for (const [method, path] of [
      ["GET", "/via"],
      ["GET", "/via/nytimes"],
      ["POST", "/via/signin"],
    ] as const) {
      expect(readerRoute(method, path), path).toBe(true);
    }
    for (const [method, path] of [
      ["PUT", "/api/front/order"],
      ["GET", "/api/front/order"],
      ["POST", "/api/front/refresh"],
      ["GET", "/api/status"],
      ["GET", "/api/live/nytimes"],
      ["GET", "/api/cdp/anon"],
      ["GET", "/api/config"],
      ["GET", "/viaduct"],
    ] as const) {
      expect(readerRoute(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it("an empty list asks Tailscale nothing and grants nothing", async () => {
    let asked = 0;
    forgetIdentities();
    const identity = await readerIdentity({ ip: PEER, headers: {} }, [], async () => {
      asked += 1;
      return { machine: "m", user: READER };
    });
    expect(identity).toBeNull();
    expect(asked).toBe(0);
  });
});

describe("a reader behind the hook", () => {
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let configFile: string;
  let configStore: ConfigStore;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "readers-"));
    configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    // Written in another case, to show the comparison is lower-cased.
    appendFileSync(configFile, "\nreaders:\n  - Reader@Example.COM\n");
    configStore = new ConfigStore(configFile);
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
    const block = { ...configStore.current.config.front_page!, enabled: true };
    const status: RunStatus = { running: false, why: null, startedAt: null, current: null, sources: [] };
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois,
      frontPage: {
        runner: { status, runAll: async () => ({ started: true }) },
        files: new FrontPageFiles(join(dir, "front-page")),
        store,
        block: () => block,
        now: () => new Date("2026-10-04T10:00:00Z"),
      },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    forgetIdentities();
    owners.clear();
  });

  const call = (
    method: "GET" | "POST" | "PUT",
    url: string,
    from: { remoteAddress: string; headers: Record<string, string> },
    payload?: string,
  ) =>
    app.inject({
      method,
      url,
      remoteAddress: from.remoteAddress,
      headers: {
        ...from.headers,
        ...(payload === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
      },
      ...(payload === undefined ? {} : { payload }),
    });

  /**
   * What the hook said: a 401 is a refusal; anything else got past it. GET
   * /via with no url is the handler's own 400, so it shows admission without
   * reading a page.
   */
  const admitted = (statusCode: number) => statusCode !== 401;

  const READER_ROUTES: ["GET" | "POST", string][] = [
    ["GET", "/api/front"],
    ["GET", "/api/front/calendar"],
    ["GET", "/api/front/status"],
    ["GET", "/via"],
    ["GET", "/via/nytimes"],
  ];
  const TOKEN_ROUTES: ["GET" | "POST" | "PUT", string][] = [
    ["PUT", "/api/front/order"],
    ["GET", "/api/front/order"],
    ["POST", "/api/front/refresh"],
    ["GET", "/api/status"],
    ["GET", "/api/config"],
    ["GET", "/api/events"],
    ["GET", "/api/cdp/anon/json/version"],
    ["POST", "/api/live/ticket"],
  ];

  describe("the identity table: relayed and direct, listed and not, by route", () => {
    for (const door of ["relayed", "direct"] as const) {
      for (const listed of [true, false]) {
        const login = listed ? READER : STRANGER;
        const from = () => {
          if (door === "direct") {
            owners.set(PEER, login);
            return direct();
          }
          return relayed(login);
        };

        it(`${door}, ${listed ? "listed" : "unlisted"}: the reader routes ${listed ? "admit" : "refuse"}`, async () => {
          for (const [method, url] of READER_ROUTES) {
            const response = await call(method, url, from());
            expect(admitted(response.statusCode), `${method} ${url} → ${response.statusCode}`).toBe(listed);
          }
        });

        it(`${door}, ${listed ? "listed" : "unlisted"}: everything else still wants the token`, async () => {
          for (const [method, url] of TOKEN_ROUTES) {
            const response = await call(method, url, from());
            expect(response.statusCode, `${method} ${url}`).toBe(401);
          }
        });
      }
    }
  });

  it("admits the front page's reads with a real answer, not just past the hook", async () => {
    const response = await call("GET", "/api/front", relayed(READER));
    expect(response.statusCode).toBe(200);
    expect((response.json() as { day: string }).day).toBe("2026-10-04");
  });

  describe("a header is believed only from serve", () => {
    it("refuses a reader's login sent straight to the listener from a tailnet peer", async () => {
      owners.set(PEER, STRANGER);
      for (const [method, url] of READER_ROUTES) {
        const response = await call(method, url, direct(PEER, { "x-forwarded-for": PEER, "tailscale-user-login": READER }));
        expect(response.statusCode, `${method} ${url}`).toBe(401);
      }
    });

    it("refuses it from an address Tailscale does not know, even if whois would answer", async () => {
      owners.set("192.168.1.20", READER);
      const response = await call("GET", "/api/front", direct("192.168.1.20", { "tailscale-user-login": READER }));
      expect(response.statusCode).toBe(401);
    });

    it("refuses plain loopback, which no proxy relayed", async () => {
      const response = await call("GET", "/api/front", { remoteAddress: "127.0.0.1", headers: { "tailscale-user-login": READER } });
      expect(response.statusCode).toBe(401);
    });
  });

  describe("the device sign-in", () => {
    it("offers a listed reader 'Remember this device' with no token box", async () => {
      const response = await call("GET", "/via/signin?url=https%3A%2F%2Fwww.nytimes.com%2F", relayed(READER));
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("Remember this device");
      expect(response.body).not.toContain('name="token"');
      expect(response.body).toContain('name="url" value="https://www.nytimes.com/"');
    });

    it("offers anyone else the token box", async () => {
      const response = await call("GET", "/via/signin", relayed(STRANGER));
      expect(response.body).toContain('name="token"');
      expect(response.body).not.toContain("Remember this device");
    });

    it("issues the cookie on identity, and goes on to the story", async () => {
      const response = await call("POST", "/via/signin", relayed(READER), "url=https%3A%2F%2Fwww.nytimes.com%2F");
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe("/via?url=https%3A%2F%2Fwww.nytimes.com%2F");
      const cookie = String(response.headers["set-cookie"]).split(";")[0]!;
      expect(cookie).toMatch(/^onebrowser_via=/);

      // The cookie reads on its own, from a device that no longer carries the identity.
      const later = await app.inject({ method: "GET", url: "/via", remoteAddress: "127.0.0.1", headers: { cookie } });
      expect(later.statusCode).toBe(400);
    });

    it("issues nothing to an unlisted login, a spoofed header, or a wrong token", async () => {
      expect((await call("POST", "/via/signin", relayed(STRANGER), "")).statusCode).toBe(401);
      owners.set(PEER, STRANGER);
      const spoofed = await call("POST", "/via/signin", direct(PEER, { "x-forwarded-for": PEER, "tailscale-user-login": READER }), "");
      expect(spoofed.statusCode).toBe(401);
      expect(spoofed.headers["set-cookie"]).toBeUndefined();
      const wrong = await call("POST", "/via/signin", relayed(READER), "token=not-the-xxxxn");
      expect(wrong.statusCode).toBe(401);
    });

    it("shows the entry page to a listed reader, with the button in place of the token form", async () => {
      const response = await call("GET", "/via/", relayed(READER));
      expect(response.body).toContain("Read a page through onebrowser");
      expect(response.body).toContain("Remember this device");
      expect(response.body).not.toContain('name="token"');
      const stranger = await call("GET", "/via/", relayed(STRANGER));
      expect(stranger.body).toContain("Sign in to read pages");
    });
  });

  it("writes auth.reader once per login per hour, with the login and no device", async () => {
    const readerEvents = () => store.recentEvents(500).filter((e) => e.type === "auth.reader");
    const before = readerEvents().length;
    owners.set(PEER, READER);
    for (let i = 0; i < 3; i++) await call("GET", "/api/front", direct());
    await call("GET", "/api/front/calendar", relayed(READER));
    // Earlier cases in this file already noted this login within the hour.
    expect(readerEvents().length - before).toBe(0);
    const all = readerEvents();
    expect(all).toHaveLength(1);
    expect(all[0]!.msg).toContain(READER);
    expect(all[0]!.msg).not.toContain("tab.example.ts.net");
  });

  // Last, because it takes the reader off the list for the rest of the file.
  it("stops admitting a login taken off the list, at the next reload", async () => {
    expect((await call("GET", "/api/front", relayed(READER))).statusCode).toBe(200);
    writeFileSync(configFile, readFileSync(configFile, "utf8").replace(/\nreaders:\n  - Reader@Example\.COM\n/, "\n"));
    expect(await configStore.reload()).not.toBeNull();
    expect(configStore.current.config.readers).toEqual([]);
    expect((await call("GET", "/api/front", relayed(READER))).statusCode).toBe(401);
  });
});
