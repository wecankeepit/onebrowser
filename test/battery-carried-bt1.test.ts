/**
 * Card BT1 (23 December 2026; contract program-seats §27): one machine measures, the holder of `job-seats-reading`, and the figures go with that job's state. What is carried and
 * taken (carried.ts), what a machine does with figures it was handed (due, skipped, the catalog), the rates cache that may be older and not changed, the gate and the hand-back,
 * and the standby's hourly read. Fakes only: no Firestore, no hermes, no credit.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../src/programs/catalog.ts";
import { NOUS_INFERENCE_BASE } from "../src/programs/hermes.ts";
import { BATTERY_ID } from "../src/programs/battery/items.ts";
import { BATTERY_STATE_MAX_BYTES, exportBattery, takeBattery, validFigures } from "../src/programs/battery/carried.ts";
import { BatteryFollower, FOLLOW_EVERY_MS } from "../src/programs/battery/follow.ts";
import { ratesStand, type Measured, type Rates } from "../src/programs/battery/run.ts";
import { BatteryScheduler, bestPublished, dueWhy, pickDue } from "../src/programs/battery/schedule.ts";
import { SEATS_READING_JOB_HANDBACK_CAP_MS, handbackCapMs, seatsReadingJobBusy } from "../src/holds/handback-caps.ts";
import { JobStates } from "../src/holds/job-state.ts";
import { jobHookups } from "../src/holds/job-wiring.ts";
import { SEATS_READING_UNREAD_MS } from "../src/holds/seats-reading-job.ts";
import { seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { Store } from "../src/store/index.ts";
import type { TurnResult } from "../src/programs/types.ts";

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "bt1-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T = (iso: string) => Date.parse(iso);
const NOW = T("2026-12-25T12:00:00Z");
const DAY = 86_400_000;
const stat = (mean: number) => ({ mean, se: mean / 10 });
/** The §27 figures, finished at `at`. */
const figures = (at: string, cost = 0.003): Measured => ({ battery: BATTERY_ID, turns: 10, right: 50, of: 50, costPerTurn: stat(cost), seconds: stat(60), bySize: { small: { turns: 6, costPerTurn: stat(cost / 2), seconds: stat(40) }, full: { turns: 4, costPerTurn: stat(cost * 2), seconds: stat(90) } }, at });
const RATES: Rates = { input: 2e-8, output: 1.5e-7, cacheRead: null, readAt: "2026-12-20T10:00:00.000Z" };

/** A store holding a complete run of `model` (measured here, with its ten turns' volumes), finished at `at`, costed from a cache read at `readAt`. */
function measuredHere(store: Store, model: string, at: string, over: { input?: number; output?: number; readAt?: string; cost?: number } = {}): number {
  const id = store.startBatteryRun({ surface: "hermes", model, battery: BATTERY_ID, input: over.input ?? RATES.input, output: over.output ?? RATES.output, cacheRead: null, ratesReadAt: over.readAt ?? RATES.readAt }, new Date(at));
  for (const [item, size] of [["a", "small"], ["b", "full"]] as const) {
    store.addBatteryTurn(id, { round: 1, item, size, requestId: `r-${model}-${item}`, complete: true, ended: "ok", seconds: 10, inputTokens: 10_000, cachedTokens: 2_000, outputTokens: 500, costUsd: 0.001, right: 5, of: 5, missed: [], endedAt: at });
  }
  store.finishBatteryRun(id, { status: "complete", why: null, right: 50, of: 50, figures: figures(at, over.cost) }, new Date(at));
  return id;
}

describe("what the holder's state carries", () => {
  it("is each model's newest complete run with the rates and the read time of the cache it was costed from, the skips, and the lowest volumes; nothing else", () => {
    const store = new Store(":memory:");
    measuredHere(store, "m/one", "2026-12-20T10:00:00.000Z");
    measuredHere(store, "m/one", "2026-12-22T10:00:00.000Z", { cost: 0.004 });
    store.setBatterySkip({ surface: "hermes", model: "m/dear", battery: BATTERY_ID, input: 1e-5, output: 1e-4, projected: 0.9, best: 0.003, bestSe: 0.0003, ratesReadAt: RATES.readAt }, new Date("2026-12-21T10:00:00Z"));
    const out = exportBattery(store)!;
    expect(out.left).toBe(0);
    expect(out.battery.id).toBe(BATTERY_ID);
    expect(Object.keys(out.battery.models)).toEqual(["m/one"]);
    expect(out.battery.models["m/one"]).toMatchObject({ at: "2026-12-22T10:00:00.000Z", input: RATES.input, output: RATES.output, cacheRead: null, ratesReadAt: RATES.readAt });
    expect(out.battery.models["m/one"]!.figures.costPerTurn.mean).toBe(0.004);
    expect(out.battery.skipped["m/dear"]).toEqual({ at: "2026-12-21T10:00:00.000Z", input: 1e-5, output: 1e-4, ratesReadAt: RATES.readAt, projected: 0.9, best: 0.003, bestSe: 0.0003 });
    expect(out.battery.volumes).toEqual([{ item: "a", size: "small", uncached: 8000, cached: 2000, output: 500 }, { item: "b", size: "full", uncached: 8000, cached: 2000, output: 500 }]);
    // Numbers, ids, times: no turn's text anywhere in it.
    expect(Object.keys(out.battery).sort()).toEqual(["id", "models", "skipped", "volumes"]);
    expect(JSON.stringify(out.battery)).not.toMatch(/missed|requestId|text|reply|prompt/i);
  });

  it("says nothing where there is nothing: no run, no skip", () => {
    expect(exportBattery(new Store(":memory:"))).toBeNull();
  });

  it("stays within its cap, leaving out the oldest runs and saying how many", () => {
    const store = new Store(":memory:");
    // Each run's JSON is about 700 bytes; 120 models are over the cap.
    for (let i = 0; i < 120; i++) measuredHere(store, `vendor/model-${String(i).padStart(3, "0")}-${"x".repeat(180)}`, new Date(T("2026-11-01T00:00:00Z") + i * 3_600_000).toISOString());
    const out = exportBattery(store)!;
    expect(out.left).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(out.battery))).toBeLessThanOrEqual(BATTERY_STATE_MAX_BYTES);
    const kept = Object.keys(out.battery.models);
    expect(kept.length + out.left).toBe(120);
    // The oldest went: the newest model is still there, the first one is not.
    expect(kept.some((m) => m.includes("model-119"))).toBe(true);
    expect(kept.some((m) => m.includes("model-000"))).toBe(false);
  });
});

