/**
 * The Resolved button on a hand-off's own challenge and POST /handoff/done are one act, and both end on the hand-off's own
 * probe (6 December 2026): washingtonpost and theatlantic were closed as `human` while the probe said login_required.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const probe = vi.hoisted(() => ({ result: "ok" }));
vi.mock("../src/keepalive/index.ts", async (original) => ({
  ...(await original<typeof import("../src/keepalive/index.ts")>()),
  runKeepalive: async () => ({ result: probe.result }),
}));

const TOKEN = "test-token-exampleccccccccccccccccc";
let registry: Registry;
let store: Store;
let app: ReturnType<typeof buildApp>;

beforeEach(async () => {
  probe.result = "ok";
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  const fake = {
    profile: registry.profile("nytimes"),
    state: "running",
    pid: 100,
    memMb: 10,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
    async start() {},
    async stop() {},
  };
  registry.attach(fake as unknown as ChromeSupervisor);
  app = buildApp({
    logger: pino({ level: "silent" }),
    configStore: { current: { config: registry.config } } as never,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    whois: async () => null,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  store.close();
});

/** The owner holds nytimes' browser, and the hand-off's own login challenge is open. */
function handOff(): string {
  registry.setHandoff("nytimes", { pid: 1, startedAt: "x", url: "https://x.test/login", running: () => true, quit: async () => "quit" } as never);
  return registry.raiseChallenge({ profile: "nytimes", kind: "login", url: "https://x.test/login", title: "Sign in", reason: "r", during: "operator" }).id;
}

const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: "POST", url, headers: { authorization: `Bearer ${TOKEN}` }, payload: payload as never });

describe("Done on a hand-off's challenge", () => {
  it("leaves it open when the probe says login_required", async () => {
    const id = handOff();
    probe.result = "login_required";
    const res = await post(`/api/challenges/${id}/resolve`, { resolution: "human" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ challenge_id: id, left_open: true, handoff: { auth: "login_required", left_open: [id] } });
    expect(store.openChallenges("nytimes").map((c) => c.id)).toEqual([id]);
    expect(registry.handoff("nytimes")).toBeFalsy();
  });

  it("closes it as human when the probe says ok", async () => {
    const id = handOff();
    const res = await post(`/api/challenges/${id}/resolve`, { resolution: "human" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ challenge_id: id, handoff: { auth: "ok" } });
    expect(store.challenge(id)).toMatchObject({ resolution: "human" });
    expect(store.openChallenges("nytimes")).toEqual([]);
  });

  it("records an abandon as abandoned, whatever the probe says", async () => {
    const id = handOff();
    probe.result = "login_required";
    const res = await post(`/api/challenges/${id}/resolve`, { resolution: "abandoned" });
    expect(res.statusCode).toBe(200);
    expect(store.challenge(id)).toMatchObject({ resolution: "abandoned" });
  });

  it("is the same answer on /handoff/done", async () => {
    const id = handOff();
    probe.result = "login_required";
    const res = await post("/api/profiles/nytimes/handoff/done");
    expect(res.json()).toMatchObject({ auth: "login_required", left_open: [id] });
    expect(store.openChallenges("nytimes").map((c) => c.id)).toEqual([id]);
  });
});
