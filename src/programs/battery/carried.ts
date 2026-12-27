/**
 * Card BT1 (23 December 2026; contract program-seats §27): the battery's figures travel with the state of `job-seats-reading`, as CT1's catalogs do. One machine measures (the
 * holder of that job); the other publishes what the holder measured, so that the answer to "which models, and what do they cost to run well" is the same whichever machine is
 * asked, and a machine that takes the job over does not measure everything again.
 *
 * The state's key `battery`:
 *   { id, models: { <model>: { at, input, output, cacheRead, ratesReadAt, figures } }, skipped: { <model>: { at, input, output, ratesReadAt, projected, best, bestSe } },
 *     volumes: [ { item, size, uncached, cached, output } ] }
 * Numbers, model ids, times and the battery id only: no turn's text, no reply, no sheet. At most BATTERY_STATE_MAX_BYTES of JSON, so that it never crowds out the catalogs.
 */
import { BATTERY_ID } from "./items.ts";
import type { Measured, Stat } from "./run.ts";
import type { Store } from "../../store/index.ts";

export const BATTERY_STATE_MAX_BYTES = 48 * 1024;
const MAX_MODELS = 200;
const MAX_VOLUMES = 40;
const SURFACE = "hermes";

export type BatteryCarryStore = Pick<Store, "batteryComplete" | "batterySkips" | "batteryLowestVolumes" | "takeBatteryRun" | "takeBatterySkip" | "takeBatteryVolumes" | "batteryRuns">;

export interface CarriedModel {
  at: string;
  input: number;
  output: number;
  cacheRead: number | null;
  ratesReadAt: string | null;
  figures: Measured;
}

export interface CarriedSkip {
  at: string;
  input: number;
  output: number;
  ratesReadAt: string | null;
  projected: number;
  best: number;
  bestSe: number;
}

export interface CarriedBattery {
  id: string;
  models: Record<string, CarriedModel>;
  skipped: Record<string, CarriedSkip>;
  volumes: { item: string; size: string; uncached: number; cached: number; output: number }[];
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const MODEL_ID = /^[A-Za-z0-9._:/@+-]{1,200}$/;
const WORD = /^[A-Za-z0-9._:-]{1,64}$/;
/** An ISO time, as `toISOString` writes it; anything else is not a time here. */
const isoTime = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v) && Number.isFinite(Date.parse(v));
const stat = (v: unknown): v is Stat => isMap(v) && num(v["mean"]) && num(v["se"]);

/** The §27 figures as they cross: the object `figuresOf` makes, every number finite, every time an ISO time, for this battery id. */
export function validFigures(v: unknown, id: string): v is Measured {
  if (!isMap(v) || v["battery"] !== id || !num(v["turns"]) || !num(v["right"]) || !num(v["of"]) || !stat(v["costPerTurn"]) || !stat(v["seconds"]) || !isoTime(v["at"])) return false;
  const by = v["bySize"];
  if (!isMap(by)) return false;
  for (const size of ["small", "full"]) {
    const s = by[size];
    if (!isMap(s) || !num(s["turns"]) || !stat(s["costPerTurn"]) || !stat(s["seconds"])) return false;
  }
  return true;
}

/** What this machine says of the battery now, within the cap; `left` is how many models the cap left out (those no longer listed first, then the oldest run). Null where it has nothing to say. */
export function exportBattery(store: BatteryCarryStore, listed?: ReadonlySet<string>): { battery: CarriedBattery; left: number } | null {
  const models: Record<string, CarriedModel> = {};
  const runs = store.batteryComplete(SURFACE, BATTERY_ID).sort((a, b) => Date.parse((b.figures as Measured).at) - Date.parse((a.figures as Measured).at));
  for (const run of runs) {
    const figures = run.figures as Measured | null;
    if (!figures || !validFigures(figures, BATTERY_ID) || !MODEL_ID.test(run.model)) continue;
    models[run.model] = { at: figures.at, input: run.input, output: run.output, cacheRead: run.cacheRead, ratesReadAt: run.ratesReadAt, figures };
  }
  const skipped: Record<string, CarriedSkip> = {};
  for (const k of store.batterySkips(SURFACE, BATTERY_ID)) {
    if (!MODEL_ID.test(k.model) || !isoTime(k.at)) continue;
    skipped[k.model] = { at: k.at, input: k.input, output: k.output, ratesReadAt: k.ratesReadAt, projected: k.projected, best: k.best, bestSe: k.bestSe };
  }
  const volumes = store.batteryLowestVolumes(SURFACE, BATTERY_ID).slice(0, MAX_VOLUMES);
  if (Object.keys(models).length === 0 && Object.keys(skipped).length === 0) return null;
  const battery: CarriedBattery = { id: BATTERY_ID, models, skipped, volumes };
  let left = 0;
  // What the cap drops: first the models no longer listed (the config will not ask for them), the oldest of those first; then the oldest run. Each is newest first above.
  // One left out would be measured again at a take-over, so the listed ones are the last to go.
  const newestFirst = Object.keys(models);
  const order = listed ? [...newestFirst.filter((id) => listed.has(id)), ...newestFirst.filter((id) => !listed.has(id))] : newestFirst;
  while (Buffer.byteLength(JSON.stringify(battery)) > BATTERY_STATE_MAX_BYTES && order.length > 0) {
    delete battery.models[order.pop()!];
    left += 1;
  }
  return { battery, left };
}

