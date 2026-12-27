/**
 * One queue a project (card v1; contract proposals/vtour-client.md): every entry under `consumers` is its own listener,
 * built from the same code, and the limits sit below the listeners. Two consumers, one lever: a request on one queue is
 * refused because the other just spent the slot, a wall met on one pauses the other, a cache hit on one is the other's
 * answer. Driven through startConsumers on one registry, each queue an in-memory store, no project and no credential.
 */
import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { engineIds, loadEngines } from "../src/engines/index.ts";
import { startConsumers, type StartedConsumers } from "../src/consumers/googlong/index.ts";
import { cacheKey, CACHE_TTL_MS } from "../src/consumers/googlong/routes.ts";
import { success } from "../src/consumers/googlong/envelope.ts";
import type { GooglongSeats } from "../src/consumers/googlong/seat.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const logger = pino({ level: "silent" });

const block = (more: Record<string, unknown> = {}) => ({
  enabled: true,
  project_id: "a-project",
  credentials: "file:/nowhere/key.json",
  ...more,
});

function configWith(consumers: Record<string, unknown>, nytimesReachable = false) {
  const doc = baseConfig() as Record<string, unknown>;
  doc["consumers"] = consumers;
  if (nytimesReachable) (doc["profiles"] as Record<string, unknown>[])[1]!["reachable_by_consumers"] = true;
  return parseConfig(yaml(doc));
}

