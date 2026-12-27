/**
 * bmoreTGIF's runtime, M40 (23 October 2026): the weekend an assembly is for,
 * the Friday schedule and its catch-up, the run rows, and the two routes
 * behind the real auth hook. The assembly is a stub: worker two's
 * `assemble(weekend)` is tested with their pieces.
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner, startedByFrom, type Assemble, type BmoretgifSchedule } from "../src/bmoretgif/runner.ts";
import { weekendFor } from "../src/bmoretgif/weekend.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TZ = "America/New_York";
/** A moment by its New York wall clock in October 2026 (EDT, UTC−4). */
const ny = (day: string, hhmm = "12:00") => new Date(`${day}T${hhmm}:00-04:00`);

function registryOver(store = new Store(":memory:")) {
  return new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

// weekendFor is worker two's (src/bmoretgif/weekend.ts); these pin what the runner relies on.
describe("the weekend an assembly is for", () => {
  it("is the coming one from Monday to Thursday, and the one in progress from Friday to Sunday", () => {
    const coming = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
    for (const day of ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25"]) {
      expect(weekendFor(ny(day), TZ), day).toEqual(coming);
    }
    expect(weekendFor(ny("2026-10-26"), TZ)).toEqual({ fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" });
  });

  it("reads the day in the block's time zone, not UTC", () => {
    // Thursday 22:30 in New York is already Friday in UTC; Sunday 23:30 is Monday.
    expect(weekendFor(ny("2026-10-22", "22:30"), TZ).fri).toBe("2026-10-23");
    expect(weekendFor(ny("2026-10-25", "23:30"), TZ).fri).toBe("2026-10-23");
    // And across the clocks going back (1 November): Sunday is still that weekend's.
    expect(weekendFor(new Date("2026-11-01T23:30:00-05:00"), TZ)).toEqual({ fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" });
  });
});

describe("on demand only (plan 40e2dc3)", () => {
  it("schedules nothing at start: no tick, no catch-up, whatever the block says", async () => {
    const calls: string[] = [];
    const registry = registryOver();
    const runner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
      assemble: async (weekend) => (calls.push(weekend.fri), { counts: {} }),
      now: () => ny("2026-10-23", "04:00"),
    });
    const timers = vi.spyOn(globalThis, "setInterval");
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    try {
      runner.start();
      expect(timers).not.toHaveBeenCalled();
      expect(timeouts).not.toHaveBeenCalled();
    } finally {
      timers.mockRestore();
      timeouts.mockRestore();
      runner.stop();
    }
    expect(calls).toEqual([]);
    expect("tick" in runner || "catchUp" in runner).toBe(false);
  });

  it("tells the assembly the make's options and keeps the stage it reports", async () => {
    const registry = registryOver();
    const stages: unknown[] = [];
    let runner!: BmoretgifRunner;
    runner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: false, hour: 4, timezone: TZ }),
      assemble: async (_weekend, options) => {
        expect(options).toMatchObject({ sources: null, pictures: "now", draft: null });
        expect(options).not.toHaveProperty("fresh");
        options!.progress!("read", 0, 13);
        stages.push(runner.status.stage);
        options!.progress!("compose", 40, 137);
        stages.push(runner.status.stage);
        options!.progress!("lay out");
        stages.push(runner.status.stage);
        return { counts: {} };
      },
      now: () => ny("2026-10-24", "09:00"),
    });
    // The schedule's `enabled: false` no longer matters: a make runs on demand.
    expect(runner.status.stage).toBeNull();
    await runner.run("assemble");
    expect(stages).toEqual([
      { name: "read", done: 0, total: 13 },
      { name: "compose", done: 40, total: 137 },
      { name: "lay out", done: null, total: null },
    ]);
    expect(runner.status).toMatchObject({ running: false, stage: null });
  });
});

