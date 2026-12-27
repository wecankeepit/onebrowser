/**
 * M21: a sleeping profile answers, and nobody sees that it was asleep.
 *
 * Stopping a Chrome to give the memory back is easy. **All the risk is in what
 * a request sees afterwards**: before this, every route answered
 * `upstream: the profile is not running`, and idle-stopping would have turned
 * that from a rare fault into the ordinary case. So start-on-demand is built
 * first, and this is its acceptance test.
 *
 * Against a real Chrome, because what is being tested is a race between a
 * process coming up and callers arriving — which a fake cannot have.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import {
  baseConfig,
  yaml,
  removeTestProfileDir,
  refuseIfQuiet,
  TEST_HEADLESS,
  TEST_QUIET_FILE,
} from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";
import { TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2ewake";
const CDP_PORT = 7933;
const logger = pino({ level: "silent" });

let fixture: Server;
let origin: string;
let registry: Registry;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;

/** The fixture is a `.localhost` name on loopback, which the address guard
 * refuses by default and rightly: allowing it here is the test saying so out
 * loud rather than the guard being weakened. */
const allow = {
  allowHosts: ["page.localhost"],
  allowAddresses: ["127.0.0.1", "::1"],
  patienceMs: 20_000,
};

const ask = (url: string) => runFetch(registry, { url, profile: PROFILE, settle: "load" }, allow);
const code = (envelope: unknown) => (envelope as { error?: { code?: string } }).error?.code;
const events = (type: string) => registry.store.recentEvents(200).filter((e) => e.type === type);

beforeAll(async () => {
  refuseIfQuiet();
  fixture = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Awake</title><p>ok");
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  origin = `http://page.localhost:${(fixture.address() as AddressInfo).port}`;

  const doc = baseConfig() as Record<string, unknown>;
  (doc["defaults"] as Record<string, unknown>)["pacing"] = {
    min_interval_ms: 0, jitter_ms: 0, max_per_hour: 1000, max_per_day: 1000,
    per_domain: { min_interval_ms: 0, max_per_hour: 1000, max_per_day: 1000 },
  };
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT, reachable_by_consumers: true }];

  const config = parseConfig(yaml(doc));
  profile = config.profiles[0]!;
  registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7964,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 10, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();
}, 120_000);

afterAll(async () => {
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(fixture!);
}, TEARDOWN_MS);

describe("a profile that was put to sleep", () => {
  it("says sleeping rather than stopped, because those mean opposite things", async () => {
    await registry.sleepProfile(PROFILE, "test");
    expect(registry.isSleeping(PROFILE)).toBe(true);
    expect(registry.status().profiles.find((p) => p.id === PROFILE)!.state).toBe("sleeping");
    expect(events("profile.slept").at(-1)?.msg).toContain("session is kept");
  }, 60_000);

  /**
   * The acceptance test. Nothing about being asleep reaches the caller.
   */
  it("answers a fetch ok, with nothing visible to the caller", async () => {
    await registry.sleepProfile(PROFILE, "test");
    const envelope = (await ask(`${origin}/`)) as unknown as Record<string, unknown>;

    expect(code(envelope)).toBeUndefined();
    expect(envelope["ok"]).toBe(true);
    expect(envelope["status"]).toBe(200);
    expect(registry.isSleeping(PROFILE)).toBe(false);
  }, 60_000);

  /**
   * One Chrome, however many callers arrive together.
   *
   * `supervisor.start()` returns at once when the state is already `starting`,
   * which is right for it and wrong for a caller about to use `browser`: the
   * second request through would carry on with an undefined browser. The wake
   * is single-flight for that reason, and this is the test that would catch it
   * coming back.
   */
  it("starts one Chrome for three requests that arrive together", async () => {
    await registry.sleepProfile(PROFILE, "test");
    const before = events("profile.started").length;
    const wakings = events("profile.waking").length;

    const answers = await Promise.all([ask(`${origin}/a`), ask(`${origin}/b`), ask(`${origin}/c`)]);

    for (const envelope of answers) {
      expect(code(envelope), JSON.stringify(envelope)).toBeUndefined();
    }
    expect(events("profile.started").length - before).toBe(1);
    // And the daemon only said it was waking once, so the log matches the fact.
    expect(events("profile.waking").length - wakings).toBe(1);
  }, 90_000);

  /**
   * And a request arriving mid-start waits rather than being told the profile
   * is down — the failure this whole piece exists to prevent.
   */
  it("makes a request arriving mid-start wait rather than fail", async () => {
    await registry.sleepProfile(PROFILE, "test");

    const first = ask(`${origin}/first`);
    // Long enough to be inside the start, short enough to be well before it
    // finishes: Chrome takes about half a second cold.
    await new Promise((r) => setTimeout(r, 120));
    const during = ask(`${origin}/during`);

    expect(code(await first)).toBeUndefined();
    expect(code(await during)).toBeUndefined();
  }, 90_000);
});

