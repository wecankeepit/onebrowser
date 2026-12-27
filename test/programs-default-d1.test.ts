/**
 * Card D1 (contract program-seats §24): the default a program runs, named in `by` (`defaultModel`, `defaultEffort`) and in each
 * surface's catalog (`default: {model, effort, readAt}`). Fixtures only: the fake `agy acp`, no real program, no account.
 */
import { mkdtempSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { ANTIGRAVITY_MODELS, antigravityAdapter, antigravityLook } from "../src/programs/antigravity.ts";
import { buildCatalog, splitReportedModel } from "../src/programs/catalog.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { ProgramService } from "../src/programs/service.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFakeAcp, type AcpScenario } from "./programs-fake-acp.ts";

const READ_AT = new Date("2026-12-16T12:00:00Z");
const doc = (surface: Parameters<typeof buildCatalog>[0], extra: Partial<Parameters<typeof buildCatalog>[1]> = {}) => buildCatalog(surface, { parallel: 2, readAt: READ_AT, codexHome: "/nonexistent", mcpNames: [], home: "/nonexistent", ...extra });
const LISTED = ANTIGRAVITY_MODELS.map((m) => ({ id: m.id, efforts: [...m.efforts] }));

describe("splitting a reported model against the catalog's list", () => {
  it("is the longest listed id followed by -<effort> that the model lists", () => {
    expect(splitReportedModel("gemini-4-neon-high", LISTED)).toEqual({ model: "gemini-4-neon", effort: "high" });
    expect(splitReportedModel("gemini-4-carbon-low", LISTED)).toEqual({ model: "gemini-4-carbon", effort: "low" });
    expect(splitReportedModel("claude-opus-5-5-medium", LISTED)).toEqual({ model: "claude-opus-5-5", effort: "medium" });
    // A longer id beats a shorter one that is also a prefix (the orchestrators), where the longer's own name is the whole report.
    expect(splitReportedModel("gemini-pro-orchestrator-neon", LISTED)).toEqual({ model: "gemini-pro-orchestrator-neon", effort: null });
    expect(splitReportedModel("gemini-pro-orchestrator", LISTED)).toEqual({ model: "gemini-pro-orchestrator", effort: null });
    // The longest id wins even where a shorter one also lists the remainder.
    expect(splitReportedModel("a-b-high", [{ id: "a", efforts: ["b-high"] }, { id: "a-b", efforts: ["high"] }])).toEqual({ model: "a-b", effort: "high" });
  });

  it("is null and null where the name cannot be split: an effort the model lacks, an unknown model, nothing", () => {
    expect(splitReportedModel("gemini-4-carbon-xhigh", LISTED)).toEqual({ model: null, effort: null });
    expect(splitReportedModel("some-other-model-high", LISTED)).toEqual({ model: null, effort: null });
    expect(splitReportedModel("gemini-4-neon-", LISTED)).toEqual({ model: null, effort: null });
    expect(splitReportedModel("", LISTED)).toEqual({ model: null, effort: null });
    expect(splitReportedModel(null, LISTED)).toEqual({ model: null, effort: null });
    expect(splitReportedModel("gemini-4-neon-high", [])).toEqual({ model: null, effort: null });
  });
});

describe("the catalog's `default`", () => {
  it("is antigravity's currentModelId split against its list, with the time it was read", () => {
    const at = new Date("2026-12-16T11:30:00Z");
    expect(doc("antigravity", { defaultRead: { id: "gemini-4-neon-high", at } }).default).toEqual({ model: "gemini-4-neon", effort: "high", readAt: at.toISOString() });
    // Read but not splittable: the model and effort are null, the reading is still dated.
    expect(doc("antigravity", { defaultRead: { id: "mystery", at } }).default).toEqual({ model: null, effort: null, readAt: at.toISOString() });
    // Not read yet: null.
    expect(doc("antigravity").default).toBeNull();
  });

  it("is onebrowser's own pick on opencode, with no effort, and null until one is set", () => {
    expect(doc("opencode", { defaultPick: "opencode-go/kimi-k3", models: [{ id: "opencode-go/kimi-k3", efforts: ["low"] }] }).default).toEqual({ model: "opencode-go/kimi-k3", effort: null, readAt: READ_AT.toISOString() });
    expect(doc("opencode").default).toBeNull();
  });

  it("is null for codex, hermes and claude-code, and a read or pick given to another surface changes nothing", () => {
    for (const surface of ["codex", "hermes", "claude-code"] as const) expect(doc(surface, { defaultRead: { id: "gemini-4-neon-high", at: READ_AT }, defaultPick: "x" }).default).toBeNull();
  });
});

describe("the antigravity login look, which reads the model a session that sets none names", () => {
  const look = async (scenario: AcpScenario) => {
    const fake = makeFakeAcp();
    fake.scenario(scenario);
    const told: string[] = [];
    const ok = await antigravityLook({ binary: fake.bin, env: { PATH: process.env["PATH"] ?? "", HOME: mkdtempSync(join(tmpdir(), "agy-d1-")) }, cwd: fake.dir, spawn, timeoutMs: 10_000, onModel: (id) => told.push(id) });
    return { ok, told };
  };

  it("tells onModel the currentModelId of the session, and the look still answers signed in", async () => {
    expect(await look({ currentModelId: "gemini-4-carbon-medium" })).toEqual({ ok: true, told: ["gemini-4-carbon-medium"] });
  });

  it("tells nothing where the look fails or finds it signed out", async () => {
    expect(await look({ authError: true })).toEqual({ ok: false, told: [] });
  });
});

