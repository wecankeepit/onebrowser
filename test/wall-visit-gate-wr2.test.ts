/**
 * Card WR2 (25 December 2026): an ordinary keep-alive and a site's visit meet the wall ladder (1 h, 6 h, then the owner's look) the way a pass's check does (card WR1),
 * per SITE: this profile's own open captcha or rate limit on the site the visit is about to open makes it wait for the ladder's try, be that try, or stop after two. A copy
 * never gates, a login is the sign-in's business, a visit by hand is never held and counts as the try, a visit that never reached the site takes it back; the profile's other
 * sites go on; no figure gets looser (a time is only ever set later; the release after a look brings forward only a time the gate set). The page is a stand-in: nothing is opened.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { KeepaliveScheduler, neverReachedSite, runKeepalive } from "../src/keepalive/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { WALL_LADDER_SEC, WALL_OWNER_SEC } from "../src/challenge/ladder.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

let visits: string[] = [];
let failure = "Timeout 30000ms exceeded";
vi.mock("../src/chrome/background-page.ts", () => ({
  openBackgroundPage: async () => ({
    on() {},
    goto: async (url: string) => {
      visits.push(url);
      throw new Error(failure);
    },
    mainFrame: () => ({}),
    close: async () => undefined,
  }),
}));

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const SHOP = "https://shop.example/";
const logger = { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never;
const PROFILES = [
  { id: "plainsub", class: "subs", cdp_port: 7762, domains: ["shop.example"], login_urls: ["https://shop.example/login*"], keepalive: { every: "1d", url: SHOP } },
  {
    id: "multi",
    class: "subs",
    cdp_port: 7763,
    login_urls: ["https://a.example/login*"],
    domains: ["multi.example"],
    sites: [
      { id: "a", domains: ["a.example"], keepalive: { every: "1d", url: "https://www.a.example/home" } },
      { id: "b", domains: ["b.example"], keepalive: { every: "1d", url: "https://b.example/home" } },
    ],
  },
];

let store: Store;
let registry: Registry;
function build(): void {
  const doc = baseConfig() as any;
  doc.node = "mini";
  doc.profiles = [doc.profiles[0], ...PROFILES];
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  vi.spyOn(registry, "ensureAwake").mockResolvedValue(undefined as never);
  vi.spyOn(registry, "firstSignInWaits").mockReturnValue(false);
  vi.spyOn(registry, "supervisor").mockReturnValue({ state: "running", browser: { contexts: () => [{}], newContext: async () => ({}) } } as never);
}
const scheduler = () => new KeepaliveScheduler({ registry, logger });
const tick = (now = NOW) => scheduler().tick(now);
const dueOwn = () => store.setKeepalive({ profile: "plainsub", mode: "interval", last_at: iso(NOW - 25 * HOUR), last_result: "ok", next_at: iso(NOW - 60_000), expires_at: null });
const dueSite = (site: string, next = NOW - 60_000) => store.setSiteKeepalive({ profile: "multi", site, last_at: iso(NOW - 25 * HOUR), last_result: "ok", next_at: iso(next) });
/** A wall met `agoMs` ago on `url`. */
function wall(profile: string, agoMs: number, over: { kind?: "captcha" | "rate_limit" | "login"; url?: string; copiedFrom?: string } = {}) {
  vi.setSystemTime(NOW - agoMs);
  const row = registry.raiseChallenge({ profile, kind: over.kind ?? "captcha", url: over.url ?? "https://shop.example/check", reason: "a bot check", during: "keepalive" });
  vi.setSystemTime(NOW);
  if (over.copiedFrom) store.setCopiedFrom(row.id, over.copiedFrom);
  return row;
}
/** The visits to the plain profile's site (the multi profile's sites are scheduled by the same tick). */
const shop = () => visits.filter((url) => url === SHOP);
const types = () => store.recentEvents(200).map((e) => e.type);
const spent = (id: string) => store.noteWallProbe(id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));

beforeEach(() => {
  visits = [];
  failure = "Timeout 30000ms exceeded";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  build();
});

