/**
 * Card AB1f3 (the manager's ruling of 22 December 2026): the metadata read the loan runner was never given, and the local-path wiring of `ia_borrow`: the
 * runner exists where the `iarchive` profile is configured, a queued request is refused by name until googlong's `routes` names it, and the owner's own
 * loopback, token run reaches it. Fixtures only: no socket, no browser, no address is touched.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { budgetForDocument, makeHandler } from "../src/consumers/googlong/index.ts";
import { documentFrom } from "../src/consumers/googlong/firestore.ts";
import { IA_BORROW_BUDGET_MS, IArchiveStopped, makeIaBorrowRoute, type IaBorrowRoute } from "../src/iarchive/index.ts";
import { HOUR_MS, MARGIN_MS } from "../src/iarchive/lifecycle.ts";
import { MAX_METADATA_BYTES, makeMetadataReader, metadataVerdict, type MetadataDeps } from "../src/iarchive/metadata.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const config = parseConfig(yaml(baseConfig() as any));
const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
const logger = pino({ level: "silent" });

const PLANT = "ZEBRAFISH-7731 the lantern keeper counted nine stairs before the tide";
const GOOD = { item: "bwb_ITEM", pages: [0, 1], why: "w" };

describe("the metadata verdict", () => {
  const body = (metadata: Record<string, unknown>) => JSON.stringify({ created: 1, metadata });
  it.each([
    ["access-restricted-item true", body({ "access-restricted-item": "true", imagecount: "321" }), { verdict: "restricted", imagecount: 321 }],
    ["a lending status alone", body({ lending___status: "available", imagecount: "10" }), { verdict: "restricted", imagecount: 10 }],
    ["a metadata value as a one-element list", body({ "access-restricted-item": ["true"], imagecount: ["44"] }), { verdict: "restricted", imagecount: 44 }],
    ["an item with neither", body({ identifier: "x", mediatype: "texts", imagecount: "5" }), { verdict: "open", imagecount: 5 }],
    ["restricted false", body({ "access-restricted-item": "false" }), { verdict: "open", imagecount: null }],
    ["no leaf count", body({ "access-restricted-item": "true" }), { verdict: "restricted", imagecount: null }],
    ["a zero leaf count", body({ "access-restricted-item": "true", imagecount: "0" }), { verdict: "restricted", imagecount: null }],
    ["a leaf count that is not a number", body({ "access-restricted-item": "true", imagecount: "many" }), { verdict: "restricted", imagecount: null }],
    ["a leaf count of eight digits", body({ "access-restricted-item": "true", imagecount: "12345678" }), { verdict: "restricted", imagecount: null }],
  ])("%s", (_name, text, expected) => {
    expect(metadataVerdict(200, text)).toEqual(expected);
  });
  it("the Archive's {} is an item it does not have; a 404 too; anything else that is not a readable answer is unreadable", () => {
    expect(metadataVerdict(200, "{}")).toEqual({ verdict: "missing", imagecount: null });
    expect(metadataVerdict(404, "")).toEqual({ verdict: "missing", imagecount: null });
    for (const [status, text] of [[500, ""], [429, ""], [503, "x"], [200, "not json"], [200, "[]"], [200, "null"], [200, JSON.stringify({ created: 1 })], [200, JSON.stringify({ metadata: [] })], [302, ""]] as const) {
      expect(metadataVerdict(status, text), `${status} ${text}`).toEqual({ verdict: "unreadable", imagecount: null });
    }
  });
});

describe("the metadata read: counted, anonymous, and nothing of the body kept", () => {
  interface Seen {
    order: string[];
    told: Array<[unknown, number | null | undefined]>;
    calls: Array<{ url: string; headers: Record<string, string> }>;
  }
  function make(answer: { status: number; text?: string; retryAfter?: string } | Error, over: Partial<MetadataDeps> = {}) {
    const seen: Seen = { order: [], told: [], calls: [] };
    const read = makeMetadataReader({
      fetch: async (url, init) => {
        seen.order.push("fetch");
        seen.calls.push({ url, headers: init.headers });
        if (answer instanceof Error) throw answer;
        return { status: answer.status, headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? (answer.retryAfter ?? null) : null) }, text: async () => answer.text ?? "" };
      },
      step: async () => void seen.order.push("step"),
      told: (a, _k, asked) => (seen.told.push([a, asked]), null),
      now: () => 0,
      ...over,
    });
    return { read, seen };
  }

  it("takes its page step first, then asks for the item's public metadata with an accept header and nothing else, and tells the status", async () => {
    const { read, seen } = make({ status: 200, text: JSON.stringify({ metadata: { "access-restricted-item": "true", imagecount: "9" } }) });
    expect(await read("bwb_ITEM")).toEqual({ verdict: "restricted", imagecount: 9 });
    expect(seen.order).toEqual(["step", "fetch"]);
    expect(seen.calls).toEqual([{ url: "https://archive.org/metadata/bwb_ITEM", headers: { accept: "application/json" } }]);
    expect(seen.told).toEqual([[200, null]]);
  });

  it("a stop, a spent figure or a hold elsewhere at the step is the runner's to answer: nothing is fetched", async () => {
    const { read, seen } = make({ status: 200, text: "{}" }, { step: async () => { throw new IArchiveStopped(Date.now() + 1000, "stopped"); } });
    await expect(read("bwb_ITEM")).rejects.toBeInstanceOf(IArchiveStopped);
    expect(seen.order).toEqual([]);
  });

  it("a 429 is told with its Retry-After, and is unreadable, not missing", async () => {
    const { read, seen } = make({ status: 429, retryAfter: "7200" });
    expect(await read("bwb_ITEM")).toEqual({ verdict: "unreadable", imagecount: null });
    expect(seen.told).toEqual([[429, 7_200_000]]);
  });

  it("a refused connection and any other failure are told as the Archive's own words for them, never as text", async () => {
    const refused = make(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    expect(await refused.read("bwb_ITEM")).toEqual({ verdict: "unreadable", imagecount: null });
    expect(refused.seen.told).toEqual([["refused", undefined]]);
    const dropped = make(new Error(`reset ${PLANT}`));
    expect(await dropped.read("bwb_ITEM")).toEqual({ verdict: "unreadable", imagecount: null });
    expect(dropped.seen.told).toEqual([["dropped", undefined]]);
  });

  it("a 5xx is told and unreadable; a body over the cap is not read; an identifier is encoded in the address", async () => {
    const five = make({ status: 503, text: PLANT });
    expect(await five.read("bwb_ITEM")).toEqual({ verdict: "unreadable", imagecount: null });
    expect(five.seen.told).toEqual([[503, null]]);
    const big = make({ status: 200, text: JSON.stringify({ metadata: { "access-restricted-item": "true", imagecount: "9", pad: "x".repeat(MAX_METADATA_BYTES) } }) });
    expect(await big.read("bwb_ITEM")).toEqual({ verdict: "unreadable", imagecount: null });
    const odd = make({ status: 200, text: "{}" });
    await odd.read("a b/c");
    expect(odd.seen.calls[0]!.url).toBe("https://archive.org/metadata/a%20b%2Fc");
  });

  it("the daemon's own client sends no credential: the source names no cookie, key, token or authorization", () => {
    const source = readFileSync(new URL("../src/iarchive/metadata.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(source).not.toMatch(/cookie|authorization|secret|token|access_key|IA_ACCESS/i);
  });
});

describe("googlong's ia_borrow: the owner's own local run, a queue refused by name", () => {
  const document = (extra: Partial<RequestDocument> = {}, body: Record<string, unknown> = GOOD): RequestDocument => ({
    id: "r1",
    route: "ia_borrow",
    body,
    status: "working",
    createdAt: new Date().toISOString(),
    deadlineAt: new Date(Date.now() + 10_000).toISOString(),
    ...extra,
  });
  const answered: string[] = [];
  const route: IaBorrowRoute = {
    handle: async (doc) => {
      answered.push(String(doc.body["item"]));
      return { ok: true, item: "bwb_ITEM", lent: true, loan: { taken: "t", returned: "t", kind: "1h" }, pages: [], hits: [], why: "w" } as never;
    },
  };
  const handlerFor = (name: string, routes?: string[], withRoute = true) => makeHandler({ name, registry, config, logger, version: "1", ...(routes ? { routes } : {}), ...(withRoute ? { iaBorrow: route } : {}) } as never);

  it("a local document is answered where googlong's routes do not name ia_borrow, or there is no list; a queued one is not_found", async () => {
    for (const routes of [["health"], ["search"], undefined]) {
      const handle = handlerFor("googlong", routes);
      expect(await handle(document({ local: true })), String(routes)).toMatchObject({ ok: true });
      expect(await handle(document()), String(routes)).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
    expect(answered).toHaveLength(3);
  });

  it("a queue whose routes name it reaches it (the later card's switch), still only googlong's", async () => {
    expect(await handlerFor("googlong", ["ia_borrow"])(document())).toMatchObject({ ok: true });
    expect(await handlerFor("vtour", ["health"])(document({ local: true }))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("bloomwinnow")(document({ local: true }))).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("with no runner built (no iarchive profile) a local run is not_enabled, and a queued one is still not_found", async () => {
    const handle = handlerFor("googlong", ["health"], false);
    expect(await handle(document({ local: true }))).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(await handle(document())).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await makeIaBorrowRoute().handle(document({ local: true }), undefined)).toMatchObject({ ok: false, error: { code: "not_enabled" } });
  });

  it("a request document from the queue cannot carry the marker, whatever it says in the document or its body", async () => {
    const fromQueue = documentFrom("req_x", { route: "ia_borrow", body: { ...GOOD, local: true }, status: "pending", createdAt: new Date().toISOString(), local: true } as Record<string, unknown>);
    expect(fromQueue.local).toBeUndefined();
    expect(await handlerFor("googlong", ["health"])({ ...fromQueue, id: "r2" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("the local run's budget is 60 minutes: longer than the loan's hour less the margin, the pre-loan steps and the return, so the runner answers first; a queued request has no figure of its own (the queue's is not settled)", () => {
    expect(budgetForDocument(document({ local: true }), false, Date.now(), false, false, false)).toBe(IA_BORROW_BUDGET_MS);
    expect(budgetForDocument(document(), false, Date.now(), false, false, false)).toBeUndefined();
    expect(IA_BORROW_BUDGET_MS).toBe(HOUR_MS);
    const preLoan = 2 * 60_000; // the metadata read, the opening (up to 12 s) and the loan step's own wait
    const theReturn = 2 * 60_000; // a page step, the click, the reload and its polling
    expect(IA_BORROW_BUDGET_MS).toBeGreaterThan(HOUR_MS - MARGIN_MS + preLoan + theReturn - 1);
    // more than the 30 page steps a 150 s budget allowed
    expect(IA_BORROW_BUDGET_MS / 5_000).toBeGreaterThan(30);
  });

  it("nothing between the run route and the runner cuts it sooner: the run route and the daemon's servers set no timeout of their own, and Node's own defaults do not bound a response", () => {
    const server = readFileSync(new URL("../src/api/server.ts", import.meta.url), "utf8");
    expect(server).not.toMatch(/requestTimeout|headersTimeout|keepAliveTimeout|connectionsCheckingInterval|\.timeout\s*=|setTimeout\(\s*0|server\.setTimeout/);
    const probe = createServer();
    expect(probe.timeout).toBe(0);
    probe.close();
    const route = server.slice(server.indexOf('"/api/consumers/:name/run"'), server.indexOf("Send the owner to a sign-in page"));
    expect(route).not.toMatch(/AbortSignal\.timeout|setTimeout|signal/);
  });

  it("the marker is still set by the daemon's own run path and by no other", () => {
    const index = readFileSync(new URL("../src/consumers/googlong/index.ts", import.meta.url), "utf8");
    expect(index.match(/\blocal: true,/g)).toHaveLength(1);
    expect(readFileSync(new URL("../src/consumers/googlong/firestore.ts", import.meta.url), "utf8")).not.toMatch(/\blocal\b/);
  });
});

describe("main.ts builds the runner only where the iarchive profile is configured, and starts nothing else", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  it("the runner is made once, inside the profile test, before the consumers start, and given to the route and the shutdown", () => {
    expect(main.match(/new IaBorrowRunner\(/g)).toHaveLength(1);
    const test = main.indexOf('if (registry.profile("iarchive")) {');
    const made = main.indexOf("new IaBorrowRunner(");
    const consumers = main.indexOf('consumers = await timing.async("consumers start"');
    expect(test).toBeGreaterThan(-1);
    expect(test).toBeLessThan(made);
    expect(made).toBeLessThan(consumers);
    expect(main).toMatch(/iaBorrowFor: \(\) => iaBorrowRoute,/);
    expect(main.match(/iaBorrowRunner\.start\(\)/g)).toHaveLength(1);
    expect(main).toMatch(/iaBorrowRunner\?\.stop\(\);/);
  });
  it("every dependency is wired: no optional call stands in for a required one, and the queue's routes are never read here", () => {
    const block = main.slice(main.indexOf('if (registry.profile("iarchive")) {'), main.indexOf('consumers = await timing.async("consumers start"'));
    for (const name of ["reader:", "budget:", "ledger:", "metadata:", "identityRefusal:", "viewBusySeconds:", "stoppedUntil:", "onRateLimited:", "record:", "now:", "sleep:"]) expect(block, name).toContain(name);
    expect(block).not.toMatch(/routes|ia_borrow"/);
  });
});
