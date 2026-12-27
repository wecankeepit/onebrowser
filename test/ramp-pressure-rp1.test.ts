/**
 * Card RP1: the concurrency ramp took a memory pressure it could not read for normal (scripts/concurrency-ramp.mjs answered 1 where the sysctl gave
 * no number, src/programs/ramp.ts answered 1 where pressure() threw), so on Linux, which has no such sysctl, every step would have passed the
 * memory test unmeasured. An unreadable pressure is PRESSURE_UNKNOWN, never normal: quiet() waits on it like on pressure above normal and ends with
 * its own words, and a step that sampled it proves nothing (`unmeasured`, never `held`). One reader serves the service and the script
 * (src/programs/pressure.ts). Fixtures only: no real program, no account, no daemon; the ramp is never run on either machine.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRESSURE_UNKNOWN } from "../src/programs/pool.ts";
import { measuredPressure, parseSwapUsage } from "../src/programs/pressure.ts";
import { runRamp, type RampDeps, type TurnOutcome } from "../src/programs/ramp.ts";
import { makeFake } from "./programs-fake.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "concurrency-ramp.mjs");
const FAST = { sampleMs: 4, gapMs: 1, quietMs: 60, lookMs: 5, turnMs: 5_000 };

type Reading = { level: number; swapUsedMb?: number };
/** A world whose pressure reader is the test's: `read(call)` is told how many times it has been asked (1 is the first look). */
function world(read: (call: number) => Reading | Promise<Reading>, options: { failAt?: number } = {}) {
  let calls = 0;
  let live = 0;
  const asked: string[] = [];
  const deps: RampDeps = {
    async turn(surface, requestId) {
      asked.push(requestId);
      live++;
      await new Promise((r) => setTimeout(r, 15));
      const mine = live;
      live--;
      const out: TurnOutcome = { surface, ok: true, seconds: 0.015, replyChars: 2 };
      if (options.failAt !== undefined && mine >= options.failAt) Object.assign(out, { ok: false, error: "rate_limited", detail: "slow down" });
      return out;
    },
    setLimits: () => undefined,
    pressure: async () => read(++calls),
    daemon: () => ({ turns: {}, battery: 0 }),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 3))),
    now: () => Date.now(),
  };
  return { deps, asked, calls: () => calls };
}
const normal: Reading = { level: 1, swapUsedMb: 100 };

