/**
 * The bitsin open mode's config and gate, M38 (12 October 2026): who is
 * offered the mode, and as which reader. The front page's `openModes.bitsin`
 * asks `bitsinOpenFor`; `/via?view=bitsin` asks `bitsinAccess`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp, daemonSecretRefs } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { bitsinAccess, bitsinConfigured, bitsinOpenFor, type BitsinGateContext } from "../src/via/bitsin.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-examplebbbbbbbbbbbbbbbbb";
const OWNER = "owner@example.com";
const OTHER = "other@example.com";
const PEER = "100.84.65.35";

let dir: string;
const envWith = (lines: string) => {
  const file = join(dir, `env-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, lines, { mode: 0o600 });
  return new SecretResolver({ envFile: file });
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "bitsin-gate-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => forgetIdentities());

const block = { url: "env:BITSIN_INGEST_URL", secret: "env:BITSIN_INGEST_SECRET", readers: [OWNER] };

describe("the bitsin block in the config", () => {
  it("is absent by default, which is the mode off", () => {
    expect(parseConfig(configYaml()).bitsin).toBeNull();
  });

  it("takes two references and a list of logins, lower-cased", () => {
    const config = parseConfig(
      configYaml((doc: any) => (doc.bitsin = { ...block, readers: [" Owner@Example.COM "] })),
    );
    expect(config.bitsin).toEqual({ url: "env:BITSIN_INGEST_URL", secret: "env:BITSIN_INGEST_SECRET", readers: [OWNER] });
  });

  it("refuses a url or secret that is not a reference, and an unknown key", () => {
    for (const mutate of [
      (doc: any) => (doc.bitsin = { ...block, secret: "a-example-secret" }),
      (doc: any) => (doc.bitsin = { ...block, url: "https://bitsin.example/ingest" }),
      (doc: any) => (doc.bitsin = { ...block, extra: 1 }),
    ]) {
      expect(() => parseConfig(configYaml(mutate))).toThrow();
    }
  });

  it("lists its two references among the daemon's own secrets, by name", () => {
    expect(daemonSecretRefs({ front_page: null, bitsin: block })).toEqual([
      { owner: "bitsin", ref: "env:BITSIN_INGEST_URL" },
      { owner: "bitsin", ref: "env:BITSIN_INGEST_SECRET" },
    ]);
    expect(daemonSecretRefs({ front_page: null, bitsin: null })).toEqual([]);
  });
});

describe("whether the mode is on", () => {
  const on = (bitsin: typeof block | null, secrets: SecretResolver) =>
    bitsinConfigured({ config: () => ({ bitsin }), secrets });

  it("is off with no block, and off while the url's .env line is empty or missing", async () => {
    expect(await on(null, envWith("BITSIN_INGEST_URL=https://bitsin.example/ingest\n"))).toBe(false);
    expect(await on(block, envWith("BITSIN_INGEST_URL=\nBITSIN_INGEST_SECRET=\n"))).toBe(false);
    expect(await on(block, envWith("OTHER=1\n"))).toBe(false);
  });

  it("is on once the url holds a value", async () => {
    expect(await on(block, envWith("BITSIN_INGEST_URL=https://bitsin.example/ingest\n"))).toBe(true);
    expect(await on({ ...block, url: "value:https://bitsin.example/ingest" }, envWith(""))).toBe(true);
  });
});

describe("who is offered it", () => {
  let context: BitsinGateContext;
  let owners: Map<string, string>;
  beforeEach(() => {
    owners = new Map();
    context = {
      config: () => ({ bitsin: block }),
      token: TOKEN,
      secrets: envWith("BITSIN_INGEST_URL=https://bitsin.example/ingest\nBITSIN_INGEST_SECRET=fixture\n"),
      whois: async (ip) => (owners.has(ip) ? { machine: "m", user: owners.get(ip)! } : null),
    };
  });
  const relayed = (login: string, extra: Record<string, string> = {}) => ({
    ip: "127.0.0.1",
    headers: { "x-forwarded-for": PEER, "tailscale-user-login": login, ...extra },
  });

  it("offers the token holder, as the first reader", async () => {
    const access = await bitsinAccess({ ip: "127.0.0.1", headers: { authorization: `Bearer ${TOKEN}` } }, context);
    expect(access).toEqual({ allowed: true, readerEmail: OWNER, how: "token" });
  });

  it("offers a listed tailnet login, as itself, whatever its case", async () => {
    expect(await bitsinAccess(relayed("Owner@Example.com"), context)).toEqual({ allowed: true, readerEmail: OWNER, how: "tailnet" });
    owners.set(PEER, OWNER);
    expect(await bitsinAccess({ ip: PEER, headers: {} }, context)).toMatchObject({ allowed: true, how: "tailnet" });
  });

  it("does not offer an unlisted login, a wrong token, a spoofed header, or a via cookie alone", async () => {
    expect(await bitsinAccess(relayed(OTHER), context)).toEqual({ allowed: false, why: "not_reader" });
    expect(await bitsinAccess({ ip: "127.0.0.1", headers: { authorization: "Bearer not-it" } }, context)).toMatchObject({ allowed: false });
    owners.set(PEER, OTHER);
    expect(await bitsinAccess({ ip: PEER, headers: { "tailscale-user-login": OWNER } }, context)).toMatchObject({ allowed: false });
    expect(await bitsinAccess({ ip: "127.0.0.1", headers: { cookie: "onebrowser_via=anything" } }, context)).toMatchObject({ allowed: false });
  });

  it("offers nobody while the mode is off or the list is empty, the token holder included", async () => {
    const bearer = { ip: "127.0.0.1", headers: { authorization: `Bearer ${TOKEN}` } };
    expect(await bitsinAccess(bearer, { ...context, config: () => ({ bitsin: null }) })).toEqual({ allowed: false, why: "off" });
    expect(await bitsinAccess(bearer, { ...context, config: () => ({ bitsin: { ...block, readers: [] } }) })).toEqual({
      allowed: false,
      why: "not_reader",
    });
  });
});

describe("bitsinOpenFor, the front page's question", () => {
  it("answers from the gate the daemon's app registered, for the request in hand", async () => {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.bitsin = block)));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({
      config: configStore.current.config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      secrets: envWith("BITSIN_INGEST_URL=https://bitsin.example/ingest\n"),
      whois: async () => null,
    });
    // A route of the test's own, outside the hook, standing in for /api/front.
    app.get("/test/bitsin-open", async (request) => ({ open: await bitsinOpenFor(request) }));
    await app.ready();
    try {
      const ask = async (headers: Record<string, string>) =>
        (await app.inject({ method: "GET", url: "/test/bitsin-open", headers })).json().open;
      expect(await ask({ authorization: `Bearer ${TOKEN}` })).toBe(true);
      expect(await ask({ "x-forwarded-for": PEER, "tailscale-user-login": OWNER })).toBe(true);
      expect(await ask({ "x-forwarded-for": PEER, "tailscale-user-login": OTHER })).toBe(false);
      expect(await ask({})).toBe(false);
    } finally {
      await app.close();
      store.close();
    }
  });
});
