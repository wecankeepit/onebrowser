/**
 * The unread state of the readings job, the whole way for `read` and `catalogs` (24 December, the manager's third point on card BT1's repairs): what this machine reads for
 * itself within the hour the state cannot be read, then the first state that can be read, then the write that has both, and nothing written over it before.
 * And a taken run or skip is compared by the instant, not by its text.
 */
import { describe, expect, it } from "vitest";
import { seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { JobStates } from "../src/holds/job-state.ts";
import { SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { BATTERY_ID } from "../src/programs/battery/items.ts";
import { catalogFrom, type LevelTable, type ReadingEntry } from "../src/seats/catalog.ts";
import { Store, type SeatCheck } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const GEM = "gemini.google.com" as const;
const CHAT = "chatgpt.com" as const;
const NOW = Date.parse("2026-12-24T18:00:00Z");
const e = (label: string, description: string | null = null, state: string | null = null): ReadingEntry => ({ label, description, path: [], state });
const FULL = [e("Auto", "Adapts to your needs"), e("Everyday help", "4 Hydrogen"), e("Deeper analysis", "4 Neon"), e("Code & complex work", "4 Carbon", "locked")];
const SHORT = FULL.slice(0, 2);
const LEVELS: LevelTable = { [GEM]: { 1: { mode: "chat", modelLabel: "Everyday help", effort: null }, 3: { mode: "chat", modelLabel: "Deeper analysis", effort: null } } } as never;
const FOUND: SeatCheck = { box: true, send: true, modelButton: true, temporaryOn: false };
function world() {
  const doc: { v: { data: Record<string, unknown> } | null; fail: boolean; commits: number } = { v: null, fail: false, commits: 0 };
  const clock = { t: NOW };
  const node = (name: string) => {
    const store = new Store(":memory:");
    const holds = { v: false };
    const config = { holds: { enabled: true, identities: ["job-seats-reading"] }, seats: { read_every_days: 1 } } as never;
    const gate = new SeatsReadingGate({ node: name, config: () => config, gate: () => null, holds: () => ({ usable: () => true }), catalogReadAt: (s) => store.seatCatalog(s)?.readAt ?? null, pageDiffers: () => false, now: () => clock.t });
    const states = new JobStates({
      node: name,
      session: () => ({ owner: "uid", store: {
        get: () => (doc.fail ? Promise.reject(new Error("503")) : Promise.resolve(doc.v)),
        commit: (_path: string, data: Record<string, unknown>) => {
          doc.commits += 1;
          doc.v = { data: { ...structuredClone(data), updatedAt: new Date(clock.t).toISOString() } };
          return Promise.resolve();
        },
      } as never }),
      holds: () => ({ governs: () => true, usable: () => holds.v, holdsDocument: () => holds.v }) as never,
      enabled: () => true,
      adapters: () => [seatsReadingAdapter({ store, gate, carry: { node: () => name, store, tables: () => ({ levels: LEVELS }), onStored: () => undefined, record: () => undefined, now: () => clock.t } })],
      record: () => undefined,
      now: () => clock.t,
    });
    const put = (site: string, readAt: string, models: ReadingEntry[]) => {
      const made = fromSecondReading(answer(`second-${site}`));
      for (const m of made.modes) m.models = models;
      const built = catalogFrom(made, readAt, { levels: LEVELS })!;
      store.putSeatCatalog({ site: built.catalog.site, readAt: built.catalog.readAt!, catalog: built.catalog, dropped: built.dropped, check: FOUND });
    };
    return { store, holds, states, gate, put };
  };
  return { doc, clock, mini: node("mini"), linux: node("linuxbox") };
}
const stateOf = (doc: { v: { data: Record<string, unknown> } | null }) => doc.v!.data["state"] as { read: Record<string, string>; catalogs: Record<string, { by: string; readAt: string }> };

describe("the unread state, the whole way for `read` and `catalogs`", () => {
  it("what a machine reads within the hour goes out with the first state that can be read, together with the last holder's, and nothing is written before", async () => {
    const { doc, clock, mini, linux } = world();
    mini.put(GEM, "2026-12-24T14:00:00.000Z", FULL);
    mini.holds.v = true;
    await mini.states.tick();
    expect(stateOf(doc)).toMatchObject({ read: { [GEM]: "2026-12-24T14:00:00.000Z" }, catalogs: { [GEM]: { by: "mini" } } });
    mini.holds.v = false;
    // The linuxbox takes the job over with its older gemini catalog; the state cannot be read.
    linux.put(GEM, "2026-12-19T09:20:00.000Z", SHORT);
    linux.holds.v = true;
    doc.fail = true;
    const commits = doc.commits;
    const before = JSON.stringify(doc.v);
    await linux.states.tick();
    // Within the hour it reads chatgpt.com for itself.
    clock.t += 20 * 60_000;
    linux.put(CHAT, new Date(clock.t).toISOString(), SHORT);
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000;
      await linux.states.tick();
    }
    expect([doc.commits, JSON.stringify(doc.v)]).toEqual([commits, before]);
    // The state can be read: the last holder's marks and catalog are taken in, and the write has both.
    doc.fail = false;
    clock.t += 60_000;
    await linux.states.tick();
    expect(doc.v!.data["node"]).toBe("linuxbox");
    const written = stateOf(doc);
    expect(written.read[GEM]).toBe("2026-12-24T14:00:00.000Z");
    expect(written.read[CHAT]).toBe(new Date(clock.t - 6 * 60_000).toISOString());
    expect(written.catalogs[GEM]).toMatchObject({ by: "mini", readAt: "2026-12-24T14:00:00.000Z" });
    expect(written.catalogs[CHAT]).toMatchObject({ by: "linuxbox" });
    expect(linux.store.seatCatalog(GEM)!.taken?.by).toBe("mini");
  });
});

describe("a taken run or skip is compared by the instant", () => {
  const skip = (at: string) => ({ surface: "hermes", model: "m/x", battery: BATTERY_ID, input: 1, output: 1, projected: 1, best: 1, bestSe: 1, at, ratesReadAt: null });
  const figures = (at: string) => ({ battery: BATTERY_ID, turns: 10, right: 5, of: 5, costPerTurn: { mean: 1, se: 1 }, seconds: { mean: 1, se: 1 }, bySize: { small: { turns: 1, costPerTurn: { mean: 1, se: 1 }, seconds: { mean: 1, se: 1 } }, full: { turns: 1, costPerTurn: { mean: 1, se: 1 }, seconds: { mean: 1, se: 1 } } }, at });
  const run = (at: string) => ({ surface: "hermes", model: "m/x", battery: BATTERY_ID, input: 1, output: 1, cacheRead: null, ratesReadAt: null, figures: figures(at) });

  it("a skip 0.5 s newer than the run, written without a fraction, stays; one at the same instant goes", () => {
    const store = new Store(":memory:");
    store.takeBatterySkip(skip("2026-12-24T12:00:00.500Z"));
    expect(store.takeBatteryRun(run("2026-12-24T12:00:00Z"), "mini", new Date(NOW))).toBe(true);
    expect(store.batterySkip("hermes", "m/x", BATTERY_ID)).not.toBeNull();
    const same = new Store(":memory:");
    same.takeBatterySkip(skip("2026-12-24T12:00:00.000Z"));
    same.takeBatteryRun(run("2026-12-24T12:00:00Z"), "mini", new Date(NOW));
    expect(same.batterySkip("hermes", "m/x", BATTERY_ID)).toBeNull();
  });

  it("a run at 12:00:00.500Z is newer than one at 12:00:00Z, and the other way round is not taken; a skip is judged the same way against a run", () => {
    const store = new Store(":memory:");
    expect(store.takeBatteryRun(run("2026-12-24T12:00:00Z"), "mini", new Date(NOW))).toBe(true);
    expect(store.takeBatteryRun(run("2026-12-24T12:00:00.500Z"), "mini", new Date(NOW))).toBe(true);
    expect(store.takeBatteryRun(run("2026-12-24T12:00:00Z"), "mini", new Date(NOW))).toBe(false);
    expect(store.takeBatterySkip(skip("2026-12-24T12:00:00.250Z"))).toBe(false);
    expect(store.takeBatterySkip(skip("2026-12-24T12:00:01Z"))).toBe(true);
    expect(store.takeBatterySkip(skip("2026-12-24T12:00:00.999Z"))).toBe(false);
  });

  it("a skip written with a fraction is newer than a run or a skip at the whole second before it, and an older one is not taken over a newer", () => {
    const store = new Store(":memory:");
    expect(store.takeBatterySkip(skip("2026-12-24T12:00:00.500Z"))).toBe(true);
    expect(store.takeBatterySkip(skip("2026-12-24T12:00:00Z"))).toBe(false);
    expect(store.batterySkip("hermes", "m/x", BATTERY_ID)!.at).toBe("2026-12-24T12:00:00.500Z");
    const after = new Store(":memory:");
    after.takeBatteryRun(run("2026-12-24T12:00:00Z"), "mini", new Date(NOW));
    expect(after.takeBatterySkip(skip("2026-12-24T12:00:00.250Z"))).toBe(true);
  });
});
