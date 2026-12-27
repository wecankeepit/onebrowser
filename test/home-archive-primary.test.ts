/**
 * Card H2 (contract proposals/home-fetch.md section 10): a listed primary host's pacing, stops and robots-first, under the `home-archive` hold.
 * Fixtures only: nothing here reaches a real host (the asks are made by hand against the registry's own pacers; Date is faked, so no ask waits).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { ARCHIVE_PAUSE_KEY, HOME_ARCHIVE } from "../src/home-archive/index.ts";
import { PRIMARY_GAP_MS, PRIMARY_PER_DAY, PRIMARY_STOP_HARD_MS, PRIMARY_STOP_SOFT_MS, ROBOTS_VALID_MS, cleanHost, primaryPacerKey, type PrimarySession } from "../src/home-archive/primary.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 22, 12, 0, 0).getTime();
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const IDENTITIES = ["anon", "gsearch", "abcd-video", HOME_ARCHIVE];
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const A = "www.accessdata.fda.gov";
const F = "www.fda.gov";
const HOSTS = [A, F];
const session = (): PrimarySession => ({ open: new Map() });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

function nodeRegistry(store = new Store(":memory:"), node = "mini", holds: Record<string, unknown> | null = null) {
  const doc = baseConfig() as any;
  doc.node = node;
  if (holds) doc.holds = holds;
  return new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
}

/** Robots answered for a host, so its fetches may go. */
async function robotsRead(registry: Registry, host: string, s = session()) {
  expect(await registry.homeArchive.primary.ask(host, "robots", HOSTS, s)).toEqual({ go: true });
  registry.homeArchive.primary.told(host, "robots", 200, s);
}

describe("who may be asked of", () => {
  it("only a listed host, by its exact lower-case name: no subdomain, no parent, no look-alike", async () => {
    const { primary } = nodeRegistry().homeArchive;
    for (const host of ["accessdata.fda.gov", "fda.gov", "evil.example.com", "www.accessdata.fda.gov.evil.com", "web.archive.org"]) {
      expect(await primary.ask(host, "robots", HOSTS, session()), host).toMatchObject({ go: false, why: "host_not_allowed" });
    }
    expect(await primary.ask(A, "robots", [], session())).toMatchObject({ go: false, why: "host_not_allowed" });
    expect(cleanHost("WWW.FDA.GOV.")).toBe("www.fda.gov");
    for (const bad of ["https://www.fda.gov", "www.fda.gov:443", "www.fda.gov/x", "a..b", "", "-x.com", 7, null]) expect(cleanHost(bad), String(bad)).toBeNull();
  });
});

describe("robots first", () => {
  it("no fetch is granted until a robots.txt answer is told, and an answer is good for 24 hours", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    const s = session();
    expect(await primary.ask(A, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "robots_first" });
    expect(registry.homeArchive.primary.pacer(A).timestamps).toHaveLength(0);
    await robotsRead(registry, A, s);
    expect(registry.store.homePrimaryRobots()).toEqual([{ host: A, readAt: BASE, status: 200 }]);
    at(PRIMARY_GAP_MS);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toEqual({ go: true });
    // Another host's robots is its own.
    expect(await primary.ask(F, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "robots_first" });
    // 24 hours on, it must be read again.
    primary.told(A, "fetch", 200, s);
    at(ROBOTS_VALID_MS + PRIMARY_GAP_MS);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "robots_first" });
  });

  it("a 404 or 410 robots.txt is 'no rules' and reads; a 5xx or a drop does not", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    for (const status of [404, 410]) {
      const s = session();
      await primary.ask(A, "robots", HOSTS, s);
      primary.told(A, "robots", status, s);
      expect(registry.store.homePrimaryRobots().find((r) => r.host === A)).toMatchObject({ status });
      at(PRIMARY_GAP_MS * (status === 404 ? 1 : 2));
    }
    const other = nodeRegistry();
    const s = session();
    await other.homeArchive.primary.ask(F, "robots", HOSTS, s);
    other.homeArchive.primary.told(F, "robots", 503, s);
    expect(other.store.homePrimaryRobots()).toEqual([]);
    expect(await other.homeArchive.primary.ask(F, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "robots_first" });
  });
});