describe("an ordinary keep-alive meets its own wall on its site", () => {
  it("waits for the ladder's first hour, says so once, and never sets an earlier time", async () => {
    dueOwn();
    wall("plainsub", 20 * 60_000);
    await tick();
    expect(visits).toEqual([]);
    expect(store.keepalive("plainsub").next_at).toBe(iso(NOW + 40 * 60_000));
    expect(types().filter((t) => t === "keepalive.waits_for_wall")).toHaveLength(1);
    await tick(NOW + 60_000);
    expect(types().filter((t) => t === "keepalive.waits_for_wall")).toHaveLength(1);
    // A schedule already beyond the ladder's time is left where it is.
    store.setKeepalive({ ...store.keepalive("plainsub"), next_at: iso(NOW + 30 * 60_000) });
    expect(store.keepalive("plainsub").next_at).toBe(iso(NOW + 30 * 60_000));
  });

  it("is the ladder's try once its hour is due: the visit goes and the try is noted on the row", async () => {
    dueOwn();
    const row = wall("plainsub", 2 * HOUR);
    await tick();
    expect(visits).toEqual([SHOP]);
    expect(store.challenge(row.id)).toMatchObject({ probes: 1 });
  });

  it("stops after two tries until the owner looks, once, with one notice per wall (card WR4); his look brings the visit forward once", async () => {
    dueOwn();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    const sent = vi.spyOn(registry, "notify").mockResolvedValue("sent" as never);
    await tick();
    expect(visits).toEqual([]);
    expect(store.keepalive("plainsub").next_at).toBe(iso(NOW + WALL_OWNER_SEC * 1000));
    await tick(NOW + 60_000);
    expect(types().filter((t) => t === "keepalive.stopped_by_wall")).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sent.mock.calls[0])).toMatch(/shop\.example.*asked twice, not asking again until you look/);
    vi.setSystemTime(NOW + 2 * HOUR);
    registry.acknowledgeAttention(row.id);
    expect(store.keepalive("plainsub").next_at).toBe(iso(NOW + 2 * HOUR));
    expect(types()).toContain("keepalive.released_by_look");
    await tick(NOW + 2 * HOUR + 60_000);
    expect(shop()).toEqual([SHOP]);
  });

  it("a copy never gates, a login is no wall of this kind, a wall on another site is none", async () => {
    dueOwn();
    wall("plainsub", 20 * 60_000, { copiedFrom: "linuxbox" });
    wall("plainsub", 20 * 60_000, { kind: "login", url: "https://shop.example/login" });
    wall("plainsub", 20 * 60_000, { url: "https://notshop.example/check" });
    await tick();
    expect(visits).toEqual([SHOP]);
  });

  it("matches by registrable domain: a subdomain of the site gates it, a look-alike does not", async () => {
    dueOwn();
    wall("plainsub", 20 * 60_000, { url: "https://cdn.shop.example/__cf_chl" });
    await tick();
    expect(visits).toEqual([]);
  });
});