describe("a run", () => {
  it("records the weekend, why, the counts and an event, and ends ok", async () => {
    const registry = registryOver();
    const runner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
      assemble: async () => ({ counts: { sources: 13, listings: 120, happenings: 41 } }),
      now: () => ny("2026-10-23", "04:00"),
    });
    expect(await runner.run("schedule")).toEqual({ started: true, friday: "2026-10-23", runId: 1 });
    expect(registry.store.latestBmoretgifRun("2026-10-23")).toMatchObject({
      state: "ok",
      why: "schedule",
      counts: { sources: 13, listings: 120, happenings: 41 },
      doc_url: null,
    });
    const event = registry.store.recentEvents(10).find((e) => e.type === "bmoretgif.assembled")!;
    expect(event.msg).toMatch(/^2026-10-23 \(schedule\): 13 sources, 120 listings, 41 happenings, \d+ s$/);
  });

  it("keeps who started it (plan 3d9f028), the manager's when unsaid, and says so while it goes; a hold too", async () => {
    const registry = registryOver();
    let seen: unknown = null;
    const runner: BmoretgifRunner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
      assemble: async () => ((seen = runner.status.startedBy), { counts: {} }),
      now: () => ny("2026-10-21"),
    });
    await runner.run("assemble");
    expect(seen).toBe("manager");
    expect(registry.store.latestBmoretgifRun()).toMatchObject({ id: 1, started_by: "manager" });
    await runner.run("twin", { startedBy: "operator:twin" });
    expect(seen).toBe("operator:twin");
    expect(registry.store.latestBmoretgifRun()).toMatchObject({ id: 2, started_by: "operator:twin" });
    expect(runner.status.startedBy).toBeNull();
    const held = runner.hold("preview", "2026-10-23", async () => void (seen = runner.status.startedBy), "lay out", "operator:page");
    expect(held.started).toBe(true);
    await (held as { done: Promise<void> }).done;
    expect(seen).toBe("operator:page");
    expect(startedByFrom(undefined)).toEqual({ startedBy: "manager" });
    expect(startedByFrom("operator:twin")).toEqual({ startedBy: "operator:twin" });
    expect(startedByFrom(7)).toEqual({ error: '"by" must be one of "manager", "operator:page", "operator:twin"' });
  });

  it("ends failed with the reason when the assembly throws, and lets the next run start", async () => {
    const registry = registryOver();
    let fail = true;
    const runner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
      assemble: async () => {
        if (fail) throw new Error("the model answered nothing");
        return { counts: {} };
      },
      now: () => ny("2026-10-21"),
    });
    await runner.run("assemble");
    expect(registry.store.latestBmoretgifRun()).toMatchObject({ friday: "2026-10-23", state: "failed", reason: "the model answered nothing" });
    expect(registry.store.recentEvents(10).some((e) => e.type === "bmoretgif.failed")).toBe(true);
    fail = false;
    expect((await runner.run("assemble")).started).toBe(true);
  });

  it("is one at a time", async () => {
    let release!: () => void;
    const registry = registryOver();
    const runner = new BmoretgifRunner({
      registry,
      schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
      assemble: () => new Promise((resolve) => (release = () => resolve({ counts: {} }))),
      now: () => ny("2026-10-21"),
    });
    const first = runner.run("assemble");
    await new Promise((r) => setTimeout(r, 0));
    expect(runner.status).toMatchObject({ running: true, friday: "2026-10-23", why: "assemble" });
    expect(await runner.run("schedule")).toEqual({ started: false, friday: "2026-10-23" });
    release();
    await first;
    expect(runner.status.running).toBe(false);
  });

  it("marks a run the last daemon left running as abandoned, at start", () => {
    const store = new Store(":memory:");
    store.startBmoretgifRun("2026-10-23", "schedule");
    const registry = registryOver(store);
    const runner = new BmoretgifRunner({ registry, schedule: () => null, assemble: async () => ({ counts: {} }) });
    runner.start();
    runner.stop();
    expect(store.latestBmoretgifRun()).toMatchObject({ state: "abandoned", reason: "the daemon stopped during the run" });
  });

  it("keeps where a source's listings were last found, for the locator", () => {
    const store = new Store(":memory:");
    expect(store.bmoretgifSourceNav("bmoreart")).toBeNull();
    store.setBmoretgifSourceNav("bmoreart", "https://bmoreart.com/events", '{"links":40}');
    store.setBmoretgifSourceNav("bmoreart", "https://bmoreart.com/events?page=2", '{"links":38}');
    expect(store.bmoretgifSourceNav("bmoreart")).toMatchObject({ url: "https://bmoreart.com/events?page=2", signature: '{"links":38}' });
  });
});

