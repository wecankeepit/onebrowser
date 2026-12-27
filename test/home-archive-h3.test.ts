import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { acquireAll, PacedError } from "../src/policy/pacing.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { ARCHIVE_PAUSE_KEY, ARCHIVE_PAUSE_MS, ARCHIVE_RECOVERED, ARCHIVE_REPEAT_PAUSE_MS, HOME_ARCHIVE } from "../src/home-archive/index.ts";
import type { PrimarySession } from "../src/home-archive/primary.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const HOUR = ARCHIVE_PAUSE_MS;
const DAY = ARCHIVE_REPEAT_PAUSE_MS;
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const IDENTITIES = ["anon", "gsearch", "abcd-video", HOME_ARCHIVE];
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const A = "www.accessdata.fda.gov";
const session = (): PrimarySession => ({ open: new Map() });
const ISO = (ms: number) => new Date(BASE + ms).toISOString();
const ARCHIVE = "https://web.archive.org/web/2020/https://www.fda.gov/";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

function nodeRegistry(store = new Store(":memory:"), node = "mini", holds: Record<string, unknown> | null = null, notBefore: string | null = null) {
  const doc = baseConfig() as any;
  doc.node = node;
  if (holds) doc.holds = holds;
  doc.home_archive = { primary_hosts: [A], ...(notBefore ? { archive_not_before: notBefore } : {}) };
  return new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
}

const refusal = async (registry: Registry, url: string, kind?: "replay" | "cdx") => {
  const levers = kind ? registry.homeArchive.levers(kind) : registry.leversFor("anon", url);
  try {
    await acquireAll(levers, 0);
    return null;
  } catch (error) {
    if (error instanceof PacedError) return error;
    throw error;
  }
};

describe("the config key", () => {
  it("is an ISO time with a zone, optional, and read as such", () => {
    const read = (value: string | undefined) => parseConfig(yaml({ ...(baseConfig() as any), home_archive: { ...(value !== undefined ? { archive_not_before: value } : {}) } })).home_archive;
    expect(read("2026-12-24T13:00:00Z")).toMatchObject({ archive_not_before: "2026-12-24T13:00:00Z" });
    expect(read("2026-12-24T08:00:00-05:00")).toMatchObject({ archive_not_before: "2026-12-24T08:00:00-05:00" });
    expect(read(undefined)).not.toHaveProperty("archive_not_before");
    for (const bad of ["tomorrow", "2026-12-24", "2026-12-24T13:00:00", "2026-13-45T25:61:00Z", ""]) expect(() => read(bad), bad).toThrow();
  });
});

describe("archive_not_before", () => {
  const NOT_BEFORE = BASE + 5 * HOUR;

  it("stops every path that asks the Archive's budget until then, with that time, and lets them go after it", async () => {
    const registry = nodeRegistry(new Store(":memory:"), "mini", null, new Date(NOT_BEFORE).toISOString());
    const archive = registry.homeArchive;
    expect(archive.pausedUntil()).toBe(NOT_BEFORE);
    expect(archive.pauseReason()).toBe(`archive_not_before ${new Date(NOT_BEFORE).toISOString()}`);
    for (const where of [await refusal(registry, ARCHIVE), await refusal(registry, "", "replay"), await refusal(registry, "", "cdx")]) {
      expect(where).toBeInstanceOf(PacedError);
      expect(Date.parse(where!.nextAllowedAt)).toBe(NOT_BEFORE);
    }
    expect(await archive.ask("replay", { cdx: 0 })).toEqual({ go: false, until: new Date(NOT_BEFORE).toISOString(), why: `paused: archive_not_before ${new Date(NOT_BEFORE).toISOString()}` });
    expect(await archive.ask("cdx", { cdx: 0 })).toMatchObject({ go: false, until: new Date(NOT_BEFORE).toISOString() });
    expect(archive.status()).toMatchObject({ pausedUntil: new Date(NOT_BEFORE).toISOString() });
    vi.setSystemTime(NOT_BEFORE);
    expect(archive.pausedUntil()).toBe(0);
    expect(await archive.ask("replay", { cdx: 0 })).toEqual({ go: true });
  });

  it("leaves a listed primary host as it is while the Archive is held back", async () => {
    const registry = nodeRegistry(new Store(":memory:"), "mini", null, new Date(NOT_BEFORE).toISOString());
    const s = session();
    expect(await registry.homeArchive.primary.ask(A, "robots", [A], s)).toEqual({ go: true });
    expect(registry.homeArchive.primary.pausedUntil(A)).toBe(0);
  });

  it("takes the later of it and a stop that is stored, either way round", async () => {
    const registry = nodeRegistry(new Store(":memory:"), "mini", null, new Date(NOT_BEFORE).toISOString());
    // A stop that ends before it: it is the later end that counts.
    registry.homeArchive.adoptPause(BASE + HOUR, "429");
    expect(registry.homeArchive.pausedUntil()).toBe(NOT_BEFORE);
    // A stop that ends after it.
    registry.homeArchive.adoptPause(NOT_BEFORE + HOUR, "429 on the other node");
    expect(registry.homeArchive.pausedUntil()).toBe(NOT_BEFORE + HOUR);
    expect(registry.homeArchive.pauseReason()).toBe("429 on the other node");
    // The stored stop is the stored one's, whatever the key says: a failure inside it neither shortens nor loses it.
    const store = new Store(":memory:");
    const other = nodeRegistry(store, "mini", null, new Date(NOT_BEFORE).toISOString());
    other.homeArchive.told(429);
    expect(other.homeArchive.pausedUntil()).toBe(NOT_BEFORE);
    // The stored stop is its own hour, kept beside the key (so it still stands if the key is taken away).
    expect(store.homeArchivePause()).toMatchObject({ until: BASE + HOUR });
    other.homeArchive.told(429, "replay");
    expect(other.homeArchive.pausedUntil()).toBe(NOT_BEFORE);
  });

  it("is read live: a reload that sets it holds the Archive back at once, and one that removes it lets it go", async () => {
    const registry = nodeRegistry();
    expect(registry.homeArchive.pausedUntil()).toBe(0);
    const doc = baseConfig() as any;
    doc.home_archive = { primary_hosts: [A], archive_not_before: new Date(NOT_BEFORE).toISOString() };
    registry.updateConfig(parseConfig(yaml(doc)));
    expect(registry.homeArchive.pausedUntil()).toBe(NOT_BEFORE);
    registry.updateConfig(parseConfig(configYaml()));
    expect(registry.homeArchive.pausedUntil()).toBe(0);
  });

  it("is a config without the key: today's behaviour for a stop (an hour)", () => {
    const registry = nodeRegistry();
    registry.homeArchive.told(429);
    expect(registry.homeArchive.pausedUntil()).toBe(BASE + HOUR);
  });
});

