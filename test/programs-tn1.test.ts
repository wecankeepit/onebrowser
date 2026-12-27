/**
 * Card TN1 (contract program-seats §29): what a named list of tools leaves in a turn, surface by surface. A table over every surface and every list a client may name: exactly what may remain.
 * Built from the adapters' own arguments and config, never a turn: what the program then does is said by the measuring turns the contract holds back.
 */
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";
import { antigravityArgs, ANTIGRAVITY_SANDBOX_TOOL, ANTIGRAVITY_TOOLS } from "../src/programs/antigravity.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { CODEX_TOOLS } from "../src/programs/codex.ts";
import { CLAUDE_TOOLS } from "../src/programs/claude-code.ts";
import { HERMES_TOOLS, hermesToolsets } from "../src/programs/hermes.ts";
import { opencodeAdapter, OPENCODE_TOOLS, opencodeConfig } from "../src/programs/opencode.ts";
import type { Surface } from "../src/programs/types.ts";

const at = new Date("2026-12-24T12:00:00Z");
const doc = (surface: Surface) => buildCatalog(surface, { parallel: 1, readAt: at, codexHome: "/x", mcpNames: [] });

describe("namedTools in the catalog", () => {
  it("is `exact` on claude-code, hermes and opencode, and absent on codex and antigravity, whose `does` say what stays", () => {
    for (const surface of ["claude-code", "hermes", "opencode"] as const) expect(doc(surface).namedTools, surface).toBe("exact");
    for (const surface of ["codex", "antigravity"] as const) expect(doc(surface), surface).not.toHaveProperty("namedTools");
    expect(CODEX_TOOLS[0]!.does).toMatch(/keeps a shell/);
    expect(ANTIGRAVITY_TOOLS[0]!.does).toMatch(/keeps all its other tools, files and shell included/);
    expect(doc("codex").tools.find((t) => t.label === "web search")!.does).toMatch(/keeps a shell/);
    expect(doc("antigravity").tools.map((t) => t.does).join(" ")).toMatch(/shell included/);
  });
});

describe("what a named list leaves, over every list (card TN1)", () => {
  const lists = (labels: readonly string[]): string[][] => [[], ...labels.map((l) => [l]), labels.slice(0, 2) as string[], [...labels]];

  it("hermes: no tool named is its default set; any tool named is exactly its toolsets, nothing else", () => {
    const labels = HERMES_TOOLS.map((t) => t.label);
    for (const named of lists(labels).filter((l) => l.length)) {
      const expected = [...new Set(HERMES_TOOLS.filter((t) => named.includes(t.label)).flatMap((t) => [...t.sets]))];
      expect(hermesToolsets(named), named.join("+")).toEqual(expected);
    }
    expect(hermesToolsets([])).toEqual([...new Set(HERMES_TOOLS.filter((t) => t.default).flatMap((t) => [...t.sets]))]);
    // The nine defaults, written out (the table above takes them from the table itself, so a changed default would pass unseen).
    expect(HERMES_TOOLS.filter((t) => t.default).map((t) => t.label)).toEqual(["shell", "files", "code execution", "subagents", "vision", "todo", "web", "memory", "skills"]);
    expect(hermesToolsets([])).toEqual(["terminal", "file", "code_execution", "delegation", "vision", "todo", "web", "memory", "skills"]);
    // Cards of a label that can run commands without "shell" say so in their `does`.
    const does = (label: string) => HERMES_TOOLS.find((t) => t.label === label)!.does;
    expect(does("code execution")).toMatch(/start programs/);
    expect(does("subagents")).toMatch(/only the tools named beside this one/);
    expect(CLAUDE_TOOLS.find((t) => t.label === "monitors")!.does).toMatch(/runs a shell command/);
    expect(CLAUDE_TOOLS.find((t) => t.label === "workflows")!.does).toMatch(/named alone, they were offered no tool \(looked at on claude 2\.1\.355\)/);
    // The web alone has no shell, no files, no code execution, no subagents.
    expect(hermesToolsets(["web"])).toEqual(["web"]);
  });

  it("opencode: a named list allows exactly what it names, the reads of files only with files, `none` nothing", () => {
    const labels = OPENCODE_TOOLS.map((t) => t.label);
    const reads = ["read", "glob", "grep"];
    for (const named of lists(labels).filter((l) => l.length)) {
      for (const files of [false, true]) {
        const permission = JSON.parse(opencodeConfig({ tools: named, ...(files ? { files: true as const } : {}) })).permission as Record<string, string>;
        const allowed = Object.entries(permission).filter(([, v]) => v === "allow").map(([k]) => k).sort();
        const expected = [...OPENCODE_TOOLS.filter((t) => named.includes(t.label)).flatMap((t) => [...t.config]), ...(files ? reads : [])].sort();
        expect(allowed, `${named.join("+")} files=${files}`).toEqual(expected);
        expect(permission["*"]).toBe("deny");
      }
    }
    for (const files of [false, true]) expect(JSON.parse(opencodeConfig({ tools: ["none"], ...(files ? { files: true as const } : {}) })).permission).toEqual({ "*": "deny" });
    expect(JSON.parse(opencodeConfig({ tools: [] })).permission).toBeUndefined();
  });

  it("codex and antigravity: a named list takes nothing away; what stays is said, not claimed", () => {
    // antigravity: one switch, the sandbox; every other tool stays whatever is named.
    expect(antigravityArgs({ tools: [], folder: "/w" })).toEqual(antigravityArgs({ tools: ["x"], folder: "/w" }));
    expect(antigravityArgs({ tools: [ANTIGRAVITY_SANDBOX_TOOL], folder: "/w" })).toContain("--sandbox");
  });
});

