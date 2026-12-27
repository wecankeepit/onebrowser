/**
 * Card K1 (contract program-seats §28): the concurrency limits, measured and published. The config's fallbacks and refusals, the pool resized live,
 * the catalogs' `parallelBasis` and `parallelMeasuredAt`, the web seats' structural 1, the ramp's step and stop rules (src/programs/ramp.ts) with
 * fake programs, and the script itself against a fake program. Fixtures only: no real program, no account, no daemon.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { programsSchema } from "../src/config/schema.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { DECLARED_PER_SURFACE, DECLARED_TOTAL, surfaceLimit, totalLimit } from "../src/programs/limits.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { allocateMixed, MIXED_STEPS, plannedTurns, runRamp, SURFACE_STEPS, type RampDeps, type RampSurface, type TurnOutcome } from "../src/programs/ramp.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { VIDEO_CONCURRENT } from "../src/consumers/abcd/video.ts";
import { WEB_PARALLEL } from "../src/seats/catalog.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "concurrency-ramp.mjs");
const programs = (json: string) => programsSchema.parse(JSON.parse(json));

describe("the limits in config (card K1)", () => {
  it("fall back to 2 a surface and 3 in all, declared, with no config at all or an untouched one", () => {
    expect(surfaceLimit(null, "codex")).toEqual({ value: DECLARED_PER_SURFACE, basis: "declared" });
    expect(totalLimit(undefined)).toEqual({ value: DECLARED_TOTAL, basis: "declared" });
    const config = programs("{}");
    expect(surfaceLimit(config, "claude-code")).toEqual({ value: 2, basis: "declared" });
    expect(totalLimit(config)).toEqual({ value: 3, basis: "declared" });
  });

  it("take a surface's own `parallel` over the shared one, and are measured only with the time beside it", () => {
    const config = programs(JSON.stringify({ parallel: 1, parallel_total: 4, surfaces: { codex: { parallel: 3 }, hermes: { parallel: 4, parallel_measured_at: "2026-12-19T10:00:00Z" } } }));
    expect(surfaceLimit(config, "claude-code")).toEqual({ value: 1, basis: "declared" });
    expect(surfaceLimit(config, "codex")).toEqual({ value: 3, basis: "declared" });
    expect(surfaceLimit(config, "hermes")).toEqual({ value: 4, basis: "measured", measuredAt: "2026-12-19T10:00:00Z" });
    expect(totalLimit(config)).toEqual({ value: 4, basis: "declared" });
    expect(totalLimit(programs(JSON.stringify({ parallel_total: 5, parallel_total_measured_at: "2026-12-19T10:30:00Z" })))).toEqual({ value: 5, basis: "measured", measuredAt: "2026-12-19T10:30:00Z" });
  });

  it("refuse a figure above the ramp's highest step, a time that is not UTC, and a time with no figure beside it, by name", () => {
    expect(() => programs(JSON.stringify({ parallel: 5 }))).toThrow();
    expect(() => programs(JSON.stringify({ parallel_total: 7 }))).toThrow();
    expect(() => programs(JSON.stringify({ surfaces: { codex: { parallel: 0 } } }))).toThrow();
    expect(() => programs(JSON.stringify({ surfaces: { codex: { parallel: 2, parallel_measured_at: "yesterday" } } }))).toThrow(/UTC time/);
    expect(() => programs(JSON.stringify({ parallel_total_measured_at: "2026-12-19" }))).toThrow(/UTC time/);
    expect(() => programs(JSON.stringify({ surfaces: { codex: { parallel_measured_at: "2026-12-19T10:00:00Z" } } }))).toThrow(/needs this surface's parallel/);
  });

  it("parse out of a config file the way the daemon reads one", () => {
    const parsed = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel_total: 4\n  parallel_total_measured_at: 2026-12-19T10:00:00Z\n  surfaces:\n    codex:\n      parallel: 3\n      parallel_measured_at: 2026-12-19T09:00:00Z\n`).programs!;
    expect(totalLimit(parsed)).toMatchObject({ value: 4, basis: "measured" });
    expect(surfaceLimit(parsed, "codex")).toMatchObject({ value: 3, basis: "measured" });
  });
});

describe("the pool resizes live (card K1)", () => {
  it("lets a waiter in once the figure is raised, and never cuts a turn already running when it is lowered", async () => {
    let per = 1;
    let total = 1;
    const pool = new ProgramPool({ perSurface: () => per, total: () => total, pressure: () => 1, setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 10)) });
    const far = Date.now() + 60_000;
    const first = await pool.acquire("codex", { deadlineAt: far });
    let second = false;
    const waiting = pool.acquire("codex", { deadlineAt: far }).then((slot) => ((second = true), slot));
    await new Promise((r) => setTimeout(r, 40));
    expect(second).toBe(false);
    expect(pool.counts()).toMatchObject({ running: 1, waiting: 1 });
    per = 2;
    total = 2;
    const slot = await waiting;
    expect(pool.counts().running).toBe(2);
    per = 1;
    total = 1;
    expect(pool.counts().running).toBe(2);
    first.release();
    slot.release();
    expect(pool.counts().running).toBe(0);
  });
});

describe("the catalogs and the service say how a figure is known (card K1)", () => {
  const at = new Date("2026-12-19T12:00:00Z");

  it("a program catalog is declared unless it is told measured, and carries its time only then", () => {
    expect(buildCatalog("codex", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] })).toMatchObject({ parallel: 2, parallelBasis: "declared" });
    expect(buildCatalog("codex", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] })).not.toHaveProperty("parallelMeasuredAt");
    const measured = buildCatalog("codex", { parallel: 3, parallelBasis: "measured", parallelMeasuredAt: "2026-12-19T10:00:00Z", readAt: at, codexHome: "/x", mcpNames: [] });
    expect(measured).toMatchObject({ parallel: 3, parallelBasis: "measured", parallelMeasuredAt: "2026-12-19T10:00:00Z" });
    expect(buildCatalog("codex", { parallel: 3, parallelBasis: "declared", parallelMeasuredAt: "2026-12-19T10:00:00Z", readAt: at, codexHome: "/x", mcpNames: [] })).not.toHaveProperty("parallelMeasuredAt");
  });

  it("the service's catalog, capacity and total follow the config at once, per surface", () => {
    const home = mkdtempSync(join(tmpdir(), "k1-home-"));
    let config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: () => undefined, executable: () => true, now: () => Date.parse("2026-12-19T12:00:00Z") });
    expect(svc.catalog("codex")).toMatchObject({ parallel: 2, parallelBasis: "declared" });
    expect(svc.totalLimit()).toEqual({ value: 3, basis: "declared" });
    expect(svc.capacity().total).toBe(3);
    config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel_total: 5\n  parallel_total_measured_at: 2026-12-19T11:00:00Z\n  surfaces:\n    codex:\n      parallel: 4\n      parallel_measured_at: 2026-12-19T10:00:00Z\n`).programs;
    // The catalog's own five-minute cache does not hold the limit back.
    expect(svc.catalog("codex")).toMatchObject({ parallel: 4, parallelBasis: "measured", parallelMeasuredAt: "2026-12-19T10:00:00Z" });
    expect(svc.catalog("claude-code")).toMatchObject({ parallel: 2, parallelBasis: "declared" });
    expect(svc.catalog("claude-code")).not.toHaveProperty("parallelMeasuredAt");
    expect(svc.totalLimit()).toEqual({ value: 5, basis: "measured", measuredAt: "2026-12-19T11:00:00Z" });
    expect(svc.capacity().total).toBe(5);
  });

  it("the web seats' one lane and the download rule are the constants the heartbeat reads, 1 each", () => {
    expect(WEB_PARALLEL).toBe(1);
    expect(VIDEO_CONCURRENT).toBe(1);
  });
});

// A fake world for the ramp: each surface fails a turn at `failAt` turns of its own at once (or never); pressure rises at `pressureAt` total turns.
function world(options: { failAt?: Partial<Record<RampSurface, number>>; failWhat?: string; pressureAt?: number; empty?: Partial<Record<RampSurface, number>>; daemonHermes?: () => number; battery?: () => number } = {}) {
  let inFlight = 0;
  const byS: Record<string, number> = {};
  const limits: { per: Record<string, number>; total: number }[] = [];
  const asked: string[] = [];
  const peakPer: Record<string, number> = {};
  const deps: RampDeps = {
    async turn(surface, requestId) {
      asked.push(`${surface}:${requestId}`);
      inFlight++;
      byS[surface] = (byS[surface] ?? 0) + 1;
      peakPer[surface] = Math.max(peakPer[surface] ?? 0, byS[surface]!);
      await new Promise((r) => setTimeout(r, 15));
      const mine = byS[surface]!;
      const out: TurnOutcome = { surface, ok: true, seconds: 0.015, replyChars: 2 };
      if (options.failAt?.[surface] !== undefined && mine >= options.failAt[surface]!) Object.assign(out, { ok: false, error: options.failWhat ?? "rate_limited", detail: "slow down" });
      else if (options.empty?.[surface] !== undefined && mine >= options.empty[surface]!) Object.assign(out, { ok: false, error: "empty", replyChars: 0 });
      inFlight--;
      byS[surface]!--;
      return out;
    },
    setLimits: (per, total) => void limits.push({ per: { ...per }, total }),
    pressure: async () => ({ level: options.pressureAt !== undefined && inFlight >= options.pressureAt ? 2 : 1, swapUsedMb: 100 }),
    daemon: () => ({ turns: { hermes: options.daemonHermes?.() ?? 0, antigravity: 1 }, battery: options.battery?.() ?? 0 }),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 3))),
    now: () => Date.now(),
  };
  return { deps, limits, asked, peakPer };
}
const FAST = { sampleMs: 4, gapMs: 1, quietMs: 60, lookMs: 5, turnMs: 5_000 };

describe("the ramp's plan (card K1)", () => {
  it("is 56 turns at most for all five surfaces, opencode taking 2 and 3 only, and says so before any turn", () => {
    expect(SURFACE_STEPS.opencode).toEqual([2, 3]);
    expect(SURFACE_STEPS["claude-code"]).toEqual([2, 3, 4]);
    expect([...MIXED_STEPS]).toEqual([4, 5, 6]);
    const all = plannedTurns(["claude-code", "codex", "opencode", "hermes", "antigravity"]);
    expect(all.perSurface["opencode"]).toEqual({ steps: [2, 3], turns: 5 });
    expect(all.perSurface["hermes"]!.turns).toBe(9);
    expect(all.mixed.turns).toBe(15);
    expect(all.total).toBe(56);
    expect(plannedTurns(["codex"]).total).toBe(9 + 15);
  });

  it("spreads a mixed total one to each surface in turn, each within its own figure, or says it cannot", () => {
    expect(allocateMixed(4, { a: 2, b: 2, c: 2 })).toEqual({ a: 2, b: 1, c: 1 });
    expect(allocateMixed(6, { a: 4, b: 1, c: 1 })).toEqual({ a: 4, b: 1, c: 1 });
    expect(allocateMixed(5, { a: 2, b: 2 })).toBeNull();
    expect(allocateMixed(4, {})).toBeNull();
  });
});

describe("the ramp's step and stop rules (card K1)", () => {
  it("raises a surface to the largest step that held and stops it at the first that failed, the pool sized to each step", async () => {
    const w = world({ failAt: { codex: 3 } });
    const r = await runRamp(w.deps, { surfaces: ["codex"], ...FAST });
    const codex = r.surfaces[0]!;
    expect(codex.steps.map((s) => [s.label, s.status])).toEqual([["codex k=2", "held"], ["codex k=3", "failed"]]);
    expect(codex).toMatchObject({ parallel: 2, stoppedAt: 3, stoppedBecause: "failed" });
    expect(codex.steps[1]!.why).toContain("codex rate_limited");
    expect(w.limits.slice(0, 2)).toEqual([{ per: { codex: 2 }, total: 2 }, { per: { codex: 3 }, total: 3 }]);
    expect(w.peakPer["codex"]).toBe(3);
    // Never a fourth turn at once on the surface that failed at 3.
    expect(r.proposed.surfaces["codex"]).toMatchObject({ parallel: 2 });
  });

  it("a surface that fails at its first step is published as 1, never 0, and goes no further", async () => {
    const r = await runRamp(world({ failAt: { codex: 2 } }).deps, { surfaces: ["codex"], ...FAST });
    expect(r.surfaces[0]).toMatchObject({ parallel: 1, stoppedAt: 2 });
    expect(r.surfaces[0]!.steps).toHaveLength(1);
    expect(r.proposed.surfaces["codex"]!.parallel).toBe(1);
  });

  it("an empty answer, a failure of any kind, and memory pressure leaving normal each fail a step; opencode never goes above 3", async () => {
    expect((await runRamp(world({ empty: { codex: 2 } }).deps, { surfaces: ["codex"], ...FAST })).surfaces[0]!.steps[0]!.why).toContain("codex empty");
    const pressured = await runRamp(world({ pressureAt: 3 }).deps, { surfaces: ["claude-code"], ...FAST });
    expect(pressured.surfaces[0]).toMatchObject({ parallel: 2, stoppedAt: 3 });
    expect(pressured.surfaces[0]!.steps[1]).toMatchObject({ status: "failed", peakPressure: 2 });
    expect(pressured.surfaces[0]!.steps[1]!.why).toContain("memory pressure left normal");
    expect(pressured.surfaces[0]!.steps[1]!.aboveNormalSamples).toBeGreaterThan(0);
    const oc = await runRamp(world().deps, { surfaces: ["opencode"], ...FAST });
    expect(oc.surfaces[0]).toMatchObject({ parallel: 3, stoppedAt: null });
    expect(oc.surfaces[0]!.steps.map((s) => s.label)).toEqual(["opencode k=2", "opencode k=3"]);
  });

  it("records per turn its outcome and time, the pressure and the swap every sample, and the daemon's turns in flight at the same time", async () => {
    const r = await runRamp(world().deps, { surfaces: ["codex"], ...FAST });
    const step = r.surfaces[0]!.steps[0]!;
    expect(step.outcomes).toHaveLength(2);
    expect(step.outcomes[0]).toMatchObject({ surface: "codex", ok: true, replyChars: 2 });
    expect(step.pressureTrace.length).toBeGreaterThanOrEqual(2);
    expect(step.pressureTrace[0]).toMatchObject({ level: 1, swapUsedMb: 100, daemon: { antigravity: 1 }, battery: 0 });
    expect(step).toMatchObject({ peakPressure: 1, aboveNormalSamples: 0, daemonMax: 1, daemonBySurface: { antigravity: 1 } });
  });

  it("runs the mixed totals 4, 5, 6 across the surfaces each within its own figure, and publishes the largest that held, measured", async () => {
    const w = world();
    const r = await runRamp(w.deps, { surfaces: ["codex", "claude-code"], ...FAST });
    expect(r.surfaces.map((s) => s.parallel)).toEqual([4, 4]);
    expect(r.mixed.steps.map((s) => [s.turns, s.status])).toEqual([[{ codex: 2, "claude-code": 2 }, "held"], [{ codex: 3, "claude-code": 2 }, "held"], [{ codex: 3, "claude-code": 3 }, "held"]]);
    expect(r.programTotal).toEqual({ value: 6, basis: "measured" });
    expect(r.proposed.programs).toMatchObject({ parallel_total: 6 });
    expect(r.proposed.programs.parallel_total_measured_at).toBe(r.finishedAt);
    expect(r.turnsRun).toBe(9 + 9 + 15);
  });

  it("stops the mixed steps at the first that fails; and with nothing above 3 held the total stays 3, declared, with nothing proposed", async () => {
    // Only the mixed steps trip: each surface alone holds, but 5 at once on the machine does not.
    const r = await runRamp(world({ pressureAt: 5 }).deps, { surfaces: ["codex", "claude-code"], ...FAST });
    expect(r.mixed.steps.map((s) => s.status)).toEqual(["held", "failed"]);
    expect(r.mixed.stoppedBecause).toBe("failed");
    expect(r.programTotal).toEqual({ value: 4, basis: "measured" });
    const none = await runRamp(world({ pressureAt: 4 }).deps, { surfaces: ["codex", "claude-code"], ...FAST });
    expect(none.surfaces.map((s) => s.parallel)).toEqual([3, 3]);
    expect(none.programTotal).toEqual({ value: 3, basis: "declared" });
    expect(none.proposed.programs).toEqual({});
  });

  it("does not run a mixed step the figures cannot make", async () => {
    const r = await runRamp(world({ failAt: { codex: 2 } }).deps, { surfaces: ["codex"], ...FAST });
    expect(r.mixed).toMatchObject({ steps: [], stoppedBecause: "unformable" });
    expect(r.programTotal).toEqual({ value: 3, basis: "declared" });
  });

  it("holds a hermes step while the daemon's own hermes turn or a battery run is in flight, and runs nothing if it never goes quiet", async () => {
    let calls = 0;
    const w = world({ daemonHermes: () => (calls++ < 6 ? 1 : 0) });
    const r = await runRamp(w.deps, { surfaces: ["hermes"], ...FAST });
    expect(r.surfaces[0]!.steps[0]!.status).toBe("held");
    expect(calls).toBeGreaterThan(6);
    const stuck = world({ battery: () => 1 });
    const never = await runRamp(stuck.deps, { surfaces: ["hermes"], ...FAST });
    expect(never.surfaces[0]).toMatchObject({ parallel: null, stoppedBecause: "not_run" });
    expect(never.surfaces[0]!.steps[0]!.why).toContain("did not go idle");
    expect(stuck.asked).toEqual([]);
    expect(never.turnsRun).toBe(0);
  });

  it("marks a hermes step disturbed, not failed and not held, when the daemon's hermes began during it, and gives that surface no figure", async () => {
    let started = false;
    const w = world();
    const deps: RampDeps = { ...w.deps, async turn(surface, id, deadline) { started = true; return w.deps.turn(surface, id, deadline); }, daemon: () => ({ turns: { hermes: started ? 1 : 0 }, battery: 0 }) };
    const r = await runRamp(deps, { surfaces: ["hermes"], ...FAST });
    expect(r.surfaces[0]!.steps[0]).toMatchObject({ status: "disturbed", hermesOverlap: true });
    expect(r.surfaces[0]).toMatchObject({ parallel: null, stoppedBecause: "disturbed" });
    expect(r.proposed.surfaces).toEqual({});
  });

  it("does not wait for the daemon's hermes before a surface that is not hermes, and only records its turns", async () => {
    const r = await runRamp(world({ daemonHermes: () => 1, battery: () => 1 }).deps, { surfaces: ["codex"], ...FAST });
    expect(r.surfaces[0]!.steps[0]).toMatchObject({ status: "held", hermesOverlap: false, daemonBySurface: { hermes: 1 } });
  });

  it("will not start a step that would pass the turn budget", async () => {
    const w = world();
    const r = await runRamp(w.deps, { surfaces: ["codex"], budget: 5, ...FAST });
    expect(r.turnsRun).toBe(5);
    expect(r.surfaces[0]!.steps.map((s) => s.status)).toEqual(["held", "held", "not_run"]);
    expect(r.surfaces[0]!.steps[2]!.why).toContain("turn budget of 5");
    expect(r.surfaces[0]).toMatchObject({ parallel: 3, stoppedBecause: "not_run" });
  });
});

describe("scripts/concurrency-ramp.mjs (card K1)", () => {
  it("--dry-run prints the planned turn count and runs and writes nothing", () => {
    const run = spawnSync("node", [SCRIPT, "--dry-run", "--surfaces", "claude-code,codex,opencode,hermes,antigravity"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("planned: at most 56 turns");
    expect(run.stdout).toContain("opencode k=2,3: 5");
    expect(JSON.parse(run.stdout.slice(run.stdout.indexOf("{")))).toMatchObject({ dryRun: true, plan: { total: 56 }, budget: 60 });
  });

  it("refuses an outdir inside the repository, one outside the config's trial folder or inside the data folder, a surface it does not know, and hermes with no model or no home, before anything is made", () => {
    const inside = join(import.meta.dirname, "..", "test", "ramp-out-inside");
    expect(spawnSync("node", [SCRIPT, inside, "--surfaces", "codex"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).status).toBe(65);
    expect(existsSync(inside)).toBe(false);
    // Card OS1: the folders are the config's. A folder that would be accepted runs real turns, so only refused ones are tried.
    const root = mkdtempSync(join(tmpdir(), "ramp-trial-"));
    const refused = (name: string, trial: string, out: string) => {
      const config = join(root, `${name}.yaml`);
      writeFileSync(config, `trial:\n${trial}`);
      const run = spawnSync("node", [SCRIPT, out, "--config", config, "--surfaces", "codex"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      expect(run.status, run.stderr).toBe(65);
      expect(existsSync(out)).toBe(false);
      return run.stderr;
    };
    expect(refused("under", `  out_dir: ${join(root, "allowed")}\n`, join(root, "elsewhere"))).toContain("is not under");
    expect(refused("data", `  data_dir: ${join(root, "data")}\n`, join(root, "data", "ramp-out"))).toContain("data folder");
    expect(spawnSync("node", [SCRIPT, "--dry-run", "--surfaces", "nothing"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).status).toBe(64);
    const noHome = spawnSync("node", [SCRIPT, join(tmpdir(), "ramp-out-nohome"), "--fixture", "--pressure", "1", "--surfaces", "hermes", "--home", join(tmpdir(), "no-such-hermes-home-k1")], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(noHome.status).toBe(65);
    expect(existsSync(join(tmpdir(), "no-such-hermes-home-k1"))).toBe(false);
  });

  it("ramps a fake claude-code through the real turn path, k = 2, 3, 4 then the mixed totals it can make, and writes ramp.json beside a store of its own", () => {
    const fake = makeFake("fake-ramp");
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", mcp_servers: [] }, { type: "result", is_error: false, result: "OK" }] });
    const out = mkdtempSync(join(tmpdir(), "ramp-out-"));
    const run = spawnSync("node", [SCRIPT, out, "--fixture", "--pressure", "1", "--surfaces", "claude-code", "--binary", `claude-code=${fake.bin}`, "--gap-s", "0", "--sample-ms", "50", "--turn-s", "60"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, env: { ...process.env, SECRET_API_KEY: "must-not-reach-the-program" } });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("planned: at most 24 turns");
    const saved = JSON.parse(readFileSync(join(out, "ramp.json"), "utf8"));
    expect(saved.surfaces[0]).toMatchObject({ surface: "claude-code", parallel: 4, stoppedAt: null });
    expect(saved.surfaces[0].steps.map((s: { status: string }) => s.status)).toEqual(["held", "held", "held"]);
    // Four turns at most on one surface: totals 4 is the one mixed step it can make; 5 is not formable.
    expect(saved.mixed).toMatchObject({ stoppedBecause: "unformable" });
    expect(saved.mixed.steps.map((s: { turns: unknown }) => s.turns)).toEqual([{ "claude-code": 4 }]);
    expect(saved.programTotal).toEqual({ value: 4, basis: "measured" });
    expect(saved.turnsRun).toBe(2 + 3 + 4 + 4);
    // (The fake's own run counter is not atomic across processes started together, so the outcomes are counted instead.)
    const outcomes = [...saved.surfaces[0].steps, ...saved.mixed.steps].flatMap((s: { outcomes: { ok: boolean }[] }) => s.outcomes);
    expect(outcomes).toHaveLength(13);
    expect(outcomes.every((o: { ok: boolean }) => o.ok)).toBe(true);
    expect(saved.proposed.surfaces["claude-code"]).toMatchObject({ parallel: 4 });
    expect(existsSync(join(out, "ramp.db"))).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("must-not-reach-the-program");
    expect(run.stdout).not.toContain("must-not-reach-the-program");
  }, 150_000);
});