export interface BatteryTaken {
  runs: number;
  skips: number;
  /** Why something was not taken, in counts and fixed words (never the data). */
  words: string;
}

/**
 * What the holder left, taken in: a complete run only where it is newer than this model's newest complete one here (so a newer run of this machine's own wins), a skip likewise,
 * the lowest volumes by their minimum. A figure that does not hold up (another battery id, a number that is not one, a time that is not an ISO time, a time more than a day ahead of
 * this clock) is left out, and the count says how many.
 */
export function takeBattery(store: BatteryCarryStore, value: unknown, by: string, now: number): BatteryTaken {
  const out: BatteryTaken = { runs: 0, skips: 0, words: "" };
  if (!isMap(value)) return out;
  if (value["id"] !== BATTERY_ID) {
    out.words = "its battery id is not this build's";
    return out;
  }
  if (Buffer.byteLength(JSON.stringify(value)) > 2 * BATTERY_STATE_MAX_BYTES) {
    out.words = "it is too large";
    return out;
  }
  const ahead = now + 24 * 3_600_000;
  let refused = 0;
  const models = isMap(value["models"]) ? Object.entries(value["models"]).slice(0, MAX_MODELS) : [];
  for (const [model, m] of models) {
    if (!MODEL_ID.test(model) || !isMap(m) || !validFigures(m["figures"], BATTERY_ID) || !num(m["input"]) || !num(m["output"]) || !(m["cacheRead"] === null || num(m["cacheRead"])) || !(m["ratesReadAt"] === null || isoTime(m["ratesReadAt"]))) {
      refused += 1;
      continue;
    }
    const figures = m["figures"];
    if (Date.parse(figures.at) > ahead) {
      refused += 1;
      continue;
    }
    if (store.takeBatteryRun({ surface: SURFACE, model, battery: BATTERY_ID, input: m["input"], output: m["output"], cacheRead: m["cacheRead"] as number | null, ratesReadAt: m["ratesReadAt"] as string | null, figures }, by, new Date(now))) out.runs += 1;
  }
  const skipped = isMap(value["skipped"]) ? Object.entries(value["skipped"]).slice(0, MAX_MODELS) : [];
  for (const [model, k] of skipped) {
    if (!MODEL_ID.test(model) || !isMap(k) || !isoTime(k["at"]) || Date.parse(k["at"]) > ahead || !num(k["input"]) || !num(k["output"]) || !num(k["projected"]) || !num(k["best"]) || !num(k["bestSe"]) || !(k["ratesReadAt"] === null || isoTime(k["ratesReadAt"]))) {
      refused += 1;
      continue;
    }
    if (store.takeBatterySkip({ surface: SURFACE, model, battery: BATTERY_ID, input: k["input"], output: k["output"], projected: k["projected"], best: k["best"], bestSe: k["bestSe"], at: k["at"], ratesReadAt: k["ratesReadAt"] as string | null })) out.skips += 1;
  }
  const volumes = Array.isArray(value["volumes"]) ? value["volumes"].slice(0, MAX_VOLUMES) : [];
  const good = volumes.filter((v): v is { item: string; size: string; uncached: number; cached: number; output: number } => isMap(v) && typeof v["item"] === "string" && WORD.test(v["item"]) && typeof v["size"] === "string" && WORD.test(v["size"]) && num(v["uncached"]) && num(v["cached"]) && num(v["output"]));
  if (good.length < volumes.length) refused += volumes.length - good.length;
  if (good.length > 0 && out.runs + out.skips > 0) store.takeBatteryVolumes(SURFACE, BATTERY_ID, good.map((v) => ({ item: v.item, size: v.size, uncached: v.uncached, cached: v.cached, output: v.output })), by);
  if (refused > 0) out.words = `${refused} entr${refused === 1 ? "y" : "ies"} not taken (not figures this build can use)`;
  return out;
}