describe("pacing, per host", () => {
  it("a grant is counted on the host's own pacer, which opens its next slot ten seconds on; the Archive's pacers are not touched", async () => {
    const registry = nodeRegistry();
    await robotsRead(registry, A);
    const pacer = registry.homeArchive.primary.pacer(A);
    expect(pacer.timestamps).toEqual([BASE]);
    expect(pacer.nextAllowedAt(BASE)).toBe(BASE + PRIMARY_GAP_MS);
    expect(registry.pacersOf(HOME_ARCHIVE).map((entry) => entry.key)).toEqual([primaryPacerKey(A)]);
    expect(primaryPacerKey(A)).toBe(`${HOME_ARCHIVE}@${A}`);
    expect(registry.homeArchive.base().timestamps).toHaveLength(0);
  });

  it("one request in flight: a second ask before the first is told waits a moment, and the told frees the slot", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    const s = session();
    await robotsRead(registry, A, s);
    at(PRIMARY_GAP_MS);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toEqual({ go: true });
    at(PRIMARY_GAP_MS * 2);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "gap" });
    primary.told(A, "fetch", 200, s);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toEqual({ go: true });
    // A told that never comes frees the slot after two minutes; a claim's end frees it at once.
    at(PRIMARY_GAP_MS * 2 + 130_000);
    expect(await primary.ask(A, "fetch", HOSTS, s)).toEqual({ go: true });
    primary.release(s);
    expect(s.open.size).toBe(0);
  });

  it("at most 1,000 in the day, robots counted: the next ask is told host_day_cap", async () => {
    const registry = nodeRegistry();
    const s = session();
    await robotsRead(registry, A, s);
    const pacer = registry.homeArchive.primary.pacer(A);
    for (let i = 0; i < PRIMARY_PER_DAY - 1; i++) pacer.record(BASE);
    at(PRIMARY_GAP_MS);
    expect(await registry.homeArchive.primary.ask(A, "fetch", HOSTS, s)).toMatchObject({ go: false, why: "host_day_cap" });
  });
});

