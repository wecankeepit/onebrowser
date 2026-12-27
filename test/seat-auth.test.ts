import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { SeatReader } from "../src/seats/read.ts";
import { Bridge } from "../src/seats/bridge/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT, SEVERAL_ACCOUNTS } from "./helpers/own-page.ts";

const TOKEN = "test-token-exampleaaaaaaaaaaaaaaaaa";
const READER = "reader@example.com";
const PEER = "100.64.0.9";
const OPERATOR = "operator@example.com";
const OPERATOR_PEER = "100.64.0.2";
let dir: string;
let app: ReturnType<typeof buildApp>;

/** Who else is on the computer these requests arrive at. */
let accounts = ONE_ACCOUNT;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "seat-auth-"));
  const file = join(dir, "profiles.yaml");
  writeFileSync(file, configYaml((doc) => {
    doc.readers = [READER];
    doc.daemon.ui_identity = { tailscale_user: OPERATOR };
  }));
  const configStore = new ConfigStore(file);
  await configStore.load();
  const store = new Store(":memory:");
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  // Seats and the bridge unconfigured: a request that gets past authorisation is answered 503, one that does not, 401.
  const reader = new SeatReader({ store, config: () => null, browse: () => null, makeRunning: () => false, record: () => {} });
  const bridge = new Bridge({ config: () => null, file: join(dir, "bridge-auth.json"), record: () => {}, noteLost: () => {} });
  app = buildApp({ farEnd: { others: () => accounts.others() }, logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), seats: { reader, store }, bridge, whois: async (ip) => (ip === PEER ? { machine: "m", user: READER } : ip === OPERATOR_PEER ? { machine: "o", user: OPERATOR } : null) });
  injectAsOnPort(app);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const ROUTES: [method: "GET" | "POST", url: string][] = [
  ["POST", "/api/seats/bridge/pair"],
  ["GET", "/api/seats/bridge"],
  ["POST", "/api/seat"],
  ["POST", "/api/seats/read"],
  ["POST", "/api/seats/accept"],
  ["GET", "/api/seats/catalog"],
];
const json = { "content-type": "application/json" };
const body = (method: string) => (method === "POST" ? { payload: "{}" } : {});

describe("the seat and bridge routes answer the owner alone", () => {
  for (const [method, url] of ROUTES) {
    it(`${method} ${url}: the owner's token reaches it; a reader, no token, a wrong one and a query token do not`, async () => {
      const operator = await app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}`, ...(method === "POST" ? json : {}) }, ...body(method) });
      expect(operator.statusCode).not.toBe(401);
      const relayed = await app.inject({ method, url, remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": PEER, "tailscale-user-login": READER, ...(method === "POST" ? json : {}) }, ...body(method) });
      expect(relayed.statusCode).toBe(401);
      const direct = await app.inject({ method, url, remoteAddress: PEER, headers: method === "POST" ? json : {}, ...body(method) });
      expect(direct.statusCode).toBe(401);
      expect((await app.inject({ method, url, headers: method === "POST" ? json : {}, ...body(method) })).statusCode).toBe(401);
      expect((await app.inject({ method, url, headers: { authorization: "Bearer not-the-xxxxn", ...(method === "POST" ? json : {}) }, ...body(method) })).statusCode).toBe(401);
      expect((await app.inject({ method, url: `${url}?token=${TOKEN}`, headers: method === "POST" ? json : {}, ...body(method) })).statusCode).toBe(401);
    });
  }

  it("still admits that reader to a reading route, so the refusal above is the route's, not the reader's", async () => {
    const reading = await app.inject({ method: "GET", url: "/api/front", remoteAddress: PEER });
    expect(reading.statusCode).not.toBe(401);
  });
});

describe("pairing and accepting a reading answer the owner in person (plan ce4d483)", () => {
  for (const url of ["/api/seats/bridge/pair", "/api/seats/accept"]) {
    const post = (extra: { remoteAddress?: string; headers?: Record<string, string> }) =>
      app.inject({ method: "POST", url, ...(extra.remoteAddress ? { remoteAddress: extra.remoteAddress } : {}), headers: { ...json, ...(extra.headers ?? {}) }, payload: "{}" });

    it(`${url}: the token on this Mac, not relayed, reaches it`, async () => {
      expect((await post({ remoteAddress: "127.0.0.1", headers: { ...FROM_THE_PAGE, authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(503);
      // The pairing code is for the computer's own page: the token without it is not enough (press.ts).
      const bare = await post({ remoteAddress: "127.0.0.1", headers: { authorization: `Bearer ${TOKEN}` } });
      expect(bare.statusCode).toBe(url === "/api/seats/bridge/pair" ? 403 : 503);
    });

    it(`${url}: where the computer has other accounts, ${url.endsWith("pair") ? "a page whose browser can't be shown to be this one's does not reach it" : "it is reached as before"}`, async () => {
      accounts = SEVERAL_ACCOUNTS;
      try {
        // `inject` opens no connection, so nothing says whose the browser is.
        const answer = await post({ remoteAddress: "127.0.0.1", headers: { ...FROM_THE_PAGE, authorization: `Bearer ${TOKEN}` } });
        if (url.endsWith("pair")) expect([answer.statusCode, answer.json().no]).toEqual([403, "account"]);
        else expect(answer.statusCode).toBe(503);
      } finally {
        accounts = ONE_ACCOUNT;
      }
    });

    it(`${url}: the owner's own tailnet login reaches it, relayed by tailscale serve or direct, without the token`, async () => {
      expect((await post({ remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": OPERATOR_PEER, "tailscale-user-login": OPERATOR } })).statusCode).toBe(503);
      expect((await post({ remoteAddress: OPERATOR_PEER })).statusCode).toBe(503);
    });

    it(`${url}: the token from elsewhere on the tailnet is 403, relayed through loopback or direct`, async () => {
      const relayed = await post({ remoteAddress: "127.0.0.1", headers: { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": PEER, "tailscale-user-login": READER } });
      expect(relayed.statusCode).toBe(403);
      expect(relayed.json()).toMatchObject({ error: "forbidden" });
      const relayedNoLogin = await post({ remoteAddress: "127.0.0.1", headers: { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": PEER } });
      expect(relayedNoLogin.statusCode).toBe(403);
      expect((await post({ remoteAddress: PEER, headers: { authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(403);
    });
  }

  it("leaves the other seat routes to any token-bearing request, from elsewhere on the tailnet too", async () => {
    for (const [method, url] of ROUTES.filter(([, u]) => u !== "/api/seats/bridge/pair" && u !== "/api/seats/accept")) {
      const res = await app.inject({ method, url, remoteAddress: PEER, headers: { authorization: `Bearer ${TOKEN}`, ...(method === "POST" ? json : {}) }, ...body(method) });
      expect([401, 403]).not.toContain(res.statusCode);
    }
  });
});
