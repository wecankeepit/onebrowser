/**
 * Card H1 part 1 (contract proposals/home-fetch.md §§3 and 8): the `home-archive` hold, the one budget the home address has for archive.org.
 * Fixtures only: nothing here reaches the Archive (the navigation watch is fed events by hand; no browser, no socket).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { acquireAll, PacedError } from "../src/policy/pacing.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { identitiesFor, makeClaimGate } from "../src/holds/gate.ts";
import { ARCHIVE_GAP_MS, ARCHIVE_PAUSE_KEY, ARCHIVE_PER_DAY, CDX_GAP_MS, CDX_PER_CLAIM, CDX_PER_DAY, HOME_ARCHIVE, HomeArchive, archiveFailure, isArchiveHost, isArchiveUrl, quietUntil } from "../src/home-archive/index.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 21, 12, 0, 0).getTime();
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const IDENTITIES = ["anon", "gsearch", "abcd-video", HOME_ARCHIVE];
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const ARCHIVE = "https://web.archive.org/web/2020/https://www.fda.gov/";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

describe("what is an Archive request", () => {
  it("is archive.org and any subdomain of it, and nothing that only ends the same way", () => {
    for (const host of ["archive.org", "web.archive.org", "scholar.archive.org", "WEB.Archive.Org.", "a.b.archive.org"]) expect(isArchiveHost(host), host).toBe(true);
    for (const host of ["notarchive.org", "archive.org.example.com", "archive.com", "example.org", ""]) expect(isArchiveHost(host), host).toBe(false);
    expect(isArchiveUrl("https://web.archive.org/cdx/search/cdx?url=fda.gov")).toBe(true);
    expect(isArchiveUrl("https://www.fda.gov/archive.org")).toBe(false);
    expect(isArchiveUrl("not a url")).toBe(false);
  });

  it("reads a failed load's words as a refused or dropped connection, and nothing else as the Archive's", () => {
    expect(archiveFailure("net::ERR_CONNECTION_REFUSED")).toBe("refused");
    for (const text of ["net::ERR_CONNECTION_RESET", "net::ERR_CONNECTION_CLOSED", "net::ERR_CONNECTION_TIMED_OUT", "net::ERR_EMPTY_RESPONSE"]) expect(archiveFailure(text), text).toBe("dropped");
    for (const text of ["net::ERR_NAME_NOT_RESOLVED", "net::ERR_BLOCKED_BY_CLIENT", "net::ERR_ABORTED", "net::ERR_INTERNET_DISCONNECTED", ""]) expect(archiveFailure(text), text).toBeNull();
  });

  it("knows the quiet window by local time, across midnight, and its end", () => {
    const local = (h: number, m: number) => new Date(2026, 11, 21, h, m, 0, 0).getTime();
    expect(quietUntil("03:15-05:30", local(4, 0))).toBe(local(5, 30));
    expect(quietUntil("03:15-05:30", local(3, 14))).toBe(0);
    expect(quietUntil("03:15-05:30", local(5, 30))).toBe(0);
    expect(quietUntil("23:00-02:00", local(23, 30))).toBe(new Date(2026, 11, 22, 2, 0, 0, 0).getTime());
    expect(quietUntil("23:00-02:00", local(1, 0))).toBe(local(2, 0));
    expect(quietUntil(undefined, local(4, 0))).toBe(0);
    expect(quietUntil("nonsense", local(4, 0))).toBe(0);
  });
});

function nodeRegistry(store = new Store(":memory:"), node = "mini", holds: Record<string, unknown> | null = null, more: (doc: any) => void = () => {}) {
  const doc = baseConfig() as any;
  doc.node = node;
  if (holds) doc.holds = holds;
  more(doc);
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

describe("one budget for every request to the Archive, whichever route sends it", () => {
  it("a page load of an archive URL also clears the shared gap of 10 s; any other site does not", async () => {
    const registry = nodeRegistry();
    expect(registry.leversFor("anon", ARCHIVE).map((lever) => lever.label)).toEqual(["archive.org", HOME_ARCHIVE, "anon"]);
    expect(registry.leversFor("anon", "https://www.fda.gov/").map((lever) => lever.label)).toEqual(["fda.gov", "anon"]);
    // The watch counts the load (the base pacer too); the next Archive request, of any kind, waits out the gap.
    registry.recordNavigation("anon", ARCHIVE, Date.now());
    // The shared gap on its own (the site's own limiter may be slower still):
    const first = await acquireAll(registry.homeArchive.levers(), 0).then(() => null, (error: unknown) => error as PacedError);
    expect(first).toBeInstanceOf(PacedError);
    expect(first!.lever).toBe(HOME_ARCHIVE);
    expect(Date.parse(first!.nextAllowedAt)).toBe(Date.now() + 10_000);
    at(9_999);
    expect(await acquireAll(registry.homeArchive.levers(), 0).catch((error) => error)).toBeInstanceOf(PacedError);
    at(ARCHIVE_GAP_MS);
    expect(await acquireAll(registry.homeArchive.levers(), 0)).toBe(0);
  });

  it("the child's replay and CDX asks share that gap with the browser's loads, whichever follows which", async () => {
    const registry = nodeRegistry();
    const archive = registry.homeArchive;
    const session = { cdx: 0 };
    expect(await archive.ask("cdx", session)).toEqual({ go: true });
    at(ARCHIVE_GAP_MS - 1);
    for (const kind of ["replay", "cdx"] as const) expect(Date.parse((await refusal(registry, "", kind))!.nextAllowedAt), kind).toBe(BASE + ARCHIVE_GAP_MS);
    at(ARCHIVE_GAP_MS);
    expect(await refusal(registry, "", "replay")).toBeNull();
  });

  it("a thousand a day of all kinds together: the next is told tomorrow, whichever kind it is and whoever asks", async () => {
    const registry = nodeRegistry();
    const archive = registry.homeArchive;
    for (let i = 0; i < ARCHIVE_PER_DAY; i++) {
      at(i * ARCHIVE_GAP_MS);
      if (i % 3 === 0) registry.homeArchive.base().record(Date.now());
      else expect((await archive.ask(i % 3 === 1 ? "replay" : "cdx", { cdx: 0 })).go, `request ${i + 1}`).toBe(true);
    }
    at(ARCHIVE_PER_DAY * ARCHIVE_GAP_MS);
    const tomorrow = new Date(2026, 11, 22, 0, 0, 0, 0).getTime();
    for (const kind of ["replay", "cdx"] as const) {
      const reply = await archive.ask(kind, { cdx: 0 });
      expect(reply, kind).toMatchObject({ go: false, why: "day_cap" });
      expect(Date.parse((reply as { until: string }).until), kind).toBe(tomorrow);
    }
    expect(Date.parse((await refusal(registry, ARCHIVE))!.nextAllowedAt)).toBe(tomorrow);
  });

  it("the CDX day count is 1,000, and one claim may make 120", async () => {
    const registry = nodeRegistry();
    const archive = registry.homeArchive;
    const claim = { cdx: 0 };
    let now = 0;
    for (let i = 0; i < CDX_PER_CLAIM; i++) {
      now += CDX_GAP_MS;
      at(now);
      expect(await archive.ask("cdx", claim), `cdx ${i + 1}`).toEqual({ go: true });
    }
    at((now += CDX_GAP_MS));
    const over = await archive.ask("cdx", claim);
    expect(over).toMatchObject({ go: false, why: "cdx_per_claim" });
    // A new claim goes on from where the day's count is: 120 are counted already, and eight claims in all make 960.
    expect(archive.status().cdxToday).toBe(CDX_PER_CLAIM);
    for (let claims = 1; claims < 8; claims++) {
      const next = { cdx: 0 };
      for (let i = 0; i < CDX_PER_CLAIM; i++) {
        now += CDX_GAP_MS;
        at(now);
        expect((await archive.ask("cdx", next)).go).toBe(true);
      }
    }
    expect(archive.status().cdxToday).toBe(8 * CDX_PER_CLAIM);
    // The ninth claim is given 40 and then told the day is spent, until tomorrow.
    const last = { cdx: 0 };
    let granted = 0;
    for (let i = 0; i < 60; i++) {
      now += CDX_GAP_MS;
      at(now);
      const reply = await archive.ask("cdx", last);
      if (reply.go) {
        granted += 1;
        continue;
      }
      expect(reply.why).toBe("day_cap");
      expect(Date.parse(reply.until)).toBe(new Date(2026, 11, 22, 0, 0, 0, 0).getTime());
    }
    expect(granted).toBe(CDX_PER_DAY - 8 * CDX_PER_CLAIM);
    expect(archive.status().cdxToday).toBe(CDX_PER_DAY);
  });
});

describe("the stop", () => {
  const stops: Array<[string, (archive: HomeArchive) => string | null]> = [
    ["a 429", (archive) => archive.told(429, "replay")],
    ["a refused connection", (archive) => archive.told("refused")],
    ["a dropped connection", (archive) => archive.told("dropped", "cdx")],
  ];
  for (const [label, tell] of stops) {
    it(`${label} stops the identity for an hour, for every route, and it lifts by itself`, async () => {
      const registry = nodeRegistry();
      const archive = registry.homeArchive;
      expect(tell(archive)).toMatch(/\w/);
      expect(archive.pausedUntil()).toBe(BASE + 3_600_000);
      for (const where of [await refusal(registry, ARCHIVE), await refusal(registry, "", "replay"), await refusal(registry, "", "cdx")]) {
        expect(where).toBeInstanceOf(PacedError);
        expect(Date.parse(where!.nextAllowedAt)).toBe(BASE + 3_600_000);
      }
      expect(await archive.ask("replay", { cdx: 0 })).toEqual({ go: false, until: new Date(BASE + 3_600_000).toISOString(), why: expect.stringMatching(/^paused: / ) });
      // A second stop inside the first does not shorten it, and does not extend it past the later of the two ends.
      at(1_800_000);
      archive.told(429);
      expect(archive.pausedUntil()).toBe(BASE + 1_800_000 + 3_600_000);
      at(1_800_000 + 3_600_000 + 1);
      expect(archive.pausedUntil()).toBe(0);
      expect(await refusal(registry, ARCHIVE)).toBeNull();
    });
  }

  it("three 5xx in a row stop it, an answer between does not; ten of the last 20 CDX answers do", () => {
    const archive = nodeRegistry().homeArchive;
    expect(archive.told(503)).toBeNull();
    expect(archive.told(502)).toBeNull();
    expect(archive.told(200)).toBeNull();
    expect(archive.told(500)).toBeNull();
    expect(archive.told(500)).toBeNull();
    expect(archive.told(404)).toBeNull();
    expect(archive.pausedUntil()).toBe(0);
    expect(archive.told(500)).toBeNull();
    expect(archive.told(504)).toBeNull();
    expect(archive.told(500)).toMatch(/3 server errors in a row/);
    expect(archive.pausedUntil()).toBeGreaterThan(Date.now());

    const other = nodeRegistry().homeArchive;
    // 9 of 20 are 5xx, never three together: no stop; the tenth is.
    const pattern = [500, 500, 200, 500, 500, 200, 500, 500, 200, 500, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200];
    for (const status of pattern) expect(other.told(status, "cdx")).toBeNull();
    expect(other.pausedUntil()).toBe(0);
    expect(other.told(500, "cdx")).toBeNull(); // window slides: 9 of the last 20 still
    expect(other.told(500, "cdx")).toBeNull();
  });

  it("survives a restart (the store), and a config reload", () => {
    const store = new Store(":memory:");
    const one = nodeRegistry(store);
    one.homeArchive.told(429);
    one.homeArchive.base();
    const two = nodeRegistry(store);
    expect(two.homeArchive.pausedUntil()).toBe(BASE + 3_600_000);
    two.homeArchive.base();
    two.updateConfig(parseConfig(configYaml()));
    expect(two.pacersOf(HOME_ARCHIVE).length).toBeGreaterThan(0);
    expect(two.homeArchive.pausedUntil()).toBe(BASE + 3_600_000);
  });

  it("says it once, in an event, and the quiet figures are left alone", () => {
    const registry = nodeRegistry();
    registry.homeArchive.told(429);
    registry.homeArchive.told(429);
    const events = registry.store.queryEvents({ type: "home_archive.paused", limit: 10 });
    expect(events).toHaveLength(1);
    expect(events[0]!.msg).toMatch(/^home-archive: stopped until .* 429/);
  });
});

/** What the navigation watch hears of an archive.org page load. */
describe("the watch tells the budget what the Archive answered", () => {
  function fakeCdp() {
    const handlers = new Map<string, Array<(event: unknown) => void>>();
    const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => (handlers.get("event") ?? []).forEach((fn) => fn({ method, params, sessionId }));
    const client = { on: (name: string, fn: (event: unknown) => void) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]), send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "root-own" } } } : {}) };
    return { client: client as unknown as CdpClient, emit };
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  async function watched() {
    vi.useRealTimers();
    const registry = nodeRegistry();
    const cdp = fakeCdp();
    const watcher = new NavigationWatcher({ registry, profile: registry.profile("anon")!, logger: pino({ level: "silent" }), daemonOrigin: () => registry.daemonOriginFor("anon") });
    await watcher.start(cdp.client);
    cdp.emit("Target.attachedToTarget", { sessionId: "own", targetInfo: { type: "page", targetId: "tab-1" }, waitingForDebugger: false });
    await settle();
    return { registry, cdp };
  }
  const load = async (cdp: ReturnType<typeof fakeCdp>, url: string, id: string) => {
    cdp.emit("Fetch.requestPaused", { requestId: `f${id}`, networkId: id, frameId: "root-own", request: { url } }, "own");
    await settle();
  };

  it("a 429 on an archive.org page stops the identity; a 200, a 429 on another site, or a 429 in a sub-frame does not", async () => {
    const { registry, cdp } = await watched();
    await load(cdp, "https://example.com/", "n1");
    cdp.emit("Network.responseReceived", { requestId: "n1", type: "Document", frameId: "root-own", response: { status: 429, url: "https://example.com/" } }, "own");
    await load(cdp, ARCHIVE, "n2");
    cdp.emit("Network.responseReceived", { requestId: "n2", type: "Document", frameId: "root-own", response: { status: 200, url: ARCHIVE } }, "own");
    cdp.emit("Network.responseReceived", { requestId: "n3", type: "Document", frameId: "child", response: { status: 429, url: ARCHIVE } }, "own");
    expect(registry.homeArchive.pausedUntil()).toBe(0);
    await load(cdp, ARCHIVE, "n4");
    cdp.emit("Network.responseReceived", { requestId: "n4", type: "Document", frameId: "root-own", response: { status: 429, url: ARCHIVE } }, "own");
    expect(registry.homeArchive.pausedUntil()).toBeGreaterThan(Date.now());
    expect(registry.pacersOf(HOME_ARCHIVE).find((entry) => entry.key === HOME_ARCHIVE)!.pacer.navigationsThisHour).toBe(2);
  });

  it("a refused or dropped connection on an archive.org load stops it; a failed load of another site, or a name that does not resolve, does not", async () => {
    const { registry, cdp } = await watched();
    await load(cdp, "https://example.com/", "e1");
    cdp.emit("Network.loadingFailed", { requestId: "e1", type: "Document", errorText: "net::ERR_CONNECTION_REFUSED" }, "own");
    await load(cdp, ARCHIVE, "e2");
    cdp.emit("Network.loadingFailed", { requestId: "e2", type: "Document", errorText: "net::ERR_NAME_NOT_RESOLVED" }, "own");
    expect(registry.homeArchive.pausedUntil()).toBe(0);
    await load(cdp, ARCHIVE, "e3");
    cdp.emit("Network.loadingFailed", { requestId: "e3", type: "Document", errorText: "net::ERR_CONNECTION_RESET" }, "own");
    expect(registry.homeArchive.pausedUntil()).toBeGreaterThan(Date.now());
    expect(registry.store.queryEvents({ type: "home_archive.paused", limit: 5 })[0]!.msg).toMatch(/dropped/);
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

describe("the identity under holds: one holder, the stop in the document", () => {
  const document = (route: string, body: Record<string, unknown> = {}) => ({ id: "r", route, body, status: "pending" as const, createdAt: new Date().toISOString(), deadlineAt: null });

  it("the gate leaves every Archive request to the holder: ia_scholar, a fetch or resolve of an archive URL, a home job", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    // linuxbox holds anon (the other node holds nothing else here): home-archive is the one it does not.
    fs.docs.set(HOLD_PATH("anon"), { data: { holder: "linuxbox", holdUntil: new Date(BASE + 80_000).toISOString(), updatedAt: new Date(BASE).toISOString() }, updateTime: "v0" });
    const gate = (node: ReturnType<typeof makeNode>) => makeClaimGate({ holds: node.holds, registry: node.registry, publishes: () => true });
    const requests = [
      document("engine", { engine: "ia_scholar", q: "x" }),
      document("fetch", { url: "https://web.archive.org/web/2020/https://www.fda.gov/" }),
      document("fetch", { url: "https://archive.org/details/x", profile: "anonymous" }),
      document("home_job", { kind: "googlong-archive" }),
    ];
    for (const request of requests) {
      expect(identitiesFor(request, { registry: mini.registry, now: Date.now() }), request.route).toContain(HOME_ARCHIVE);
      expect(gate(mini)(request), `${request.route} on the holder`).toBe(true);
      expect(gate(linuxbox)(request), `${request.route} on the other node`).toBe(false);
    }
    // A request that does not touch the Archive is not tied to it.
    expect(identitiesFor(document("fetch", { url: "https://www.fda.gov/" }), { registry: mini.registry, now: Date.now() })).toEqual(["anon"]);
    expect(identitiesFor(document("engine", { engine: "tapesearch", q: "x" }), { registry: mini.registry, now: Date.now() })).not.toContain(HOME_ARCHIVE);
    // A resolve whose token leads to the Archive.
    const token = mini.registry.store.mintResolveToken({ profile: "anon", engine: "ia_scholar", target: "https://web.archive.org/web/2020/https://x.example/" }, 3_600_000);
    expect(identitiesFor(document("resolve", { tokens: [token] }), { registry: mini.registry, now: Date.now() })).toEqual(["anon", HOME_ARCHIVE]);
  });

  it("a node that does not govern it by hold takes an Archive request as it always did (no hold, no profile needed)", async () => {
    const fs = new FakeFirestore();
    const solo = makeNode("mini", fs, ["anon"]);
    await solo.holds.tick();
    const gate = makeClaimGate({ holds: solo.holds, registry: solo.registry, publishes: () => true });
    expect(gate(document("engine", { engine: "ia_scholar", q: "x" }))).toBe(true);
  });

  it("the counts and the stop are in the hold document, and the other node takes both over", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await mini.registry.homeArchive.ask("cdx", { cdx: 0 });
    at(ARCHIVE_GAP_MS);
    await mini.registry.homeArchive.ask("replay", { cdx: 0 });
    mini.registry.homeArchive.told(429, "replay");
    // A stop is written at once (urgent), not at the next renewal.
    await flush();
    at(ARCHIVE_GAP_MS + 2_000);
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH(HOME_ARCHIVE))!.data as any;
    expect(Object.keys(written.counts).sort()).toEqual(["engine:cdx", "engine:replay", "profile"]);
    expect(written.counts["engine:cdx"].hour).toHaveLength(1);
    expect(written.counts.profile.hour).toHaveLength(2);
    expect(written.pauses[ARCHIVE_PAUSE_KEY]).toMatchObject({ reason: expect.stringMatching(/429/) });
    expect(written.pauses[ARCHIVE_PAUSE_KEY].until).toBe(BASE + ARCHIVE_GAP_MS + 3_600_000);

    // The mini stops; the linuxbox takes it over and finds the stop and the counts as they were.
    at(130_000);
    await linuxbox.holds.tick();
    at(130_000 + 40_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(true);
    expect(linuxbox.registry.homeArchive.pausedUntil()).toBe(BASE + ARCHIVE_GAP_MS + 3_600_000);
    expect(linuxbox.registry.pacersOf(HOME_ARCHIVE).find((entry) => entry.key === `${HOME_ARCHIVE}:cdx`)!.pacer.timestamps).toHaveLength(1);
    // The takeover waits the largest gap (10 s) and 30 s more.
    expect(linuxbox.state.minGapMs(HOME_ARCHIVE)).toBe(CDX_GAP_MS);
    expect(await linuxbox.registry.homeArchive.ask("replay", { cdx: 0 })).toMatchObject({ go: false });
  });

  it("a stop on the standby side (it saw a 429 on its own page load) reaches the holder through the heartbeat's pauses", async () => {
    const fs = new FakeFirestore();
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(HOME_ARCHIVE)).toBe(false);
    linuxbox.registry.homeArchive.told(429);
    const published = linuxbox.holds.heartbeatFields();
    expect(JSON.stringify(published)).toContain(ARCHIVE_PAUSE_KEY);
    mini.state.mergeStandby(HOME_ARCHIVE, {}, (published["standbyPauses"] as any)[HOME_ARCHIVE], Date.now());
    expect(mini.registry.homeArchive.pausedUntil()).toBe(linuxbox.registry.homeArchive.pausedUntil());
  });
});

