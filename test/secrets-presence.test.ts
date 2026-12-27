/**
 * `GET /api/secrets/presence`: which referenced `.env` keys are there — names
 * and booleans, and under no circumstance a value.
 *
 * The fixture `.env` holds values chosen to be findable, and the one assertion
 * that matters is that none of them appears anywhere in the response body,
 * whatever state the file is in.
 */
import { chmod, copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-examplebbbbbbbbbbbbbbbbb";

/** Values nobody could mistake for anything else, so a leak is a string match. */
const VALUES = {
  PGCMLS_CARD: "zz-card-4417-leak-canary",
  PGCMLS_PASSWORD: "zz-pw-xxxx-canary-Q9",
  VERGE_EMAIL: "zz-verge@leak-canary.test",
  VERGE_PASSWORD: "zz-xxxxe-pw-leak-canary",
};

let dir: string;
let envFile: string;
let app: ReturnType<typeof buildApp>;

async function get(token: string | null = TOKEN) {
  return app.inject({
    method: "GET",
    url: "/api/secrets/presence",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-presence-"));
  const configFile = join(dir, "profiles.yaml");
  await copyFile("config/profiles.example.yaml", configFile);
  envFile = join(dir, ".env");
  await writeFile(
    envFile,
    Object.entries(VALUES).map(([k, v]) => `${k}=${v}`).join("\n") +
      // Referenced by the example config but written empty: a line waiting to be filled.
      "\nATLANTIC_EMAIL=\n",
  );
  await chmod(envFile, 0o600);

  const configStore = new ConfigStore(configFile);
  await configStore.load();
  const registry = new Registry({
    config: configStore.current.config,
    store: new Store(":memory:"),
    version: "0.1.0",
    build: "test",
    startedAt: new Date("2026-09-29T12:00:00Z"),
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
    startedAt: new Date("2026-09-29T12:00:00Z"),
    secrets: new SecretResolver({ envFile }),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

function expectNoValue(body: string): void {
  for (const [name, value] of Object.entries(VALUES)) {
    // Compared as a boolean, so a failure cannot print the value it found.
    expect(body.includes(value), `the value of ${name} is in the response`).toBe(false);
  }
}

describe("GET /api/secrets/presence", () => {
  it("names every env: key the config references, says which are present, and nothing more", async () => {
    const response = await get();
    expect(response.statusCode).toBe(200);
    expectNoValue(response.body);

    const document = response.json() as {
      env_file: string;
      keys: { name: string; present: boolean; profiles: string[] }[];
    };
    expect(document.env_file).toBe("ok");
    const byName = Object.fromEntries(document.keys.map((k) => [k.name, k]));
    expect(byName["PGCMLS_CARD"]).toEqual({ name: "PGCMLS_CARD", present: true, profiles: ["pgcmls"] });
    expect(byName["VERGE_PASSWORD"]?.present).toBe(true);
    // Referenced and absent, and referenced but empty: both are "not yet".
    expect(byName["LINKEDIN_PASSWORD"]?.present).toBe(false);
    expect(byName["ATLANTIC_EMAIL"]?.present).toBe(false);
    // Every entry is exactly a name, a boolean and the profiles; no room for a value.
    for (const key of document.keys) {
      expect(Object.keys(key).sort()).toEqual(["name", "present", "profiles"]);
      expect(key.name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    }
  });

  it("is behind the bearer token like every other /api route", async () => {
    expect((await get(null)).statusCode).toBe(401);
    expect((await get("wrong-token-cccccccccccccccccccccc")).statusCode).toBe(401);
  });

  it("says the file is unsafe when others can read it, and still gives no value", async () => {
    await chmod(envFile, 0o644);
    try {
      const response = await get();
      expect(response.json().env_file).toBe("unsafe");
      expectNoValue(response.body);
    } finally {
      await chmod(envFile, 0o600);
    }
  });

  it("says the file is missing, and every key absent, when there is no .env", async () => {
    await rm(envFile);
    try {
      const response = await get();
      const document = response.json() as { env_file: string; keys: { present: boolean }[] };
      expect(document.env_file).toBe("missing");
      expect(document.keys.every((k) => k.present === false)).toBe(true);
    } finally {
      await writeFile(envFile, Object.entries(VALUES).map(([k, v]) => `${k}=${v}`).join("\n"));
      await chmod(envFile, 0o600);
    }
  });
});
