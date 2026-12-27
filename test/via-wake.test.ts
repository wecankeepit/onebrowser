/**
 * A via read wakes a sleeping profile, M35 (9 October 2026).
 *
 * Via never called `ensureAwake`, and the front page's story links now go
 * through it: the tablet answered "the baltimorebanner profile is not running"
 * for a profile the memory saver had slept after the 05:00 run. These run on a
 * stand-in supervisor; via.e2e.test.ts reads a page through a real one that was
 * asleep.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { HANDED_OFF_REASON, Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { fetchVia, fetchViaAsset } from "../src/via/fetch.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** A registry whose nytimes profile has a supervisor that starts when asked, or fails to. */
function sleepingNytimes(options: { startFails?: boolean } = {}) {
  const registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  const supervisor = {
    started: false,
    starts: 0,
    profile: registry.profile("nytimes"),
    get state() {
      return this.started ? "running" : "stopped";
    },
    pid: null,
    memMb: null,
    // Up but not ready to fetch: enough for the wake, and no page is ever opened.
    get browser() {
      return this.started ? { isConnected: () => true, contexts: () => [] } : null;
    },
    crashLooped: false,
    on() {},
    async stop() {
      this.started = false;
    },
    async start() {
      this.starts += 1;
      if (options.startFails) throw new Error("Chrome would not start");
      this.started = true;
    },
  };
  registry.attach(supervisor as unknown as Parameters<Registry["attach"]>[0]);
  registry.restAtBoot("nytimes", "verified");
  return { registry, supervisor, profile: registry.profile("nytimes")! };
}

const STORY = "https://www.nytimes.com/section/world";
const ASSET = "https://static01.nyt.com/images/a.jpg";

describe("a via read on a sleeping profile", () => {
  it("wakes it, as somebody looking, before it asks for the browser", async () => {
    const { registry, supervisor, profile } = sleepingNytimes();
    expect(registry.isSleeping("nytimes")).toBe(true);

    const result = await fetchViaAsset(registry, profile, ASSET);
    expect(supervisor.starts).toBe(1);
    expect(registry.isSleeping("nytimes")).toBe(false);
    expect(registry.wokenFor("nytimes")).toBe("look");
    // Past the wake: the stand-in has no context, so it is "not ready", not "not running".
    expect(result).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("not ready") });
  });

  it("wakes it for a page read too", async () => {
    const { registry, supervisor, profile } = sleepingNytimes();
    // What happens after the wake needs a real browser (via.e2e.test.ts); this is about the wake.
    const result = await fetchVia(registry, profile, STORY).catch((error: Error) => ({ threw: error.message }));
    expect(supervisor.starts).toBe(1);
    expect(registry.wokenFor("nytimes")).toBe("look");
    expect(JSON.stringify(result)).not.toContain("is not running");
  });

  it("does not wake a profile the owner stopped, and says that is why", async () => {
    const { registry, supervisor, profile } = sleepingNytimes();
    await registry.stopProfileForOperator("nytimes");
    const result = await fetchViaAsset(registry, profile, ASSET);
    expect(supervisor.starts).toBe(0);
    expect(result).toMatchObject({ kind: "unavailable", status: 503, reason: expect.stringContaining("you stopped") });
  });

  it("says so when it could not be started, rather than that it is not running", async () => {
    const { registry, profile } = sleepingNytimes({ startFails: true });
    const result = await fetchVia(registry, profile, STORY);
    expect(result).toMatchObject({ kind: "unavailable", status: 503, reason: expect.stringContaining("could not be started") });
  });

  /**
   * Handed off, 9 October 2026: the live view woke bcpl ten seconds after Hand
   * off, and a second Chrome went for the directory the owner's Chrome held.
   */
  const handedOff = (registry: Registry, running = true) =>
    registry.setHandoff("nytimes", {
      pid: 4242,
      startedAt: new Date().toISOString(),
      url: "https://www.nytimes.com/",
      quit: async () => "quit",
      running: () => running,
    });

  it("does not wake a handed-off profile: no spawn, no wake, and says press Done", async () => {
    const { registry, supervisor, profile } = sleepingNytimes();
    handedOff(registry);
    for (const reason of ["look", "request", "keepalive"] as const) {
      expect(await registry.ensureAwake("nytimes", undefined, reason), reason).toBe(false);
    }
    expect(supervisor.starts).toBe(0);
    expect(registry.store.recentEvents(50).map((e) => e.type)).not.toContain("profile.waking");

    const asset = await fetchViaAsset(registry, profile, ASSET);
    expect(asset).toMatchObject({ kind: "unavailable", status: 503, reason: `the nytimes profile is ${HANDED_OFF_REASON}` });
    const page = await fetchVia(registry, profile, STORY);
    expect(page).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("press Done on the dashboard") });
    expect(supervisor.starts).toBe(0);
  });

  it("wakes it again once the hand-off is done, or the owner closed that Chrome", async () => {
    const done = sleepingNytimes();
    handedOff(done.registry);
    done.registry.setHandoff("nytimes", null);
    expect(await done.registry.ensureAwake("nytimes", undefined, "look")).toBe(true);
    expect(done.supervisor.starts).toBe(1);

    const closed = sleepingNytimes();
    handedOff(closed.registry, false);
    expect(await closed.registry.ensureAwake("nytimes", undefined, "look")).toBe(true);
    expect(closed.supervisor.starts).toBe(1);
  });

  it("never lowers a stronger reason the profile is already up for", async () => {
    const { registry, profile } = sleepingNytimes();
    await registry.ensureAwake("nytimes", undefined, "request");
    await fetchViaAsset(registry, profile, ASSET);
    expect(registry.wokenFor("nytimes")).toBe("request");
  });
});
