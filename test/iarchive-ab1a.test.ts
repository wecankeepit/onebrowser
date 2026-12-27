/**
 * Card AB1a (contract proposals/ia-borrow.md): the figures and the stop seam of borrowing through the owner's archive.org account, the request's shape,
 * and the route that answers `not_enabled`. Fixtures only: no profile, no browser, no socket and no page of archive.org is touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { acquireAll, PacedError } from "../src/policy/pacing.ts";
import { ARCHIVE_GAP_MS, ARCHIVE_PAUSE_MS, HOME_ARCHIVE, RETRY_AFTER_CAP_MS, retryAfterMs } from "../src/home-archive/index.ts";
import { IArchiveBudget, IArchiveStopped, LOAN_GAP_MS, LOANS_PER_DAY, parseIaBorrowRequest } from "../src/iarchive/index.ts";
import { identitiesFor } from "../src/holds/gate.ts";
import { makeHandler } from "../src/consumers/googlong/index.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 22, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const ARCHIVE = "https://archive.org/details/some_item";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

function registryWith(more: (doc: any) => void = () => {}, store = new Store(":memory:")) {
  const doc = baseConfig() as any;
  more(doc);
  const config = parseConfig(yaml(doc));
  return { config, registry: new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE }) };
}
const withIarchive = (doc: any) => doc.profiles.push({ id: "iarchive", class: "subs", cdp_port: 7712, domains: ["archive.org"], login: "google" });

const refused = async (levers: Parameters<typeof acquireAll>[0]) => {
  try {
    await acquireAll(levers, 0);
    return null;
  } catch (error) {
    if (error instanceof PacedError) return error;
    throw error;
  }
};

describe("the reader's figures: 60 s between loans, 20 loans a day, and a page waits for the Archive budget's 10 s", () => {
  it("a second loan inside 60 s is refused until the minute is up, and the day holds 20", async () => {
    const budget = new IArchiveBudget(registryWith().registry);
    await budget.step("loan", 0);
    at(LOAN_GAP_MS - 1);
    const early = await budget.step("loan", 0).catch((e) => e);
    expect(early).toBeInstanceOf(PacedError);
    expect(Date.parse(early.nextAllowedAt)).toBe(BASE + LOAN_GAP_MS);
    for (let n = 1; n < LOANS_PER_DAY; n++) {
      at(n * (LOAN_GAP_MS + 1_000));
      await budget.step("loan", 0);
    }
    at(LOANS_PER_DAY * (LOAN_GAP_MS + 1_000));
    // The 21st loan of the day: refused to tomorrow, however long the wait allowed.
    const spent = await budget.step("loan", 10 * 60_000).catch((e) => e);
    expect(spent).toBeInstanceOf(PacedError);
    expect(Date.parse(spent.nextAllowedAt)).toBeGreaterThan(BASE + 3_600_000);
  });

  it("pages are 10 s apart, the one budget's gap", async () => {
    const budget = new IArchiveBudget(registryWith().registry);
    await budget.step("page", 0);
    at(ARCHIVE_GAP_MS - 1);
    const early = await budget.step("page", 0).catch((e) => e);
    expect(early).toBeInstanceOf(PacedError);
    expect(Date.parse(early.nextAllowedAt)).toBe(BASE + ARCHIVE_GAP_MS);
    at(ARCHIVE_GAP_MS);
    await expect(budget.step("page", 0)).resolves.toBe(0);
  });
});

describe("the one budget: a page step is not a navigation, and still counts against home-archive", () => {
  it("a page step takes the home-archive base's slot, so an Archive navigation right after it is refused by the base", async () => {
    const { registry } = registryWith();
    const budget = new IArchiveBudget(registry);
    await budget.step("page", 0);
    const where = await refused(registry.leversFor("anon", ARCHIVE));
    expect(where).toBeInstanceOf(PacedError);
    expect(where!.message).toContain(HOME_ARCHIVE);
    at(ARCHIVE_GAP_MS);
    expect(await refused(registry.leversFor("anon", ARCHIVE))).toBeNull();
  });

  it("the reader's pacers are the iarchive identity's: counts under engine:loan and engine:page, and they survive a reload of the config", async () => {
    const store = new Store(":memory:");
    const { registry, config } = registryWith(withIarchive, store);
    const budget = new IArchiveBudget(registry);
    await budget.step("loan", 0);
    at(ARCHIVE_GAP_MS);
    await budget.step("page", 0);
    registry.updateConfig(config);
    // Counted, and kept across the reload: the day's use is on both the reader's pacers and the one budget's base.
    expect(budget.pacer("loan").navigationsToday).toBe(1);
    expect(budget.pacer("page").navigationsToday).toBe(1);
    expect(registry.homeArchive.base().navigationsToday).toBe(2);
    at(2 * ARCHIVE_GAP_MS);
    const early = await budget.step("loan", 0).catch((e) => e);
    expect(early).toBeInstanceOf(PacedError);
  });

  it("while the home-archive stop is set a step is refused by name before anything is taken, and the reader's pacers are untouched", async () => {
    const { registry } = registryWith();
    const budget = new IArchiveBudget(registry);
    registry.homeArchive.told(429, "replay");
    const stopped = await budget.step("page", 0).catch((e) => e);
    expect(stopped).toBeInstanceOf(IArchiveStopped);
    expect(stopped.until).toBe(BASE + ARCHIVE_PAUSE_MS);
    expect(stopped.reason).toMatch(/429/);
    // The stop lifted: the very first page step is not made to wait for the one that was refused.
    at(ARCHIVE_PAUSE_MS + 1);
    await expect(budget.step("page", 0)).resolves.toBe(0);
    at(ARCHIVE_PAUSE_MS + 1 + ARCHIVE_GAP_MS);
    await expect(budget.step("loan", 0)).resolves.toBe(0);
  });

  it("a stop that lands while the step waits for its slot ends the step too", async () => {
    const { registry } = registryWith();
    const budget = new IArchiveBudget(registry);
    await budget.step("page", 0);
    vi.useRealTimers();
    // The next page is 5 s off; the stop arrives during the wait, which is a real timer here, so shorten the gap by hand.
    const pacer = budget.pacer("page");
    const spy = vi.spyOn(pacer, "reserve").mockImplementation(() => {
      registry.homeArchive.told(429);
    });
    const result = await budget.step("page", 10_000).catch((e) => e);
    spy.mockRestore();
    expect(result).toBeInstanceOf(IArchiveStopped);
  });
});

describe("a 429 honours the Archive's Retry-After, and never shortens the hour", () => {
  it("reads delta-seconds and an HTTP date, and nothing else", () => {
    expect(retryAfterMs("120", BASE)).toBe(120_000);
    expect(retryAfterMs(" 7200 ", BASE)).toBe(7_200_000);
    expect(retryAfterMs(new Date(BASE + 5_400_000).toUTCString(), BASE)).toBe(5_400_000);
    for (const bad of ["", "   ", "-5", "soon", "1e9", "99999999999", new Date(BASE - 60_000).toUTCString(), undefined, null]) expect(retryAfterMs(bad as string, BASE), String(bad)).toBeNull();
  });

  it("a Retry-After longer than the hour sets the stop to it; a shorter one, none and a nonsense one leave the hour; a huge one is capped at a day", () => {
    const stop = (retry: number | null | undefined) => {
      const { registry } = registryWith();
      registry.homeArchive.told(429, undefined, retry);
      return registry.homeArchive.pausedUntil() - BASE;
    };
    expect(stop(7_200_000)).toBe(7_200_000);
    expect(stop(30_000)).toBe(ARCHIVE_PAUSE_MS);
    expect(stop(undefined)).toBe(ARCHIVE_PAUSE_MS);
    expect(stop(null)).toBe(ARCHIVE_PAUSE_MS);
    expect(stop(0)).toBe(ARCHIVE_PAUSE_MS);
    expect(stop(10 * 24 * 3_600_000)).toBe(RETRY_AFTER_CAP_MS);
    const { registry } = registryWith();
    registry.homeArchive.told(429, "replay", 7_200_000);
    expect(registry.store.queryEvents({ type: "home_archive.paused", limit: 5 })[0]!.msg).toContain("Retry-After 7200 s");
  });

  describe("from the navigation watch", () => {
    function fakeCdp() {
      const handlers = new Map<string, Array<(event: unknown) => void>>();
      const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => (handlers.get("event") ?? []).forEach((fn) => fn({ method, params, sessionId }));
      const client = { on: (name: string, fn: (event: unknown) => void) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]), send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "root-own" } } } : {}) };
      return { client: client as unknown as CdpClient, emit };
    }
    const settle = async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    async function answered(headers: Record<string, string>) {
      vi.useRealTimers();
      const { registry } = registryWith();
      const cdp = fakeCdp();
      const watcher = new NavigationWatcher({ registry, profile: registry.profile("anon")!, logger: pino({ level: "silent" }), daemonOrigin: () => registry.daemonOriginFor("anon") });
      await watcher.start(cdp.client);
      cdp.emit("Target.attachedToTarget", { sessionId: "own", targetInfo: { type: "page", targetId: "tab-1" }, waitingForDebugger: false });
      await settle();
      cdp.emit("Fetch.requestPaused", { requestId: "f1", networkId: "n1", frameId: "root-own", request: { url: ARCHIVE } }, "own");
      await settle();
      const before = Date.now();
      cdp.emit("Network.responseReceived", { requestId: "n1", type: "Document", frameId: "root-own", response: { status: 429, url: ARCHIVE, headers } }, "own");
      return { left: registry.homeArchive.pausedUntil() - before };
    }

    it("reads the header whatever case the server wrote it in", async () => {
      for (const name of ["Retry-After", "retry-after", "RETRY-AFTER"]) {
        const { left } = await answered({ [name]: "7200" });
        expect(left, name).toBeGreaterThan(7_200_000 - 5_000);
        expect(left, name).toBeLessThanOrEqual(7_200_000 + 5_000);
      }
    });

    it("without the header, or with one that asks for less, the stop is the hour", async () => {
      for (const headers of [{} as Record<string, string>, { "Retry-After": "30" }, { "Retry-After": "nonsense" }]) {
        const { left } = await answered(headers);
        expect(left).toBeGreaterThan(ARCHIVE_PAUSE_MS - 5_000);
        expect(left).toBeLessThanOrEqual(ARCHIVE_PAUSE_MS + 5_000);
      }
    });
  });
});

describe("the request's shape", () => {
  const ok = (body: Record<string, unknown>) => parseIaBorrowRequest(body);
  it("takes pages, a range of page numbers or a search, with a reason", () => {
    expect(ok({ item: "gentle_infidel_1", pages: [3, 4], why: "a quote" })).toEqual({ item: "gentle_infidel_1", pages: [3, 4], why: "a quote" });
    expect(ok({ item: "bwb_S0-AWP-108", pages: "all", why: " the whole book " })).toEqual({ item: "bwb_S0-AWP-108", pages: "all", why: "the whole book" });
    expect(ok({ item: "x1", search: " the phrase ", why: "w" })).toEqual({ item: "x1", search: "the phrase", why: "w" });
  });

  it("refuses everything else as bad_request, by name", () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ["no item", { pages: [1], why: "w" }],
      ["an item that is a URL", { item: "https://archive.org/details/x", pages: [1], why: "w" }],
      ["an item with a slash", { item: "a/b", pages: [1], why: "w" }],
      ["no why", { item: "x1", pages: [1] }],
      ["a blank why", { item: "x1", pages: [1], why: "  " }],
      ["neither pages nor search", { item: "x1", why: "w" }],
      ["both pages and search", { item: "x1", pages: [1], search: "a", why: "w" }],
      ["an empty page list", { item: "x1", pages: [], why: "w" }],
      ["a fractional page", { item: "x1", pages: [1.5], why: "w" }],
      ["a negative page", { item: "x1", pages: [-1], why: "w" }],
      ["pages that is a string other than all", { item: "x1", pages: "1-5", why: "w" }],
      ["a blank search", { item: "x1", search: " ", why: "w" }],
      ["a search over 200 characters", { item: "x1", search: "a".repeat(201), why: "w" }],
    ];
    for (const [label, body] of bad) {
      const result = ok(body) as { ok?: boolean; error?: { code: string } };
      expect(result.ok, label).toBe(false);
      expect(result.error?.code, label).toBe("bad_request");
    }
  });
});

describe("the route on googlong's queue", () => {
  const ask = (body: Record<string, unknown>, route = "ia_borrow"): RequestDocument => ({
    id: "r1",
    route,
    body,
    status: "working",
    createdAt: new Date().toISOString(),
    deadlineAt: new Date(Date.now() + 10_000).toISOString(),
  });
  const logger = pino({ level: "silent" });
  const handlerFor = (name: string, routes?: string[]) => {
    const { registry, config } = registryWith();
    return makeHandler({ name, registry, config, logger, version: "1", ...(routes ? { routes } : {}) });
  };

  it("answers a well-shaped request not_enabled, and a malformed one bad_request", async () => {
    const handle = handlerFor("googlong", ["ia_borrow", "health"]);
    expect(await handle(ask({ item: "x1", pages: [1], why: "w" }))).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(await handle(ask({ item: "x1", why: "w" }))).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("is not_found where the queue's routes do not name it, or where the queue is not googlong", async () => {
    expect(await handlerFor("googlong", ["health"])(ask({ item: "x1", pages: [1], why: "w" }))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("googlong")(ask({ item: "x1", pages: [1], why: "w" }))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("vtour", ["ia_borrow"])(ask({ item: "x1", pages: [1], why: "w" }))).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("belongs to the search consumer alone in the config", () => {
    const doc = baseConfig() as any;
    const consumer = { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" };
    doc.consumers = { googlong: { ...consumer, routes: ["ia_borrow", "health"] } };
    expect(() => parseConfig(yaml(doc))).not.toThrow();
    doc.consumers = { vtour: { ...consumer, routes: ["ia_borrow"] } };
    expect(() => parseConfig(yaml(doc))).toThrow(/ia_borrow.*belongs to the search consumer alone/s);
  });
});

describe("the claim gate", () => {
  const document = (route: string, body: Record<string, unknown> = {}) => ({ route, body });
  it("needs the Archive's one budget, and the iarchive profile once there is one", () => {
    const without = registryWith();
    expect(identitiesFor(document("ia_borrow", { item: "x1" }), { registry: without.registry, now: Date.now() })).toEqual([HOME_ARCHIVE]);
    const withProfile = registryWith(withIarchive);
    expect(identitiesFor(document("ia_borrow", { item: "x1" }), { registry: withProfile.registry, now: Date.now() })).toEqual([HOME_ARCHIVE, "iarchive"]);
  });
});

describe("a node other than the mini", () => {
  const refusalsFor = (identities: string[], profile: boolean) => {
    const doc = baseConfig() as any;
    doc.node = "linuxbox";
    doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
    doc.profiles[0].reachable_by_consumers = true;
    if (profile) withIarchive(doc);
    doc.holds = { enabled: true, identities, peers: ["mini"] };
    doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json", routes: ["ia_borrow", "health"] } };
    return nodeCheck(parseConfig(yaml(doc))).refusals.join("\n");
  };

  it("must govern home-archive for a queue that can borrow, and iarchive once the profile exists", () => {
    expect(refusalsFor(["anon"], false)).toMatch(/home-archive is missing/);
    expect(refusalsFor(["anon", HOME_ARCHIVE], false)).not.toMatch(/is missing/);
    expect(refusalsFor(["anon", HOME_ARCHIVE], true)).toMatch(/iarchive is missing/);
    expect(refusalsFor(["anon", HOME_ARCHIVE, "iarchive"], true)).not.toMatch(/is missing/);
  });
});