describe("the first request after a stop, refused again", () => {
  it("stops it for a day, whichever way it was refused; the stop before it was an hour", () => {
    for (const refused of [(a: any) => a.told(429, "replay"), (a: any) => a.told("refused"), (a: any) => a.told("dropped", "cdx")]) {
      at(0);
      const archive = nodeRegistry().homeArchive;
      archive.told(429);
      expect(archive.pausedUntil()).toBe(BASE + HOUR);
      at(HOUR + 1_000);
      expect(archive.pausedUntil()).toBe(0);
      expect(refused(archive)).toMatch(/the first request after a stop; stopped for a day/);
      expect(archive.pausedUntil()).toBe(BASE + HOUR + 1_000 + DAY);
    }
  });

  it("a Retry-After longer than a day wins, as a longer one wins over an hour (it is held at a day by the existing cap)", () => {
    const archive = nodeRegistry().homeArchive;
    archive.told(429);
    at(HOUR + 1_000);
    archive.told(429, "replay", 2 * DAY);
    expect(archive.pausedUntil()).toBe(BASE + HOUR + 1_000 + DAY);
    expect(archive.pauseReason()).toMatch(/Retry-After 86400 s/);
  });

  it("only the first request counts: a stop that follows an answer of another kind is an hour again, and so is one that follows nothing", () => {
    const archive = nodeRegistry().homeArchive;
    archive.told(429);
    at(HOUR + 1_000);
    expect(archive.told(200, "replay")).toBeNull();
    at(HOUR + 2_000);
    archive.told(429);
    expect(archive.pausedUntil()).toBe(BASE + HOUR + 2_000 + HOUR);
    // A first-ever refusal, with no stop before it.
    const fresh = nodeRegistry().homeArchive;
    fresh.told(429);
    expect(fresh.pausedUntil()).toBe(BASE + HOUR + 2_000 + HOUR);
  });

  it("any other answer after a stop ends the memory: a 404, a 5xx that has not stopped it, a 200", () => {
    for (const answer of [200, 404, 503]) {
      at(0);
      const archive = nodeRegistry().homeArchive;
      archive.told(429);
      at(HOUR + 1_000);
      archive.told(answer);
      at(HOUR + 2_000);
      archive.told(429);
      expect(archive.pausedUntil(), String(answer)).toBe(BASE + HOUR + 2_000 + HOUR);
    }
  });

  it("is kept through a restart between the two refusals, and through a restart after the answer that ended it", () => {
    const store = new Store(":memory:");
    nodeRegistry(store).homeArchive.told(429);
    at(HOUR + 1_000);
    const restarted = nodeRegistry(store);
    expect(restarted.homeArchive.pausedUntil()).toBe(0);
    expect(restarted.homeArchive.told(429, "replay")).toMatch(/stopped for a day/);
    expect(restarted.homeArchive.pausedUntil()).toBe(BASE + HOUR + 1_000 + DAY);
    // After a day, the answer that follows is a 200: written as recovered, kept by the store, and the next refusal is an hour.
    at(HOUR + 1_000 + DAY + 1_000);
    const again = nodeRegistry(store);
    again.homeArchive.told(200, "replay");
    expect(store.homeArchivePause()).toMatchObject({ until: 0, reason: ARCHIVE_RECOVERED });
    const third = nodeRegistry(store);
    expect(third.homeArchive.pausedUntil()).toBe(0);
    third.homeArchive.told(429);
    expect(third.homeArchive.pausedUntil()).toBe(BASE + HOUR + 1_000 + DAY + 1_000 + HOUR);
  });

  it("does not turn a stop that is still open into a day, nor stop an answer that is not a refusal", () => {
    const archive = nodeRegistry().homeArchive;
    archive.told(429);
    at(HOUR - 1_000);
    archive.told(429);
    expect(archive.pausedUntil()).toBe(BASE + HOUR - 1_000 + HOUR);
    const quiet = nodeRegistry().homeArchive;
    expect(quiet.told(200)).toBeNull();
    expect(quiet.pausedUntil()).toBe(0);
  });

  it("says it in the event once, and without any new field", () => {
    const registry = nodeRegistry();
    registry.homeArchive.told(429);
    at(HOUR + 1_000);
    registry.homeArchive.told(429);
    const events = registry.store.queryEvents({ type: "home_archive.paused", limit: 10 });
    expect(events).toHaveLength(2);
    expect(events[0]!.msg).toMatch(/^home-archive: stopped until .*the first request after a stop; stopped for a day/);
  });
});