describe("what a machine takes of it", () => {
  const carried = (store: Store) => exportBattery(store)!.battery;

  it("keeps a run it was handed as its own complete run: it is not due again, it is the best published, the same figures are served", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    const standby = new Store(":memory:");
    const taken = takeBattery(standby, carried(holder), "mini", NOW);
    expect(taken).toEqual({ runs: 1, skips: 0, words: "" });
    const runs = standby.batteryRuns("hermes", "m/one", BATTERY_ID);
    expect(runs.complete).toMatchObject({ status: "complete", right: 50, of: 50, ratesReadAt: RATES.readAt, taken: { by: "mini" } });
    expect(runs.complete!.taken!.at).toBe(new Date(NOW).toISOString());
    expect(dueWhy(RATES, runs, NOW)).toBeNull();
    expect(bestPublished(standby.batteryComplete("hermes", BATTERY_ID), new Map([["m/one", RATES]]))).toMatchObject({ model: "m/one", mean: 0.006 });
    // Taken twice, it is one run.
    expect(takeBattery(standby, carried(holder), "mini", NOW)).toEqual({ runs: 0, skips: 0, words: "" });
    expect(standby.batteryComplete("hermes", BATTERY_ID)).toHaveLength(1);
  });

  it("a newer run of its own wins, and an older one handed over later does not take its place", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-23T10:00:00.000Z", { cost: 0.001 });
    const standby = new Store(":memory:");
    measuredHere(standby, "m/one", "2026-12-24T10:00:00.000Z", { cost: 0.009 });
    expect(takeBattery(standby, carried(holder), "mini", NOW).runs).toBe(0);
    expect((standby.batteryComplete("hermes", BATTERY_ID)[0]!.figures as Measured).costPerTurn.mean).toBe(0.009);
    // And the other way: a newer one handed over replaces its older own run, whatever the ids.
    measuredHere(holder, "m/one", "2026-12-25T01:00:00.000Z", { cost: 0.002 });
    expect(takeBattery(standby, carried(holder), "mini", NOW).runs).toBe(1);
    expect((standby.batteryComplete("hermes", BATTERY_ID)[0]!.figures as Measured).costPerTurn.mean).toBe(0.002);
    // Its own run that began before and finished after a take is the newest by its time, though its id is the lower.
    const mid = new Store(":memory:");
    const running = mid.startBatteryRun({ surface: "hermes", model: "m/two", battery: BATTERY_ID, input: 1, output: 1, cacheRead: null, ratesReadAt: RATES.readAt }, new Date("2026-12-24T09:00:00Z"));
    const other = new Store(":memory:");
    measuredHere(other, "m/two", "2026-12-24T09:30:00.000Z", { input: 1, output: 1, cost: 0.5 });
    takeBattery(mid, carried(other), "mini", NOW);
    mid.finishBatteryRun(running, { status: "complete", why: null, right: 50, of: 50, figures: figures("2026-12-24T10:00:00.000Z", 0.7) }, new Date("2026-12-24T10:00:00Z"));
    expect((mid.batteryComplete("hermes", BATTERY_ID)[0]!.figures as Measured).costPerTurn.mean).toBe(0.7);
  });

  it("takes only figures of this battery id, of numbers, with ISO times and no time a day ahead; the rest is counted, never taken", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    const good = carried(holder);
    const standby = () => new Store(":memory:");
    const other = { ...good, id: "contact-sheets-2" };
    const s1 = standby();
    expect(takeBattery(s1, other, "mini", NOW)).toEqual({ runs: 0, skips: 0, words: "its battery id is not this build's" });
    expect(s1.batteryComplete("hermes", BATTERY_ID)).toHaveLength(0);
    const clone = () => JSON.parse(JSON.stringify(good));
    const bad: Record<string, (b: any) => void> = {
      "a time that is not ISO": (b) => (b.models["m/one"].figures.at = "yesterday"),
      "a figure that is a string": (b) => (b.models["m/one"].figures.costPerTurn.mean = "0.003"),
      "a figure that is negative": (b) => (b.models["m/one"].input = -1),
      "a missing size": (b) => delete b.models["m/one"].figures.bySize.full,
      "another battery inside": (b) => (b.models["m/one"].figures.battery = "other"),
      "a time a day ahead": (b) => (b.models["m/one"].figures.at = "2026-12-27T10:00:00.000Z"),
      "a rates time that is not ISO": (b) => (b.models["m/one"].ratesReadAt = "Dec 20"),
    };
    for (const [name, mutate] of Object.entries(bad)) {
      const b = clone();
      mutate(b);
      const s = standby();
      const got = takeBattery(s, b, "mini", NOW);
      expect(got.runs, name).toBe(0);
      expect(got.words, name).toMatch(/1 entry not taken/);
      expect(s.batteryComplete("hermes", BATTERY_ID), name).toHaveLength(0);
    }
    expect(takeBattery(standby(), "text", "mini", NOW)).toEqual({ runs: 0, skips: 0, words: "" });
    expect(takeBattery(standby(), { ...good, models: { ...good.models, ["m/" + "x".repeat(300)]: good.models["m/one"] } }, "mini", NOW).words).toMatch(/1 entry/);
    expect(validFigures(good.models["m/one"]!.figures, BATTERY_ID)).toBe(true);
  });

  it("takes a skip, unless a complete run of the model is newer than it or a later judgement is held; and the lowest volumes of both machines judge", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    holder.setBatterySkip({ surface: "hermes", model: "m/dear", battery: BATTERY_ID, input: 1e-5, output: 1e-4, projected: 0.9, best: 0.006, bestSe: 0.0006, ratesReadAt: RATES.readAt }, new Date("2026-12-24T11:00:00Z"));
    holder.setBatterySkip({ surface: "hermes", model: "m/newer", battery: BATTERY_ID, input: 1e-5, output: 1e-4, projected: 0.9, best: 0.006, bestSe: 0.0006, ratesReadAt: RATES.readAt }, new Date("2026-12-24T11:00:00Z"));
    const standby = new Store(":memory:");
    measuredHere(standby, "m/newer", "2026-12-24T12:00:00.000Z");
    const got = takeBattery(standby, carried(holder), "mini", NOW);
    expect(got).toMatchObject({ runs: 1, skips: 1 });
    expect(standby.batterySkip("hermes", "m/dear", BATTERY_ID)).toMatchObject({ at: "2026-12-24T11:00:00.000Z", ratesReadAt: RATES.readAt, input: 1e-5 });
    expect(standby.batterySkip("hermes", "m/newer", BATTERY_ID)).toBeNull();
    // The holder's volumes (8000 uncached) and this machine's own, lower here: the lowest of both.
    const low = new Store(":memory:");
    const id = low.startBatteryRun({ surface: "hermes", model: "m/low", battery: BATTERY_ID, input: 1, output: 1, cacheRead: null, ratesReadAt: RATES.readAt }, new Date("2026-12-24T09:00:00Z"));
    low.addBatteryTurn(id, { round: 1, item: "b", size: "full", requestId: "r", complete: true, ended: "ok", seconds: 1, inputTokens: 5000, cachedTokens: 1000, outputTokens: 900, costUsd: 0.1, right: 1, of: 1, missed: [], endedAt: "2026-12-24T09:10:00.000Z" });
    low.finishBatteryRun(id, { status: "complete", why: null, right: 1, of: 1, figures: figures("2026-12-24T09:10:00.000Z") }, new Date("2026-12-24T09:10:00Z"));
    takeBattery(low, carried(holder), "mini", NOW);
    expect(low.batteryLowestVolumes("hermes", BATTERY_ID).find((v) => v.item === "b")).toEqual({ item: "b", size: "full", uncached: 4000, cached: 1000, output: 500 });
    // A state older than the one taken raises nothing.
    const stale = carried(holder);
    stale.volumes = stale.volumes.map((v) => ({ ...v, uncached: 99_999, output: 99_999 }));
    stale.models["m/stale"] = { ...stale.models["m/one"]!, at: "2026-12-01T00:00:00.000Z", figures: figures("2026-12-01T00:00:00.000Z") };
    expect(takeBattery(low, stale, "mini", NOW).runs).toBe(1);
    expect(low.batteryLowestVolumes("hermes", BATTERY_ID).find((v) => v.item === "b")!.uncached).toBe(4000);
    // Where only the other machine's volumes are held, a state that is older and higher is taken as the lower of the two, not as the later word.
    const bare = new Store(":memory:");
    takeBattery(bare, carried(holder), "mini", NOW);
    takeBattery(bare, stale, "mini", NOW);
    expect(bare.batteryLowestVolumes("hermes", BATTERY_ID).find((v) => v.item === "b")).toMatchObject({ uncached: 8000, output: 500 });
  });
});