describe("the routes, behind the hook", () => {
  const TOKEN = "test-token-examplettttttttttttttttt";
  let dir: string;
  let dataDir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let release: (() => void) | null = null;
  const assemble: Assemble = () => new Promise((resolve) => (release = () => resolve({ counts: { happenings: 2 } })));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-routes-"));
    dataDir = join(dir, "bmoretgif");
    mkdirSync(join(dataDir, "2026-10-23"), { recursive: true });
    writeFileSync(join(dataDir, "2026-10-23", "issue.json"), JSON.stringify({ weekend: { fri: "2026-10-23" }, happenings: [{ id: "h1" }] }));
    mkdirSync(join(dataDir, "2026-10-23", "images"));
    writeFileSync(join(dataDir, "2026-10-23", "images", "h1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    writeFileSync(join(dir, "outside.jpg"), Buffer.from([0xff, 0xd8, 0xff, 9]));
    symlinkSync(join(dir, "outside.jpg"), join(dataDir, "2026-10-23", "images", "escape.jpg"));
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(
      configFile,
      configYaml((doc: any) => {
        doc.readers = ["reader@example.com"];
        doc.daemon.ui_identity = { tailscale_user: "owner@example.com" };
      }),
    );
    const configStore = new ConfigStore(configFile);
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
    const schedule = () => ({ enabled: true, hour: 4, timezone: TZ });
    const runner = new BmoretgifRunner({ registry, schedule, assemble, now: () => ny("2026-10-21") });
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir: dataDir },
    });
    await app.ready();
  });
  afterAll(async () => {
    release?.();
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };
  const owner = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "owner@example.com" };

  it("assembles on the owner's word, once at a time, and refuses a reader", async () => {
    forgetIdentities();
    expect((await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: reader })).statusCode).toBe(401);
    const started = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ started: true, weekend: { fri: "2026-10-23" } });
    const again = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "running" });
    release!();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("answers the weekend, the latest run and its issue, to the owner and to a reader", async () => {
    for (const headers of [bearer, reader]) {
      forgetIdentities();
      const response = await app.inject({ method: "GET", url: "/api/bmoretgif", headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        enabled: true,
        hour: 4,
        weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
        status: { running: false },
        latest: { friday: "2026-10-23", state: "ok", counts: { happenings: 2 } },
        issue: { happenings: [{ id: "h1" }] },
      });
    }
    expect((await app.inject({ method: "GET", url: "/api/bmoretgif" })).statusCode).toBe(401);
  });

  it("says who started a make (plan 3d9f028): the body's by, the manager's when it says none, and nothing else", async () => {
    forgetIdentities();
    const json = { ...bearer, "content-type": "application/json" };
    const bad = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: json, payload: { by: "operator" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe('"by" must be one of "manager", "operator:page", "operator:twin"');
    const before = (await app.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json();
    // The make before, a token call with no body, was the manager's.
    expect(before.latest.started_by).toBe("manager");
    expect(before.issueRun.startedBy).toBe("manager");
    const started = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: json, payload: { by: "operator:page" } });
    expect(started.statusCode).toBe(202);
    const running = (await app.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json();
    expect(running.status).toMatchObject({ running: true, startedBy: "operator:page" });
    release!();
    await new Promise((r) => setTimeout(r, 0));
    const after = (await app.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json();
    expect(after.status).toMatchObject({ running: false, startedBy: null });
    expect(after.latest).toMatchObject({ state: "ok", started_by: "operator:page" });
    expect(after.issueRun.startedBy).toBe("operator:page");
  });

  it("says whether the asker is the owner: the token or the owner's own identity, not a reader", async () => {
    for (const [headers, expected] of [
      [bearer, true],
      [owner, true],
      [reader, false],
    ] as const) {
      forgetIdentities();
      const response = await app.inject({ method: "GET", url: "/api/bmoretgif", headers });
      expect(response.json().operator, JSON.stringify(headers)).toBe(expected);
    }
  });

  it("serves a weekend's picture by id, to the owner and to a reader, and nothing else", async () => {
    for (const headers of [bearer, reader]) {
      forgetIdentities();
      const response = await app.inject({ method: "GET", url: "/api/bmoretgif/images/2026-10-23/h1.jpg", headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("image/jpeg");
      expect(response.rawPayload).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    }
    for (const url of [
      "/api/bmoretgif/images/2026-10-23/H1.jpg",
      "/api/bmoretgif/images/2026-10-23/nope.jpg",
      "/api/bmoretgif/images/2026-10-23/escape.jpg",
      "/api/bmoretgif/images/2026-10-23/..%2Fissue.json",
      "/api/bmoretgif/images/2026-10-23/h1.png",
      "/api/bmoretgif/images/26-10-23/h1.jpg",
    ]) {
      expect((await app.inject({ method: "GET", url, headers: bearer })).statusCode, url).toBe(404);
    }
    // Readers reach the exact shape only; anything else under it is the token's.
    forgetIdentities();
    expect((await app.inject({ method: "GET", url: "/api/bmoretgif/images/2026-10-23/..%2Fissue.json", headers: reader })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/bmoretgif/images/2026-10-23/h1.jpg" })).statusCode).toBe(401);
  });
});

describe("the bmoretgif block", () => {
  const withBlock = (block: Record<string, unknown>) => configYaml((doc: any) => (doc.bmoretgif = block));

  it("is absent by default, and off with its defaults when present", () => {
    expect(parseConfig(configYaml()).bmoretgif).toBeNull();
    expect(parseConfig(withBlock({})).bmoretgif).toEqual({
      enabled: false,
      hour: 4,
      timezone: "America/New_York",
      model: "gemini-2.5-flash",
      folder: "bmoreTGIF issues",
      site: { name: "bmoreTGIF" },
      geocoder: "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress",
      places_key: "env:MAPS_API_KEY",
      models: {},
      newsletters: [],
      sources: [],
    });
  });

  it("refuses a bad hour, an unknown time zone, a literal bridge secret and an unknown key", () => {
    for (const block of [{ hour: 24 }, { timezone: "Mars/Olympus" }, { bridge_secret: "a-xxxxral" }, { extra: 1 }]) {
      expect(() => parseConfig(withBlock(block)), JSON.stringify(block)).toThrow();
    }
  });

  it("composes worker two's sources and asks their rules of the profiles", () => {
    const ok = parseConfig(
      withBlock({ sources: [{ id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page" }] }),
    );
    expect(ok.bmoretgif!.sources).toHaveLength(1);
    expect(() =>
      parseConfig(withBlock({ sources: [{ id: "x", label: "X", profile: "nobody", url: "https://x.example/", kind: "page" }] })),
    ).toThrow(/names profile "nobody"/);
  });

  it("lists the Places key among the daemon's secrets, by name; Google's token is gog's, never in .env", async () => {
    const { daemonSecretRefs } = await import("../src/api/server.ts");
    const config = parseConfig(withBlock({}));
    expect(daemonSecretRefs(config)).toEqual([{ owner: "bmoretgif", ref: "env:MAPS_API_KEY" }]);
  });
});

describe("the locator's memory, over the store", () => {
  it("implements worker two's SourceNav, surviving a new store handle on the same file", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmoretgif-nav-"));
    try {
      const file = join(dir, "store.sqlite");
      const first = new Store(file);
      expect(first.bmoretgifNav().get("bmoreart")).toBeNull();
      first.bmoretgifNav().set("bmoreart", { url: "https://bmoreart.com/events", signature: { links: 40, dated: 12 } as never, lastOk: "2026-10-23T08:01:00.000Z" });
      first.close();
      const second = new Store(file);
      expect(second.bmoretgifNav().get("bmoreart")).toEqual({ url: "https://bmoreart.com/events", signature: { links: 40, dated: 12 }, lastOk: "2026-10-23T08:01:00.000Z" });
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