describe("an antigravity turn's `by`", () => {
  function rig() {
    const store = new Store(":memory:");
    const fake = makeFakeAcp();
    const home = mkdtempSync(join(tmpdir(), "agy-d1-home-"));
    const catalog = doc("antigravity");
    const deps: TurnDeps = {
      store,
      pool: new ProgramPool({ pressure: () => 1 }),
      root: mkdtempSync(join(tmpdir(), "prog-d1-")),
      env: () => ({ PATH: process.env["PATH"], HOME: home }),
      adapter: (s) => (s === "antigravity" ? antigravityAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: catalog.models.map((m) => ({ id: m.id, efforts: m.efforts })), tools: catalog.tools.map((t) => ({ label: t.label })) }),
      record: () => undefined,
    };
    return { fake, deps };
  }
  const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "d1-1", surface: "antigravity", tools: [], input: [{ role: "user", content: "say hello" }], files: [], ...extra });
  const ok = (r: TurnResult) => {
    if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
    return r;
  };

  it("names the default the program ran, split against the catalog, and leaves by.model as the program reported it", async () => {
    const r = rig();
    r.fake.scenario({ steps: [{ text: "hello" }], currentModelId: "gemini-4-neon-high" });
    const done = ok(await runProgramTurn(r.deps, request()));
    expect(done.by).toMatchObject({ model: "gemini-4-neon-high", effort: null, default: true, defaultModel: "gemini-4-neon", defaultEffort: "high" });
    done.cleanup();
  });

  it("names null and null where the reported name cannot be split", async () => {
    const r = rig();
    r.fake.scenario({ steps: [{ text: "hello" }], currentModelId: "mystery-model" });
    const done = ok(await runProgramTurn(r.deps, request()));
    expect(done.by).toMatchObject({ model: "mystery-model", defaultModel: null, defaultEffort: null });
    done.cleanup();
  });

  it("carries the same fields on a failed turn that had reported its model", async () => {
    const r = rig();
    r.fake.scenario({ promptError: "boom", currentModelId: "gemini-4-neon-low" });
    const failed = await runProgramTurn(r.deps, request());
    expect(failed.ok).toBe(false);
    expect((failed as { by: unknown }).by).toMatchObject({ model: "gemini-4-neon-low", defaultModel: "gemini-4-neon", defaultEffort: "low" });
  });
});

describe("the program service's catalog `default`", () => {
  function service(scenario: AcpScenario, extraConfig = "") {
    const fake = makeFakeAcp("fake-agy-d1");
    fake.scenario(scenario);
    const home = mkdtempSync(join(tmpdir(), "agy-d1-svc-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      enabled: true\n      binary: ${fake.bin}\n${extraConfig}`).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    return { svc, fake };
  }

  it("is null before the first look, then names what the look read, with no turn asked", async () => {
    const { svc, fake } = service({ currentModelId: "gemini-4-hydrogen-xhigh" });
    expect(svc.catalog("antigravity")!.default).toBeNull();
    for (let i = 0; i < 100 && svc.catalog("antigravity")!.default === null; i++) await new Promise((r) => setTimeout(r, 100));
    expect(svc.catalog("antigravity")!.default).toMatchObject({ model: "gemini-4-hydrogen", effort: "xhigh", readAt: expect.stringMatching(/^2\d{3}-\d\d-\d\dT/) });
    expect(fake.received().map((m) => m.method).filter(Boolean)).not.toContain("session/prompt");
  }, 15_000);

  it("is opencode's own pick from the config, and follows a change of it at once", () => {
    const fake = makeFakeAcp("fake-oc-d1");
    const home = mkdtempSync(join(tmpdir(), "oc-d1-svc-"));
    const yaml = (pick: string) => `${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    opencode:\n      enabled: true\n      binary: ${fake.bin}\n      default_model: ${pick}\n      models:\n        - { id: opencode-go/a }\n        - { id: opencode-go/b }\n`;
    let config = parseConfig(yaml("opencode-go/a")).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    expect(svc.catalog("opencode")!.default).toMatchObject({ model: "opencode-go/a", effort: null });
    config = parseConfig(yaml("opencode-go/b")).programs;
    expect(svc.catalog("opencode")!.default).toMatchObject({ model: "opencode-go/b", effort: null });
  });

  it("shows a change of the surface's levels at once, not after the cache's five minutes (card L2)", () => {
    const fake = makeFakeAcp("fake-oc-l2");
    const home = mkdtempSync(join(tmpdir(), "oc-l2-svc-"));
    const yaml = (levels: string) => `${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    opencode:\n      enabled: true\n      binary: ${fake.bin}\n      default_model: opencode-go/a\n      models:\n        - { id: opencode-go/a, efforts: [high] }\n        - { id: opencode-go/b, efforts: [high] }\n      levels:\n${levels}`;
    let config = parseConfig(yaml('        "1": { model: opencode-go/a, effort: high }\n')).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    const first = svc.catalog("opencode")!;
    expect(Object.keys(first.levels)).toEqual(["1"]);
    expect(svc.catalog("opencode")).toBe(first);
    config = parseConfig(yaml('        "1": { model: opencode-go/a, effort: high }\n        "2": { model: opencode-go/b, effort: high }\n')).programs;
    const second = svc.catalog("opencode")!;
    expect(second).not.toBe(first);
    expect(Object.keys(second.levels)).toEqual(["1", "2"]);
    expect(svc.catalog("opencode")).toBe(second);
  });

  it("is null for codex and claude-code on the same service", () => {
    const { svc } = service({});
    expect(svc.catalog("codex")!.default).toBeNull();
    expect(svc.catalog("claude-code")!.default).toBeNull();
  });
});
