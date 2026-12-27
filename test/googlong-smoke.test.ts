/**
 * The smoke path: the daemon writing one request into its own collection and
 * waiting for its own listener to answer it.
 *
 * This is the only route in the daemon that is a self-test, so what it must not
 * do is pass when the transport is broken. The round trip here goes through the
 * real worker — watch, claim, handle, finish — against the in-memory store, so
 * a change that severs any link in that chain fails here rather than in the one
 * manual run against a real project.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { stringify } from "yaml";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { startConsumers, startGooglong, type StartedConsumer, type StartedConsumers } from "../src/consumers/googlong/index.ts";
import { watchWithRetry } from "../src/consumers/googlong/firestore.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE } from "./helpers.ts";

await loadEngines();
const TOKEN = "test-xxxxn";
const logger = pino({ level: "silent" });

/** A config with a googlong block, on or off. */
function withGooglong(enabled: boolean): string {
  const doc = baseConfig();
  (doc as Record<string, unknown>)["consumers"] = {
    googlong: {
      enabled,
      project_id: "googlong",
      credentials: "file:/nowhere/googlong-sa.json",
      collection: "onebrowser/v1/requests",
    },
  };
  return stringify(doc);
}

async function harness(yamlText: string, consumer: () => StartedConsumer | null, consumers?: () => StartedConsumers | null) {
  const dir = await mkdtemp(join(tmpdir(), "onebrowser-smoke-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(file, yamlText);
  const configStore = new ConfigStore(file);
  await configStore.load();
  const registry = new Registry({
    config: configStore.current.config,
    store: new Store(":memory:"),
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  const app = buildApp({
    logger,
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    // Card v1: the server reaches consumers by name; this one is googlong's.
    consumers: consumers ?? (() => ({ get: (name: string) => (name === "googlong" ? consumer() : null), states: () => [], leave: async () => undefined, stop: () => undefined })),
  });
  await app.ready();
  return {
    app,
    registry,
    config: configStore.current.config,
    async close() {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const post = (app: Awaited<ReturnType<typeof harness>>["app"]) =>
  app.inject({
    method: "POST",
    url: "/api/consumers/googlong/smoke",
    headers: { authorization: `Bearer ${TOKEN}` },
  });

describe("a round trip the daemon asks itself for", () => {
  let started: StartedConsumer | null = null;
  let store: FakeRequestStore;
  let harnessed: Awaited<ReturnType<typeof harness>>;

  beforeAll(async () => {
    store = new FakeRequestStore();
    harnessed = await harness(withGooglong(true), () => started);
    started = await startGooglong({
      registry: harnessed.registry,
      config: harnessed.config,
      logger,
      version: "1.1.0",
      store,
    });
  });

  afterAll(async () => {
    started?.stop();
    await harnessed.close();
  });

  it("starts, because the config block is there and enabled is true", () => {
    expect(started).not.toBeNull();
  });

  it("gets its own health answer back, through the real claim and write-back", async () => {
    const result = await started!.smoke();

    expect(result.route).toBe("health");
    expect((result.response as { ok: boolean }).ok).toBe(true);
    expect(result.round_trip_ms).toBeGreaterThanOrEqual(0);

    // The document went in as googlong's would, and came out answered.
    const document = store.documents.get(result.request_id);
    expect(document?.status).toBe("done");
    expect(document?.route).toBe("health");
  });

  it("writes an expireAt the TTL policy will honour, not a string", async () => {
    const result = await started!.smoke();
    const expireAt = store.documents.get(result.request_id)?.expireAt;

    // A string here means the document lives forever, quietly.
    expect(typeof expireAt).not.toBe("string");
    expect(expireAt).toBeInstanceOf(Date);
  });

  it("leaves the request in place, because the daemon never deletes", async () => {
    const result = await started!.smoke();
    expect(store.documents.has(result.request_id)).toBe(true);
  });

  it("answers the route with the timings and the envelope", async () => {
    const response = await post(harnessed.app);
    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.route).toBe("health");
    expect(body.response.ok).toBe(true);
    expect(typeof body.round_trip_ms).toBe("number");
    expect(typeof body.work_ms).toBe("number");
  });

  it("needs the owner token like everything else", async () => {
    const response = await harnessed.app.inject({
      method: "POST",
      url: "/api/consumers/googlong/smoke",
    });
    expect(response.statusCode).toBe(401);
  });
});

describe("when there is nothing to smoke", () => {
  it("says the consumer is not configured", async () => {
    const h = await harness(stringify(baseConfig()), () => null);
    const response = await post(h.app);

    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("not_configured");
    await h.close();
  });

  it("says enabled is false rather than pretending to try", async () => {
    const h = await harness(withGooglong(false), () => null);
    const response = await post(h.app);

    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("not_enabled");
    await h.close();
  });

  it("distinguishes enabled-but-not-running from switched off", async () => {
    // Enabled in the config, but the consumer never started: the credential was
    // missing, or starting threw. Those are different problems from a switch.
    const h = await harness(withGooglong(true), () => null);
    const response = await post(h.app);

    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("not_running");
    await h.close();
  });
});

describe("a listener that does not see its own writes", () => {
  it("gives up with a message saying so, rather than hanging", async () => {
    const store = new FakeRequestStore();
    const h = await harness(withGooglong(true), () => null);
    const started = await startGooglong({
      registry: h.registry,
      config: h.config,
      logger,
      version: "1.1.0",
      store,
    });

    // The listener stops, so the submitted document is never picked up — which
    // is exactly what a broken credential or a wrong collection looks like.
    started!.stop();

    await expect(started!.smoke(150)).rejects.toThrow(/no answer in/);
    // Nobody took it, or that couldn't be told: said as before. Taken by another computer: no fault of this one's.
    for (const [pending, said] of [[true, /not seeing its own writes/], [null, /not seeing its own writes/], [false, /another computer on this queue may have answered it \(its events name smoke_/]] as const) {
      Object.assign(store, { isPending: async () => pending });
      await expect(started!.smoke(50)).rejects.toThrow(said);
    }
    await h.close();
  });
});

describe("the credential", () => {
  it("is not named in a successful answer, or in a refusal", async () => {
    const store = new FakeRequestStore();
    let started: StartedConsumer | null = null;
    const h = await harness(withGooglong(true), () => started);
    started = await startGooglong({
      registry: h.registry,
      config: h.config,
      logger,
      version: "1.1.0",
      store,
    });

    const answered = await post(h.app);
    expect(answered.statusCode).toBe(200);

    // The config names a path; nothing that leaves the daemon should.
    for (const body of [answered.body, (await post(h.app)).body]) {
      expect(body).not.toContain("googlong-sa");
      expect(body).not.toContain("/nowhere");
    }

    started?.stop();
    await h.close();
  });
});

/**
 * The listener dying is not hypothetical: the first real request after the
 * owner enabled the consumer arrived while the composite index the query
 * needs was still building, so Firestore returned FAILED_PRECONDITION and the
 * listener ended. The daemon went on reporting a started consumer.
 *
 * These drive the retry through a stand-in for onSnapshot rather than through
 * Firestore, because what needs proving is the reaction, not the client.
 */
describe("a listener that dies the way the real one did", () => {
  /** The shape of Firestore's onSnapshot: fires, or hands back an error. */
  function watcher() {
    const calls: Array<{ onError: (error: Error) => void }> = [];
    let stopped = 0;
    return {
      calls,
      get stopped() {
        return stopped;
      },
      subscribe(onError: (error: Error) => void) {
        calls.push({ onError });
        return () => {
          stopped += 1;
        };
      },
    };
  }

  it("subscribes again after an error, rather than staying dead", async () => {
    const w = watcher();
    const seen: Error[] = [];
    const stop = watchWithRetry(w.subscribe, (e) => seen.push(e), 5);

    expect(w.calls).toHaveLength(1);
    w.calls[0]!.onError(new Error("9 FAILED_PRECONDITION: index is building"));

    await new Promise((r) => setTimeout(r, 40));
    expect(w.calls.length).toBeGreaterThan(1);
    expect(seen[0]?.message).toContain("FAILED_PRECONDITION");
    stop();
  });

  it("stops retrying once it is told to stop", async () => {
    const w = watcher();
    const stop = watchWithRetry(w.subscribe, () => {}, 5);

    w.calls[0]!.onError(new Error("dead"));
    stop();

    const after = w.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(w.calls).toHaveLength(after);
  });
});

describe("every queue by its name on the daemon's own routes (card v1)", () => {
  let consumers: StartedConsumers | null = null;
  let harnessed: Awaited<ReturnType<typeof harness>>;
  // Card v2: a store whose (default) read is refused, as a key limited to its database is.
  const vtour = Object.assign(new FakeRequestStore(), { probeDefault: async () => ({ result: "refused" as const }) });

  beforeAll(async () => {
    const doc = baseConfig() as Record<string, unknown>;
    doc["consumers"] = {
      googlong: { enabled: false, project_id: "googlong", credentials: "file:/nowhere/googlong-sa.json" },
      vtour: { enabled: true, project_id: "less-half-baked", credentials: "file:/nowhere/vtour-sa.json", routes: ["health", "videos"], database: "onebrowser" },
    };
    harnessed = await harness(stringify(doc), () => null, () => consumers);
    consumers = await startConsumers({ registry: harnessed.registry, config: harnessed.config, logger, version: "1.1.0", storeFor: (name) => (name === "vtour" ? vtour : undefined) });
  });

  afterAll(async () => {
    consumers?.stop();
    await harnessed.close();
  });

  it("says which consumer is listening", async () => {
    const response = await harnessed.app.inject({ method: "GET", url: "/api/consumers", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json().consumers).toEqual([
      { name: "googlong", state: "off", why: "consumers.googlong.enabled is false" },
      expect.objectContaining({ name: "vtour", state: "listening" }),
    ]);
  });

  it("smokes vtour's queue by its name, and says which block is missing or off", async () => {
    const smoke = (name: string) => harnessed.app.inject({ method: "POST", url: `/api/consumers/${name}/smoke`, headers: { authorization: `Bearer ${TOKEN}` } });
    const ok = await smoke("vtour");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().response).toMatchObject({ ok: true });
    expect(vtour.documents.get(ok.json().request_id)?.status).toBe("done");
    expect((await smoke("googlong")).json()).toMatchObject({ error: "not_enabled", message: "consumers.googlong.enabled is false, so the daemon holds no listener" });
    expect((await smoke("bloomwinnow")).json()).toMatchObject({ error: "not_configured", message: "there is no consumers.bloomwinnow block in the config" });
  });

  it("proves vtour's key is limited to its database, and says googlong's queue has none to prove (card v2)", async () => {
    const scope = (name: string) => harnessed.app.inject({ method: "POST", url: `/api/consumers/${name}/scope`, headers: { authorization: `Bearer ${TOKEN}` } });
    const ok = await scope("vtour");
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ name: "vtour", database: "onebrowser", defaultRead: { result: "refused" }, pass: true });
    expect((await scope("googlong")).json()).toMatchObject({ error: "no_database" });
    expect((await scope("bloomwinnow")).json()).toMatchObject({ error: "not_configured" });
  });

  it("runs a request here as vtour's queue would, its route list applied, and says googlong is not running", async () => {
    const run = (name: string, payload: Record<string, unknown>) =>
      harnessed.app.inject({ method: "POST", url: `/api/consumers/${name}/run`, headers: { authorization: `Bearer ${TOKEN}` }, payload: { purpose: "work", ...payload } });
    expect((await run("vtour", { route: "health", body: {} })).json().envelope).toMatchObject({ ok: true });
    expect((await run("vtour", { route: "search", body: { q: "x" } })).json().envelope).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await run("googlong", { route: "health", body: {} })).statusCode).toBe(503);
  });
});
