/**
 * Card AR1 (24 December 2026): the weekly reset of an `anon` profile (and the one after a breaker trip) stops Chrome and removes the profile folder. It is asked only where this machine holds `anon`,
 * and never while something is running in it: a granted session, a drive, a challenge (`busyForSleep`, the idle sleep's own list) or a page run, which is busy for its whole length, between two sources too.
 * The owner's own press (`trigger: "operator"`) is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { resetProfile } from "../src/api/actions.ts";
import { onBreakerTrip } from "../src/api/search.ts";
import { anonWorking } from "../src/schedule/working.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const logger = pino({ level: "silent" });
const HOUR = 3_600_000;
let registry: Registry;
let resets = 0;
let t0 = Date.parse("2026-12-24T12:00:00Z");

beforeEach(() => {
  t0 = Date.parse("2026-12-24T12:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(t0);
  resets = 0;
  registry = new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  registry.attach({
    profile: registry.anon, state: "running", pid: 1, memMb: 1, browser: { isConnected: () => true }, crashLooped: false, on() {}, async stop() {}, async start() {},
    async reset() {
      resets += 1;
    },
  } as unknown as ChromeSupervisor);
});
afterEach(() => vi.useRealTimers());

const due = () => registry.store.setResetState({ profile: "anon", last_at: null, last_trigger: null, next_at: new Date(Date.now() - 1000).toISOString() });
const tick = () => new MaintenanceScheduler({ registry, logger }).tick();
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** A holds stand-in: whether this machine is the one that uses `anon` now. */
const holds = (mine: { value: boolean }) => registry.setHolds({ useBlocked: () => !mine.value, governs: () => true, held: () => mine.value, usable: () => mine.value, blockedUntil: () => null } as never);
const types = () => registry.status().events.map((e) => e.type);

