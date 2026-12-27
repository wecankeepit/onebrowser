/**
 * Card SP1c (contract proposals/ia-save.md): `ia_save` wired in, and still off. The queue answers it only where googlong's `routes` names it, the claim
 * gate and the install guard know it reaches the Archive, what the route remembers is in the store, and the signed-in sites come from the config.
 * Fixtures only: no socket, no key, no address of archive.org is touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { HOME_ARCHIVE } from "../src/home-archive/index.ts";
import { identitiesFor } from "../src/holds/gate.ts";
import { budgetForDocument, makeHandler } from "../src/consumers/googlong/index.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { storeLedger } from "../src/ia-save/ledger.ts";
import { signedInDomainsOf } from "../src/ia-save/policy.ts";
import { BLOCKED_HOST_MS, nextLocalMidnight, ROUTE_BUDGET_MS, type IaSaveRoute } from "../src/ia-save/route.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 22, 12, 0, 0).getTime();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE);
});
afterEach(() => vi.useRealTimers());

function registryWith(more: (doc: any) => void = () => {}, store = new Store(":memory:")) {
  const doc = baseConfig() as any;
  more(doc);
  const config = parseConfig(yaml(doc));
  return { config, registry: new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE }) };
}

const ask = (body: Record<string, unknown>, route = "ia_save"): RequestDocument => ({
  id: "r1",
  route,
  body,
  status: "working",
  createdAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 10_000).toISOString(),
});
const logger = pino({ level: "silent" });
const GOOD = { url: "https://example.com/a", why: "w" };

describe("the route on googlong's queue", () => {
  const handlerFor = (name: string, routes?: string[], extra: Record<string, unknown> = {}) => {
    const { registry, config } = registryWith();
    return makeHandler({ name, registry, config, logger, version: "1", ...(routes ? { routes } : {}), ...extra } as never);
  };

  it("answers a well-shaped request not_enabled where the daemon was given no route, and a malformed one bad_request", async () => {
    const handle = handlerFor("googlong", ["ia_save", "health"]);
    expect(await handle(ask(GOOD))).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(await handle(ask({ why: "w" }))).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("is not_found where the queue's routes do not name it, where there is no list, and where the queue is not googlong", async () => {
    expect(await handlerFor("googlong", ["health"])(ask(GOOD))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("googlong")(ask(GOOD))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("vtour", ["ia_save"])(ask(GOOD))).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("hands the document, the budget's signal and the client's cancel to the route it is given", async () => {
    const seen: Array<{ body: unknown; aborted: boolean; cancelled: boolean | null }> = [];
    const route: IaSaveRoute = {
      handle: async (document, signal, isCancelled) => {
        seen.push({ body: document.body, aborted: signal.aborted, cancelled: (await isCancelled?.()) ?? null });
        return { ok: true, url: "u", job_id: "j", status: "success", capture: { timestamp: "20261222120000", wayback: "w", final_url: "u" }, cached: false, why: "w" };
      },
    };
    const { registry, config } = registryWith();
    const handle = makeHandler({ name: "googlong", registry, config, logger, version: "1", routes: ["ia_save"], iaSave: route, store: { isCancelled: async () => true } } as never);
    expect(await handle(ask(GOOD))).toMatchObject({ ok: true, job_id: "j" });
    expect(seen).toEqual([{ body: GOOD, aborted: false, cancelled: true }]);
  });

  it("gets 150 s, and only where the route is on", () => {
    expect(budgetForDocument(ask(GOOD), false, Date.now(), false, false, true)).toBe(ROUTE_BUDGET_MS);
    expect(ROUTE_BUDGET_MS).toBe(150_000);
    expect(budgetForDocument(ask(GOOD), false, Date.now(), false, false, false)).toBeUndefined();
  });

  it("belongs to the search consumer alone in the config", () => {
    const doc = baseConfig() as any;
    const consumer = { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" };
    doc.consumers = { googlong: { ...consumer, routes: ["ia_save", "health"] } };
    expect(() => parseConfig(yaml(doc))).not.toThrow();
    doc.consumers = { vtour: { ...consumer, routes: ["ia_save"] } };
    expect(() => parseConfig(yaml(doc))).toThrow(/ia_save.*belongs to the search consumer alone/s);
  });
});

describe("the claim gate and the install guard", () => {
  it("a capture needs the Archive's one budget and nothing else, with or without the iarchive profile", () => {
    const withProfile = registryWith((doc) => doc.profiles.push({ id: "iarchive", class: "subs", cdp_port: 7712, domains: ["archive.org"], login: "google" }));
    for (const { registry } of [registryWith(), withProfile]) expect(identitiesFor({ route: "ia_save", body: GOOD }, { registry, now: Date.now() })).toEqual([HOME_ARCHIVE]);
  });

  it("a node that is not the mini must govern home-archive for a queue that can capture", () => {
    const refusalsFor = (identities: string[]) => {
      const doc = baseConfig() as any;
      doc.node = "linuxbox";
      doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
      doc.profiles[0].reachable_by_consumers = true;
      doc.holds = { enabled: true, identities, peers: ["mini"] };
      doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json", routes: ["ia_save", "health"] } };
      return nodeCheck(parseConfig(yaml(doc))).refusals.join("\n");
    };
    expect(refusalsFor(["anon"])).toMatch(/home-archive is missing/);
    expect(refusalsFor(["anon", HOME_ARCHIVE])).not.toMatch(/is missing/);
  });
});

describe("which sites are signed in, from the config", () => {
  it("is every registrable domain of a subs profile's domains and its sites, and nothing from an anon or a search profile", () => {
    expect(
      signedInDomainsOf([
        { class: "subs", domains: ["www.nytimes.com", "cooking.nytimes.com:443"], sites: [{ domains: ["wsj.com"] }, { domains: ["archive.org"] }] },
        { class: "anon", domains: ["example.com"] },
        { class: "subs", domains: ["bbc.co.uk"] },
      ]),
    ).toEqual(["archive.org", "bbc.co.uk", "nytimes.com", "wsj.com"]);
    expect(signedInDomainsOf([])).toEqual([]);
  });

  it("covers the live config's own subs profiles (the fixture's)", () => {
    const { config } = registryWith((doc) => doc.profiles.push({ id: "iarchive", class: "subs", cdp_port: 7712, domains: ["archive.org"], login: "google" }));
    expect(signedInDomainsOf(config.profiles as never)).toContain("archive.org");
  });
});

describe("what the route remembers, in the store", () => {
  it("keeps a blocked host a week, a host's wait, an address's day and the route's stop across a restart", () => {
    const store = new Store(":memory:");
    const one = storeLedger(store);
    one.rememberBlocked("blocks.example.com", BASE);
    one.pauseHost("busy.example.com", BASE + 20_000);
    one.noteUrl("https://example.com/a?x=1", BASE);
    one.noteUrl("https://example.com/a?x=1", BASE);
    one.stopUntil(nextLocalMidnight(BASE));
    one.rejectKeys();
    // A restart: a new ledger over the same rows.
    const two = storeLedger(store);
    expect(two.blockedHost("blocks.example.com", BASE + 1)).toBe(true);
    expect(two.blockedHost("blocks.example.com", BASE + BLOCKED_HOST_MS + 1)).toBe(false);
    expect(two.blockedHost("other.example.com", BASE)).toBe(false);
    expect(two.hostPausedUntil("busy.example.com", BASE + 10_000)).toBe(BASE + 20_000);
    expect(two.hostPausedUntil("busy.example.com", BASE + 20_001)).toBe(0);
    expect(two.urlToday("https://example.com/a?x=1", BASE + 60_000)).toBe(2);
    expect(two.urlToday("https://example.com/a?x=2", BASE + 60_000)).toBe(0);
    expect(two.urlToday("https://example.com/a?x=1", BASE + 24 * 3_600_000 + 60_000)).toBe(0);
    expect(two.stoppedUntil(BASE + 1)).toBe(nextLocalMidnight(BASE));
    expect(two.stoppedUntil(nextLocalMidnight(BASE) + 1)).toBe(0);
  });

  it("does not keep a rejected key past a restart: that is when new keys are read", () => {
    const store = new Store(":memory:");
    const one = storeLedger(store);
    one.rejectKeys();
    expect(one.keysRejected()).toBe(true);
    expect(storeLedger(store).keysRejected()).toBe(false);
  });

  it("keeps no address: an address's row is a hash, and nothing of the query is in the table", () => {
    const store = new Store(":memory:");
    storeLedger(store).noteUrl("https://example.com/private-path?name=somebody", BASE);
    const rows = store.iaSaveMemory();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/example|somebody|private-path/);
    expect(rows[0]).toMatchObject({ kind: "url_day", n: 1 });
  });

  it("is in a store built from nothing, as the 80th migration", () => {
    const store = new Store(":memory:");
    expect(store.iaSaveMemory()).toEqual([]);
    store.setIaSaveMemory("blocked_host", "x.example.com", 5, 0, "");
    store.setIaSaveMemory("blocked_host", "x.example.com", 9, 0, "");
    expect(store.iaSaveMemory()).toEqual([{ kind: "blocked_host", key: "x.example.com", until: 9, n: 0, day: "" }]);
  });
});