/**
 * The other half of the bargain, and it is not a clean yes.
 *
 * Sleeping is only acceptable if the session survives it — a memory feature
 * that logged the owner out every night would break the thing this daemon
 * exists for. Measured rather than assumed, and the answer has two halves:
 *
 *   persistent cookies   survive. That is "keep me signed in", which is what a
 *                        subscription sign-in sets, and it is why sleeping is
 *                        viable at all.
 *   session cookies      **do not.** They live in memory and go when Chrome
 *                        does, exactly as they would if the owner quit their
 *                        own browser.
 *
 * So sleeping costs a session that is held in a session cookie. That is a real
 * constraint on which profiles may ever sleep, and it belongs in front of the
 * idle timer rather than behind it.
 */
/**
 * The cheap read that decides whether a profile may ever sleep: names, domains
 * and whether each cookie outlives the browser — **never values**.
 */
describe("reading the shape of a profile's cookies", () => {
  it("counts what persists and what does not, without keeping a value", async () => {
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
    const context = supervisor.browser!.contexts()[0]!;
    await context.addCookies([
      {
        name: "shape_persistent",
        value: "SECRET-A",
        domain: "page.localhost",
        path: "/",
        expires: Math.floor(Date.now() / 1000) + 3600,
      },
      { name: "shape_session", value: "SECRET-B", domain: "page.localhost", path: "/" },
    ]);

    const shape = await registry.readCookieShape(PROFILE);
    expect(shape).not.toBeNull();
    // The anonymous profile claims no domains, so nothing is "its own" — which
    // is right, and is why `maySleep` answers it from its class instead.
    expect(shape!.total).toBe(0);

    // And nothing anywhere in what was written down is a value.
    const written = JSON.stringify(registry.store.recentEvents(50));
    expect(written).not.toContain("SECRET-A");
    expect(written).not.toContain("SECRET-B");
  }, 60_000);

  it("says nothing for a profile that is not running, rather than waking it", async () => {
    await registry.sleepProfile(PROFILE, "test");
    expect(await registry.readCookieShape(PROFILE)).toBeNull();
    // Still asleep: asking whether it may sleep must not wake it.
    expect(registry.isSleeping(PROFILE)).toBe(true);
  }, 60_000);
});

/**
 * Stop and Sleep both stop a Chrome. They must not mean the same thing.
 *
 * Asked for directly when the sleep route was commissioned: "confirm that a
 * `stop` from the card is not woken by either, so the owner's Stop still
 * means stop."
 */
describe("the difference between stopped and asleep", () => {
  it("wakes a sleeping profile for a consumer request", async () => {
    await registry.sleepProfile(PROFILE, "test");
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
    expect(registry.isSleeping(PROFILE)).toBe(false);
  }, 60_000);

  /**
   * The owner pressed Stop. That is an instruction, not an idle state, and a
   * consumer request arriving afterwards is not permission to undo it — the
   * caller is told the profile is unavailable, which is what it was told before
   * sleeping existed.
   */
  it("leaves a profile the owner stopped alone", async () => {
    await registry.stopProfileForOperator(PROFILE);
    expect(registry.isSleeping(PROFILE)).toBe(false);

    expect(await registry.ensureAwake(PROFILE)).toBe(false);
    expect(registry.supervisor(PROFILE)!.state).toBe("stopped");

    // And Start lifts it — which is also this test cleaning up after itself,
    // because the flag outlives the stop by design.
    registry.clearOperatorStop(PROFILE);
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
  }, 60_000);
});