describe("a turn's files reach opencode's config (card TN1)", () => {
  it("allows the reads for a request that carries a file and not for one that carries none", async () => {
    const data = Buffer.from("a file's bytes");
    const claim = { n: 1, name: "notes.txt", mime: "text/plain", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: "bridge-outbox/o/req-1/1" };
    const configs: Record<string, unknown>[] = [];
    const adapter = { ...opencodeAdapter, fixedEnv: (settings: Parameters<NonNullable<typeof opencodeAdapter.fixedEnv>>[0]) => {
      const env = opencodeAdapter.fixedEnv!(settings);
      configs.push(JSON.parse(env["OPENCODE_CONFIG_CONTENT"]!));
      return env;
    } };
    const fake = makeFake("fake-opencode-tn1");
    fake.scenario({ lines: [] });
    const deps: TurnDeps = {
      store: new Store(":memory:"),
      pool: new ProgramPool({ pressure: () => 1 }),
      root: mkdtempSync(join(tmpdir(), "tn1-work-")),
      env: () => ({ PATH: process.env["PATH"], HOME: "/home/x" }),
      adapter: (surface) => (surface === "opencode" ? adapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: "opencode-go/glm-5.3", efforts: [] }], tools: OPENCODE_TOOLS.map((t) => ({ label: t.label })) }),
      record: () => undefined,
      fetchFile: async () => data,
    };
    const req = (files: ProgramRequest["files"], id: string): ProgramRequest => ({ requestId: id, surface: "opencode", model: "opencode-go/glm-5.3", tools: ["web"], input: [{ role: "user", content: "x" }], files });
    await runProgramTurn(deps, req([claim], "t1")).then((r) => (r.ok ? r.cleanup() : undefined));
    await runProgramTurn(deps, req([], "t2")).then((r) => (r.ok ? r.cleanup() : undefined));
    const permissions = configs.map((c) => c["permission"] as Record<string, string>);
    expect(permissions.filter((p) => p["read"] === "allow")).toHaveLength(1);
    expect(permissions.filter((p) => p["read"] === undefined)).toHaveLength(1);
    expect(permissions.every((p) => p["websearch"] === "allow" && p["*"] === "deny")).toBe(true);
  });
});
