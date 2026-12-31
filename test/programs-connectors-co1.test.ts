/**
 * Card CO1 (contract program-seats §38): the person's own connectors in a Claude Code turn: only where the request asks, only those the config names, and to read with.
 * No real program, no account, no network.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { programSurfaceSchema, programsSchema } from "../src/config/schema.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { claudeAdapter, claudeArgs, claudeParser, connectorTool, connectorsFor, CONNECTORS_WAIT_MS, lentAlone } from "../src/programs/claude-code.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { programRequestFrom } from "../src/programs/requests.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { Connector, ProgramRequest } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const drive: Connector = { name: "Google Drive", url: "https://drive.example/mcp", reads: ["search_files", "read_file_content"], others: ["trash_file", "share_file"] };
const docs: Connector = { name: "Claude Docs", url: "https://docs.example/mcp", reads: ["read"], others: ["delete"] };
const both = [drive, docs];
const base = { tools: [] as string[], folder: "/x" };
const settingsOf = (args: string[]) => JSON.parse(args.find((a) => a.startsWith("--settings="))!.slice(11)) as unknown;

describe("a Claude Code turn with connectors (CO1)", () => {
  it("lets in the named addresses alone, allows the reading tools and doesn't offer the others", () => {
    const args = claudeArgs({ ...base, connectors: both });
    expect(args).not.toContain("--strict-mcp-config");
    expect(settingsOf(args)).toEqual({ allowedMcpServers: [{ serverUrl: drive.url }, { serverUrl: docs.url }], hooks: lentAlone(both) });
    expect(args).toContain("--no-chrome");
    expect(args).toContain("--allowedTools=mcp__claude_ai_Google_Drive__search_files,mcp__claude_ai_Google_Drive__read_file_content,mcp__claude_ai_Claude_Docs__read");
    expect(args).toContain("--disallowedTools=mcp__claude_ai_Google_Drive__trash_file,mcp__claude_ai_Google_Drive__share_file,mcp__claude_ai_Claude_Docs__delete");
    expect(args.join(" ")).toContain("--permission-prompts none");
    // The start itself waits: the program otherwise fetches the account's connectors beside it and answers without them.
    expect(claudeAdapter.fixedEnv!({ ...base, connectors: both })).toMatchObject({ MCP_CONNECTION_NONBLOCKING: "0", MCP_CONNECT_TIMEOUT_MS: String(CONNECTORS_WAIT_MS) });
  });

  it("changes nothing in a turn without them", () => {
    for (const tools of [[], ["none"], ["web search"]]) {
      const args = claudeArgs({ ...base, tools });
      expect(args).toContain("--strict-mcp-config");
      expect(args.some((a) => /^--(settings|allowedTools|disallowedTools|no-chrome)(=|$)/.test(a))).toBe(false);
      expect(claudeArgs({ ...base, tools, connectors: [] })).toEqual(args);
    }
    for (const name of ["MCP_CONNECTION_NONBLOCKING", "MCP_CONNECT_TIMEOUT_MS"]) expect(claudeAdapter.fixedEnv!(base)).not.toHaveProperty(name);
  });

  it("stay beside a list of named tools", () => {
    const args = claudeArgs({ ...base, tools: ["web search", "file reads"], connectors: [docs] });
    expect(args).toContain("--tools=Read,Glob,Grep,WebSearch");
    expect(args).toContain("--allowedTools=mcp__claude_ai_Claude_Docs__read");
  });

  it("come only where they are asked for, and never where a turn is held, names no tools, names a server, or is at bypassPermissions", () => {
    expect(connectorsFor({ connectors: true, tools: [] }, both)).toEqual(both);
    expect(connectorsFor({ connectors: true, tools: ["web search"], permission: "plan" }, both)).toEqual(both);
    expect(connectorsFor({ connectors: true, tools: [], permission: "auto" }, both)).toEqual(both);
    for (const r of [{ tools: [] }, { connectors: true, tools: ["none"] }, { connectors: true, tools: ["mcp:notes"] }, { connectors: true, tools: [], permission: "bypassPermissions" }, { connectors: true, tools: [], webOnly: {} }, { connectors: true, tools: ["none"], sealed: true }, { connectors: true, tools: [], answersOnly: true }] as Pick<ProgramRequest, "tools">[]) expect(connectorsFor(r, both)).toEqual([]);
    expect(connectorsFor({ connectors: true, tools: [] }, undefined)).toEqual([]);
  });

  it("says in the trace which are there", () => {
    const init = JSON.stringify({ type: "system", subtype: "init", model: "m", permissionMode: "auto", tools: ["Bash"], mcp_servers: [{ name: "claude.ai Google Drive", status: "connected" }] });
    const told = claudeParser({ ...base, connectors: both });
    told.feed(init);
    expect(told.state().trace.find((t) => t.name === "connectors")?.summary).toBe("Google Drive: connected, Claude Docs: not there");
    const plain = claudeParser(base);
    plain.feed(init);
    expect(plain.state().trace.some((t) => t.name === "connectors")).toBe(false);
  });

  // Card CO3: at every level, and for a tool the config doesn't list.
  it("has the program refuse every connector tool that isn't lent, by a hook before the call", () => {
    const hook = (lentAlone(both) as { PreToolUse: { matcher: string; hooks: { command: string; onFailure: string }[] }[] }).PreToolUse[0]!;
    const refused = new RegExp(hook.matcher);
    for (const t of ["search_files", "read_file_content"]) expect(refused.test(connectorTool("Google Drive", t))).toBe(false);
    expect(refused.test(connectorTool("Claude Docs", "read"))).toBe(false);
    for (const t of [connectorTool("Google Drive", "share_file"), connectorTool("Google Drive", "new_tool"), connectorTool("Google Drive", "search_files_and_delete"), connectorTool("Google Drive", "read"), "mcp__runpod__create_pod"]) expect(refused.test(t), t).toBe(true);
    for (const t of ["Bash", "Read", "WebFetch"]) expect(refused.test(t)).toBe(false);
    expect(hook.hooks).toEqual([{ type: "command", command: "echo 'not lent to this turn' >&2; exit 2", timeout: 10, onFailure: "block" }]);
  });

  it("reads the field from the bridge: true or nothing", () => {
    const body = { site: "claude-code", input: [{ role: "user", content: "x" }] };
    expect(programRequestFrom({ ...body, connectors: true }, "r", 0)).toMatchObject({ connectors: true });
    expect(programRequestFrom(body, "r", 0)).not.toHaveProperty("connectors");
    for (const connectors of [false, "true", ["Runpod"], null]) expect(programRequestFrom({ ...body, connectors }, "r", 0)).toMatch(/connectors must be true/);
  });

  it("is off until the config names one, for claude-code alone, and the catalog names what is there", () => {
    expect(programSurfaceSchema.parse({ connectors: [{ name: docs.name, url: docs.url, reads: ["read"] }] }).connectors).toEqual([{ ...docs, others: [] }]);
    for (const bad of [{ ...drive, url: "https://drive.example/mcp?key=1" }, { ...drive, url: "https://*/mcp" }, { ...drive, url: "http://drive.example" }, { ...drive, reads: [] }, { ...drive, reads: ["a,b"] }, { ...drive, others: ["search_files"] }]) expect(programSurfaceSchema.safeParse({ connectors: [bad] }).success).toBe(false);
    expect(programSurfaceSchema.safeParse({ connectors: [docs, docs] }).success).toBe(false);
    const said = programsSchema.safeParse({ surfaces: { codex: { connectors: [docs] } } });
    expect(JSON.stringify(said.error?.issues)).toContain("connectors is for claude-code only");
    const options = { parallel: 1, readAt: new Date(0), codexHome: "/x", mcpNames: [] };
    expect(buildCatalog("claude-code", options)).not.toHaveProperty("connectors");
    expect(buildCatalog("claude-code", { ...options, connectors: ["Google Drive"] }).connectors).toEqual(["Google Drive"]);
  });

  it("reaches the program from the config, read at each turn", async () => {
    const fake = makeFake("fake-claude");
    let named: readonly Connector[] | undefined = both;
    const deps: TurnDeps = {
      store: new Store(":memory:"), pool: new ProgramPool({ pressure: () => 1 }), root: mkdtempSync(join(tmpdir(), "prog-co1-")),
      env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"] }), adapter: () => claudeAdapter, binary: () => fake.bin,
      catalog: () => ({ models: [], tools: [] }), record: () => undefined, connectors: () => named,
    };
    const ask = async (extra: Partial<ProgramRequest>) => {
      fake.scenario({ lines: [{ type: "result", subtype: "success", is_error: false, result: "ok" }] });
      const out = await runProgramTurn(deps, { requestId: "r", surface: "claude-code", tools: [], input: [{ role: "user", content: "x" }], files: [], ...extra });
      expect(out.ok).toBe(true);
      return fake.seen().argv;
    };
    expect((await ask({ connectors: true })).some((a) => a.startsWith("--settings="))).toBe(true);
    expect(await ask({})).toContain("--strict-mcp-config");
    named = undefined;
    expect(await ask({ connectors: true })).toContain("--strict-mcp-config");
  });
});