describe("where this machine holds anon", () => {
  it("H1: a standby keeps the due date and does not stop Chrome; after the take-over the reset runs at the next tick", async () => {
    const scheduler = new MaintenanceScheduler({ registry, logger });
    const mine = { value: false };
    holds(mine);
    due();
    const dueAt = registry.store.resetState("anon").next_at;
    expect((await scheduler.tick()).profiles_reset).toEqual([]);
    later(HOUR / 2);
    expect((await scheduler.tick()).profiles_reset).toEqual([]);
    expect(resets).toBe(0);
    expect(registry.store.resetState("anon").next_at).toBe(dueAt);
    mine.value = true;
    expect((await scheduler.tick()).profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);
    expect(new Date(registry.store.resetState("anon").next_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("H2: with no holds at all (one machine) it is as it was", async () => {
    due();
    expect((await tick()).profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);
  });
});

describe("while something runs in anon", () => {
  it("B1: a drive on anon holds it back (busyForSleep, the idle sleep's own list: it is the same call), and it runs when it has ended", async () => {
    due();
    const work = registry.activity.begin("fetch example.com", "anon");
    expect((await tick()).profiles_reset).toEqual([]);
    registry.activity.end(work);
    expect((await tick()).profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);
  });

  it("B2: a page run counts as busy for its whole length, between two sources too, where no drive is running", async () => {
    let running = true;
    registry.setWorking((profile) => profile === "anon" && running);
    due();
    expect(registry.activity.lines("anon")).toEqual([]);
    expect(registry.busyForSleep("anon")).toBeNull();
    expect((await tick()).profiles_reset).toEqual([]);
    later(10 * 60_000);
    expect((await tick()).profiles_reset).toEqual([]);
    expect(resets).toBe(0);
    running = false;
    expect((await tick()).profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);
  });

  it("B3: asked again at each tick: the due date is kept while it waits, and the one info line comes once, after more than an hour, not every minute", async () => {
    let running = true;
    registry.setWorking(() => running);
    due();
    const dueAt = registry.store.resetState("anon").next_at;
    const scheduler = new MaintenanceScheduler({ registry, logger });
    for (let m = 0; m < 59; m++) {
      await scheduler.tick();
      later(60_000);
    }
    expect(types().filter((t) => t === "profile.reset_waiting")).toEqual([]);
    later(2 * 60_000);
    await scheduler.tick();
    for (let m = 0; m < 30; m++) {
      later(60_000);
      await scheduler.tick();
    }
    const told = registry.status().events.filter((e) => e.type === "profile.reset_waiting");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ level: "info", profile: "anon" });
    expect(told[0]!.msg).toMatch(/waited .* page run/);
    expect(registry.store.resetState("anon").next_at).toBe(dueAt);
    // After it has run, a later wait says it again.
    running = false;
    await scheduler.tick();
    expect(resets).toBe(1);
    running = true;
    due();
    await scheduler.tick();
    later(61 * 60_000);
    await scheduler.tick();
    expect(registry.status().events.filter((e) => e.type === "profile.reset_waiting")).toHaveLength(2);
  });
});

describe("the owner's own press, and what a reset does", () => {
  it("O1: trigger operator resets at once, with a page run going and on a standby: unchanged", async () => {
    registry.setWorking(() => true);
    holds({ value: false });
    const outcome = await resetProfile(registry, "anon", "operator");
    expect(outcome.status).toBe(200);
    expect(resets).toBe(1);
  });

  it("O2: `every` and what the reset records are as before", async () => {
    due();
    await tick();
    const state = registry.store.resetState("anon");
    expect(state.last_trigger).toBe("schedule");
    expect(Date.parse(state.next_at!) - Date.now()).toBe(7 * 24 * HOUR);
    expect(types()).toContain("profile.reset");
  });
});

describe("after a breaker trip (on_breaker_trip)", () => {
  it("T1: with nothing else running the reset comes at once, as before", async () => {
    await onBreakerTrip(registry, "anon");
    expect(resets).toBe(1);
    expect(registry.store.resetState("anon").last_trigger).toBe("breaker");
  });

  it("T2: a page run going: no reset in the middle of it; it is made due, and the weekly path takes it at the next quiet moment", async () => {
    let running = true;
    registry.setWorking(() => running);
    await onBreakerTrip(registry, "anon");
    expect(resets).toBe(0);
    expect(Date.parse(registry.store.resetState("anon").next_at!)).toBeLessThanOrEqual(Date.now());
    running = false;
    expect((await tick()).profiles_reset).toEqual(["anon"]);
    expect(resets).toBe(1);
    // The later reset keeps the trip's reason (read back from the event, so also after a restart), and a following weekly one is "schedule" again.
    expect(registry.store.resetState("anon").last_trigger).toBe("breaker");
  });

  it("T2b: the reason survives a restart (a fresh scheduler), and a reset that has happened in between clears it", async () => {
    let running = true;
    registry.setWorking(() => running);
    await onBreakerTrip(registry, "anon");
    expect(registry.status().events.map((e) => e.msg).join("\n")).toContain("after a breaker trip waits");
    running = false;
    expect((await new MaintenanceScheduler({ registry, logger }).tick()).profiles_reset).toEqual(["anon"]);
    expect(registry.store.resetState("anon").last_trigger).toBe("breaker");
    later(8 * 24 * HOUR);
    expect((await new MaintenanceScheduler({ registry, logger }).tick()).profiles_reset).toEqual(["anon"]);
    expect(registry.store.resetState("anon").last_trigger).toBe("schedule");
  });

  it("T3: a standby does not reset on a trip and does not make it due", async () => {
    holds({ value: false });
    await onBreakerTrip(registry, "anon");
    expect(resets).toBe(0);
    expect(registry.store.resetState("anon").next_at).toBeNull();
    // One info line says so; it does not make a later weekly reset a breaker's.
    const said = registry.status().events.filter((e) => e.type === "profile.reset_waiting");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).not.toContain("after a breaker trip");
  });

  it("T4: the drive that met the wall is itself in the activity line; it does not hold its own reset back", async () => {
    const work = registry.activity.begin("search", "anon");
    await onBreakerTrip(registry, "anon");
    expect(resets).toBe(1);
    registry.activity.end(work);
  });
});

describe("what counts as a page run on anon (the main's wiring)", () => {
  it("W1: a front-page run or a bmoreTGIF make, either, on anon and nothing else; neither is not", () => {
    let pages = false;
    let make = false;
    const working = anonWorking({ pages: () => pages, make: () => make });
    expect(working("anon")).toBe(false);
    pages = true;
    expect(working("anon")).toBe(true);
    expect(working("tapesearch")).toBe(false);
    pages = false;
    make = true;
    expect(working("anon")).toBe(true);
  });

  it("W2: a reset that falls due in the gap between two sources of a run waits and runs after the last publish (a make in its gap too)", async () => {
    let pages = true;
    let make = false;
    registry.setWorking(anonWorking({ pages: () => pages, make: () => make }));
    due();
    expect((await tick()).profiles_reset).toEqual([]);
    pages = false;
    make = true;
    expect((await tick()).profiles_reset).toEqual([]);
    make = false;
    expect((await tick()).profiles_reset).toEqual(["anon"]);
  });

  it("W3: a take-over with a date long past: it runs at the next quiet moment, once, and the next date is a week from then", async () => {
    const mine = { value: false };
    holds(mine);
    registry.store.setResetState({ profile: "anon", last_at: null, last_trigger: null, next_at: new Date(Date.now() - 5 * 24 * HOUR).toISOString() });
    const scheduler = new MaintenanceScheduler({ registry, logger });
    expect((await scheduler.tick()).profiles_reset).toEqual([]);
    mine.value = true;
    expect((await scheduler.tick()).profiles_reset).toEqual(["anon"]);
    expect(Date.parse(registry.store.resetState("anon").next_at!) - Date.now()).toBe(7 * 24 * HOUR);
    expect((await scheduler.tick()).profiles_reset).toEqual([]);
  });
});

describe("AR1, second reading: the folder is removed with retries, and not by a call that holds the event loop", () => {
  it("R1: the removal is asked for with 5 retries 100 ms apart, recursive and forced, through the async form", async () => {
    const { removeDataDir, REMOVE_RETRY } = await import("../src/chrome/supervisor.ts");
    const calls: unknown[] = [];
    await removeDataDir("/tmp/x-profile", async (path, options) => void calls.push([path, options]));
    expect(REMOVE_RETRY).toEqual({ maxRetries: 5, retryDelay: 100 });
    expect(calls).toEqual([["/tmp/x-profile", { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }]]);
  });

  it("R2: a real folder with something in it is removed by the helper's own default (the async rm)", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { removeDataDir } = await import("../src/chrome/supervisor.ts");
    const dir = mkdtempSync(join(tmpdir(), "ar1-rm-"));
    mkdirSync(join(dir, "Default"));
    writeFileSync(join(dir, "Default", "f"), "x");
    await removeDataDir(dir);
    expect(existsSync(dir)).toBe(false);
  });
});