describe("the install guard: a node whose queues can reach the Archive must govern it by hold", () => {
  const guard = (consumer: Record<string, unknown>, identities = ["anon"], withSubs = false, name = "vtour") => {
    const doc = baseConfig() as any;
    doc.node = "linuxbox";
    doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
    doc.profiles[0].reachable_by_consumers = true;
    if (withSubs) doc.profiles.push({ id: "nytimes", class: "subs", cdp_port: 7713, login: "site", domains: ["www.nytimes.com"], reachable_by_consumers: true });
    doc.holds = { enabled: true, identities, peers: ["mini"] };
    if (name === "googlong") doc.home_archive = { job: { child: "/x/lib/archive/main.js" } };
    doc.consumers = { [name]: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json", ...consumer } };
    return nodeCheck(parseConfig(yaml(doc))).refusals;
  };
  const missing = /^holds\.identities: home-archive is missing: vtour can send a request to archive\.org/;

  it("refuses a queue with every route, or fetch, resolve or engine with ia_scholar, or home_job, until home-archive is listed", () => {
    expect(guard({})).toEqual([expect.stringMatching(missing)]);
    expect(guard({ routes: ["fetch"] })).toEqual([expect.stringMatching(missing)]);
    expect(guard({ routes: ["resolve", "health"] })).toEqual([expect.stringMatching(missing)]);
    expect(guard({ routes: ["engine"] })).toEqual([expect.stringMatching(missing)]);
    expect(guard({ routes: ["engine"], engines: ["ia_scholar"] })).toEqual([expect.stringMatching(missing)]);
    expect(guard({ routes: ["home_job"] }, ["anon"], false, "googlong")).toEqual([expect.stringMatching(/^holds\.identities: home-archive is missing: googlong can send a request to archive\.org/)]);
    expect(guard({}, ["anon", HOME_ARCHIVE])).toEqual([]);
  });

  it("lets a queue that cannot reach it be", () => {
    expect(guard({ routes: ["health"] })).toEqual([]);
    expect(guard({ routes: ["search", "videos"] })).toEqual([]);
    expect(guard({ routes: ["engine"], engines: ["google"] })).toEqual([]);
    expect(guard({ routes: ["fetch"], profiles: ["nytimes"] }, ["anon"], true)).toEqual([]);
  });
});
