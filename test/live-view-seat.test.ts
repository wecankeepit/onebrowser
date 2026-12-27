/**
 * The driver's seat, and what an open live view means for a restart.
 *
 * 3 October 2026: a phone tab the owner had forgotten held the driver's seat
 * for twenty minutes, so the tablet in their hand was read-only, and the same
 * idle tab then held the restart. One person with two screens; the screen they
 * picked up last should drive, and a screen nobody is touching should not stop
 * the daemon restarting.
 */
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { LiveView, LiveViewRegistry } from "../src/api/live-view.ts";
import { parseConfig } from "../src/config/load.ts";
import { ActivityLog } from "../src/policy/activity.ts";
import { LIVE_VIEW_BUSY_MS, Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

type Call = { method: string; params: Record<string, unknown>; sessionId?: string };

function registryStartedLongAgo(): Registry {
  return new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    // Long enough ago that "the daemon has only just started" is not the answer.
    startedAt: new Date(Date.now() - 2 * 24 * 3600 * 1000),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

function viewOf(registry: Registry): { view: LiveView; calls: Call[]; sent: Record<string, unknown>[] } {
  const calls: Call[] = [];
  const sent: Record<string, unknown>[] = [];
  const client = {
    on() {},
    off() {},
    async send(method: string, params: Record<string, unknown>, sessionId?: string) {
      calls.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      if (method === "Target.getTargets") {
        return { targetInfos: [{ targetId: "T1", type: "page", title: "t", url: "https://example.com/" }] };
      }
      return {};
    },
  };
  const view = new LiveView({
    registry,
    logger: pino({ level: "silent" }),
    client: client as never,
    socket: { readyState: 1, send: (data: string) => sent.push(JSON.parse(data)), close() {}, on() {} } as never,
    profile: "anon",
    readOnly: false,
  });
  return { view, calls, sent };
}

const VIEWPORT = JSON.stringify({ type: "viewport", width: 800, height: 1180, dpr: 2, touchPoints: 5, coarsePointer: true });

describe("who drives", () => {
  it("is the newest claim, and the claim it replaced is handed back to be demoted", () => {
    const seats = new LiveViewRegistry();
    const registry = registryStartedLongAgo();
    const phone = viewOf(registry).view;
    const tablet = viewOf(registry).view;

    expect(seats.claimDriver("anon", phone, new Date("2026-10-03T20:00:00Z"))).toBeUndefined();
    expect(seats.claimDriver("anon", tablet, new Date("2026-10-03T20:20:00Z"))).toBe(phone);
    expect(seats.driverSince("anon")).toBe("2026-10-03T20:20:00.000Z");

    // The forgotten tab closing later does not take the seat from the tablet.
    seats.release("anon", phone);
    expect(seats.hasDriver("anon")).toBe(true);
    seats.release("anon", tablet);
    expect(seats.hasDriver("anon")).toBe(false);
  });

  it("hands back nothing when the old driver has already gone", async () => {
    const seats = new LiveViewRegistry();
    const registry = registryStartedLongAgo();
    const gone = viewOf(registry).view;
    seats.claimDriver("anon", gone);
    await gone.stop("closed");
    expect(seats.claimDriver("anon", viewOf(registry).view)).toBeUndefined();
  });
});

describe("a driver a newer view took over from", () => {
  it("goes read-only, says why and since when, and writes it down", async () => {
    const registry = registryStartedLongAgo();
    const { view, sent } = viewOf(registry);
    await view.demote("2026-10-03T20:20:00.000Z");

    expect(view.readOnly).toBe(true);
    expect(sent).toContainEqual({ type: "superseded", read_only: true, driver_since: "2026-10-03T20:20:00.000Z" });
    expect(registry.store.recentEvents(10).map((e) => e.type)).toContain("live.superseded");
  });

  it("refuses input afterwards, and none of it reaches the page", async () => {
    const registry = registryStartedLongAgo();
    const { view, calls, sent } = viewOf(registry);
    await view.attach("T1");
    await view.demote(new Date().toISOString());
    calls.length = 0;

    await view.handleClientMessage(JSON.stringify({ type: "key", event: "keyDown", key: "a" }));
    expect(calls.map((c) => c.method)).not.toContain("Input.dispatchKeyEvent");
    expect(sent.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("newer view") });
  });

  it("clears its viewport and pointer when it is demoted, and not again when it closes", async () => {
    const registry = registryStartedLongAgo();
    const { view, calls } = viewOf(registry);
    await view.attach("T1");
    await view.handleClientMessage(VIEWPORT);
    calls.length = 0;

    await view.demote(new Date().toISOString());
    const cleared = calls.filter(
      (c) =>
        c.method === "Emulation.clearDeviceMetricsOverride" ||
        (c.method === "Emulation.setTouchEmulationEnabled" && c.params["enabled"] === false),
    );
    expect(cleared.map((c) => c.sessionId)).toEqual(["S1", "S1"]);

    // At its close the overrides on the profile are the new driver's.
    calls.length = 0;
    await view.stop("closed");
    expect(calls.map((c) => c.method)).not.toContain("Emulation.clearDeviceMetricsOverride");
    expect(calls.map((c) => c.method)).toContain("Target.detachFromTarget");
  });

  it("is demoted once: a second takeover, or one after it closed, does nothing", async () => {
    const registry = registryStartedLongAgo();
    const { view, sent } = viewOf(registry);
    await view.demote(new Date().toISOString());
    await view.demote(new Date().toISOString());
    expect(sent.filter((m) => m["type"] === "superseded")).toHaveLength(1);

    const closed = viewOf(registry);
    await closed.view.stop("closed");
    await closed.view.demote(new Date().toISOString());
    expect(closed.sent.filter((m) => m["type"] === "superseded")).toHaveLength(0);
  });
});

describe("whether a live view holds a restart", () => {
  it("does not, when nobody has touched it: it is named under idle instead", () => {
    const registry = registryStartedLongAgo();
    registry.liveViewAttached("anon");
    const answer = registry.restartSafety();
    expect(answer.safe).toBe(true);
    expect(answer.busy).toEqual([]);
    expect(answer.idle.join(" ")).toContain("live view · anon");
    expect(answer.idle.join(" ")).toContain("no input since it opened");
  });

  it("does, for two minutes after its last input", () => {
    const registry = registryStartedLongAgo();
    registry.liveViewAttached("anon");
    const now = Date.now();
    registry.noteLiveInput("anon", now - 30_000);
    const answer = registry.restartSafety(undefined, now);
    expect(answer.safe).toBe(false);
    expect(answer.busy).toContain("live view on anon: input 30s ago");
    expect(answer.idle).toEqual([]);

    const later = registry.restartSafety(undefined, now - 30_000 + LIVE_VIEW_BUSY_MS + 1);
    expect(later.safe).toBe(true);
    expect(later.idle.join(" ")).toContain("last input 120s ago");
  });

  it("does when the view closed a moment after the owner used it", () => {
    const registry = registryStartedLongAgo();
    registry.liveViewAttached("anon");
    registry.noteLiveInput("anon");
    registry.liveViewDetached("anon");
    expect(registry.restartSafety().safe).toBe(false);
  });

  it("is counted by the view itself: input and an opened page note it, a rotation does not", async () => {
    const registry = registryStartedLongAgo();
    const { view } = viewOf(registry);
    await view.attach("T1");
    registry.liveViewAttached("anon");

    await view.handleClientMessage(VIEWPORT);
    expect(registry.restartSafety().safe).toBe(true);

    await view.handleClientMessage(JSON.stringify({ type: "key", event: "keyDown", key: "a" }));
    expect(registry.restartSafety().busy.join(" ")).toContain("live view on anon: input");
  });

  it("still lets page drives hold it, open view or not", () => {
    const registry = registryStartedLongAgo();
    registry.liveViewAttached("anon");
    const work = registry.activity.begin("reading nytimes.com", "pgcmls");
    try {
      const answer = registry.restartSafety();
      expect(answer.safe).toBe(false);
      expect(answer.busy.join(" ")).toContain("reading nytimes.com");
    } finally {
      registry.activity.end(work);
    }
  });
});

describe("the activity log's quiet, page drives only", () => {
  it("ignores an open live view, and one ending, but not a drive", () => {
    let now = 1_000_000;
    const log = new ActivityLog(() => now);
    const live = log.begin("live view · anon", "anon", "live");
    expect(log.drivesQuietFor(60_000)).toBe(true);
    expect(log.quietFor(60_000)).toBe(false);
    log.end(live);
    expect(log.drivesQuietFor(60_000)).toBe(true);

    log.end(log.begin("engine google", "anon"));
    now += 59_000;
    expect(log.drivesQuietFor(60_000)).toBe(false);
    now += 2_000;
    expect(log.drivesQuietFor(60_000)).toBe(true);
  });
});