describe("a host's stop", () => {
  const cases: Array<[string, "robots" | "fetch", number | "refused" | "dropped" | "challenge", number, RegExp]> = [
    ["a 403 on a fetch", "fetch", 403, PRIMARY_STOP_HARD_MS, /^403 on a fetch$/],
    ["a 429 on a fetch", "fetch", 429, PRIMARY_STOP_HARD_MS, /^429 on a fetch$/],
    ["a challenge", "fetch", "challenge", PRIMARY_STOP_HARD_MS, /^challenge on a fetch$/],
    ["a 403 on a robots.txt", "robots", 403, PRIMARY_STOP_HARD_MS, /^403 on a robots$/],
    ["a 401 on a robots.txt", "robots", 401, PRIMARY_STOP_HARD_MS, /^401 on a robots$/],
    ["a refused connection", "fetch", "refused", PRIMARY_STOP_SOFT_MS, /^refused on a fetch$/],
    ["a dropped connection", "fetch", "dropped", PRIMARY_STOP_SOFT_MS, /^dropped on a fetch$/],
  ];
  for (const [name, kind, answer, ms, reason] of cases) {
    it(`${name} stops it for ${ms === PRIMARY_STOP_HARD_MS ? "24 hours" : "an hour"}: kept, said once, and every later ask is refused with when it ends`, async () => {
      const registry = nodeRegistry();
      const { primary } = registry.homeArchive;
      const s = session();
      if (kind === "fetch") await robotsRead(registry, A, s);
      at(PRIMARY_GAP_MS);
      await primary.ask(A, kind, HOSTS, s);
      expect(primary.told(A, kind, answer, s)).toMatch(reason);
      const until = BASE + PRIMARY_GAP_MS + ms;
      expect(primary.pausedUntil(A)).toBe(until);
      expect(registry.store.homePrimaryPauses()).toEqual([{ host: A, until, reason: expect.stringMatching(reason), setAt: BASE + PRIMARY_GAP_MS }]);
      const events = registry.store.queryEvents({ type: "home_archive.host_paused", limit: 5 });
      expect(events).toHaveLength(1);
      expect(events[0]!.msg).toBe(`${A}: stopped until ${new Date(until).toISOString()}: ${primary.pauseReason(A)}`);
      for (const k of ["fetch", "robots"] as const) {
        expect(await primary.ask(A, k, HOSTS, s)).toEqual({ go: false, until: new Date(until).toISOString(), why: `host_stopped: ${primary.pauseReason(A)}` });
      }
      // It ends by time alone.
      at(PRIMARY_GAP_MS + ms + 1);
      expect(primary.pausedUntil(A)).toBe(0);
    });
  }

  it("is the host's alone: it does not stop the Archive or another host, and the Archive's stop does not stop it", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    const s = session();
    await robotsRead(registry, A, s);
    await robotsRead(registry, F, s);
    at(PRIMARY_GAP_MS);
    await primary.ask(A, "fetch", HOSTS, s);
    primary.told(A, "fetch", 429, s);
    expect(registry.homeArchive.pausedUntil()).toBe(0);
    expect(primary.pausedUntil(F)).toBe(0);
    expect(await primary.ask(F, "fetch", HOSTS, s)).toEqual({ go: true });
    expect(primary.anyOpen(HOSTS)).toBe(true);
    primary.told(F, "fetch", 403, s);
    expect(primary.anyOpen(HOSTS)).toBe(false);
    expect(primary.earliestEnd(HOSTS)).toBe(BASE + PRIMARY_GAP_MS + PRIMARY_STOP_HARD_MS);

    const other = nodeRegistry();
    await robotsRead(other, A);
    other.homeArchive.pause("a 429 on a replay");
    at(PRIMARY_GAP_MS * 2);
    expect(other.homeArchive.pausedUntil()).toBeGreaterThan(0);
    expect(await other.homeArchive.primary.ask(A, "fetch", HOSTS, session())).toEqual({ go: true });
  });

  it("three 5xx in a row stop it for an hour; a good answer in between starts the count again", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    const s = session();
    await robotsRead(registry, A, s);
    for (const status of [500, 502, 200, 503, 504]) {
      expect(primary.told(A, "fetch", status, s)).toBeNull();
    }
    expect(primary.pausedUntil(A)).toBe(0);
    expect(primary.told(A, "fetch", 500, s)).toBe("3 server errors in a row");
    expect(primary.pausedUntil(A)).toBe(BASE + PRIMARY_STOP_SOFT_MS);
  });

  it("a stop is never shortened by a later, lesser one", async () => {
    const registry = nodeRegistry();
    const { primary } = registry.homeArchive;
    const s = session();
    primary.told(A, "fetch", 403, s);
    const hard = primary.pausedUntil(A);
    at(1_000);
    primary.told(A, "fetch", "dropped", s);
    expect(primary.pausedUntil(A)).toBe(hard);
    expect(registry.store.queryEvents({ type: "home_archive.host_paused", limit: 5 })).toHaveLength(1);
  });

  it("a restart does not forget a stop or a robots answer", async () => {
    const store = new Store(":memory:");
    const first = nodeRegistry(store);
    await robotsRead(first, A);
    await robotsRead(first, F);
    first.homeArchive.primary.told(A, "fetch", 403, session());
    const second = nodeRegistry(store);
    expect(second.homeArchive.primary.pausedUntil(A)).toBe(BASE + PRIMARY_STOP_HARD_MS);
    expect(second.homeArchive.primary.robotsReadAt(F)).toBe(BASE);
    at(PRIMARY_GAP_MS);
    expect(await second.homeArchive.primary.ask(F, "fetch", HOSTS, session())).toEqual({ go: true });
    expect(second.homeArchive.primary.knownHosts()).toEqual([A, F]);
  });
});

/* ---------- two nodes ---------- */