function registryFor(config: ReturnType<typeof parseConfig>): Registry {
  return new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

/** A seat port that says how often it was reached. */
function seatPort() {
  const reached: string[] = [];
  const port: GooglongSeats = {
    turn: async () => (reached.push("turn"), { ok: false, turnId: null, error: "failed", detail: "x", message: "x", trace: [] }) as never,
    catalog: async () => (reached.push("catalog"), []),
    state: async () => ({ ready: true, busy: false, driver: null, budget: null }),
    googlongToday: () => 0,
    taking: () => false,
    ceiling: () => 30,
  };
  return { port, reached };
}

const running: StartedConsumers[] = [];
afterEach(() => {
  for (const one of running.splice(0)) one.stop();
});

/** Two queues on one registry: googlong (no route list) and vtour (health and videos). */
async function twoQueues(vtour: Record<string, unknown> = { routes: ["health", "videos"] }, nytimesReachable = false) {
  const config = configWith({ googlong: block(), vtour: block({ project_id: "less-half-baked", ...vtour }) }, nytimesReachable);
  const registry = registryFor(config);
  const stores = { googlong: new FakeRequestStore(), vtour: new FakeRequestStore() };
  const seats = seatPort();
  const consumers = await startConsumers({ registry, config, logger, version: "1.1.0", seats: seats.port, storeFor: (name) => stores[name as keyof typeof stores] });
  running.push(consumers);
  return { registry, stores, consumers, seats };
}

async function answered(store: FakeRequestStore, id: string) {
  for (let i = 0; i < 400; i++) {
    const done = store.finished.find((f) => f.id === id);
    if (done) return done.envelope as unknown as { ok: boolean; cached?: boolean; error?: { code: string; detail?: string; message?: string; retryAfterSec?: number } };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no answer to ${id}`);
}

describe("the config: one block a consumer", () => {
  it("keeps googlong's block as it is, and takes another under its own name with routes and a database", () => {
    const config = configWith({ googlong: block({ seats: { take: true } }), vtour: block({ routes: ["health", "videos"], database: "onebrowser-queue" }) });
    expect(config.consumers["googlong"]).toMatchObject({ enabled: true, collection: "onebrowser/v1/requests", seats: { take: true, daily_turns: 30 } });
    expect(config.consumers["googlong"]!.routes).toBeUndefined();
    expect(config.consumers["vtour"]).toMatchObject({ routes: ["health", "videos"], database: "onebrowser-queue" });
  });

  it("refuses a seats block on any consumer but googlong, an empty route list, and a name that is not a plain word", () => {
    expect(() => configWith({ vtour: block({ seats: { take: false } }) })).toThrow(/belongs to the search consumer alone/);
    expect(() => configWith({ vtour: block({ routes: [] }) })).toThrow();
    expect(() => configWith({ "Vtour Queue": block() })).toThrow(/Vtour Queue: Invalid key/);
  });
});

describe("two consumers, one set of limits (card v1)", () => {
  it("refuses a request on vtour's queue rate_limited while googlong's holds the profile's one navigation", async () => {
    const { registry, stores } = await twoQueues();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    (registry as unknown as { ensureAwake: () => Promise<void> }).ensureAwake = () => held;

    stores.googlong.add({ id: "g1", route: "videos", body: { q: "river barges" } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    stores.vtour.add({ id: "v1", route: "videos", body: { q: "canal locks" } });
    expect(await answered(stores.vtour, "v1")).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSec: 3 } });
    // A route vtour may not send is refused as that, never as a busy profile it was never going to use.
    stores.vtour.add({ id: "v0", route: "search", body: { q: "canal locks" } });
    expect(await answered(stores.vtour, "v0")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await answered(stores.vtour, "v1")).error!.detail ?? (await answered(stores.vtour, "v1")).error!.message).toMatch(/anon profile is already fetching/);

    release();
    expect(await answered(stores.googlong, "g1")).toMatchObject({ ok: false, error: { code: "upstream" } });
  });

  it("refuses vtour's search rate_limited because googlong's just spent the slot: the pacing is the registry's", async () => {
    const { registry, stores } = await twoQueues();
    const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown };
    r.ensureAwake = async () => undefined;
    // A browser that lets the request through pacing and then has no page: the slot is spent, the answer `upstream`.
    r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });

    stores.googlong.add({ id: "g1", route: "videos", body: { q: "river barges" } });
    expect(await answered(stores.googlong, "g1")).toMatchObject({ ok: false, error: { code: "upstream" } });
    stores.vtour.add({ id: "v1", route: "videos", body: { q: "canal locks" } });
    const refused = await answered(stores.vtour, "v1");
    expect(refused).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(refused.error!.retryAfterSec).toBeGreaterThan(0);
    expect(registry.store.recentEvents(50).some((e) => e.type === "policy.paced")).toBe(true);
  });

  it("answers vtour `challenge` for a wall googlong's request met, without a navigation", async () => {
    const { registry, stores } = await twoQueues();
    // What googlong's run records when Google walls it: one challenge on the profile, for google.com.
    registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.google.com/sorry/index", title: "Sorry", reason: "unusual traffic", during: "session" });
    const r = registry as unknown as { ensureAwake: () => Promise<void> };
    let woke = 0;
    r.ensureAwake = async () => void woke++;
    stores.vtour.add({ id: "v1", route: "videos", body: { q: "canal locks" } });
    const walled = await answered(stores.vtour, "v1");
    expect(walled).toMatchObject({ ok: false, error: { code: "challenge" } });
    // Card L1: the ladder's first rung, an hour from the wall.
    expect(walled.error!.retryAfterSec).toBeGreaterThan(3590);
    expect(woke).toBe(0);
  });

  it("serves vtour from the cache an answer to googlong's same query wrote, with no profile held", async () => {
    const { registry, stores } = await twoQueues();
    const body = { q: "river barges" };
    // What googlong's successful run leaves: its answer in the one response cache, keyed on route and body.
    registry.store.cacheResponse(cacheKey("videos", body), "videos", success("google_videos" as never, { query: "river barges", results: [] }), 60_000);
    const r = registry as unknown as { ensureAwake: () => Promise<void> };
    let woke = 0;
    r.ensureAwake = async () => void woke++;
    stores.vtour.add({ id: "v1", route: "videos", body });
    expect(await answered(stores.vtour, "v1")).toMatchObject({ ok: true, cached: true });
    expect(woke).toBe(0);
  });
});

describe("what a queue may send (card v1)", () => {
  it("refuses a route outside vtour's list not_found with nothing fetched, and answers its health", async () => {
    const { registry, stores } = await twoQueues();
    const r = registry as unknown as { ensureAwake: () => Promise<void> };
    let woke = 0;
    r.ensureAwake = async () => void woke++;
    stores.vtour.add({ id: "v1", route: "search", body: { q: "canal locks" } });
    stores.vtour.add({ id: "v2", route: "fetch", body: { url: "https://example.org/" } });
    stores.vtour.add({ id: "v3", route: "health" });
    expect(await answered(stores.vtour, "v1")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await answered(stores.vtour, "v2")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await answered(stores.vtour, "v3")).toMatchObject({ ok: true });
    expect(woke).toBe(0);
  });

  it("lets googlong, with no list, send every route as before", async () => {
    const { stores } = await twoQueues();
    stores.googlong.add({ id: "g1", route: "search", body: {} });
    // Through to the route's own check: a search without a query is a bad request, not a refused route.
    expect(await answered(stores.googlong, "g1")).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("never lets vtour reach the seat route, though the daemon passes the seats; googlong's reaches it", async () => {
    const { stores, seats } = await twoQueues({});
    stores.vtour.add({ id: "v1", route: "seat_catalog" });
    stores.vtour.add({ id: "v2", route: "seat", body: { site: "gemini.google.com" } });
    expect(await answered(stores.vtour, "v1")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await answered(stores.vtour, "v2")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(seats.reached).toEqual([]);
    stores.googlong.add({ id: "g1", route: "seat_catalog" });
    expect(await answered(stores.googlong, "g1")).toMatchObject({ ok: true });
    expect(seats.reached).toEqual(["catalog"]);
  });
});

describe("who asked is the queue (card v1)", () => {
  it("names the consumer in each answer's event row, with the profile beside it", async () => {
    const { registry, stores } = await twoQueues();
    stores.vtour.add({ id: "vtour_1", route: "videos", body: {} });
    stores.vtour.add({ id: "vtour_2", route: "search", body: { q: "x" } });
    stores.googlong.add({ id: "g_1", route: "health" });
    for (const id of ["vtour_1", "vtour_2"]) await answered(stores.vtour, id);
    await answered(stores.googlong, "g_1");
    const rows = registry.store.recentEvents(50).filter((e) => e.type === "consumer.answered");
    const row = (id: string) => rows.find((e) => e.msg.includes(id))!;
    expect(row("vtour_1").msg).toMatch(/^vtour videos google_videos on anon vtour_1: bad_request in \d+ms, claimed \d+ms after it was written$/);
    expect(row("vtour_1").profile).toBe("anon");
    // A route the queue may not send is for no profile.
    expect(row("vtour_2").msg).toMatch(/^vtour search google on anon vtour_2: not_found in \d+ms, claimed \d+ms after it was written$/);
    expect(row("vtour_2").profile).toBeNull();
    expect(row("g_1").msg).toMatch(/^googlong health g_1: ok in \d+ms, claimed \d+ms after it was written$/);
    expect(row("g_1").profile).toBeNull();
  });
});

describe("one consumer failing never stops another (card v1)", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it("starts vtour when googlong's credential is readable by others, and health says which is listening", async () => {
    dir = await mkdtemp(join(tmpdir(), "onebrowser-v1-"));
    const loose = join(dir, "googlong-sa.json");
    await writeFile(loose, "{}");
    await chmod(loose, 0o644);
    const config = configWith({
      googlong: block({ credentials: `file:${loose}` }),
      vtour: block({ routes: ["health"] }),
      gone: block({ credentials: `file:${join(dir, "absent.json")}` }),
      quiet: block({ enabled: false }),
    });
    const registry = registryFor(config);
    const vtour = new FakeRequestStore();
    const consumers = await startConsumers({ registry, config, logger, version: "1.1.0", storeFor: (name) => (name === "vtour" ? vtour : undefined) });
    running.push(consumers);

    // The credential checks apply to each consumer: googlong's loose key refuses googlong alone.
    expect(consumers.get("googlong")).toBeNull();
    expect(consumers.get("vtour")).not.toBeNull();
    const states = Object.fromEntries(consumers.states().map((s) => [s.name, s.state]));
    expect(states).toEqual({ googlong: "failed", vtour: "listening", gone: "no_credential", quiet: "off" });
    expect(registry.store.recentEvents(50).some((e) => e.type === "consumer.start_failed" && e.msg.startsWith("googlong:"))).toBe(true);

    vtour.add({ id: "v1", route: "health" });
    expect(await answered(vtour, "v1")).toMatchObject({ ok: true });
  });
});

describe("which engines a queue may ask for (card v2)", () => {
  const vtourEngines = { routes: ["health", "videos", "search", "engine", "fetch"], engines: ["google_videos", "google"] };
  type Health = { ok: boolean; engines: Record<string, unknown>; profiles: Record<string, string>; breaker: Record<string, string>; asleep: string[] };

  it("takes an engine list beside the route list, and refuses an id no recipe has, by name, and an empty list", () => {
    expect(configWith({ vtour: block(vtourEngines) }).consumers["vtour"]!.engines).toEqual(["google_videos", "google"]);
    expect(configWith({ googlong: block() }).consumers["googlong"]!.engines).toBeUndefined();
    expect(() => configWith({ vtour: block({ engines: ["google", "people_somewhere"] }) })).toThrow(/consumers\.vtour\.engines\[1\]: "people_somewhere" is no engine of this daemon's/);
    expect(() => configWith({ vtour: block({ engines: [] }) })).toThrow();
  });

  it("refuses an engine outside the list not_found, with nothing fetched and no profile held or named; listed ones go through", async () => {
    const { registry, stores } = await twoQueues(vtourEngines);
    const r = registry as unknown as { ensureAwake: () => Promise<void> };
    let woke = 0;
    r.ensureAwake = async () => void woke++;
    stores.vtour.add({ id: "vtour_people", route: "engine", body: { engine: "people_truepeoplesearch", params: { name: "x" } } });
    stores.vtour.add({ id: "vtour_none", route: "engine", body: {} });
    const people = await answered(stores.vtour, "vtour_people");
    expect(people).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(people.error!.message).toMatch(/may not ask for the "people_truepeoplesearch" engine/);
    expect(await answered(stores.vtour, "vtour_none")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(woke).toBe(0);
    // Listed: through to the route's own check (no query is a bad request), and fetch is a route, not an engine.
    stores.vtour.add({ id: "vtour_search", route: "search", body: {} });
    expect(await answered(stores.vtour, "vtour_search")).toMatchObject({ ok: false, error: { code: "bad_request" } });
    stores.vtour.add({ id: "vtour_fetch", route: "fetch", body: {} });
    expect((await answered(stores.vtour, "vtour_fetch")).error?.code).not.toBe("not_found");
    const row = registry.store.recentEvents(50).find((e) => e.type === "consumer.answered" && e.msg.includes("vtour_people"))!;
    expect(row.msg).toMatch(/^vtour engine people_truepeoplesearch on anon vtour_people: not_found in \d+ms/);
    expect(row.profile).toBeNull();
  });

  it("refuses an unlisted engine not_found while googlong's request holds its profile: never asked for a profile", async () => {
    const { registry, stores } = await twoQueues(vtourEngines);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    (registry as unknown as { ensureAwake: () => Promise<void> }).ensureAwake = () => held;
    stores.googlong.add({ id: "g1", route: "videos", body: { q: "river barges" } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    stores.vtour.add({ id: "v1", route: "engine", body: { engine: "quodb", params: { q: "x" } } });
    expect(await answered(stores.vtour, "v1")).toMatchObject({ ok: false, error: { code: "not_found" } });
    release();
    await answered(stores.googlong, "g1");
  });

  it("tells a listed queue of its engines alone and the profiles they use or a consumer may fetch as; googlong of all", async () => {
    const { stores } = await twoQueues(vtourEngines);
    stores.vtour.add({ id: "v1", route: "health" });
    stores.googlong.add({ id: "g1", route: "health" });
    const vtour = (await answered(stores.vtour, "v1")) as unknown as Health;
    const googlong = (await answered(stores.googlong, "g1")) as unknown as Health;
    expect(Object.keys(vtour.engines).sort()).toEqual(["google", "google_videos"]);
    expect(Object.keys(vtour.profiles)).toEqual(["anonymous"]);
    expect(Object.keys(vtour.breaker)).toEqual(["anonymous"]);
    expect(Object.keys(googlong.engines)).toEqual(engineIds());
    expect(Object.keys(googlong.profiles).sort()).toEqual(["anonymous", "nytimes"]);
    expect(Object.keys(googlong.breaker).sort()).toEqual(["anonymous", "nytimes"]);
  });

  it("shows a listed queue a profile no engine of its uses where a consumer may name it in fetch", async () => {
    const { stores } = await twoQueues(vtourEngines, true);
    stores.vtour.add({ id: "v1", route: "health" });
    const vtour = (await answered(stores.vtour, "v1")) as unknown as Health;
    expect(Object.keys(vtour.profiles).sort()).toEqual(["anonymous", "nytimes"]);
  });
});

describe("which profiles a queue may reach (card v3)", () => {
  const allRoutes = ["health", "videos", "search", "engine", "fetch", "resolve", "tapesearch/episode"];
  type Health = { engines: Record<string, unknown>; profiles: Record<string, string>; breaker: Record<string, string>; asleep: string[] };
  type Answer = Awaited<ReturnType<typeof answered>>;
  const quiet = (registry: Registry) => {
    const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown };
    let woke = 0;
    r.ensureAwake = async () => void woke++;
    r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });
    return () => woke;
  };
  const mint = (registry: Registry, profile: string) =>
    registry.store.mintResolveToken({ profile, engine: "google", target: "https://www.google.com/goto?url=CAESXgHrOzAV" }, CACHE_TTL_MS);
  const refusedAsUnreachable = (answer: Answer, name: string) => {
    expect(answer).toMatchObject({ ok: false, error: { code: "blocked_by_policy" } });
    expect(answer.error!.message).toBe(`"${name}" is not a profile a consuming project may name`);
  };

  it("takes a profile list of the config's ids, reachable or not, and refuses an id no profile has, by name", () => {
    expect(configWith({ vtour: block({ profiles: ["anon", "nytimes"] }) }).consumers["vtour"]!.profiles).toEqual(["anon", "nytimes"]);
    expect(() => configWith({ vtour: block({ profiles: ["anon", "social-linkedin"] }) })).toThrow(/consumers\.vtour\.profiles\[1\]: "social-linkedin" is no profile of this config/);
    expect(() => configWith({ vtour: block({ profiles: [] }) })).toThrow();
  });

  it("refuses every engine, the episode route, fetch's default and a resolve token on a profile outside the list, before any wake", async () => {
    const { registry, stores } = await twoQueues({ routes: allRoutes, profiles: ["nytimes"] }, true);
    const woke = quiet(registry);
    stores.vtour.add({ id: "vtour_search", route: "search", body: { q: "canal locks" } });
    stores.vtour.add({ id: "vtour_tape", route: "engine", body: { engine: "tapesearch", params: { q: "x" } } });
    stores.vtour.add({ id: "vtour_episode", route: "tapesearch/episode", body: { episode: "x" } });
    stores.vtour.add({ id: "vtour_fetch", route: "fetch", body: { url: "https://example.org/" } });
    stores.vtour.add({ id: "vtour_anon", route: "fetch", body: { url: "https://example.org/", profile: "anonymous" } });
    stores.vtour.add({ id: "vtour_resolve", route: "resolve", body: { tokens: [mint(registry, "anon")] } });
    for (const id of ["vtour_search", "vtour_tape", "vtour_episode"]) expect(await answered(stores.vtour, id)).toMatchObject({ ok: false, error: { code: "not_found" } });
    refusedAsUnreachable(await answered(stores.vtour, "vtour_fetch"), "anonymous");
    refusedAsUnreachable(await answered(stores.vtour, "vtour_anon"), "anonymous");
    const resolve = await answered(stores.vtour, "vtour_resolve");
    expect(resolve).toMatchObject({ ok: false, error: { code: "blocked_by_policy" } });
    // Card L1 (rv13): fixed words naming no profile, before the mixed-profile message would name one.
    expect(resolve.error!.message).toBe("not a token this queue may resolve");
    stores.vtour.add({ id: "vtour_mixed", route: "resolve", body: { tokens: [mint(registry, "nytimes"), mint(registry, "anon")] } });
    expect((await answered(stores.vtour, "vtour_mixed")).error!.message).toBe("not a token this queue may resolve");
    expect(woke()).toBe(0);
    const row = registry.store.recentEvents(80).find((e) => e.type === "consumer.answered" && e.msg.includes("vtour_search"))!;
    expect(row.profile).toBeNull();
    // Its own listed profile goes through both: past the list to the route's next step.
    stores.vtour.add({ id: "vtour_own", route: "fetch", body: { url: "https://www.nytimes.com/", profile: "nytimes" } });
    stores.vtour.add({ id: "vtour_own_token", route: "resolve", body: { tokens: [mint(registry, "nytimes")] } });
    expect((await answered(stores.vtour, "vtour_own")).error?.code).not.toBe("blocked_by_policy");
    expect((await answered(stores.vtour, "vtour_own_token")).error?.code).not.toBe("blocked_by_policy");
  });

  it("refuses a listed profile fetch may not name, and one off the list a search client's request may name", async () => {
    const { registry, stores } = await twoQueues({ routes: allRoutes, profiles: ["anon", "nytimes"] });
    quiet(registry);
    stores.vtour.add({ id: "v1", route: "fetch", body: { url: "https://www.nytimes.com/", profile: "nytimes" } });
    refusedAsUnreachable(await answered(stores.vtour, "v1"), "nytimes");
    const reachable = await twoQueues({ routes: allRoutes, profiles: ["anon"] }, true);
    quiet(reachable.registry);
    reachable.stores.vtour.add({ id: "v2", route: "fetch", body: { url: "https://www.nytimes.com/", profile: "nytimes" } });
    refusedAsUnreachable(await answered(reachable.stores.vtour, "v2"), "nytimes");
    reachable.stores.googlong.add({ id: "g2", route: "fetch", body: { url: "https://www.nytimes.com/", profile: "nytimes" } });
    expect((await answered(reachable.stores.googlong, "g2")).error?.code).not.toBe("blocked_by_policy");
  });

  it("tells a queue with a profile list of those profiles alone, and of the engines both lists allow", async () => {
    const { stores } = await twoQueues({ routes: allRoutes, engines: ["google", "google_videos"], profiles: ["nytimes"] }, true);
    stores.vtour.add({ id: "v1", route: "health" });
    const onNytimes = (await answered(stores.vtour, "v1")) as unknown as Health;
    expect(Object.keys(onNytimes.profiles)).toEqual(["nytimes"]);
    expect(Object.keys(onNytimes.breaker)).toEqual(["nytimes"]);
    expect(onNytimes.engines).toEqual({});
    const anon = await twoQueues({ routes: allRoutes, engines: ["google"], profiles: ["anon"] }, true);
    anon.stores.vtour.add({ id: "v2", route: "health" });
    const onAnon = (await answered(anon.stores.vtour, "v2")) as unknown as Health;
    expect(Object.keys(onAnon.profiles)).toEqual(["anonymous"]);
    expect(Object.keys(onAnon.engines)).toEqual(["google"]);
    const noEngineList = await twoQueues({ routes: allRoutes, profiles: ["anon"] }, true);
    noEngineList.stores.vtour.add({ id: "v3", route: "health" });
    const all = (await answered(noEngineList.stores.vtour, "v3")) as unknown as Health;
    expect(Object.keys(all.engines)).not.toContain("tapesearch");
    expect(Object.keys(all.engines)).toContain("people_truepeoplesearch");
  });
});