describe("the ramp never takes a pressure it could not read for normal (card RP1)", () => {
  it("a reader that throws is unknown: the machine never goes quiet, nothing runs, and the words say it was not measured", async () => {
    const w = world(() => {
      throw new Error("no such sysctl");
    });
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST });
    expect(w.asked).toEqual([]);
    expect(r.turnsRun).toBe(0);
    expect(r.surfaces[0]).toMatchObject({ parallel: null, stoppedAt: 2, stoppedBecause: "not_run" });
    expect(r.surfaces[0]!.steps[0]!.status).toBe("not_run");
    expect(r.surfaces[0]!.steps[0]!.why).toMatch(/could not be read/);
    expect(r.surfaces[0]!.steps[0]!.why).not.toMatch(/above normal/);
    expect(r.programTotal).toEqual({ value: 3, basis: "declared" });
    expect(r.proposed).toEqual({ programs: {}, surfaces: {} });
  });

  it("a reader that rejects, or answers no number, a number below 1 or the unknown level, is the same", async () => {
    for (const read of [() => Promise.reject(new Error("x")), () => ({}) as Reading, () => ({ level: Number.NaN }), () => ({ level: Number.POSITIVE_INFINITY }), () => ({ level: 0 }), () => ({ level: PRESSURE_UNKNOWN })]) {
      const w = world(read);
      const r = await runRamp(w.deps, { surfaces: ["codex"], ...FAST });
      expect(w.asked, String(read)).toEqual([]);
      expect(r.surfaces[0]!.steps[0]!.status, String(read)).toBe("not_run");
      expect(r.surfaces[0]!.steps[0]!.why, String(read)).toMatch(/could not be read/);
    }
  });

  it("unknown waits for the quiet like pressure above normal, and a machine that becomes readable and normal then runs", async () => {
    const w = world((call) => (call <= 3 ? { level: PRESSURE_UNKNOWN } : normal));
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST, quietMs: 5_000 });
    expect(r.surfaces[0]!.steps[0]).toMatchObject({ status: "held", unknownSamples: 0 });
    expect(w.asked.length).toBeGreaterThan(0);
  });

  it("one unknown sample among normal ones makes the step unmeasured: it stops the surface with no figure, and is never held", async () => {
    const w = world((call) => (call === 4 ? { level: PRESSURE_UNKNOWN } : normal));
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST });
    const step = r.surfaces[0]!.steps[0]!;
    expect(step.status).toBe("unmeasured");
    expect(step.why).toMatch(/could not be read in 1 of \d+ samples/);
    expect(step).toMatchObject({ unknownSamples: 1, peakPressure: 1, aboveNormalSamples: 0 });
    expect(r.surfaces[0]).toMatchObject({ parallel: null, stoppedAt: 2, stoppedBecause: "unmeasured" });
    expect(r.surfaces[0]!.steps).toHaveLength(1);
    expect(r.proposed.surfaces).toEqual({});
  });

  it("a reader that throws once in the middle of a step is one unknown sample", async () => {
    const w = world((call) => {
      if (call === 3) throw new Error("once");
      return normal;
    });
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST });
    expect(r.surfaces[0]!.steps[0]).toMatchObject({ status: "unmeasured", unknownSamples: 1 });
  });

  it("an unknown sample is kept in the trace as level 3, and never counted as pressure above normal", async () => {
    const w = world((call) => (call === 4 ? { level: PRESSURE_UNKNOWN } : normal));
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST });
    const trace = r.surfaces[0]!.steps[0]!.pressureTrace;
    expect(trace.filter((s) => s.level === PRESSURE_UNKNOWN)).toHaveLength(1);
    expect(r.surfaces[0]!.steps[0]!.aboveNormalSamples).toBe(0);
  });

  it("a turn that failed is still reported as failed, unknown samples or not; and a measured level above normal is still a failure", async () => {
    const failing = world((call) => (call >= 3 ? { level: PRESSURE_UNKNOWN } : normal), { failAt: 2 });
    const a = await runRamp(failing.deps, { surfaces: ["claude-code"], ...FAST });
    expect(a.surfaces[0]!.steps[0]!.status).toBe("failed");
    expect(a.surfaces[0]!.steps[0]!.why).toContain("did not end ok");
    expect(a.surfaces[0]).toMatchObject({ parallel: 1, stoppedBecause: "failed" });
    const mixed = world((call) => (call === 3 ? { level: PRESSURE_UNKNOWN } : call >= 4 ? { level: 2 } : normal));
    const b = await runRamp(mixed.deps, { surfaces: ["claude-code"], ...FAST });
    expect(b.surfaces[0]!.steps[0]!.status).toBe("failed");
    expect(b.surfaces[0]!.steps[0]!.why).toContain("memory pressure left normal");
  });

  it("readable samples are judged as before: all normal holds, and a swap figure that cannot be read is absent from the trace, never 0", async () => {
    const w = world(() => ({ level: 1 }));
    const r = await runRamp(w.deps, { surfaces: ["claude-code"], ...FAST });
    expect(r.surfaces[0]!.steps.map((s) => s.status)).toEqual(["held", "held", "held"]);
    for (const s of r.surfaces[0]!.steps[0]!.pressureTrace) expect("swapUsedMb" in s).toBe(false);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, "7" as unknown as number]) {
      const x = await runRamp(world(() => ({ level: 1, swapUsedMb: bad })).deps, { surfaces: ["claude-code"], ...FAST, ...{} });
      expect(x.surfaces[0]!.steps[0]!.pressureTrace.some((s) => "swapUsedMb" in s), String(bad)).toBe(false);
    }
    const some = await runRamp(world(() => ({ level: 1, swapUsedMb: 0 })).deps, { surfaces: ["claude-code"], ...FAST });
    expect(some.surfaces[0]!.steps[0]!.pressureTrace[0]!.swapUsedMb).toBe(0);
  });
});