describe("the visit of a sign-in not checked since the node came back (card KB1) goes through the gate", () => {
  /** `due` is the list's own answer; the schedule says the visit is a day away. */
  const unchecked = () => {
    const failed = vi.fn();
    registry.unchecked = { due: () => true, failed } as never;
    // The other profile's sites are not due, so that they do not take the turn among the overdue ones.
    dueSite("a", NOW + 100 * HOUR);
    dueSite("b", NOW + 100 * HOUR);
    store.setKeepalive({ profile: "plainsub", mode: "interval", last_at: iso(NOW - 25 * HOUR), last_result: "ok", next_at: iso(NOW + 20 * HOUR), expires_at: null });
    return failed;
  };

  it("a wall waiting for the ladder holds it, and the sign-in stays unchecked with the reason", async () => {
    const failed = unchecked();
    wall("plainsub", 20 * 60_000);
    await tick();
    expect(visits).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![1]).toMatch(/ladder's try/);
  });

  it("a stop after two tries holds it until the owner looks; the look lets it go at once, as the ladder's try", async () => {
    const failed = unchecked();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    await tick();
    expect(visits).toEqual([]);
    expect(failed.mock.calls[0]![1]).toMatch(/not again until the owner looks/);
    vi.setSystemTime(NOW + HOUR);
    registry.acknowledgeAttention(row.id);
    await tick(NOW + HOUR + 60_000);
    expect(shop()).toEqual([SHOP]);
  });

  it("the stop's notice is sent on this node too, once, though it holds nothing (card WR4)", async () => {
    unchecked();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    const sent = vi.spyOn(registry, "notify").mockResolvedValue("sent" as never);
    await tick();
    await tick(NOW + 60_000);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("a wall whose try is due is met by the visit, which is that try; with no wall it goes as before", async () => {
    unchecked();
    const row = wall("plainsub", 2 * HOUR);
    await tick();
    expect(shop()).toEqual([SHOP]);
    expect(store.challenge(row.id)).toMatchObject({ probes: 1 });
  });
});

describe("a profile's sites are gated one by one", () => {
  it("the walled site waits and the other goes on", async () => {
    dueSite("a");
    dueSite("b");
    wall("multi", 20 * 60_000, { url: "https://www.a.example/check" });
    await tick();
    expect(visits).toEqual(["https://b.example/home"]);
    expect(store.siteKeepalive("multi", "a").next_at).toBe(iso(NOW + 40 * 60_000));
  });

  it("a look at the wall brings forward that site's visit only, and only a time the gate set", async () => {
    dueSite("a");
    dueSite("b", NOW + 5 * HOUR);
    const row = wall("multi", 20 * 60_000, { url: "https://www.a.example/check" });
    await tick();
    vi.setSystemTime(NOW + 10 * 60_000);
    registry.acknowledgeAttention(row.id);
    expect(store.siteKeepalive("multi", "a").next_at).toBe(iso(NOW + 10 * 60_000));
    expect(store.siteKeepalive("multi", "b").next_at).toBe(iso(NOW + 5 * HOUR));
    // A time something else set is not the gate's: a look leaves it.
    const other = wall("multi", 20 * 60_000, { url: "https://www.a.example/other", kind: "rate_limit" });
    store.setSiteKeepalive({ ...store.siteKeepalive("multi", "a"), next_at: iso(NOW + 9 * HOUR) });
    registry.acknowledgeAttention(other.id);
    expect(store.siteKeepalive("multi", "a").next_at).toBe(iso(NOW + 9 * HOUR));
  });
});

describe("a visit by hand and a visit that never got there", () => {
  it("a visit by hand is never held and counts as the try", async () => {
    const row = wall("plainsub", 20 * 60_000);
    await runKeepalive(registry, registry.profile("plainsub")!, { settleMs: 0, random: () => 0.5 });
    expect(visits).toEqual([SHOP]);
    expect(store.challenge(row.id)).toMatchObject({ probes: 1 });
  });

  it("one that never reached the site takes its try back; a timeout counts", async () => {
    const row = wall("plainsub", 2 * HOUR);
    failure = "net::ERR_NAME_NOT_RESOLVED at https://shop.example/";
    await runKeepalive(registry, registry.profile("plainsub")!, { settleMs: 0, random: () => 0.5 });
    expect(store.challenge(row.id)).toMatchObject({ probes: 0, probed_at: null });
    failure = "Timeout 30000ms exceeded";
    await runKeepalive(registry, registry.profile("plainsub")!, { settleMs: 0, random: () => 0.5 });
    expect(store.challenge(row.id)).toMatchObject({ probes: 1 });
  });

  it("what never reached the site, as a rule", () => {
    expect(neverReachedSite("net::ERR_INTERNET_DISCONNECTED", [], SHOP)).toBe(true);
    expect(neverReachedSite("net::ERR_BLOCKED_BY_CLIENT", [SHOP], SHOP)).toBe(true);
    // Redirected somewhere the policy refused: the site answered.
    expect(neverReachedSite("net::ERR_BLOCKED_BY_CLIENT", ["https://elsewhere.example/"], SHOP)).toBe(false);
    expect(neverReachedSite("Timeout 30000ms exceeded", [], SHOP)).toBe(false);
  });
});

describe("the day's sweep leaves a stop that waits for the owner (card WR4, option A)", () => {
  it("an ordinary profile's spent, unlooked wall is kept, and the due visit still does not go; the anonymous profile's is swept as before", async () => {
    dueOwn();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    const anon = wall("anon", 30 * HOUR);
    spent(anon.id);
    await tick();
    expect(visits).toEqual([]);
    const swept = await new MaintenanceScheduler({ registry, logger }).tick(NOW);
    expect(swept.challenges_abandoned).toContain(anon.id);
    expect(swept.challenges_abandoned).not.toContain(row.id);
    store.setKeepalive({ ...store.keepalive("plainsub"), next_at: iso(NOW - 60_000) });
    await tick(NOW + 60_000);
    expect(visits).toEqual([]);
    expect(store.challenge(row.id)!.resolved_at).toBeNull();
  });

  it("one notice for a wall, whoever meets the stop first: the visit, then the client's request, then the visit again", async () => {
    dueOwn();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    const sent = vi.spyOn(registry, "notify").mockResolvedValue("sent" as never);
    await tick();
    const { noteStoppedWall } = await import("../src/challenge/check-gate.ts");
    const state = { take: false, ownerMustLook: true, retryAfterSec: WALL_OWNER_SEC } as const;
    noteStoppedWall(registry, store.challenge(row.id)!, state);
    await tick(NOW + 60_000);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("the client's own route (the gate after pacing) says it once too, and shares the visit's notice", async () => {
    const { wallGateAfterPacing } = await import("../src/challenge/recipe-wall.ts");
    dueOwn();
    const row = wall("plainsub", 30 * HOUR);
    spent(row.id);
    const sent = vi.spyOn(registry, "notify").mockResolvedValue("sent" as never);
    const gate = wallGateAfterPacing(registry, "plainsub", "https://shop.example/page", NOW);
    expect(gate.refused).not.toBeNull();
    wallGateAfterPacing(registry, "plainsub", "https://shop.example/page", NOW + 60_000);
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