function makeNode(name: string, fs: FakeFirestore, identities = IDENTITIES) {
  const registry = nodeRegistry(new Store(":memory:"), name, { enabled: true, identities, peers: ["mini", "linuxbox"].filter((n) => n !== name) });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => identities,
    prefer: () => ({}),
    peers: () => ["mini", "linuxbox"].filter((n) => n !== name),
    ready: () => true,
    record: () => {},
  });
  registry.setHolds(holds);
  return { name, registry, holds, state };
}

describe("under the home-archive hold, with two nodes", () => {
  it("the counts and the stops are in the hold document, and the other node takes them over; /api/holds shows the stops", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(mini.holds.held(HOME_ARCHIVE)).toBe(true);
    const s = session();
    const primary = mini.registry.homeArchive.primary;
    await robotsRead(mini.registry, A, s);
    await robotsRead(mini.registry, F, s);
    at(PRIMARY_GAP_MS);
    await primary.ask(A, "fetch", HOSTS, s);
    primary.told(A, "fetch", 403, s);
    await flush();
    at(15_000);
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(HOME_ARCHIVE))!.data as any;
    expect(Object.keys(written.counts).sort()).toEqual([`primary:${A}`, `primary:${F}`]);
    expect(written.counts[`primary:${A}`].hour).toHaveLength(2);
    expect(written.pauses[`host:${A}`]).toMatchObject({ reason: "403 on a fetch", until: BASE + PRIMARY_GAP_MS + PRIMARY_STOP_HARD_MS });
    expect(written.pauses[ARCHIVE_PAUSE_KEY]).toBeUndefined();
    expect(written.pauses[`host:${F}`]).toBeUndefined();

    // The status route says which stops this node knows, and nothing else of them.
    const shown = mini.holds.status().identities[HOME_ARCHIVE]!.pauses;
    expect(shown).toEqual({ [`host:${A}`]: { until: new Date(BASE + PRIMARY_GAP_MS + PRIMARY_STOP_HARD_MS).toISOString(), reason: "403 on a fetch", kind: "rate_limit" } });

    // The mini stops; the linuxbox takes it over and finds the stop and the counts as they were, and says it adopted the stop.
    at(130_000);
    await linuxbox.holds.tick();
    at(170_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    const there = linuxbox.registry.homeArchive.primary;
    expect(there.pausedUntil(A)).toBe(BASE + PRIMARY_GAP_MS + PRIMARY_STOP_HARD_MS);
    expect(there.pausedUntil(F)).toBe(0);
    expect(linuxbox.registry.pacersOf(HOME_ARCHIVE).find((entry) => entry.key === primaryPacerKey(A))!.pacer.timestamps).toHaveLength(2);
    expect(linuxbox.registry.store.queryEvents({ type: "home_archive.host_pause_adopted", limit: 5 })).toHaveLength(1);
    expect(await there.ask(A, "fetch", HOSTS, session())).toMatchObject({ go: false, why: expect.stringMatching(/^host_stopped: 403/) });
  });

  it("a node that does not hold it is told held_elsewhere, whatever the host's own state", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(false);
    await robotsRead(mini.registry, A);
    const s = session();
    // The standby has read robots too (its own store), so only the hold stands in its way.
    linuxbox.registry.store.setHomePrimaryRobots(A, BASE, 200);
    const reply = await linuxbox.registry.homeArchive.primary.ask(A, "fetch", HOSTS, s);
    expect(reply).toMatchObject({ go: false, why: "held_elsewhere" });
  });

  it("a stop on the standby side reaches the holder through the heartbeat's pauses", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    linuxbox.registry.homeArchive.primary.told(F, "fetch", 429, session());
    const published = linuxbox.holds.heartbeatFields();
    expect(JSON.stringify(published)).toContain(`host:${F}`);
    mini.state.mergeStandby(HOME_ARCHIVE, {}, (published["standbyPauses"] as any)[HOME_ARCHIVE], Date.now());
    expect(mini.registry.homeArchive.primary.pausedUntil(F)).toBe(linuxbox.registry.homeArchive.primary.pausedUntil(F));
  });
});
