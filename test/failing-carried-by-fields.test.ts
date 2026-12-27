/**
 * Card TS1, third round (25 December 2026): `Failing.carriedBy` wraps every job's adapter in main.ts, and built the new one field by field from `name`, `staleAfterMs` and
 * `mustRead`: `goesOnAfterMs`, `goesOn` and `healsEmpty` were lost on the way, so in the daemon a page never went on unread, and the readings job never after its hour. Every earlier test
 * used the bare adapter. These go through the wrapper, as main.ts does (a new one at every `adapters()` call).
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { Failing } from "../src/failing/index.ts";
import type { PageEntry } from "../src/front-page/pages.ts";
import { pageAdapter, seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { JobStates, type JobAdapter } from "../src/holds/job-state.ts";
import { PAGE_UNREAD_MS } from "../src/holds/jobs.ts";
import { SEATS_READING_JOB, SEATS_READING_UNREAD_MS } from "../src/holds/seats-reading-job.ts";
import type { HoldsFirestore } from "../src/holds/store.ts";
import type { FirestoreDocument } from "../src/seats/bridge/firestore.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const NOW = Date.UTC(2026, 11, 25, 14, 0, 0);
const MIN = 60_000;

function failingOf(): Failing {
  const config = parseConfig(yaml(baseConfig() as never));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  return new Failing({ registry, config: () => config, mine: () => true, startedAt: NOW });
}

/** One jobs document per path; reads fail while `down`. */
class Docs {
  docs = new Map<string, Record<string, unknown>>();
  down = false;
  writes = 0;
  client(): HoldsFirestore {
    return {
      get: async (path: string): Promise<FirestoreDocument | null> => {
        if (this.down) throw new Error("unreachable");
        const data = this.docs.get(path);
        return data ? { path, data: structuredClone(data), updateTime: "v" } : null;
      },
      commit: async (path, data) => {
        this.docs.set(path, structuredClone(data as Record<string, unknown>));
        this.writes += 1;
        return { updateTime: "v" };
      },
    };
  }
}

function service(docs: Docs, adapter: JobAdapter, failing: Failing, clock: { now: number }) {
  const events: { level: string; type: string; msg: string }[] = [];
  const s = new JobStates({
    node: "linuxbox",
    session: () => ({ store: docs.client(), owner: "owner" }),
    holds: () => ({ governs: () => true, usable: () => true, holdsDocument: () => true }),
    enabled: () => true,
    // As main.ts: every call builds the wrapped adapters anew.
    adapters: () => [failing.carriedBy(adapter)],
    record: (e) => events.push(e),
    now: () => clock.now,
  });
  return { s, events };
}

const entry: PageEntry = { id: "front", path: "/frontpage", label: "Front page", block: { hour: 5, timezone: "America/New_York", enabled: true, sources: [] } as unknown as FrontPageConfig };
const pageWith = (calls: string[]) =>
  pageAdapter({
    entry: () => entry,
    parts: () => ({ runner: { noteScheduled: () => {} }, publisher: { publishedThrough: () => null, handedOver: () => void calls.push("handedOver") }, restorer: { again: () => void calls.push("again") } }),
    store: new Store(":memory:"),
    now: () => new Date(NOW),
  })!;

describe("the wrapper keeps what a job's adapter says of how it goes on (card TS1, third round)", () => {
  it("W1: the front page goes on after its five minutes through the wrapper, and `goesOn` is called once", async () => {
    const clock = { now: NOW };
    const docs = new Docs();
    docs.down = true;
    const calls: string[] = [];
    const { s } = service(docs, pageWith(calls), failingOf(), clock);
    await s.tick();
    expect(s.pending("front-page", PAGE_UNREAD_MS)).toMatch(/reading the state/);
    clock.now += 6 * MIN;
    await s.tick();
    expect(s.pending("front-page", PAGE_UNREAD_MS)).toBeNull();
    expect(calls).toEqual(["again", "handedOver"]);
    clock.now += MIN;
    await s.tick();
    expect(calls).toEqual(["again", "handedOver"]);
  });

  it("W2: the readings job opens after its hour through the wrapper, not before", async () => {
    const clock = { now: NOW };
    const docs = new Docs();
    docs.down = true;
    const adapter = seatsReadingAdapter({ store: new Store(":memory:"), gate: { marks: () => new Map(), mark: () => false } as never });
    const { s } = service(docs, adapter, failingOf(), clock);
    await s.tick();
    clock.now += 50 * MIN;
    await s.tick();
    expect(s.pending(SEATS_READING_JOB, SEATS_READING_UNREAD_MS)).toMatch(/reading the state/);
    clock.now += 11 * MIN;
    await s.tick();
    expect(s.pending(SEATS_READING_JOB, SEATS_READING_UNREAD_MS)).toBeNull();
  });

  it("W3: a document with no state heals through the wrapper: said once, and the next write replaces it", async () => {
    const clock = { now: NOW };
    const docs = new Docs();
    docs.docs.set("users/owner/bridge/v1/jobs/front-page", { node: "mini", updatedAt: new Date(NOW).toISOString() });
    const { s, events } = service(docs, pageWith([]), failingOf(), clock);
    await s.tick();
    await s.tick();
    expect(events.filter((e) => e.type === "job.state_empty")).toHaveLength(1);
    expect(s.pending("front-page", PAGE_UNREAD_MS)).toBeNull();
    clock.now += 2 * MIN;
    await s.tick();
    expect(docs.writes).toBeGreaterThan(0);
    expect(docs.docs.get("users/owner/bridge/v1/jobs/front-page")!["node"]).toBe("linuxbox");
  });

  it("W4: every field of an adapter is there after the wrapper: a new optional field that is not carried fails here (and the list below fails to compile until it names it)", () => {
    const seen: string[] = [];
    // `Required` makes this object name every field `JobAdapter` has: a field added to the interface is a compile error here until it is listed (and so carried by the wrapper).
    const all: Required<JobAdapter> = {
      name: "front-page",
      staleAfterMs: () => 1,
      mustRead: true,
      goesOnAfterMs: 7,
      healsEmpty: true,
      goesOn: () => void seen.push("goesOn"),
      export: () => ({ k: 1 }),
      import: () => ({ applied: 0, words: "w" }),
    };
    const wrapped = failingOf().carriedBy(all);
    expect(Object.keys(wrapped).sort()).toEqual(Object.keys(all).sort());
    expect({ name: wrapped.name, mustRead: wrapped.mustRead, goesOnAfterMs: wrapped.goesOnAfterMs, healsEmpty: wrapped.healsEmpty, stale: wrapped.staleAfterMs() }).toEqual({ name: "front-page", mustRead: true, goesOnAfterMs: 7, healsEmpty: true, stale: 1 });
    wrapped.goesOn!();
    expect(seen).toEqual(["goesOn"]);
    // the adapter's export and import still go through, with the memory beside them
    expect(wrapped.export()["k"]).toBe(1);
  });
});
