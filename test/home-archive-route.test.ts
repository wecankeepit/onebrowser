/**
 * Card H1 part 3 (contract proposals/home-fetch.md §9): `home_job` as the googlong queue's route: who may send it, what config it needs, how the worker
 * budgets it, and that the queue's own store answers its `cancel`. The route itself is a stub here (its loop is in home-archive-supervisor.test.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { budgetForDocument, startConsumers, type StartedConsumers } from "../src/consumers/googlong/index.ts";
import type { HomeJobRoute } from "../src/home-archive/job.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const CHILD = "/Users/someone/googlong/snapshots/abc/lib/archive/main.js";
const block = (more: Record<string, unknown> = {}) => ({ enabled: true, project_id: "p", credentials: "file:/nowhere/key.json", ...more });
const job = (more: Record<string, unknown> = {}) => ({ job: { child: CHILD, env: ["ARCHIVE_TOKEN"], ...more } });

function config(consumers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const doc = baseConfig() as Record<string, unknown>;
  doc["consumers"] = consumers;
  Object.assign(doc, extra);
  return () => parseConfig(yaml(doc));
}

describe("the config for home_job", () => {
  it("is optional, and carries the quiet window's default and the worker's own heap cap when it is given", () => {
    expect(config({ googlong: block() }, {})().home_archive).toBeNull();
    const read = config({ googlong: block({ routes: ["home_job", "health"] }) }, { home_archive: job() })();
    expect(read.home_archive).toEqual({ quiet: "03:15-05:30", primary_hosts: [], ocr_page_seconds: null, job: { child: CHILD, heap_mb: 128, env: ["ARCHIVE_TOKEN"], max_run_minutes: 30, claim_timeout_minutes: 30 } });
  });

  it("belongs to the search consumer alone: another queue's list that names it is refused", () => {
    expect(config({ googlong: block(), vtour: block({ routes: ["fetch", "home_job"] }) }, { home_archive: job() })).toThrow(/home_job" route belongs to the search consumer alone/);
  });

  it("refuses a list that names it where no worker build is configured", () => {
    expect(config({ googlong: block({ routes: ["home_job"] }) })).toThrow(/home_job is listed but home_archive.job is not configured/);
  });

  it("bounds what it takes: an absolute path to the build's own main, ARCHIVE_ names only, a heap between 64 and 4,096 MB", () => {
    const bad = (more: Record<string, unknown>) => config({ googlong: block() }, { home_archive: { job: { child: CHILD, ...more } } });
    expect(bad({ child: "lib/archive/main.js" })).toThrow();
    expect(bad({ child: "/x/lib/other/main.js" })).toThrow();
    expect(bad({ env: ["PATH"] })).toThrow();
    expect(bad({ env: ["ARCHIVE_ok", "x"] })).toThrow();
    expect(bad({ heap_mb: 32 })).toThrow();
    expect(bad({ heap_mb: 512 })().home_archive?.job?.heap_mb).toBe(512);
    expect(bad({ heap_mb: 5000 })).toThrow();
    expect(config({ googlong: block() }, { home_archive: { quiet: "late", job: { child: CHILD } } })).toThrow();
    expect(config({ googlong: block() }, { home_archive: { unknown: 1 } })).toThrow();
  });
});

describe("the config for the primary hosts (card H2)", () => {
  const hosts = (primary_hosts: unknown) => config({ googlong: block() }, { home_archive: { primary_hosts } });
  it("is a list of bare lower-case host names, none by default, matched exactly", () => {
    expect(config({ googlong: block() }, { home_archive: {} })().home_archive?.primary_hosts).toEqual([]);
    expect(hosts(["www.accessdata.fda.gov", "www.fda.gov"])().home_archive?.primary_hosts).toEqual(["www.accessdata.fda.gov", "www.fda.gov"]);
  });
  it("refuses a scheme, a port, a path, an upper-case name, a wildcard, a repeat, a bare label and the Archive's own hosts", () => {
    for (const bad of ["https://www.fda.gov", "www.fda.gov:443", "www.fda.gov/cdrh", "WWW.FDA.GOV", "*.fda.gov", "fda", "www.fda.gov.", "a..b.gov", ""]) expect(hosts([bad]), bad).toThrow();
    expect(hosts(["www.fda.gov", "www.fda.gov"])).toThrow(/listed twice/);
    expect(hosts(["web.archive.org"])).toThrow(/the Archive/);
    expect(hosts(["archive.org"])).toThrow(/the Archive/);
    expect(hosts(Array.from({ length: 17 }, (_, i) => `h${i}.example.com`))).toThrow();
  });
});

describe("the config for the OCR page budget (card O2)", () => {
  const secs = (ocr_page_seconds: unknown) => config({ googlong: block() }, { home_archive: { ocr_page_seconds } });
  it("is unset by default, and a positive number of at most 30 when named", () => {
    expect(config({ googlong: block() }, { home_archive: {} })().home_archive?.ocr_page_seconds).toBeNull();
    expect(secs(1.5)().home_archive?.ocr_page_seconds).toBe(1.5);
    expect(secs(4)().home_archive?.ocr_page_seconds).toBe(4);
    expect(secs(30)().home_archive?.ocr_page_seconds).toBe(30);
  });
  it("refuses zero, a negative, a figure over 30 and a non-number", () => {
    for (const bad of [0, -1, 30.5, 31, "4", null, Number.NaN]) expect(secs(bad), String(bad)).toThrow();
  });
});

describe("the budget", () => {
  it("is the run's time and a margin, from the body's own max_run_s; the document's deadline is not asked", () => {
    const d = (body: Record<string, unknown>) => ({ id: "x", route: "home_job", body, status: "working" as const, createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 1000).toISOString() });
    expect(budgetForDocument(d({ kind: "googlong-archive", max_run_s: 600 }), false, Date.now(), false, true)).toBe(690_000);
    expect(budgetForDocument(d({ kind: "googlong-archive" }), false, Date.now(), false, true)).toBe(1_890_000);
    expect(budgetForDocument(d({ kind: "googlong-archive" }), false, Date.now(), false, false)).toBeUndefined();
  });
});

describe("the queues", () => {
  const running: StartedConsumers[] = [];
  afterEach(() => {
    for (const one of running.splice(0)) one.stop();
  });

  async function queues(consumers: Record<string, unknown>) {
    const read = config(consumers, { home_archive: job() })();
    const registry = new Registry({ config: read, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const stores: Record<string, FakeRequestStore> = {};
    for (const name of Object.keys(consumers)) stores[name] = new FakeRequestStore();
    const calls: Array<{ name: string; id: string; cancelled: boolean | null }> = [];
    const route: HomeJobRoute = {
      async handle(document, _signal, isCancelled) {
        calls.push({ name: "googlong", id: document.id, cancelled: await isCancelled(document.id) });
        return { ok: true, route: "home_job", status: "done", report: { claims: 0, children: 0, ended: { claimed: 0, none: 1, waiting: 0, died: 0 }, requests: { replay: 0, cdx: 0, primary: {} }, totals: {}, startedAt: "", endedAt: "", stop: null, ocr: "ok" } };
      },
    };
    const started = await startConsumers({ registry, config: read, logger: pino({ level: "silent" }), version: "1.1.0", storeFor: (name) => stores[name], homeJobFor: () => route });
    running.push(started);
    return { stores, calls };
  }
  async function answered(store: FakeRequestStore, id: string) {
    for (let i = 0; i < 600; i++) {
      const done = store.finished.find((f) => f.id === id);
      if (done) return done.envelope as unknown as { ok: boolean; status?: string; error?: { code: string } };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no answer to ${id}`);
  }

  it("googlong's queue serves it where its routes name it, and reads the request's cancel from its own store", async () => {
    const { stores, calls } = await queues({ googlong: block({ routes: ["home_job", "health"] }), vtour: block() });
    stores["googlong"]!.cancelled.add("job_b");
    stores["googlong"]!.add({ id: "job_a", route: "home_job", body: { kind: "googlong-archive" } });
    stores["googlong"]!.add({ id: "job_b", route: "home_job", body: { kind: "googlong-archive" } });
    expect(await answered(stores["googlong"]!, "job_a")).toMatchObject({ ok: true, status: "done" });
    await answered(stores["googlong"]!, "job_b");
    expect(calls).toEqual([{ name: "googlong", id: "job_a", cancelled: false }, { name: "googlong", id: "job_b", cancelled: true }]);
  });

  it("no queue serves it that does not name it: a googlong with no routes list, a googlong whose list leaves it out, and every other queue", async () => {
    const one = await queues({ googlong: block(), vtour: block({ routes: ["fetch", "health"] }) });
    for (const name of ["googlong", "vtour"]) {
      one.stores[name]!.add({ id: `h_${name}`, route: "home_job", body: { kind: "googlong-archive" } });
      expect(await answered(one.stores[name]!, `h_${name}`), name).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
    const two = await queues({ googlong: block({ routes: ["fetch", "health"] }) });
    two.stores["googlong"]!.add({ id: "h2", route: "home_job", body: { kind: "googlong-archive" } });
    expect(await answered(two.stores["googlong"]!, "h2")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect([...one.calls, ...two.calls]).toEqual([]);
  });
});