/**
 * A restart must not hand the memory straight back, M21.
 *
 * On 15 September the owner slept three profiles through the route, and a
 * restart eleven minutes later launched all three again — the memory came back
 * and the machine was where it started. Sleeping is a state they chose and the
 * machine depends on, so it lives in the store, unlike the hand Stop.
 */
describe("sleeping across a restart", () => {
  it("is remembered on disk, and forgotten again on waking", async () => {
    await registry.sleepProfile(PROFILE, "test");
    expect(registry.store.sleepingProfiles().map((r) => r.profile)).toEqual([PROFILE]);

    expect(await registry.ensureAwake(PROFILE)).toBe(true);
    expect(registry.store.sleepingProfiles()).toEqual([]);
  }, 60_000);

  /**
   * What the next daemon does with that row: registers the profile, marks it
   * sleeping, launches nothing. The profile still has a card, a watch and a
   * keep-alive schedule — it simply is not running.
   */
  it("comes back asleep rather than running", async () => {
    await registry.sleepProfile(PROFILE, "test");
    // A fresh registry over the same store is what a restart looks like from
    // here: the supervisors are re-attached by main.ts either way.
    const restored = registry.restoreSleeping();
    expect(restored).toEqual([PROFILE]);
    expect(registry.isSleeping(PROFILE)).toBe(true);
    expect(registry.status().profiles.find((p) => p.id === PROFILE)!.state).toBe("sleeping");

    // And it is still wakeable, which is the part that would silently not work
    // if the restored profile had no supervisor attached.
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
  }, 60_000);

  /** The owner's Stop is the other thing, and it still does not persist. */
  it("does not remember a hand stop, because that has never survived a restart", async () => {
    await registry.stopProfileForOperator(PROFILE);
    expect(registry.store.sleepingProfiles()).toEqual([]);
    registry.clearOperatorStop(PROFILE);
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
  }, 60_000);
});

describe("what sleeping must not cost", () => {
  it("keeps the profile's session across a sleep and a wake", async () => {
    // A previous test may have left it asleep; the cookie has to be written
    // while there is a browser to write it to.
    expect(await registry.ensureAwake(PROFILE)).toBe(true);
    const context = supervisor.browser!.contexts()[0]!;
    await context.addCookies([
      // A persistent cookie, which is what a site's "keep me signed in" sets.
      {
        name: "onebrowser_persistent",
        value: "kept",
        domain: "page.localhost",
        path: "/",
        expires: Math.floor(Date.now() / 1000) + 3600,
      },
      // And a session cookie, which is what some sign-ins set instead.
      { name: "onebrowser_session", value: "gone", domain: "page.localhost", path: "/" },
    ]);

    await registry.sleepProfile(PROFILE, "test");
    /**
     * And Chrome says it shut down cleanly. `Crashed` here is what a SIGTERM
     * leaves, and a cookie set in the last half minute was lost with it
     * (29 September 2026); `Normal` is what `Browser.close` leaves.
     */
    const prefs = JSON.parse(readFileSync(join(supervisor.userDataDir, "Default", "Preferences"), "utf8"));
    expect(prefs.profile?.exit_type).toBe("Normal");
    // And the stop says so itself, where the dashboard reads it.
    const stopped = registry.store.queryEvents({ profile: PROFILE, type: "profile.stopped", limit: 1 })[0];
    expect(stopped?.msg).toMatch(/^closed when asked in \d+ ms; Chrome recorded exit_type Normal$/);
    expect(await registry.ensureAwake(PROFILE)).toBe(true);

    const after = supervisor.browser!.contexts()[0]!;
    const cookies = await after.cookies("http://page.localhost/");
    const persistent = cookies.find((c) => c.name === "onebrowser_persistent")?.value;
    const session = cookies.find((c) => c.name === "onebrowser_session")?.value;
    expect(persistent).toBe("kept");
    /**
     * Asserted rather than merely observed, because it decides which profiles
     * may sleep. If this ever starts passing, Chrome's behaviour changed and
     * the constraint above can be revisited.
     */
    expect(session).toBeUndefined();
  }, 90_000);
});