describe("a rates cache that is older is not a price that changed", () => {
  const run = { input: 3e-8, output: 2e-7, ratesReadAt: "2026-12-24T08:00:00.000Z" };
  it("stands where the rates are the same, or where this machine's cache was read before the run's; not where it was read after, or at the same time", () => {
    expect(ratesStand({ ...RATES, input: 3e-8, output: 2e-7, readAt: "2026-12-25T00:00:00.000Z" }, run)).toBe(true);
    expect(ratesStand({ ...RATES, readAt: "2026-12-18T13:43:00.000Z" }, run)).toBe(true);
    expect(ratesStand({ ...RATES, readAt: "2026-12-24T08:00:00.001Z" }, run)).toBe(false);
    expect(ratesStand({ ...RATES, readAt: "2026-12-24T08:00:00.000Z" }, run)).toBe(false);
    expect(ratesStand({ ...RATES, readAt: "2026-12-18T13:43:00.000Z" }, { ...run, ratesReadAt: null })).toBe(false);
    expect(ratesStand({ ...RATES, readAt: "nonsense" }, run)).toBe(false);
  });

  it("makes a taken run due as `price` only when this machine's own cache is newer and lists other rates; as `age` after 30 days either way", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z", { input: 3e-8, output: 2e-7, readAt: "2026-12-24T08:00:00.000Z" });
    const standby = new Store(":memory:");
    takeBattery(standby, exportBattery(holder)!.battery, "mini", NOW);
    const runs = standby.batteryRuns("hermes", "m/one", BATTERY_ID);
    const older = { ...RATES, readAt: "2026-12-18T13:43:00.000Z" };
    expect(dueWhy(older, runs, NOW)).toBeNull();
    expect(dueWhy({ ...older, readAt: "2026-12-25T00:00:00.000Z" }, runs, NOW)).toBe("price");
    expect(dueWhy({ ...older, input: 3e-8, output: 2e-7, readAt: "2026-12-25T00:00:00.000Z" }, runs, NOW)).toBeNull();
    expect(dueWhy(older, runs, T("2026-12-24T10:00:00Z") + 31 * DAY)).toBe("age");
    // And it is the best published, which the skips are judged against, with the older cache; not with a newer cache that lists other rates.
    expect(bestPublished(standby.batteryComplete("hermes", BATTERY_ID), new Map([["m/one", older]]))).toMatchObject({ model: "m/one" });
    expect(bestPublished(standby.batteryComplete("hermes", BATTERY_ID), new Map([["m/one", { ...older, readAt: "2026-12-25T00:00:00.000Z" }]]))).toBeNull();
  });

  it("publishes `measured` and `notMeasured` in the catalog from a run costed at newer rates than this machine's cache lists, and drops them where the cache is newer", () => {
    const dir = tmp();
    mkdirSync(join(dir, "cache"));
    // This machine's cache: read 18 December, qwen at 2e-8 / 1.5e-7.
    writeFileSync(join(dir, "cache", "endpoint_model_metadata.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { at: T("2026-12-18T13:43:00Z") / 1000, models: { "q/one": { pricing: { prompt: "0.00000002", completion: "0.00000015" } }, "q/two": { pricing: { prompt: "0.00000002", completion: "0.00000015" } } } } }));
    const f = figures("2026-12-24T10:00:00.000Z");
    const doc = (ratesReadAt: string | null) => buildCatalog("hermes", {
      parallel: 1, readAt: new Date(NOW), codexHome: "/x", mcpNames: [], models: [{ id: "q/one" }, { id: "q/two" }], hermesHome: dir,
      measured: new Map([["q/one", { figures: f, input: 3e-8, output: 2e-7, ratesReadAt }]]),
      notMeasured: new Map([["q/two", { at: "2026-12-24T11:00:00.000Z", input: 3e-8, output: 2e-7, ratesReadAt }]]),
    });
    const d = doc("2026-12-24T08:00:00.000Z");
    expect(d.models[0]!.measured).toEqual(f);
    expect(d.models[1]).toMatchObject({ notMeasured: { reason: "cannot win at its listed price", at: "2026-12-24T11:00:00.000Z" } });
    // The figures were costed from a cache read before this machine's: this machine's rates are the later word, so they do not stand.
    const e = doc("2026-12-01T00:00:00.000Z");
    expect(e.models[0]).not.toHaveProperty("measured");
    expect(e.models[1]).not.toHaveProperty("notMeasured");
    // Without a read time (an older build's rows) it is as before: the rates must be equal.
    expect(doc(null).models[0]).not.toHaveProperty("measured");
  });
});

describe("two machines: an older price list is not a changed price", () => {
  const PER = (n: number) => String(n);
  /** A hermes home whose price file was read at `at`, listing each model at its rates (per token). */
  function hermesAt(at: string, prices: Record<string, [number, number]>): string {
    const dir = tmp();
    mkdirSync(join(dir, "cache"));
    const models: Record<string, unknown> = {};
    for (const [id, [i, o]] of Object.entries(prices)) models[id] = { pricing: { prompt: PER(i), completion: PER(o) } };
    writeFileSync(join(dir, "cache", "endpoint_model_metadata.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { at: T(at) / 1000, models } }));
    return dir;
  }
  const IDS = Array.from({ length: 10 }, (_, i) => `v/m${i}`);
  const SKIPPED = Array.from({ length: 8 }, (_, i) => `v/dear${i}`);
  const allPrices = (rate: [number, number] = [2e-8, 1.5e-7]) => Object.fromEntries([...IDS, ...SKIPPED, "v/new"].map((id) => [id, rate] as const));
  const MINI_READ = "2026-12-18T18:43:00Z";
  const LINUX_READ = "2026-12-23T18:19:00Z";
  /** The mini as it stands: ten complete runs and eight skips, costed from its own (five days older) cache. */
  function theMini(): Store {
    const mini = new Store(":memory:");
    for (const [i, id] of IDS.entries()) measuredHere(mini, id, new Date(T("2026-12-10T00:00:00Z") + i * 3_600_000).toISOString(), { readAt: new Date(T(MINI_READ)).toISOString() });
    for (const id of SKIPPED) mini.setBatterySkip({ surface: "hermes", model: id, battery: BATTERY_ID, input: 2e-8, output: 1.5e-7, projected: 0.9, best: 0.003, bestSe: 0.0003, ratesReadAt: new Date(T(MINI_READ)).toISOString() }, new Date("2026-12-11T00:00:00Z"));
    return mini;
  }
  const ratesOf = (dir: string, ids: string[]) => {
    const got = new Map<string, Rates>();
    const doc = JSON.parse(readFileSync(join(dir, "cache", "endpoint_model_metadata.json"), "utf8"))[NOUS_INFERENCE_BASE];
    for (const id of ids) got.set(id, { input: Number(doc.models[id].pricing.prompt), output: Number(doc.models[id].pricing.completion), cacheRead: null, readAt: new Date(doc.at * 1000).toISOString() });
    return got;
  };
  /** What is due: the measured models by `pickDue`, and a skipped one whose held skip no longer stands (the scheduler judges a model with no run again only then). */
  const dueOn = (store: Store, dir: string) => {
    const rates = ratesOf(dir, [...IDS, ...SKIPPED]);
    const skipsGone = SKIPPED.filter((id) => {
      const k = store.batterySkip("hermes", id, BATTERY_ID);
      return !k || !ratesStand(rates.get(id)!, k);
    }).map((id) => `${id}:skip`);
    return [...pickDue(IDS, rates, (m) => store.batteryRuns("hermes", m, BATTERY_ID), NOW).map((d) => `${d.model}:${d.why}`), ...skipsGone];
  };
  const catalogOn = (store: Store, dir: string) =>
    buildCatalog("hermes", {
      parallel: 1, readAt: new Date(NOW), codexHome: "/x", mcpNames: [], models: [...IDS, ...SKIPPED, "v/new"].map((id) => ({ id })), hermesHome: dir,
      measured: new Map(store.batteryComplete("hermes", BATTERY_ID).map((r) => [r.model, { figures: r.figures as Measured, input: r.input, output: r.output, ratesReadAt: r.ratesReadAt }])),
      notMeasured: new Map(store.batterySkips("hermes", BATTERY_ID).map((k) => [k.model, { at: k.at, input: k.input, output: k.output, ratesReadAt: k.ratesReadAt }])),
    });
  const figuresOf = (doc: ReturnType<typeof catalogOn>) => doc.models.map((m) => [m.id, m.measured ?? null, m.notMeasured ?? null]);

  it("an empty linuxbox takes over from the mini with its ten runs and eight skips, and a price list five days newer with the same rates: nothing is due, and its catalog says what the mini's does", () => {
    const miniDir = hermesAt(MINI_READ, allPrices());
    const linuxDir = hermesAt(LINUX_READ, allPrices());
    const mini = theMini();
    const linux = new Store(":memory:");
    expect(takeBattery(linux, exportBattery(mini)!.battery, "mini", NOW)).toMatchObject({ runs: 10, skips: 8 });
    expect(dueOn(linux, linuxDir)).toEqual([]);
    expect(figuresOf(catalogOn(linux, linuxDir))).toEqual(figuresOf(catalogOn(mini, miniDir)));
    // Only the model neither machine has measured is due; it is not among these ten and eight.
    expect(dueOn(mini, miniDir)).toEqual([]);

    // The way back: the mini takes over from the linuxbox, whose list is newer; the mini's older list stands against it.
    const back = new Store(":memory:");
    expect(takeBattery(back, exportBattery(linux)!.battery, "linuxbox", NOW)).toMatchObject({ runs: 10, skips: 8 });
    expect(dueOn(back, miniDir)).toEqual([]);
    expect(figuresOf(catalogOn(back, miniDir))).toEqual(figuresOf(catalogOn(mini, miniDir)));
    // Neither machine measured anything of its own on the way.
    expect(linux.batteryRuns("hermes", "v/m0", BATTERY_ID).latest).toMatchObject({ taken: { by: "mini" } });
  });

  it("a real change of price in a newer list makes exactly that model due, once, on the machine that measures; the other takes the new run, and is not due", () => {
    const mini = theMini();
    const miniDir = hermesAt(MINI_READ, allPrices());
    const linux = new Store(":memory:");
    takeBattery(linux, exportBattery(mini)!.battery, "mini", NOW);
    // The newer list prices v/m3 at 3e-8 / 2e-7; the others as before.
    const changed = allPrices();
    changed["v/m3"] = [3e-8, 2e-7];
    const linuxDir = hermesAt(LINUX_READ, changed);
    expect(dueOn(linux, linuxDir)).toEqual(["v/m3:price"]);
    // It measures it, costed at the new price from its cache; one run, and then nothing is due.
    measuredHere(linux, "v/m3", "2026-12-24T09:00:00.000Z", { input: 3e-8, output: 2e-7, readAt: new Date(T(LINUX_READ)).toISOString() });
    expect(dueOn(linux, linuxDir)).toEqual([]);
    // The mini, with its older list, takes the run and is not due; its catalog serves the new figures and the newer price of that model, the old one for the rest.
    expect(takeBattery(mini, exportBattery(linux)!.battery, "linuxbox", NOW).runs).toBe(1);
    expect(dueOn(mini, miniDir)).toEqual([]);
    const doc = catalogOn(mini, miniDir);
    const m3 = doc.models.find((m) => m.id === "v/m3")!;
    expect(m3.measured).toBeTruthy();
    expect(m3.price).toEqual({ inputPerM: 0.03, outputPerM: 0.2, currency: "USD", readAt: new Date(T(LINUX_READ)).toISOString() });
    const m4 = doc.models.find((m) => m.id === "v/m4")!;
    expect(m4.price).toMatchObject({ inputPerM: 0.02, outputPerM: 0.15, readAt: new Date(T(MINI_READ)).toISOString() });
    // And a machine whose own list is the newer one keeps its own price for it.
    expect(catalogOn(linux, linuxDir).models.find((m) => m.id === "v/m3")!.price).toMatchObject({ inputPerM: 0.03, readAt: new Date(T(LINUX_READ)).toISOString() });
  });

  it("a model new in both configs is measured once: by the machine that holds the job, and the other takes it", () => {
    const prices = { "v/new": [2e-8, 1.5e-7] as [number, number] };
    const miniDir = hermesAt(MINI_READ, prices);
    const linuxDir = hermesAt(LINUX_READ, prices);
    const mini = new Store(":memory:");
    const linux = new Store(":memory:");
    const dueNew = (store: Store, dir: string) => pickDue(["v/new"], ratesOf(dir, ["v/new"]), (m) => store.batteryRuns("hermes", m, BATTERY_ID), NOW).map((d) => `${d.model}:${d.why}`);
    // Both would find it new; only the holder acts (the scheduler's gate), here the linuxbox.
    expect(dueNew(mini, miniDir)).toEqual(["v/new:new"]);
    expect(dueNew(linux, linuxDir)).toEqual(["v/new:new"]);
    measuredHere(linux, "v/new", "2026-12-24T09:00:00.000Z", { readAt: new Date(T(LINUX_READ)).toISOString() });
    expect(takeBattery(mini, exportBattery(linux)!.battery, "linuxbox", NOW).runs).toBe(1);
    expect(dueNew(mini, miniDir)).toEqual([]);
    expect(dueNew(linux, linuxDir)).toEqual([]);
  });

  it("a run that was lost in the middle is not handed over: the next holder starts afresh, and the six hours' wait is the losing machine's own", () => {
    const loser = new Store(":memory:");
    const id = loser.startBatteryRun({ surface: "hermes", model: "v/m0", battery: BATTERY_ID, input: 2e-8, output: 1.5e-7, cacheRead: null, ratesReadAt: new Date(T(MINI_READ)).toISOString() }, new Date(NOW - 600_000));
    loser.finishBatteryRun(id, { status: "incomplete", why: "the machine that measures changed", right: 0, of: 0, figures: null }, new Date(NOW - 300_000));
    const rates = ratesOf(hermesAt(MINI_READ, allPrices()), ["v/m0"]).get("v/m0")!;
    // On the machine that had it: waiting.
    expect(dueWhy(rates, loser.batteryRuns("hermes", "v/m0", BATTERY_ID), NOW)).toBeNull();
    // Nothing of it goes over (no complete run, no skip: no state at all), so the next holder has no wait and starts the model.
    expect(exportBattery(loser)).toBeNull();
    const next = new Store(":memory:");
    expect(dueWhy(rates, next.batteryRuns("hermes", "v/m0", BATTERY_ID), NOW)).toBe("new");
  });

  it("rows from before the read time was kept count as read when the run began, and when the skip was judged", () => {
    const mini = new Store(":memory:");
    // A run and a skip carrying no read time (as the rows already there do): taken as they stand.
    mini.takeBatteryRun({ surface: "hermes", model: "v/old", battery: BATTERY_ID, input: 2e-8, output: 1.5e-7, cacheRead: null, ratesReadAt: null, figures: figures("2026-12-10T10:00:00.000Z") }, "x", new Date(NOW));
    mini.takeBatterySkip({ surface: "hermes", model: "v/oldskip", battery: BATTERY_ID, input: 2e-8, output: 1.5e-7, projected: 0.9, best: 0.003, bestSe: 0.0003, at: "2026-12-11T10:00:00.000Z", ratesReadAt: null } as never);
    expect(mini.batteryRuns("hermes", "v/old", BATTERY_ID).complete!.ratesReadAt).toBe("2026-12-10T10:00:00.000Z");
    expect(mini.batterySkips("hermes", BATTERY_ID)[0]!.ratesReadAt).toBe("2026-12-11T10:00:00.000Z");
    expect(mini.batterySkip("hermes", "v/oldskip", BATTERY_ID)!.ratesReadAt).toBe("2026-12-11T10:00:00.000Z");
    expect(exportBattery(mini)!.battery.models["v/old"]!.ratesReadAt).toBe("2026-12-10T10:00:00.000Z");
    // So a cache read on 18 December with other rates is a change; one read on 5 December with other rates is an older list.
    const run = mini.batteryRuns("hermes", "v/old", BATTERY_ID);
    expect(dueWhy({ input: 3e-8, output: 2e-7, cacheRead: null, readAt: "2026-12-18T00:00:00.000Z" }, run, NOW)).toBe("price");
    expect(dueWhy({ input: 3e-8, output: 2e-7, cacheRead: null, readAt: "2026-12-05T00:00:00.000Z" }, run, NOW)).toBeNull();
  });
});

describe("the holder's state is the union of its own and what it was handed", () => {
  const gate = { marks: () => new Map(), mark: () => false } as never;
  const adapter = (store: Store, listed?: () => ReadonlySet<string>) => seatsReadingAdapter({ store, gate, battery: { store, record: () => undefined, now: () => NOW, ...(listed ? { listed } : {}) } });

  it("a machine that has just taken over with an empty store writes, at once, what it was handed, never an empty `battery`; and its own runs are added to it, the newest complete run of each model", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    measuredHere(holder, "m/two", "2026-12-24T11:00:00.000Z");
    const handed = adapter(holder).export();
    const taker = new Store(":memory:");
    adapter(taker).import(handed, { node: "mini", updatedAt: NOW });
    expect((adapter(taker).export()["battery"] as { models: object }).models).toEqual((handed["battery"] as { models: object }).models);
    // Its own run of a third model, and a newer run of m/one: the union, the newest of each.
    measuredHere(taker, "m/three", "2026-12-25T01:00:00.000Z");
    measuredHere(taker, "m/one", "2026-12-25T02:00:00.000Z", { cost: 0.0042 });
    const written = (adapter(taker).export()["battery"] as { models: Record<string, { at: string }> }).models;
    expect(Object.keys(written).sort()).toEqual(["m/one", "m/three", "m/two"]);
    expect(written["m/one"]!.at).toBe("2026-12-25T02:00:00.000Z");
    // A state with nothing in it, taken by a machine that has runs, leaves them.
    adapter(taker).import({ read: {} }, { node: "mini", updatedAt: NOW });
    expect(Object.keys((adapter(taker).export()["battery"] as { models: object }).models)).toHaveLength(3);
  });

  it("over 48 KB the models no longer listed go first, the oldest of them first; then the oldest of those listed", () => {
    const store = new Store(":memory:");
    const id = (i: number) => `vendor/model-${String(i).padStart(3, "0")}-${"x".repeat(180)}`;
    for (let i = 0; i < 120; i++) measuredHere(store, id(i), new Date(T("2026-11-01T00:00:00Z") + i * 3_600_000).toISOString());
    // The oldest thirty are listed; the rest are not (so they go first although the listed ones are older).
    const listed = new Set(Array.from({ length: 30 }, (_, i) => id(i)));
    const out = exportBattery(store, listed)!;
    expect(out.left).toBeGreaterThan(0);
    const kept = Object.keys(out.battery.models);
    expect(kept.filter((m) => listed.has(m))).toHaveLength(30);
    // The unlisted that went are the oldest of the unlisted: the first unlisted model (30) is out, the newest (119) is in.
    expect(kept).not.toContain(id(30));
    expect(kept).toContain(id(119));
    // With every model listed, the oldest goes as before.
    const all = exportBattery(store, new Set(Array.from({ length: 120 }, (_, i) => id(i))))!;
    expect(Object.keys(all.battery.models)).not.toContain(id(0));
    // Through the adapter the config's list is asked.
    const viaAdapter = (seatsReadingAdapter({ store, gate, battery: { store, record: () => undefined, now: () => NOW, listed: () => listed } }).export()["battery"] as { models: Record<string, unknown> }).models;
    expect(Object.keys(viaAdapter).filter((m) => listed.has(m))).toHaveLength(30);
  });
});

describe("one machine measures", () => {
  const ok = (text: string): TurnResult => ({ ok: true, text, finish: "stop", by: { surface: "hermes", model: "m", effort: null, tools: [], permissions: "default" }, usage: { inputTokens: 100, outputTokens: 10 }, cleanup: () => undefined } as unknown as TurnResult);
  function make(blocked: { why: string | null }, over: { hold?: boolean } = {}) {
    const store = new Store(":memory:");
    const asked: string[] = [];
    let now = T("2026-12-25T12:00:00Z");
    const sched = new BatteryScheduler({
      enabled: () => true,
      models: () => ["m/one"],
      rates: () => new Map([["m/one", RATES]]),
      verdict: () => ({ out: false }),
      wantCredit: () => undefined,
      busy: () => false,
      blocked: () => blocked.why,
      turn: (request) => {
        asked.push(request.model!);
        now += 1000;
        if (over.hold && asked.length === 2) blocked.why = "job-seats-reading: held by linuxbox";
        return Promise.resolve(ok("A1: x"));
      },
      store,
      work: tmp(),
      record: () => undefined,
      now: () => now,
    });
    return { sched, store, asked };
  }

  it("measures nothing, looks at nothing and says nothing where the job is the other machine's; measures where it is this one's", async () => {
    const blocked = { why: "job-seats-reading: held by mini" as string | null };
    const h = make(blocked);
    await h.sched.tick();
    expect(h.asked).toEqual([]);
    expect(h.store.batteryRuns("hermes", "m/one", BATTERY_ID)).toEqual({ latest: null, complete: null });
    blocked.why = null;
    await h.sched.tick();
    expect(h.asked.length).toBeGreaterThan(0);
  });

  it("a machine that took the job over with the figures does not measure the model again, and one that took it without does", async () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    const given = make({ why: null });
    takeBattery(given.store, exportBattery(holder)!.battery, "mini", NOW);
    await given.sched.tick();
    expect(given.asked).toEqual([]);
    const empty = make({ why: null });
    await empty.sched.tick();
    expect(empty.asked.length).toBeGreaterThan(0);
  });

  it("a run that loses the job between two turns stops, and is incomplete, publishing nothing", async () => {
    const blocked = { why: null as string | null };
    const h = make(blocked, { hold: true });
    await h.sched.tick();
    expect(h.asked).toHaveLength(2);
    const runs = h.store.batteryRuns("hermes", "m/one", BATTERY_ID);
    expect(runs.latest).toMatchObject({ status: "incomplete", why: "the machine that measures changed" });
    expect(runs.complete).toBeNull();
  });

  it("is not handed back while a run is going, for up to 45 minutes (twice the longest of ten complete runs, 23.1 minutes)", () => {
    expect(SEATS_READING_JOB_HANDBACK_CAP_MS).toBe(45 * 60_000);
    expect(handbackCapMs("job-seats-reading")).toBe(45 * 60_000);
    expect(handbackCapMs("job-feeds")).toBe(10 * 60_000);
  });
});

describe("the readings job's state", () => {
  const gate = { marks: () => new Map(), mark: () => false } as never;
  const adapter = (store: Store, events: string[] = []) => seatsReadingAdapter({ store, gate, battery: { store, record: (e) => events.push(`${e.level} ${e.type} ${e.msg}`), now: () => NOW } });

  it("carries the figures under `battery`, and a machine that takes the job over has them as its own, said once, in counts", () => {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    const state = adapter(holder).export();
    expect(Object.keys(state)).toContain("battery");
    const events: string[] = [];
    const taker = new Store(":memory:");
    const got = adapter(taker, events).import(state, { node: "mini", updatedAt: NOW });
    expect(got.applied).toBe(1);
    expect(taker.batteryRuns("hermes", "m/one", BATTERY_ID).complete).toMatchObject({ taken: { by: "mini" } });
    expect(events).toEqual(["info program.battery_taken the battery's figures mini measured: 1 run and 0 skips taken"]);
    // What it writes in its turn carries them on.
    expect(adapter(taker).export()["battery"]).toEqual(state["battery"]);
  });

  it("writes no `battery` where there is nothing, and takes a state without one (an older build's) as before", () => {
    const store = new Store(":memory:");
    expect(Object.keys(adapter(store).export())).not.toContain("battery");
    expect(adapter(store).import({ read: {} }, { node: "mini", updatedAt: NOW })).toEqual({ applied: 0, words: "" });
  });

  it("says what it could not take, in counts, as the job's words", () => {
    const store = new Store(":memory:");
    const got = adapter(store).import({ battery: { id: BATTERY_ID, models: { "m/one": { at: "x" } }, skipped: {}, volumes: [] } }, { node: "mini", updatedAt: NOW });
    expect(got).toEqual({ applied: 0, words: "battery: 1 entry not taken (not figures this build can use)" });
  });
});

describe("the machine that does not measure", () => {
  function make(over: { blocked?: string | null; node?: string; get?: () => Promise<{ data: Record<string, unknown> } | null>; wanted?: boolean; session?: boolean } = {}) {
    const holder = new Store(":memory:");
    measuredHere(holder, "m/one", "2026-12-24T10:00:00.000Z");
    const store = new Store(":memory:");
    const events: string[] = [];
    const paths: string[] = [];
    let now = NOW;
    const follower = new BatteryFollower({
      node: over.node ?? "linuxbox",
      wanted: () => over.wanted ?? true,
      blocked: () => (over.blocked === undefined ? "job-seats-reading: held by mini" : over.blocked),
      session: () => (over.session === false ? null : { owner: "uid", store: { get: async (path: string) => (paths.push(path), over.get ? over.get() : { data: { node: "mini", state: { battery: exportBattery(holder)!.battery } } }) } }),
      store,
      record: (e) => events.push(`${e.level} ${e.type} ${e.msg}`),
      now: () => now,
    });
    return { follower, store, events, paths, advance: (ms: number) => { now += ms; } };
  }

  it("reads the readings job's state, takes the figures, and its catalog then says what the holder's does; once an hour", async () => {
    const h = make();
    await h.follower.tick();
    expect(h.paths).toEqual(["users/uid/bridge/v1/jobs/seats-reading"]);
    expect(h.store.batteryComplete("hermes", BATTERY_ID).map((r) => r.model)).toEqual(["m/one"]);
    expect(h.events).toEqual(["info program.battery_taken the battery's figures mini measured: 1 run and 0 skips taken"]);
    await h.follower.tick();
    h.advance(FOLLOW_EVERY_MS - 1);
    await h.follower.tick();
    expect(h.paths).toHaveLength(1);
    h.advance(1);
    await h.follower.tick();
    expect(h.paths).toHaveLength(2);
    expect(h.events).toHaveLength(1);
  });

  it("reads nothing where this machine holds the job (it takes at its takeover), where hermes is not published here, with no bridge, or of a copy it wrote itself", async () => {
    for (const over of [{ blocked: null }, { wanted: false }, { session: false }]) {
      const h = make(over);
      await h.follower.tick();
      expect(h.paths, JSON.stringify(over)).toEqual([]);
    }
    const mine = make({ node: "mini" });
    await mine.follower.tick();
    expect(mine.store.batteryComplete("hermes", BATTERY_ID)).toHaveLength(0);
  });

  it("says when the state could not be read, at most once an hour, and goes on", async () => {
    const h = make({ get: () => Promise.reject(new Error("unavailable")) });
    await h.follower.tick();
    await h.follower.tick();
    expect(h.events).toHaveLength(1);
    h.advance(FOLLOW_EVERY_MS);
    await h.follower.tick();
    expect(h.events).toHaveLength(2);
    expect(h.events[0]).toMatch(/^warn program\.battery_unreadable .*unavailable/);
    // A state with no `battery` (the holder is an older build) is not an error.
    const none = make({ get: async () => ({ data: { node: "mini", state: { read: {} } } }) });
    await none.follower.tick();
    expect(none.events).toEqual([]);
  });
});

describe("the second reading's three cases (24 December): nothing is measured twice, and both machines say the same", () => {
  /** One document of the readings job, and the machines that write and read it; `usable` says who holds the job. */
  function pair() {
    const doc: { v: { data: Record<string, unknown> } | null; fail: boolean } = { v: null, fail: false };
    const clock = { t: NOW };
    const node = (name: string) => {
      const store = new Store(":memory:");
      const holds = { v: false };
      const events: string[] = [];
      const states = new JobStates({
        node: name,
        session: () => ({ owner: "uid", store: {
          get: () => (doc.fail ? Promise.reject(new Error("503")) : Promise.resolve(doc.v)),
          commit: (_path: string, data: Record<string, unknown>) => {
            doc.v = { data: { ...structuredClone(data), updatedAt: new Date(clock.t).toISOString() } };
            return Promise.resolve();
          },
        } as never }),
        holds: () => ({ governs: () => true, usable: () => holds.v, holdsDocument: () => holds.v }) as never,
        enabled: () => true,
        adapters: () => [seatsReadingAdapter({ store, gate: { marks: () => new Map(), mark: () => false } as never, battery: { store, record: () => undefined, now: () => clock.t } })],
        record: (e) => events.push(`${e.level} ${e.type}`),
        now: () => clock.t,
      });
      return { store, holds, states, events };
    };
    const due = (store: Store, models: string[]) => pickDue(models, new Map(models.map((m) => [m, RATES])), (m) => store.batteryRuns("hermes", m, BATTERY_ID), NOW).map((d) => `${d.model}:${d.why}`);
    return { doc, clock, mini: node("mini"), linux: node("linuxbox"), due };
  }

  it("a run that has just ended still holds the job until its figures are in the job's state; then the next holder does not measure the model", async () => {
    const { clock, mini, linux, due } = pair();
    linux.holds.v = true;
    measuredHere(linux.store, "m/a", "2026-12-24T01:00:00.000Z");
    await linux.states.tick();
    expect(seatsReadingJobBusy(null, linux.states)).toBe(false);
    expect(seatsReadingJobBusy("m/b", linux.states)).toBe(true);
    // The run on m/b ends within the minute of the last write.
    measuredHere(linux.store, "m/b", "2026-12-25T11:00:00.000Z");
    await linux.states.tick();
    expect(seatsReadingJobBusy(null, linux.states)).toBe(true);
    clock.t += 60_000;
    await linux.states.tick();
    expect(seatsReadingJobBusy(null, linux.states)).toBe(false);
    linux.holds.v = false;
    mini.holds.v = true;
    await mini.states.tick();
    expect(due(mini.store, ["m/a", "m/b"])).toEqual([]);
    expect(seatsReadingJobBusy(null, null)).toBe(false);
  });

  it("a holder that could not read what the last one left measures nothing and writes nothing over it, and tries again a minute later", async () => {
    const { doc, clock, mini, linux, due } = pair();
    mini.holds.v = true;
    measuredHere(mini.store, "m/a", "2026-12-24T01:00:00.000Z");
    await mini.states.tick();
    mini.holds.v = false;
    linux.holds.v = true;
    doc.fail = true;
    await linux.states.tick();
    expect(linux.states.pending("seats-reading")).toContain("reading the state the last holder left");
    expect(linux.events).toContain("info job.state_unreachable");
    doc.fail = false;
    await linux.states.tick();
    expect(doc.v!.data["node"]).toBe("mini");
    expect(linux.states.pending("seats-reading")).not.toBeNull();
    clock.t += 60_000;
    await linux.states.tick();
    expect(linux.states.pending("seats-reading")).toBeNull();
    expect(due(linux.store, ["m/a"])).toEqual([]);
    expect(Object.keys((doc.v!.data["state"] as { battery: { models: object } }).battery.models)).toEqual(["m/a"]);
  });

  it("unread for an hour: the daily reading goes on, the battery waits on, one warning says why, and nothing is written until the state was read; then both machines' things are in it", async () => {
    const { doc, clock, mini, linux } = pair();
    const gate = (at?: number) => linux.states.pending("seats-reading", at);
    mini.holds.v = true;
    measuredHere(mini.store, "m/a", "2026-12-24T01:00:00.000Z");
    await mini.states.tick();
    mini.holds.v = false;
    linux.holds.v = true;
    doc.fail = true;
    measuredHere(linux.store, "m/own", "2026-12-20T01:00:00.000Z");
    for (let minute = 0; minute < 59; minute++) {
      await linux.states.tick();
      clock.t += 60_000;
    }
    await linux.states.tick();
    expect(gate(SEATS_READING_UNREAD_MS)).not.toBeNull();
    expect(linux.events).toEqual(["info job.state_unreachable"]);
    clock.t += 60_000;
    await linux.states.tick();
    expect(gate(SEATS_READING_UNREAD_MS)).toBeNull();
    expect(gate()).not.toBeNull();
    for (let minute = 0; minute < 30; minute++) {
      clock.t += 60_000;
      await linux.states.tick();
    }
    expect(linux.events).toEqual(["info job.state_unreachable", "warn job.state_unread_long"]);
    expect(doc.v!.data["node"]).toBe("mini");
    // The job lost and held again while it is still unread: that term counts its own hour.
    linux.holds.v = false;
    await linux.states.tick();
    linux.holds.v = true;
    clock.t += 60_000;
    await linux.states.tick();
    expect(gate(SEATS_READING_UNREAD_MS)).not.toBeNull();
    doc.fail = false;
    clock.t += 60_000;
    await linux.states.tick();
    expect(gate()).toBeNull();
    expect(doc.v!.data["node"]).toBe("linuxbox");
    expect(Object.keys((doc.v!.data["state"] as { battery: { models: object } }).battery.models).sort()).toEqual(["m/a", "m/own"]);
  });

  it("only the daily reading asks with the hour; the battery asks without a limit", () => {
    const asked: [string, number | undefined][] = [];
    const hooks = jobHookups((job, atMost) => (asked.push([job, atMost]), null));
    hooks.seatsReading("seats-reading");
    hooks.battery();
    expect(asked).toEqual([["seats-reading", SEATS_READING_UNREAD_MS], ["seats-reading", undefined]]);
    expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toContain("jobStates?.pending(job, unreadAtMostMs)");
  });

  it("a taken run removes a skip judged before it, as the holder did when it measured the model; a later skip stays", () => {
    const skip = (at: string) => ({ surface: "hermes", model: "m/x", battery: BATTERY_ID, input: RATES.input, output: RATES.output, projected: 0.9, best: 0.003, bestSe: 0.0003, at, ratesReadAt: RATES.readAt });
    const holder = new Store(":memory:");
    measuredHere(holder, "m/x", "2026-12-24T12:00:00.000Z");
    const other = new Store(":memory:");
    other.takeBatterySkip(skip("2026-12-21T00:00:00.000Z"));
    expect(takeBattery(other, exportBattery(holder)!.battery, "mini", NOW).runs).toBe(1);
    expect(other.batterySkip("hermes", "m/x", BATTERY_ID)).toBeNull();
    expect(exportBattery(other)!.battery.skipped).toEqual({});
    const later = new Store(":memory:");
    later.takeBatterySkip(skip("2026-12-25T00:00:00.000Z"));
    takeBattery(later, exportBattery(holder)!.battery, "mini", NOW);
    expect(later.batterySkip("hermes", "m/x", BATTERY_ID)).toMatchObject({ at: "2026-12-25T00:00:00.000Z" });
  });
});

describe("main.ts wires it", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  it("gives the battery the gate of the readings job, and the readings job a busy hook while a run goes", () => {
    expect(main).toMatch(/const battery = new BatteryScheduler\(\{[\s\S]*?blocked: hooks\.battery,[\s\S]*?\}\);/);
    // The join is `jobBusyHook` (card PC1), run in test/job-busy-pc1.test.ts.
    expect(main).toMatch(/const jobBusy = jobBusyHook\(\{ states: \(\) => jobStates,[^\n]*batteryRunning: \(\) => battery\.running \}\);/);
  });
  it("carries the figures with the readings job's state and reads them where it does not measure", () => {
    expect(main).toMatch(/seatsReadingAdapter\(\{[\s\S]*?battery: \{ store, record:/);
    expect(main).toMatch(/new BatteryFollower\(\{[^\n]*blocked: hooks\.battery,/);
    expect(main).toMatch(/batteryFollower\?\.stop\(\)/);
  });
  it("the catalogs are given the read time of the rates, as the store keeps it", () => {
    expect(main).toContain("ratesReadAt: r.ratesReadAt }");
    expect(main).toContain("ratesReadAt: k.ratesReadAt }");
  });
});