describe("the one reader the service and the script share (card RP1)", () => {
  const psi = (some: number) => `some avg10=${some.toFixed(2)} avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
  const meminfo = (share: number) => `MemTotal:       1000000 kB\nMemAvailable:   ${Math.round(1_000_000 * share)} kB\n`;

  it("on Linux reads /proc through the service's own classifier; where both files fail it is unknown, never normal, and has no swap figure", async () => {
    const files: Record<string, string> = { "/proc/pressure/memory": psi(0), "/proc/meminfo": meminfo(0.5) };
    expect(await measuredPressure("linux", { read: async (f) => files[f] ?? null })).toEqual({ level: 1 });
    expect(await measuredPressure("linux", { read: async () => null })).toEqual({ level: PRESSURE_UNKNOWN });
    expect(await measuredPressure("linux", { read: async (f) => (f === "/proc/meminfo" ? meminfo(0.05) : null) })).toEqual({ level: 4 });
  });

  it("on the Mac reads the sysctl; a sysctl that fails or answers no number is unknown (the daemon's own pool still takes it as 1, as before), and swap is absent when it cannot be read", async () => {
    const sysctl = (values: Record<string, string | null>) => async (name: string) => values[name] ?? null;
    const level = "kern.memorystatus_vm_pressure_level";
    expect(await measuredPressure("darwin", { sysctl: sysctl({ [level]: "1", "vm.swapusage": "total = 2048.00M  used = 1203.50M  free = 844.50M  (encrypted)" }) })).toEqual({ level: 1, swapUsedMb: 1204 });
    expect(await measuredPressure("darwin", { sysctl: sysctl({ [level]: "4\n", "vm.swapusage": "garbage" }) })).toEqual({ level: 4 });
    expect(await measuredPressure("darwin", { sysctl: sysctl({ [level]: "2" }) })).toEqual({ level: 2 });
    expect(await measuredPressure("darwin", { sysctl: sysctl({}) })).toEqual({ level: PRESSURE_UNKNOWN });
    expect(await measuredPressure("darwin", { sysctl: sysctl({ [level]: "not a number", "vm.swapusage": "used = 5.00M" }) })).toEqual({ level: PRESSURE_UNKNOWN, swapUsedMb: 5 });
    expect(parseSwapUsage("total = 1.00M  used = 0.00M  free = 1.00M")).toBe(0);
    expect(parseSwapUsage("")).toBeNull();
    expect(parseSwapUsage(null)).toBeNull();
  });

  it("neither the script nor ramp.ts has a second copy: no sysctl of its own, and no answer of 1 for an unreadable pressure", () => {
    const script = readFileSync(SCRIPT, "utf8");
    const ramp = readFileSync(join(import.meta.dirname, "..", "src", "programs", "ramp.ts"), "utf8");
    expect(script).not.toMatch(/execFile|sysctl|memorystatus|swapusage/);
    expect(script).toContain("measuredPressure");
    expect(script).toContain("pressure: () => linuxPressure(procRead)"); // the fixture's pool reads the same files as the ramp
    expect(ramp).not.toMatch(/catch\(\(\) => \(\{ level: PRESSURE_NORMAL/);
    expect(ramp).not.toMatch(/level: Number\.isFinite\(n\) \? n : 1/);
    const service = readFileSync(join(import.meta.dirname, "..", "src", "programs", "service.ts"), "utf8");
    expect(service).not.toContain("memorystatus_vm_pressure_level");
    // the daemon's own pool on the Mac keeps taking an unreadable sysctl for normal, as it always has (a ramp measurement does not)
    expect(service).toMatch(/\(await readSysctlPressure\(\)\) \?\? 1/);
  });
});

describe("scripts/concurrency-ramp.mjs through its fixture path (card RP1)", () => {
  const run = (out: string, extra: string[]) =>
    spawnSync("node", [SCRIPT, out, "--fixture", "--surfaces", "claude-code", "--gap-s", "0", "--sample-ms", "50", "--turn-s", "60", "--quiet-s", "1", "--budget", "2", ...extra], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
  const fakeBinary = () => {
    const fake = makeFake("fake-ramp-rp1");
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", mcp_servers: [] }, { type: "result", is_error: false, result: "OK" }] });
    return fake.bin;
  };
  const procRoot = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "ramp-proc-"));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    return root;
  };
  const okPsi = "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n";
  const okMem = "MemTotal:       1000000 kB\nMemAvailable:    600000 kB\n";

  it("the Linux reader, given readable files, holds a step (the pool and the ramp both read them)", () => {
    const out = mkdtempSync(join(tmpdir(), "ramp-out-rp1-"));
    const r = run(out, ["--proc-root", procRoot({ "pressure/memory": okPsi, meminfo: okMem }), "--binary", `claude-code=${fakeBinary()}`]);
    expect(r.status).toBe(0);
    const saved = JSON.parse(readFileSync(join(out, "ramp.json"), "utf8"));
    expect(saved.surfaces[0].steps[0]).toMatchObject({ label: "claude-code k=2", status: "held" });
    expect(saved.surfaces[0].steps[0].pressureTrace.every((s: { level: number; swapUsedMb?: number }) => s.level === 1 && !("swapUsedMb" in s))).toBe(true);
  }, 150_000);

  it("the Linux reader, given no readable file, is unknown: no turn is started, the step is not_run in its own words, and no figure is proposed", () => {
    const out = mkdtempSync(join(tmpdir(), "ramp-out-rp1-"));
    const r = run(out, ["--proc-root", procRoot({}), "--binary", `claude-code=${fakeBinary()}`]);
    expect(r.status).toBe(0);
    const saved = JSON.parse(readFileSync(join(out, "ramp.json"), "utf8"));
    expect(saved.turnsRun).toBe(0);
    expect(saved.surfaces[0]).toMatchObject({ parallel: null, stoppedBecause: "not_run" });
    expect(saved.surfaces[0].steps[0].why).toMatch(/could not be read/);
    expect(saved.proposed).toEqual({ programs: {}, surfaces: {} });
    expect(saved.programTotal).toEqual({ value: 3, basis: "declared" });
    expect(existsSync(join(out, "ramp.db"))).toBe(true);
  }, 150_000);

  it("a fixed pressure of 3 (the unknown level) is not taken for normal either", () => {
    const out = mkdtempSync(join(tmpdir(), "ramp-out-rp1-"));
    const r = run(out, ["--pressure", "3", "--binary", `claude-code=${fakeBinary()}`]);
    expect(r.status).toBe(0);
    const saved = JSON.parse(readFileSync(join(out, "ramp.json"), "utf8"));
    expect(saved.turnsRun).toBe(0);
    expect(saved.surfaces[0].steps[0]).toMatchObject({ status: "not_run" });
  }, 150_000);

  it("--proc-root is for the fixture only, and does not go with --pressure", () => {
    const out = mkdtempSync(join(tmpdir(), "ramp-out-rp1-"));
    expect(spawnSync("node", [SCRIPT, out, "--surfaces", "codex", "--proc-root", "/tmp"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).status).toBe(64);
    expect(spawnSync("node", [SCRIPT, out, "--fixture", "--surfaces", "codex", "--pressure", "1", "--proc-root", "/tmp"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).status).toBe(64);
  });
});
