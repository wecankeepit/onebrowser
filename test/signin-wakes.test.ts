/**
 * Sign in on a sleeping profile (23 December 2026): the route asked for the profile's browser without waking it, so every sleeping card answered
 * `profile_unavailable`. On a standby all of them sleep. A profile the owner stopped stays stopped.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-exampleccccccccccccccccc";
const URL = "https://myaccount.nytimes.com/auth/login";
let registry: Registry;
let store: Store;
let app: ReturnType<typeof buildApp>;
let starts: number;

beforeEach(async () => {
  starts = 0;
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  // A tab already on the sign-in page, so nothing has to be opened.
  const tab = { isClosed: () => false, url: () => URL };
  const browser = { isConnected: () => true, contexts: () => [{ pages: () => [tab] }] };
  const fake = {
    profile: registry.profile("nytimes"),
    state: "running",
    pid: 100 as number | null,
    memMb: 10,
    browser: browser as unknown,
    crashLooped: false,
    on() {},
    async start() {
      starts += 1;
      Object.assign(fake, { state: "running", browser });
    },
    async stop() {
      Object.assign(fake, { state: "stopped", browser: null });
    },
  };
  registry.attach(fake as unknown as ChromeSupervisor);
  app = buildApp({ logger: pino({ level: "silent" }), configStore: { current: { config: registry.config } } as never, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  store.close();
});

const press = () => app.inject({ method: "POST", url: "/api/profiles/nytimes/signin", headers: { authorization: `Bearer ${TOKEN}` }, payload: { url: URL } });

describe("Sign in", () => {
  it("wakes a sleeping profile and raises his sign-in", async () => {
    await registry.sleepProfile("nytimes");
    expect(registry.isSleeping("nytimes")).toBe(true);
    const res = await press();
    expect(res.statusCode).toBe(200);
    expect(starts).toBe(1);
    expect(store.openChallenges("nytimes").map((c) => c.kind)).toEqual(["login"]);
  });

  it("leaves a profile he stopped stopped", async () => {
    await registry.stopProfileForOperator("nytimes");
    const res = await press();
    expect(res.statusCode).toBe(503);
    expect(starts).toBe(0);
    expect(store.openChallenges("nytimes")).toEqual([]);
  });
});
