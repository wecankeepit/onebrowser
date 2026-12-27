/**
 * Front-door card F1 (plan 2cebeb23; contract proposals/inference-front-door.md §12.1 and §12.2): what a program surface says about
 * itself to bloomwinnow's placement: allowance windows in the heartbeat, `kinds`, `trains` and a vendor on every level in the catalog.
 * Fixtures only: a store in memory, no program, no network.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { DRIVER_WHY, ProgramService } from "../src/programs/service.ts";
import { surfaceWindows, SURFACE_PLAN_PROVIDER } from "../src/programs/windows.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const AHEAD = "2026-12-14T13:00:00.000Z";
const BEHIND = "2026-12-13T11:00:00.000Z";
const at = new Date("2026-12-13T12:00:00Z");

function rig(programs = "") {
  const home = mkdtempSync(join(tmpdir(), "f1-home-"));
  const store = new Store(":memory:");
  const allowances = new PlanAllowances(store);
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${programs}`).programs;
  const svc = new ProgramService({
    config: () => config,
    store,
    root: join(home, "program-work"),
    env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }),
    home,
    record: () => undefined,
    executable: () => true,
    windows: (surface, now) => surfaceWindows({ store, allowances }, surface, now),
    now: () => NOW,
  });
  const plan = (id: string, provider: string, surfaces: string[] = []) => store.insertPaygSubscription({ id, provider, plan: id, priceUsd: 20, interval: "month", renewDay: null, surfaces, note: "" }, new Date(NOW));
  const reading = (subscriptionId: string, windows: { window: string; usedPercent: number; resetsAt: string | null }[], over: { at?: string; source?: "program" | "page"; ok?: boolean } = {}) =>
    allowances.record({ subscriptionId, at: over.at ?? "2026-12-13T11:30:00.000Z", source: over.source ?? "program", windows, extras: {}, ok: over.ok ?? true, code: over.ok === false ? "failed" : "ok" });
  return { svc, store, allowances, plan, reading };
}

describe("the heartbeat's driver.why", () => {
  it("is one of the fixed set, with missing and signed_out kept as today", () => {
    expect([...DRIVER_WHY]).toEqual(["asleep", "challenge", "signed_out", "allowance", "crash", "missing"]);
    const r = rig();
    expect(r.svc.heartbeat()["claude-code"]!.driver).toEqual({ ok: true });
    const gone = rig();
    const missing = new ProgramService({ config: () => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`).programs, store: gone.store, root: "/tmp/x", env: () => ({}), home: "/tmp/x", record: () => undefined, executable: () => false, now: () => NOW });
    expect(missing.heartbeat()["claude-code"]!.driver).toEqual({ ok: false, why: "missing" });
    for (const state of Object.values(missing.heartbeat())) expect(DRIVER_WHY as readonly string[]).toContain(state.driver.why);
  });
});

describe("allowance.windows", () => {
  it("is named, with the used percent, the reset and when it was read, from the plan's own reading", () => {
    const r = rig();
    r.plan("claude-max", "anthropic", ["claude-code", "claude.ai"]);
    r.reading("claude-max", [{ window: "weekly", usedPercent: 10, resetsAt: AHEAD }, { window: "five_hour", usedPercent: 41.5, resetsAt: "2026-12-13T15:00:00.000Z" }]);
    expect(r.svc.heartbeat()["claude-code"]!.allowance).toEqual({
      out: false,
      windows: [
        { name: "five_hour", usedPct: 41.5, resetsAt: "2026-12-13T15:00:00.000Z", readAt: "2026-12-13T11:30:00.000Z" },
        { name: "weekly", usedPct: 10, resetsAt: AHEAD, readAt: "2026-12-13T11:30:00.000Z" },
      ],
    });
  });

  it("drops a window whose reset has passed or is not known, and has no key when none is left", () => {
    const r = rig();
    r.plan("claude-max", "anthropic", ["claude-code"]);
    r.reading("claude-max", [{ window: "five_hour", usedPercent: 99, resetsAt: BEHIND }, { window: "weekly", usedPercent: 5, resetsAt: null }]);
    expect(r.svc.heartbeat()["claude-code"]!.allowance).toEqual({ out: false });
    expect("windows" in r.svc.heartbeat()["claude-code"]!.allowance).toBe(false);
    expect(Object.keys(rig().svc.heartbeat()["claude-code"]!.allowance)).toEqual(["out"]);
  });

  it("counts a window that has only just reset as gone, and one with a reset a moment ahead as live", () => {
    const r = rig();
    r.plan("p", "anthropic");
    r.reading("p", [{ window: "a", usedPercent: 1, resetsAt: new Date(NOW).toISOString() }, { window: "b", usedPercent: 2, resetsAt: new Date(NOW + 1).toISOString() }]);
    expect(surfaceWindows({ store: r.store, allowances: r.allowances }, "claude-code", NOW).map((w) => w.name)).toEqual(["b"]);
  });

  it("maps a surface to its plan by the plan's provider, or by the surface a plan lists", () => {
    expect(SURFACE_PLAN_PROVIDER).toEqual({ "claude-code": "anthropic", codex: "openai", antigravity: "google", opencode: "opencode", hermes: "nous", "chatgpt.com": "openai", "gemini.google.com": "google", "claude.ai": "anthropic" });
    const r = rig();
    r.plan("chatgpt-pro", "openai", ["codex", "chatgpt.com"]);
    r.plan("google-pro", "google", []);
    r.plan("other-plan", "something", ["somewhere"]);
    r.reading("chatgpt-pro", [{ window: "primary", usedPercent: 30, resetsAt: AHEAD }]);
    r.reading("google-pro", [{ window: "daily", usedPercent: 60, resetsAt: AHEAD }]);
    r.reading("other-plan", [{ window: "x", usedPercent: 99, resetsAt: AHEAD }]);
    const src = { store: r.store, allowances: r.allowances };
    expect(surfaceWindows(src, "codex", NOW).map((w) => w.name)).toEqual(["primary"]);
    expect(surfaceWindows(src, "antigravity", NOW).map((w) => w.name)).toEqual(["daily"]);
    expect(surfaceWindows(src, "claude-code", NOW)).toEqual([]);
    expect(surfaceWindows(src, "hermes", NOW)).toEqual([]);
  });

  it("uses only a reading that was good, and the newer of two that state one window", () => {
    const r = rig();
    r.plan("claude-max", "anthropic", ["claude-code"]);
    r.reading("claude-max", [{ window: "weekly", usedPercent: 10, resetsAt: AHEAD }], { at: "2026-12-13T09:00:00.000Z", source: "page" });
    r.reading("claude-max", [{ window: "weekly", usedPercent: 12, resetsAt: AHEAD }], { at: "2026-12-13T11:00:00.000Z", source: "program" });
    expect(surfaceWindows({ store: r.store, allowances: r.allowances }, "claude-code", NOW)).toEqual([{ name: "weekly", usedPct: 12, resetsAt: AHEAD, readAt: "2026-12-13T11:00:00.000Z" }]);
    const bad = rig();
    bad.plan("claude-max", "anthropic", ["claude-code"]);
    bad.reading("claude-max", [{ window: "weekly", usedPercent: 50, resetsAt: AHEAD }], { ok: false });
    expect(surfaceWindows({ store: bad.store, allowances: bad.allowances }, "claude-code", NOW)).toEqual([]);
  });

  it("is said by each surface from its own plan, and the existing allowance words are unchanged", () => {
    const r = rig();
    r.plan("claude-max", "anthropic", ["claude-code"]);
    r.reading("claude-max", [{ window: "weekly", usedPercent: 10, resetsAt: AHEAD }]);
    const beat = r.svc.heartbeat();
    expect(beat["codex"]!.allowance).toEqual({ out: false });
    expect(beat["claude-code"]!.allowance.windows).toHaveLength(1);
    r.store.setProgramSurface({ surface: "claude-code", allowanceOut: true, allowanceUntil: AHEAD, signedOut: false }, new Date(NOW));
    expect(r.svc.heartbeat()["claude-code"]!.allowance).toMatchObject({ out: true, until: AHEAD });
    expect(r.svc.heartbeat()["claude-code"]!.driver).toEqual({ ok: true });
  });
});

describe("the catalog's kinds, trains and level vendors", () => {
  it("says text only, and trains null while the config says nothing", () => {
    const r = rig();
    for (const surface of ["claude-code", "codex"] as const) expect(r.svc.catalog(surface)).toMatchObject({ kinds: ["text"], trains: null, trainsReadAt: null, parallel: 2 });
  });

  it("carries trains and when it was read from the surface's config, per surface", () => {
    const r = rig("  surfaces:\n    claude-code:\n      trains: false\n      trains_read_at: 2026-12-12\n    codex:\n      trains: true\n      trains_read_at: 2026-12-13T09:30:00Z\n");
    expect(r.svc.catalog("claude-code")).toMatchObject({ trains: false, trainsReadAt: "2026-12-12" });
    expect(r.svc.catalog("codex")).toMatchObject({ trains: true, trainsReadAt: "2026-12-13T09:30:00Z" });
  });

  it("says null for the read time when trains is set without one, and ignores a read time without trains", () => {
    const a = rig("  surfaces:\n    claude-code:\n      trains: false\n");
    expect(a.svc.catalog("claude-code")).toMatchObject({ trains: false, trainsReadAt: null });
    const b = rig("  surfaces:\n    claude-code:\n      trains_read_at: 2026-12-12\n");
    expect(b.svc.catalog("claude-code")).toMatchObject({ trains: null, trainsReadAt: null });
  });

  it("refuses a trains that is not true or false and a read time that is not a date", () => {
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    codex:\n      trains: maybe\n`)).toThrow();
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    codex:\n      trains: true\n      trains_read_at: yesterday\n`)).toThrow();
  });

  it("gives each held level its model's vendor, null for a model the table does not know", () => {
    const doc = buildCatalog("opencode", {
      parallel: 2,
      readAt: at,
      codexHome: "/x",
      mcpNames: [],
      models: [{ id: "opencode-go/kimi-k3.1-pro", efforts: ["high"] }, { id: "opencode-go/zorblax-9", efforts: ["high"] }, { id: "z-ai/glm-5.4", efforts: ["high"] }],
      levels: { "1": { model: "opencode-go/kimi-k3.1-pro", effort: "high" }, "2": { model: "opencode-go/zorblax-9", effort: "high" }, "3": { model: "z-ai/glm-5.4", effort: "high" } },
    });
    expect(doc.levels).toEqual({
      "1": { model: "opencode-go/kimi-k3.1-pro", effort: "high", provider: "moonshot" },
      "2": { model: "opencode-go/zorblax-9", effort: "high", provider: null },
      "3": { model: "z-ai/glm-5.4", effort: "high", provider: "zhipu" },
    });
    expect(doc.provider).toBe("opencode");
  });

  it("keeps the top-level provider as the plan, also for antigravity's claude models", () => {
    const doc = buildCatalog("antigravity", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [], levels: { "5": { model: "claude-opus-5-5", effort: "high" }, "1": { model: "gemini-4-carbon", effort: "low" } } });
    expect(doc.provider).toBe("google");
    expect(doc.levels).toEqual({ "5": { model: "claude-opus-5-5", effort: "high", provider: "anthropic" }, "1": { model: "gemini-4-carbon", effort: "low", provider: "google" } });
    expect(doc).toMatchObject({ kinds: ["text"], trains: null, trainsReadAt: null });
  });
});
