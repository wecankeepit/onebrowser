/**
 * POST /api/profiles/:id/wake (plan 9ec7901 (c)): ensureAwake over HTTP, for scripts/capture-page.mjs, which drives a
 * profile's Chrome over its debugging port and so cannot be woken by a request of its own. Sent as the script sends it:
 * a POST with no body.
 */
import { afterEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { buildApp } from "../src/api/server.ts";
import { stopProfile } from "../src/api/actions.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-exampleaaaaaaaaaaaaaaaaa";
let dir: string | null = null;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function appWithSleepingAnon() {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-wake-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(file, configYaml());
  const configStore = new ConfigStore(file);
  await configStore.load();
  const registry = new Registry({
    config: configStore.current.config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  let running = false;
  registry.attach({
    profile: registry.anon,
    get state() {
      return running ? "running" : "stopped";
    },
    pid: null,
    memMb: null,
    get browser() {
      return running ? { isConnected: () => true } : null;
    },
    crashLooped: false,
    on() {},
    async stop() {
      running = false;
    },
    async start() {
      running = true;
    },
  } as unknown as ChromeSupervisor);
  const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date() });
  await app.ready();
  const wake = (id: string, token: string | null = TOKEN) =>
    app.inject({ method: "POST", url: `/api/profiles/${id}/wake`, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { app, registry, wake, running: () => running };
}

describe("waking a profile over HTTP", () => {
  it("wakes a sleeping anon and says so", async () => {
    const { app, wake, running } = await appWithSleepingAnon();
    const response = await wake("anon");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ profile: "anon", awake: true });
    expect(running()).toBe(true);
    await app.close();
  });

  it("does not wake a profile the owner stopped", async () => {
    const { app, registry, wake, running } = await appWithSleepingAnon();
    await stopProfile(registry, "anon");
    const response = await wake("anon");
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "profile_unavailable", profile: "anon" });
    expect(response.json().detail).toContain("stopped by the owner");
    expect(running()).toBe(false);
    await app.close();
  });

  it("404s for a profile that does not exist, and needs the token", async () => {
    const { app, wake } = await appWithSleepingAnon();
    expect((await wake("nosuch")).statusCode).toBe(404);
    expect((await wake("anon", null)).statusCode).toBe(401);
    await app.close();
  });
});