describe("both nodes", () => {
  function makeNode(name: string, fs: FakeFirestore, store = new Store(":memory:")) {
    const registry = nodeRegistry(store, name, { enabled: true, identities: IDENTITIES, peers: ["mini", "linuxbox"].filter((n) => n !== name) });
    const state = new RegistryHoldState({ registry });
    const holds = new Holds({
      node: name,
      store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
      state,
      identities: () => IDENTITIES,
      prefer: () => ({}),
      peers: () => ["mini", "linuxbox"].filter((n) => n !== name),
      ready: () => true,
      record: () => {},
    });
    registry.setHolds(holds);
    return { name, registry, holds, state };
  }

  it("the day's stop rides in the hold as its pause, and the other node takes it over to the same end", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.homeArchive.told(429, "replay");
    await flush();
    at(HOUR + 1_000);
    mini.registry.homeArchive.told(429, "replay");
    await flush();
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(HOME_ARCHIVE))!.data as any;
    expect(written.pauses[ARCHIVE_PAUSE_KEY].until).toBe(BASE + HOUR + 1_000 + DAY);
    expect(written.pauses[ARCHIVE_PAUSE_KEY].reason).toMatch(/stopped for a day/);
    // The mini goes; the linuxbox takes the hold and the stop with it.
    at(HOUR + 1_000 + 130_000);
    await linuxbox.holds.tick();
    at(HOUR + 1_000 + 130_000 + 40_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(BASE + HOUR + 1_000 + DAY);
    expect(await linuxbox.registry.homeArchive.ask("replay", { cdx: 0 })).toMatchObject({ go: false, until: ISO(HOUR + 1_000 + DAY) });
  });

  it("a node that took the hold while the hour's stop was open has it stored, so its first request after it, refused again, is a day", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.homeArchive.told(429, "replay");
    await flush();
    at(1_000);
    await mini.holds.tick();
    // The mini goes; the linuxbox takes the hold, and the stop, while it is open.
    at(170_000);
    await linuxbox.holds.tick();
    at(210_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(BASE + HOUR);
    at(HOUR + 10_000);
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(0);
    linuxbox.registry.homeArchive.told(429, "cdx");
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(BASE + HOUR + 10_000 + DAY);
  });

  it("archive_not_before is each node's own config, read by each, and the hold's pause carries the later end", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    const doc = baseConfig() as any;
    doc.node = "mini";
    doc.holds = { enabled: true, identities: IDENTITIES, peers: ["linuxbox"] };
    doc.home_archive = { primary_hosts: [A], archive_not_before: ISO(3 * HOUR) };
    mini.registry.updateConfig(parseConfig(yaml(doc)));
    expect(mini.registry.homeArchive.pausedUntil()).toBe(BASE + 3 * HOUR);
    const snapshot = mini.state.snapshot(HOME_ARCHIVE, Date.now());
    expect(snapshot.pauses[ARCHIVE_PAUSE_KEY]).toMatchObject({ until: BASE + 3 * HOUR });
  });
});
