/**
 * Program seats (contract §17, §19): the `antigravity` adapter, against a fake `agy acp` that speaks the protocol as agy 1.5.25
 * was measured to. No real program, no account, no network. The quota wording and its reset time are not measured and the fake's
 * are the adapter's reading.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_MODELS, ANTIGRAVITY_SANDBOX_TOOL, antigravityAdapter, antigravityArgs, antigravityLook, antigravityParser, antigravityUntil, removeAntigravitySession } from "../src/programs/antigravity.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { PROGRAM_TURN_MAX_BYTES } from "../src/programs/folder.ts";
import { parseConfig } from "../src/config/load.ts";
import { Kept } from "../src/programs/keep.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { ProgramService } from "../src/programs/service.ts";
import { checkRequest, runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { FAKE_SESSION, makeFakeAcp, type AcpScenario } from "./programs-fake-acp.ts";

const PROMPT = "UNIQUE-AGY-PROMPT-3391 say hello";
const ANSWER = "UNIQUE-AGY-ANSWER-7710";
const catalogDoc = () => buildCatalog("antigravity", { parallel: 2, readAt: new Date("2026-12-07T12:00:00Z"), codexHome: "/x", mcpNames: [] });

function rig() {
  const store = new Store(":memory:");
  const fake = makeFakeAcp();
  const events: { level: string; type: string; msg: string }[] = [];
  const root = mkdtempSync(join(tmpdir(), "prog-work-"));
  const home = mkdtempSync(join(tmpdir(), "agy-home-"));
  const doc = catalogDoc();
  const deps: TurnDeps = {
    store,
    pool: new ProgramPool({ pressure: () => 1 }),
    root,
    env: () => ({ PATH: process.env["PATH"], HOME: home, GEMINI_API_KEY: "sentinel-gemini-key", GOOGLE_API_KEY: "sentinel-google-key" }),
    adapter: (s) => (s === "antigravity" ? antigravityAdapter : undefined),
    binary: () => fake.bin,
    catalog: () => ({ models: doc.models.map((m) => ({ id: m.id, efforts: m.efforts })), tools: doc.tools.map((t) => ({ label: t.label })) }),
    record: (e) => events.push(e),
  };
  const sessionDirs = () => {
    const base = join(home, ".gemini", "onebrowser-agy");
    return { conversations: existsSync(join(base, "conversations")) ? readdirSync(join(base, "conversations")) : [], brain: existsSync(join(base, "brain")) ? readdirSync(join(base, "brain")) : [] };
  };
  return { store, fake, events, root, home, deps, sessionDirs };
}
const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "ag-1", surface: "antigravity", tools: [], input: [{ role: "user", content: PROMPT }], files: [], ...extra });
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};
const base = { tools: [] as string[], folder: "/work" };

describe("antigravity's arguments", () => {
  it("is `agy acp` with an app-data folder of our own, and the sandbox only where the tool is named", () => {
    expect(antigravityArgs(base)).toEqual(["acp", "--app-data-dir", "onebrowser-agy"]);
    expect(antigravityArgs({ ...base, tools: [ANTIGRAVITY_SANDBOX_TOOL] })).toEqual(["acp", "--app-data-dir", "onebrowser-agy", "--sandbox"]);
  });
  it("uses none of the forbidden switches", () => {
    const all = [...antigravityArgs(base), ...antigravityArgs({ ...base, tools: [ANTIGRAVITY_SANDBOX_TOOL], permission: "auto" })].join(" ");
    for (const never of ["--dangerously-skip-permissions", "--agent", "--remote-agent", "remote-control", "--cloud_code_endpoint", "mcp", "plugin"]) expect(all).not.toContain(never);
    expect(antigravityAdapter.fixedEnv!(base)).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  });
  it("is an interactive surface for google with four levels and no `none`", () => {
    expect(antigravityAdapter).toMatchObject({ surface: "antigravity", provider: "google", interactive: true, permissions: ["plan", "default", "accept-edits", "auto"] });
    const doc = catalogDoc();
    expect(doc.tools).toEqual([{ label: "sandboxed shell", does: expect.stringContaining("--sandbox"), default: false }]);
    expect(doc.provider).toBe("google");
    expect(doc.models.map((m) => m.id)).toEqual(ANTIGRAVITY_MODELS.map((m) => m.id));
    expect(doc.models.find((m) => m.id === "gemini-4-carbon")!.efforts).toEqual(["low", "medium", "high"]);
    expect(doc.models.find((m) => m.id === "gemini-pro-orchestrator")!.efforts).toEqual([]);
    expect(checkRequest(request({ tools: ["none"] }), antigravityAdapter, doc)).toMatch(/has no tool "none"/);
    expect(checkRequest(request({ tools: ["sandboxed shell"], model: "claude-opus-5-5", effort: "high" }), antigravityAdapter, doc)).toBeNull();
    expect(checkRequest(request({ model: "gemini-4-carbon", effort: "xhigh" }), antigravityAdapter, doc)).toMatch(/has no effort "xhigh"/);
    expect(checkRequest(request({ permission: "bypass" }), antigravityAdapter, doc)).toMatch(/no permission level/);
  });
});

/** Feed a parser the program's lines in order, answering each of its requests as the program would; the lines it wrote back. */
function drive(parser: ReturnType<typeof antigravityParser>, program: (written: { id?: number; method?: string; params?: Record<string, unknown> }) => string[]) {
  const written: { id?: number; method?: string; params?: Record<string, unknown> }[] = [];
  let todo = parser.start!().map((l) => JSON.parse(l));
  while (todo.length) {
    const next = todo.shift()!;
    written.push(next);
    for (const line of program(next)) {
      for (const back of parser.feed(line) ?? []) todo.push(JSON.parse(back));
    }
  }
  return written;
}
const result = (id: number | undefined, value: object) => JSON.stringify({ jsonrpc: "2.0", id, result: value });
const error = (id: number | undefined, code: number, message: string) => JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

describe("antigravity's conversation", () => {
  const happy = (m: { id?: number; method?: string }, text = ANSWER): string[] => {
    if (m.method === "initialize") return [result(m.id, { protocolVersion: 1, agentInfo: { version: "1.5.25" } })];
    if (m.method === "session/new") return [result(m.id, { sessionId: FAKE_SESSION, models: { currentModelId: "gemini-4-neon-high" } })];
    if (m.method === "session/prompt")
      return [JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } }), result(m.id, { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 40, cachedWriteTokens: 9, thoughtTokens: 5 } })];
    return [result(m.id, {})];
  };

  it("runs initialize, session/new, the model, the level, the mode, the prompt and the close, in that order", () => {
    const parser = antigravityParser({ ...base, model: "claude-opus-5-5", effort: "high", permission: "accept-edits" }, "hello");
    const sent = drive(parser, (m) => happy(m));
    expect(sent.map((m) => m.method)).toEqual(["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/set_mode", "session/prompt", "session/close"]);
    expect(sent[1]!.params).toEqual({ cwd: "/work", mcpServers: [] });
    expect(sent[2]!.params).toEqual({ sessionId: FAKE_SESSION, configId: "model", value: "claude-opus-5-5" });
    expect(sent[3]!.params).toEqual({ sessionId: FAKE_SESSION, configId: "thought_level", value: "high" });
    expect(sent[4]!.params).toEqual({ sessionId: FAKE_SESSION, modeId: "accept-edits" });
    expect(sent[5]!.params).toEqual({ sessionId: FAKE_SESSION, prompt: [{ type: "text", text: "hello" }] });
    const p = parser.state();
    expect(p).toMatchObject({ text: ANSWER, model: "claude-opus-5-5", done: true, failure: null, authRequired: false, allowance: null, session: FAKE_SESSION });
    expect(p.usage).toEqual({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 40, cacheWrite: 9, reasoningTokens: 5 });
  });

  it("sets nothing where nothing is named, and reports the model the program itself names", () => {
    const parser = antigravityParser(base, "hello");
    const sent = drive(parser, (m) => happy(m));
    expect(sent.map((m) => m.method)).toEqual(["initialize", "session/new", "session/prompt", "session/close"]);
    expect(parser.state().model).toBe("gemini-4-neon-high");
  });

  it("sets no mode for default and for plan, and agy's own auto mode for auto", () => {
    for (const [permission, mode] of [["default", false], ["plan", false], ["auto", true]] as const) {
      const sent = drive(antigravityParser({ ...base, permission }, "x"), (m) => happy(m));
      expect(sent.some((m) => m.method === "session/set_mode")).toBe(mode);
    }
  });

  it("answers each permission request by the level: plan allows reads and searches only, every other level allows all", () => {
    const options = [{ optionId: "a1", kind: "allow_once" }, { optionId: "r1", kind: "reject_once" }];
    const ask = (permission: string, kind: string) => {
      const parser = antigravityParser({ ...base, permission }, "x");
      parser.start!();
      const back = parser.feed(JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "session/request_permission", params: { toolCall: { kind, name: "run_command" }, options } }));
      return JSON.parse((back as string[])[0]!).result.outcome.optionId as string;
    };
    expect(ask("plan", "read")).toBe("a1");
    expect(ask("plan", "search")).toBe("a1");
    expect(ask("plan", "execute")).toBe("r1");
    expect(ask("plan", "edit")).toBe("r1");
    expect(ask("plan", "fetch")).toBe("r1");
    for (const level of ["default", "accept-edits", "auto"]) for (const kind of ["read", "execute", "edit", "delete", "fetch", "other"]) expect(ask(level, kind)).toBe("a1");
  });

  it("a turn held for a request from the cloud is answered as plan is at every level, and sets no mode (card OS1)", () => {
    const options = [{ optionId: "a1", kind: "allow_once" }, { optionId: "r1", kind: "reject_once" }];
    for (const permission of [undefined, "default", "accept-edits"]) {
      const settings = { ...base, ...(permission ? { permission } : {}), held: true as const };
      const parser = antigravityParser(settings, "x");
      parser.start!();
      const ask = (kind: string) => JSON.parse((parser.feed(JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "session/request_permission", params: { toolCall: { kind, name: "run_command" }, options } })) as string[])[0]!).result.outcome.optionId;
      expect([ask("read"), ask("search")]).toEqual(["a1", "a1"]);
      expect([ask("execute"), ask("edit"), ask("delete"), ask("fetch"), ask("other")]).toEqual(["r1", "r1", "r1", "r1", "r1"]);
      expect(drive(antigravityParser(settings, "x"), (m) => happy(m)).some((m) => m.method === "session/set_mode")).toBe(false);
    }
  });

  it("refuses the agent's other requests as unsupported, and ignores notices it does not know", () => {
    const parser = antigravityParser(base, "x");
    parser.start!();
    expect(JSON.parse(parser.feed(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "fs/read_text_file", params: {} }))![0]!)).toMatchObject({ id: 9, error: { code: -32601 } });
    expect(parser.feed(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "usage_update", used: 0 } } }))).toBeUndefined();
    expect(parser.feed("not json")).toBeUndefined();
    expect(parser.state().done).toBe(false);
  });

  it("answers with the last message after the tools, counts each tool once, and records a denied one as failed", () => {
    const parser = antigravityParser({ ...base, permission: "plan" }, "x");
    const note = (update: object) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update } });
    const lines = (m: { id?: number; method?: string }): string[] => {
      if (m.method !== "session/prompt") return happy(m);
      const call = { toolCallId: "c1", name: "run_command", kind: "execute", title: "ls", args: { CommandLine: "ls" } };
      return [
        note({ sessionUpdate: "agent_message_chunk", content: { text: "Let me look." } }),
        note({ ...call, sessionUpdate: "tool_call", status: "in_progress" }),
        note({ ...call, sessionUpdate: "tool_call_update", status: "pending" }),
        note({ ...call, sessionUpdate: "tool_call_update", status: "failed" }),
        note({ sessionUpdate: "agent_message_chunk", content: { text: "Final " } }),
        note({ sessionUpdate: "agent_message_chunk", content: { text: "answer." } }),
        result(m.id, { stopReason: "end_turn" }),
      ];
    };
    drive(parser, lines);
    const p = parser.state();
    expect(p.text).toBe("Final answer.");
    expect(p.trace.map((t) => `${t.kind}:${t.name ?? ""}`)).toEqual(["status:init", "message:", "tool_use:run_command", "tool_result:run_command", "message:"]);
    expect(p.trace.find((t) => t.kind === "tool_result")).toMatchObject({ ok: false });
    expect(p.trace.find((t) => t.kind === "tool_use")!.summary).toContain("ls");
  });

  // Contract program-seats §20 (measured twice by hand): no text after end_turn is a failed turn, naming the last tool and its status.
  it("fails a turn that ends with no text, naming the last tool and its status, or that it called none", () => {
    const note = (update: object) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update } });
    const bare = antigravityParser(base, "x");
    drive(bare, (m) => (m.method === "session/prompt" ? [result(m.id, { stopReason: "end_turn" })] : happy(m)));
    expect(bare.state()).toMatchObject({ text: "", done: true, failure: "the turn ended with no text; it called no tool" });
    const tooled = antigravityParser(base, "x");
    const call = { toolCallId: "c1", name: "view_file", kind: "read", title: "view clip.mp4" };
    drive(tooled, (m) => (m.method === "session/prompt" ? [note({ ...call, sessionUpdate: "tool_call", status: "in_progress" }), note({ ...call, sessionUpdate: "tool_call_update", status: "failed" }), result(m.id, { stopReason: "end_turn" })] : happy(m)));
    expect(tooled.state()).toMatchObject({ text: "", done: true, failure: 'the turn ended with no text; its last tool was "view_file" (failed)' });
    // A message before the tools is the answer, as before; the failure is for no text at all.
    const said = antigravityParser(base, "x");
    drive(said, (m) => (m.method === "session/prompt" ? [note({ sessionUpdate: "agent_message_chunk", content: { text: "Seen." } }), note({ ...call, sessionUpdate: "tool_call", status: "in_progress" }), result(m.id, { stopReason: "end_turn" })] : happy(m)));
    expect(said.state()).toMatchObject({ text: "Seen.", failure: null, done: true });
  });

  it("reads -32000 Authentication required as signed out, wherever it comes", () => {
    const parser = antigravityParser(base, "x");
    drive(parser, (m) => (m.method === "session/new" ? [error(m.id, -32000, "Authentication required")] : happy(m)));
    expect(parser.state()).toMatchObject({ authRequired: true, done: true });
    const later = antigravityParser(base, "x");
    drive(later, (m) => (m.method === "session/prompt" ? [error(m.id, -32000, "Authentication required")] : happy(m)));
    expect(later.state().authRequired).toBe(true);
  });

  it("reads a quota refusal as the allowance, with the reset it gives, and another error as a failure", () => {
    const clock = () => Date.parse("2026-12-07T12:00:00Z");
    const parser = antigravityParser(base, "x", { clock });
    drive(parser, (m) => (m.method === "session/prompt" ? [error(m.id, -32603, "RESOURCE_EXHAUSTED: QUOTA_EXHAUSTED, retry after 2h 30m")] : happy(m)));
    expect(parser.state().allowance).toEqual({ until: "2026-12-07T14:30:00.000Z" });
    const bare = antigravityParser(base, "x");
    drive(bare, (m) => (m.method === "session/prompt" ? [error(m.id, 429, "Too many requests (429)")] : happy(m)));
    expect(bare.state().allowance).toEqual({});
    const other = antigravityParser(base, "x");
    drive(other, (m) => (m.method === "session/prompt" ? [error(m.id, -32603, "the model went away")] : happy(m)));
    expect(other.state()).toMatchObject({ allowance: null, authRequired: false, failure: "the model went away", done: true });
    expect(antigravityUntil("quota exhausted until 2026-12-08T03:00:00Z", 0)).toBe("2026-12-08T03:00:00.000Z");
    expect(antigravityUntil("quota exhausted", 0)).toBeUndefined();
  });

  it("treats a stop reason other than end_turn or max_tokens as a failure", () => {
    const parser = antigravityParser(base, "x");
    drive(parser, (m) => (m.method === "session/prompt" ? [result(m.id, { stopReason: "refusal" })] : happy(m)));
    expect(parser.state().failure).toContain("refusal");
    const long = antigravityParser(base, "x");
    drive(long, (m) => (m.method === "session/prompt" ? [result(m.id, { stopReason: "max_tokens" })] : happy(m)));
    expect(long.state()).toMatchObject({ failure: null, done: true });
  });
});

describe("an antigravity turn", () => {
  const run = (r: ReturnType<typeof rig>, s: AcpScenario, extra: Partial<ProgramRequest> = {}) => {
    r.fake.scenario(s);
    return runProgramTurn(r.deps, request(extra));
  };

  it("answers with the program's text and names the model it reports, with only the allowlisted environment, and removes its own conversation", async () => {
    const r = rig();
    const done = ok(await run(r, { steps: [{ text: ANSWER }], makeFiles: true }));
    expect(done.text).toBe(ANSWER);
    expect(done.by).toMatchObject({ surface: "antigravity", model: "gemini-4-neon-high", effort: null, permissions: "default", default: true });
    expect(done.usage).toEqual({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 40, cacheWrite: 9, reasoningTokens: 5 });
    const seen = r.fake.seen();
    expect(seen.argv).toEqual(["acp", "--app-data-dir", "onebrowser-agy"]);
    expect(seen.envNames).toContain("AGY_CLI_DISABLE_AUTO_UPDATE");
    expect(seen.envNames).not.toContain("GEMINI_API_KEY");
    expect(seen.envNames).not.toContain("GOOGLE_API_KEY");
    expect(JSON.stringify(r.events)).not.toContain("sentinel");
    expect(JSON.stringify(r.events)).not.toContain(ANSWER);
    expect(r.fake.received().find((m) => m.method === "session/prompt")!.params).toMatchObject({ prompt: [{ type: "text", text: PROMPT }] });
    expect(r.fake.received().map((m) => m.method).filter(Boolean)).toEqual(["initialize", "session/new", "session/prompt", "session/close"]);
    // The turn's own conversation and brain folder are gone.
    expect(r.sessionDirs()).toEqual({ conversations: [], brain: [] });
    done.cleanup();
  });

  it("leaves another conversation in the same folder alone", async () => {
    const r = rig();
    const base = join(r.home, ".gemini", "onebrowser-agy");
    mkdirSync(join(base, "conversations"), { recursive: true });
    mkdirSync(join(base, "brain", "99999999-2222-3333-4444-555555555555"), { recursive: true });
    writeFileSync(join(base, "conversations", "99999999-2222-3333-4444-555555555555.db"), "his");
    ok(await run(r, { steps: [{ text: ANSWER }], makeFiles: true })).cleanup();
    expect(r.sessionDirs()).toEqual({ conversations: ["99999999-2222-3333-4444-555555555555.db"], brain: ["99999999-2222-3333-4444-555555555555"] });
  });

  it("puts the app-data folder on the data disk by a link made before the program starts, and still removes exactly its own conversation through it", async () => {
    const r = rig();
    const data = mkdtempSync(join(tmpdir(), "agy-disk-"));
    r.deps.dataDir = data;
    mkdirSync(join(r.home, ".gemini"), { recursive: true });
    const link = join(r.home, ".gemini", "onebrowser-agy");
    // Another conversation already on the disk is not the turn's.
    mkdirSync(join(data, "agy-app-data", "conversations"), { recursive: true });
    writeFileSync(join(data, "agy-app-data", "conversations", "99999999-2222-3333-4444-555555555555.db"), "his");
    const done = ok(await run(r, { steps: [{ text: ANSWER }], makeFiles: true }));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(join(data, "agy-app-data"));
    expect(readdirSync(join(data, "agy-app-data", "conversations"))).toEqual(["99999999-2222-3333-4444-555555555555.db"]);
    expect(readdirSync(join(data, "agy-app-data", "brain"))).toEqual([]);
    done.cleanup();
  });

  it("allows a tool at the default level and records it; at plan it denies it and, with no text after it, fails the turn naming the tool (contract §20)", async () => {
    const r = rig();
    const allowed = ok(await run(r, { steps: [{ tool: "run_command", id: "c1", kind: "execute", ask: true }, { text: ANSWER }] }));
    expect(allowed.trace.map((t) => `${t.kind}:${t.name ?? ""}:${t.ok ?? ""}`)).toContain("tool_result:run_command:true");
    allowed.cleanup();
    const denied = failed(await run(r, { steps: [{ tool: "run_command", id: "c2", kind: "execute", ask: true }] }, { permission: "plan", requestId: "ag-2" }));
    expect(denied).toMatchObject({ ok: false, error: "unavailable", kind: "crash", detail: 'the turn ended with no text; its last tool was "run_command" (failed)' });
    expect(denied.trace.map((t) => `${t.kind}:${t.name ?? ""}:${t.ok ?? ""}`)).toEqual(expect.arrayContaining(["status:permission denied:", "tool_result:run_command:false"]));
    const asks = r.fake.received().filter((m) => m.response);
    expect(asks.some((m) => JSON.stringify(m.response).includes('"r1"'))).toBe(true);
  });

  it("passes the model, the thinking level and the mode, and names them in `by`", async () => {
    const r = rig();
    const done = ok(await run(r, { steps: [{ text: ANSWER }] }, { model: "claude-sonnet-5-5", effort: "medium", permission: "auto" }));
    expect(done.by).toMatchObject({ model: "claude-sonnet-5-5", effort: "medium", permissions: "auto" });
    expect(done.by.default).toBeUndefined();
    const calls = r.fake.received().filter((m) => m.method).map((m) => `${m.method}:${JSON.stringify(m.params ? (m.params["configId"] ?? m.params["modeId"] ?? "") : "")}`);
    expect(calls).toEqual(['initialize:""', 'session/new:""', 'session/set_config_option:"model"', 'session/set_config_option:"thought_level"', 'session/set_mode:"auto"', 'session/prompt:""', 'session/close:""']);
    done.cleanup();
  });

  it("passes --sandbox when the sandboxed shell is named", async () => {
    const r = rig();
    ok(await run(r, { steps: [{ text: ANSWER }] }, { tools: ["sandboxed shell"] })).cleanup();
    expect(r.fake.seen().argv).toEqual(["acp", "--app-data-dir", "onebrowser-agy", "--sandbox"]);
  });

  it("answers auth_required on -32000, and marks the surface signed out", async () => {
    const r = rig();
    const bad = failed(await run(r, { authError: true }));
    expect(bad).toMatchObject({ error: "auth_required" });
    expect(r.store.programSurface("antigravity")).toMatchObject({ signedOut: true });
  });

  it("answers allowance on a quota refusal, and keeps that for the next ask", async () => {
    const r = rig();
    const out = failed(await run(r, { promptError: "RESOURCE_EXHAUSTED: quota exhausted, retry after 90s" }));
    expect(out).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(out.error === "unavailable" && out.until).toBeTruthy();
    const next = failed(await run(r, { steps: [{ text: ANSWER }] }, { requestId: "ag-2" }));
    expect(next).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(r.fake.received().filter((m) => m.method === "initialize")).toHaveLength(1);
  });

  it("answers crash on another failure, and still removes the conversation", async () => {
    const r = rig();
    const out = failed(await run(r, { promptError: "the model went away", makeFiles: true }));
    expect(out).toMatchObject({ error: "unavailable", kind: "crash", detail: "the model went away" });
    expect(r.sessionDirs()).toEqual({ conversations: [], brain: [] });
  });

  it("stops a program that does not leave once the conversation is over", async () => {
    const r = rig();
    const done = ok(await run(r, { steps: [{ text: ANSWER }], hang: true }));
    expect(done.text).toBe(ANSWER);
    done.cleanup();
  }, 15_000);

  it("refuses an unknown model and an effort the model lacks, before anything starts", async () => {
    const r = rig();
    expect(failed(await run(r, {}, { model: "gemini-9" }))).toMatchObject({ error: "invalid" });
    expect(failed(await run(r, {}, { model: "gemini-4-carbon", effort: "xhigh", requestId: "ag-3" }))).toMatchObject({ error: "invalid" });
    expect(r.fake.received()).toEqual([]);
  });
});

describe("removing an antigravity session", () => {
  const made = () => {
    const home = mkdtempSync(join(tmpdir(), "agy-rm-"));
    const root = join(home, ".gemini", "onebrowser-agy");
    mkdirSync(join(root, "conversations"), { recursive: true });
    mkdirSync(join(root, "brain", FAKE_SESSION), { recursive: true });
    writeFileSync(join(root, "conversations", `${FAKE_SESSION}.db`), "x");
    writeFileSync(join(root, "brain", FAKE_SESSION, "n.md"), "x");
    writeFileSync(join(root, "conversation_summaries.db"), "x");
    return { home, root };
  };
  // Contract program-seats §20 (ruled 7 December: 400 MB for antigravity).
  it("takes video and audio up to 400 MB a file, images 20 MB, and another surface's video no more than 20 MB", () => {
    const doc = catalogDoc();
    expect(doc.takes).toMatchObject({ kinds: ["image", "video", "audio"], count: 20, bytes: 20 * 1024 * 1024, bytesByKind: { video: 419_430_400, audio: 419_430_400 }, mimes: ["image/png", "image/jpeg", "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav"] });
    const claim = (mime: string, bytes: number) => ({ n: 1, name: "f", mime, bytes, sha256: "h", path: "p/1" });
    for (const mime of ["video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav"]) {
      expect(checkRequest(request({ files: [claim(mime, 419_430_400)] }), antigravityAdapter, doc)).toBeNull();
      expect(checkRequest(request({ files: [claim(mime, 419_430_401)] }), antigravityAdapter, doc)).toBe("file 1 is over 419430400 bytes");
    }
    expect(checkRequest(request({ files: [claim("image/png", 20 * 1024 * 1024)] }), antigravityAdapter, doc)).toBeNull();
    expect(checkRequest(request({ files: [claim("image/png", 20 * 1024 * 1024 + 1)] }), antigravityAdapter, doc)).toBe("file 1 is over 20971520 bytes");
    // A type we have not carried keeps the 20 MB cap; so does every other surface.
    expect(checkRequest(request({ files: [claim("video/x-matroska", 30 * 1024 * 1024)] }), antigravityAdapter, doc)).toBe("file 1 is over 20971520 bytes");
    expect(checkRequest(request({ surface: "claude-code", files: [claim("video/mp4", 30 * 1024 * 1024)] }), { ...antigravityAdapter, surface: "claude-code" } as typeof antigravityAdapter, null)).toBe("file 1 is over 20971520 bytes");
    expect(checkRequest(request({ files: [claim("video/mp4; codecs=avc1", 100 * 1024 * 1024)] }), antigravityAdapter, doc)).toBeNull();
  });

  // Contract program-seats §20 (a2fde4d): a turn's files together are at most 2 GB, on every surface.
  it("refuses a turn whose files together are over 2 GB, from the claims alone: nothing is fetched, nothing starts", async () => {
    const claim = (n: number, bytes: number, mime = "video/mp4") => ({ n, name: `f${n}`, mime, bytes, sha256: "h", path: `p/${n}` });
    const doc = catalogDoc();
    const MB = 1024 * 1024;
    expect(PROGRAM_TURN_MAX_BYTES).toBe(2_147_483_648);
    expect(checkRequest(request({ files: [claim(1, 400 * MB), claim(2, 400 * MB), claim(3, 400 * MB), claim(4, 400 * MB), claim(5, 400 * MB), claim(6, 48 * MB)] }), antigravityAdapter, doc)).toBeNull();
    expect(checkRequest(request({ files: [claim(1, 400 * MB), claim(2, 400 * MB), claim(3, 400 * MB), claim(4, 400 * MB), claim(5, 400 * MB), claim(6, 48 * MB + 1)] }), antigravityAdapter, doc)).toBe("the files together are 2147483649 bytes, over the 2147483648 a turn may hold");
    // Twenty files of 400 MB are each within their cap and together far over.
    expect(checkRequest(request({ files: Array.from({ length: 20 }, (_, i) => claim(i + 1, 400 * MB)) }), antigravityAdapter, doc)).toMatch(/^the files together are 8388608000 bytes/);
    // Every surface: twenty images at their own 20 MB cap are 400 MB and pass; the sum rule is the same for all.
    expect(checkRequest(request({ surface: "claude-code", files: Array.from({ length: 20 }, (_, i) => claim(i + 1, 20 * MB, "image/png")) }), { ...antigravityAdapter, surface: "claude-code" } as typeof antigravityAdapter, null)).toBeNull();
    // Through a turn: refused as invalid before the bridge is asked for a byte or a program is started.
    const r = rig();
    let fetched = 0;
    const deps = { ...r.deps, fetchFile: async () => (fetched++, Buffer.alloc(0)), fetchFileTo: async () => (fetched++, { bytes: 0, sha256: "" }) };
    const over = failed(await runProgramTurn(deps, request({ files: Array.from({ length: 6 }, (_, i) => claim(i + 1, 400 * MB)) })));
    expect(over).toMatchObject({ error: "invalid", detail: "the files together are 2516582400 bytes, over the 2147483648 a turn may hold" });
    expect(fetched).toBe(0);
    expect(r.fake.received()).toEqual([]);
  });

  it("removes the conversation file and the brain folder of the one id, and nothing else", () => {
    const { home, root } = made();
    removeAntigravitySession(FAKE_SESSION, home);
    expect(readdirSync(join(root, "conversations"))).toEqual([]);
    expect(readdirSync(join(root, "brain"))).toEqual([]);
    expect(existsSync(join(root, "conversation_summaries.db"))).toBe(true);
  });
  it("refuses an id that is not a uuid, by its pattern, so a path or a glob is never removed", () => {
    const { home, root } = made();
    for (const bad of ["..", "../conversations", "*", "", `${FAKE_SESSION}/../x`, "ses_123"]) removeAntigravitySession(bad, home);
    expect(readdirSync(join(root, "conversations"))).toEqual([`${FAKE_SESSION}.db`]);
    expect(readdirSync(join(root, "brain"))).toEqual([FAKE_SESSION]);
  });
  it("does nothing, quietly, where the folder is not there", () => {
    const home = mkdtempSync(join(tmpdir(), "agy-none-"));
    expect(() => removeAntigravitySession(FAKE_SESSION, home)).not.toThrow();
    expect(() => removeAntigravitySession(FAKE_SESSION, "")).not.toThrow();
  });
});

describe("antigravity's login look", () => {
  const look = (s: AcpScenario, home = mkdtempSync(join(tmpdir(), "agy-look-"))) => {
    const fake = makeFakeAcp();
    fake.scenario(s);
    return antigravityLook({ binary: fake.bin, env: { PATH: process.env["PATH"] ?? "", HOME: home }, cwd: fake.dir, spawn, timeoutMs: 10_000 }).then((ok) => ({ ok, fake, home }));
  };
  it("is signed in where a session is made, with no prompt asked, and the session is removed", async () => {
    const { ok: signedIn, fake, home } = await look({ makeFiles: true });
    expect(signedIn).toBe(true);
    // The close is written as the look ends, and the fake's reader may not have it yet on a loaded machine (the hook's run
    // of 7 December missed it by a moment): waited for, up to 5 s, never assumed.
    for (let i = 0; i < 50 && !fake.received().some((m) => m.method === "session/close"); i++) await new Promise((r) => setTimeout(r, 100));
    expect(fake.received().map((m) => m.method).filter(Boolean)).toEqual(["initialize", "session/new", "session/close"]);
    await new Promise((r) => setTimeout(r, 2_500));
    expect(existsSync(join(home, ".gemini", "onebrowser-agy", "conversations", `${FAKE_SESSION}.db`))).toBe(false);
  }, 15_000);
  it("is signed out on -32000, and unknown on a program that does not answer", async () => {
    expect((await look({ authError: true })).ok).toBe(false);
    const never = await antigravityLook({ binary: "/nonexistent/agy", env: {}, cwd: tmpdir(), spawn, timeoutMs: 1_000 });
    expect(never).toBeNull();
  });
  it("is kept ten minutes", () => {
    expect(antigravityAdapter.loginCheck!.ttlMs).toBe(600_000);
  });
});

describe("the antigravity surface in the program service", () => {
  function service(scenario: AcpScenario, enabled = true) {
    const fake = makeFakeAcp("fake-agy-svc");
    fake.scenario(scenario);
    const home = mkdtempSync(join(tmpdir(), "agy-svc-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      enabled: ${enabled}\n      binary: ${fake.bin}\n`).programs;
    const store = new Store(":memory:");
    const events: { type: string; msg: string }[] = [];
    const svc = new ProgramService({ config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(e), pressure: () => 1 });
    return { svc, fake, store, events };
  }

  it("is on only where the config says so, as opencode and hermes are", () => {
    expect(service({}, false).svc.surfaces()).toEqual(["claude-code", "codex"]);
    expect(service({}).svc.surfaces()).toEqual(["claude-code", "codex", "antigravity"]);
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      default_model: gemini-4-neon\n`)).toThrow(/default_model is for opencode only/);
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      levels:\n        "1": { model: gemini-4-neon, effort: ultra }\n`)).not.toThrow(); // card PU6: an effort is a word; the model's own list says whether it takes it
  });

  it("looks at the login before the first turn, once, and then runs the turn", async () => {
    const { svc, fake } = service({ steps: [{ text: ANSWER }] });
    const done = await svc.turn(request());
    expect(ok(done).text).toBe(ANSWER);
    ok(done).cleanup();
    expect(fake.received().map((m) => m.method).filter(Boolean)).toEqual(["initialize", "session/new", "session/close", "initialize", "session/new", "session/prompt", "session/close"]);
    expect(svc.heartbeat()["antigravity"]).toEqual({ driver: { ok: true }, allowance: { out: false } });
    // The look is kept ten minutes: a second turn does not start another.
    ok(await svc.turn(request({ requestId: "ag-2" }))).cleanup();
    expect(fake.received().filter((m) => m.method === "initialize")).toHaveLength(3);
  });

  it("answers auth_required without a turn where the look finds it signed out, and the heartbeat says so", async () => {
    const { svc, fake, store } = service({ authError: true });
    expect(await svc.turn(request())).toMatchObject({ ok: false, error: "auth_required" });
    expect(fake.received().map((m) => m.method).filter(Boolean)).toEqual(["initialize", "session/new"]);
    expect(store.programSurface("antigravity")).toMatchObject({ signedOut: true });
    expect(svc.heartbeat()["antigravity"]!.driver).toEqual({ ok: false, why: "signed_out" });
  });

  it("publishes its catalog with no `none`, and the levels the owner set that hold", () => {
    const { svc } = service({});
    const doc = svc.catalog("antigravity")!;
    expect(doc).toMatchObject({ site: "antigravity", provider: "google", permissions: ["plan", "default", "accept-edits", "auto"] });
    expect(doc.tools.map((t) => t.label)).toEqual(["sandboxed shell"]);
  });
});

describe("an antigravity turn that is to leave nothing (contract program-seats §37)", () => {
  const WORKING = "some small working files of Antigravity's own";
  const TITLE = "a short title made from the question, in Antigravity's list of conversations";
  const OTHER = "99999999-2222-3333-4444-555555555555";
  const TURN = ["initialize", "session/new", "session/prompt", "session/close"];
  const LOOK = ["initialize", "session/new", "session/close"];
  it("removes its conversation and what else bears its id, then starts the program once, and names what can't be judged, on a good turn and a failed one", async () => {
    for (const s of [{ steps: [{ text: ANSWER }], makeFiles: true }, { promptError: "the model went away", makeFiles: true }] as AcpScenario[]) {
      const r = rig();
      const notes = join(r.home, ".gemini", "onebrowser-agy", "annotations");
      mkdirSync(notes, { recursive: true });
      writeFileSync(join(notes, `${FAKE_SESSION}.pbtxt`), "x");
      writeFileSync(join(notes, "99999999-2222-3333-4444-555555555555.pbtxt"), "his");
      r.fake.scenario(s);
      const kept = new Kept();
      /** What was still there of the conversation at each start. */
      const starts: unknown[] = [];
      r.deps.startOnce = async (surface) => (starts.push([surface, r.sessionDirs()]), true);
      const result = await runProgramTurn(r.deps, request({ keep: false, kept }));
      if (result.ok) result.cleanup();
      expect(starts).toEqual([["antigravity", { conversations: [], brain: [] }]]);
      expect(r.sessionDirs()).toEqual({ conversations: [], brain: [] });
      expect(readdirSync(notes)).toEqual(["99999999-2222-3333-4444-555555555555.pbtxt"]);
      expect(kept.list().map((k) => k.what)).toEqual([WORKING]);
      expect(r.store.unkeptTurns()).toEqual([]);
    }
  });

  it("names the conversation where it couldn't be removed, and leaves the turn marked", async () => {
    const r = rig();
    r.fake.scenario({ steps: [{ text: ANSWER }], makeFiles: true });
    r.deps.adapter = () => ({ ...antigravityAdapter, removeSession: () => false });
    const kept = new Kept();
    let starts = 0;
    r.deps.startOnce = async () => (starts++, true);
    ok(await runProgramTurn(r.deps, request({ keep: false, kept }))).cleanup();
    expect(kept.list().map((k) => k.what)).toEqual(["Antigravity's own copy of the conversation", TITLE, WORKING]);
    expect(starts).toBe(0);
    expect(r.store.unkeptTurns()).toMatchObject([{ session: FAKE_SESSION }]);
  });

  it("names the title where that start didn't happen, failed or was too slow, and never loses the answer", async () => {
    const ways: [TurnDeps["startOnce"], number?][] = [[undefined], [async () => false], [() => { throw new Error("no"); }], [() => new Promise(() => undefined), 300]];
    for (const [startOnce, budget] of ways) {
      const r = rig();
      r.fake.scenario({ steps: [{ text: ANSWER }], makeFiles: true });
      if (startOnce) r.deps.startOnce = startOnce;
      const kept = new Kept(budget);
      const result = ok(await runProgramTurn(r.deps, request({ keep: false, kept })));
      result.cleanup();
      expect(result.text).toBe(ANSWER);
      expect(kept.list()).toEqual([
        { what: TITLE, why: "Antigravity clears it the next time it starts" },
        { what: WORKING, why: "they look encrypted and don't say which conversation they are from" },
      ]);
      expect(r.store.unkeptTurns()).toEqual([]);
    }
  });

  /** The service over the fake program alone: any other command fails the test. */
  function service(scenario: AcpScenario, now?: () => number) {
    const fake = makeFakeAcp("fake-agy-k37");
    fake.scenario(scenario);
    const home = mkdtempSync(join(tmpdir(), "agy-k37-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    claude-code: { enabled: false }\n    codex: { enabled: false }\n    antigravity: { enabled: true, binary: ${fake.bin} }\n`).programs;
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const children: ChildProcess[] = [];
    const started = (child: ChildProcess) => (children.push(child), child);
    const none = () => { throw new Error("no other program is started here"); };
    const svc = new ProgramService({
      config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(e), pressure: () => 1, look: none, ...(now ? { now } : {}),
      spawn: ((bin: string, args: string[], o: object) => (bin === fake.bin ? started(spawn(bin, args, o as never)) : none())) as never,
    });
    const methods = () => fake.received().map((m) => m.method).filter(Boolean);
    return { svc, fake, store, events, home, methods, children };
  }

  it("uses the sign-in look for it, past its ten minutes and before the ending, and none after an ordinary turn", async () => {
    const { svc, methods } = service({ steps: [{ text: ANSWER }], makeFiles: true });
    const kept = new Kept();
    ok(await svc.turn(request({ keep: false, kept }))).cleanup();
    // The look before a first turn, the turn, and the look after it.
    expect(methods().filter((m) => m !== "session/close")).toEqual([...LOOK, ...TURN, ...LOOK].filter((m) => m !== "session/close"));
    expect(kept.list().map((k) => k.what)).toEqual([WORKING]);
    ok(await svc.turn(request({ requestId: "ag-2" }))).cleanup();
    expect(methods().filter((m) => m === "initialize")).toHaveLength(4);
  });

  it("doesn't start one beside another turn", async () => {
    const { svc, methods } = service({ steps: [{ text: ANSWER }], makeFiles: true, holdOn: "HELD" });
    let stop = false;
    const other = svc.turn(request({ requestId: "other", cancelled: () => stop, input: [{ role: "user", content: "HELD" }] }));
    await vi.waitFor(() => expect(methods()).toContain("session/prompt"), 10_000);
    const kept = new Kept();
    ok(await svc.turn(request({ requestId: "mine", keep: false, kept }))).cleanup();
    expect(kept.list().map((k) => k.what)).toEqual([TITLE, WORKING]);
    // The first look and the two turns.
    expect(methods().filter((m) => m === "initialize")).toHaveLength(3);
    stop = true;
    await other;
    await svc.close();
  }, 30_000);

  it("doesn't start one beside another look, which may have begun before the conversation was gone", async () => {
    let now = Date.parse("2026-12-27T12:00:00Z");
    const { svc, fake, methods, children } = service({ steps: [], makeFiles: true, holdOn: "HELD" }, () => now);
    const kept = new Kept();
    let looking = false;
    const cancelled = () => {
      if (looking || !methods().includes("session/prompt")) return looking;
      // The kept look is too old by now, and the page asks for the catalog.
      fake.scenario({ sessionAfterMs: 5_000 });
      now += 11 * 60_000;
      svc.catalog("antigravity");
      return (looking = true);
    };
    failed(await svc.turn(request({ keep: false, kept, cancelled, deadlineMs: now + 3_600_000, input: [{ role: "user", content: "HELD" }] })));
    expect(looking).toBe(true);
    expect(kept.list().map((k) => k.what)).toEqual([TITLE, WORKING]);
    // The first look, the turn and the page's look, which was not waited for.
    await vi.waitFor(() => expect(methods().filter((m) => m === "initialize")).toHaveLength(3), 4_000);
    for (const child of children) child.kill("SIGKILL");
    await svc.close();
  }, 30_000);

  it("clears a marked turn's title with the first look of the next start, and adds no second one", async () => {
    for (const signedOut of [false, true]) {
      const { svc, store, events, home, methods } = service(signedOut ? { authError: true } : {});
      const conversations = join(home, ".gemini", "onebrowser-agy", "conversations");
      mkdirSync(conversations, { recursive: true });
      writeFileSync(join(conversations, `${FAKE_SESSION}.db`), "x");
      const id = store.startProgramTurn({ requestId: "cut", surface: "antigravity", model: null, effort: null, tools: [], permission: null, inputChars: 1, filesIn: 0 });
      store.markUnkept(id, "program", FAKE_SESSION);
      const second = store.startProgramTurn({ requestId: "cut-2", surface: "antigravity", model: null, effort: null, tools: [], permission: null, inputChars: 1, filesIn: 0 });
      store.markUnkept(second, "program", OTHER);
      writeFileSync(join(conversations, `${OTHER}.db`), "x");
      svc.start();
      // Before anything can ask for a look, as the heartbeat does here.
      expect(readdirSync(conversations)).toEqual([]);
      svc.catalog("antigravity");
      const said = () => events.filter((e) => e.type === "program.unkept");
      await vi.waitFor(() => expect(said()).toHaveLength(2), 10_000);
      svc.catalog("antigravity");
      await vi.waitFor(() => expect(store.unkeptTurns()).toEqual([]));
      expect(methods().filter((m) => m === "initialize")).toHaveLength(1);
      expect(methods()).not.toContain("session/prompt");
      expect(said().map((e) => [e.level, e.msg.includes(TITLE), e.msg.includes(WORKING)])).toEqual([0, 1].map(() => ["info", signedOut, true]));
      expect(JSON.stringify(said())).not.toMatch(/1111|9999/);
      await svc.close();
    }
  }, 30_000);

  it("leaves an ordinary turn's annotations where they were", () => {
    const home = mkdtempSync(join(tmpdir(), "agy-notes-"));
    const notes = join(home, ".gemini", "onebrowser-agy", "annotations");
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, `${FAKE_SESSION}.pbtxt`), "x");
    expect(removeAntigravitySession(FAKE_SESSION, home)).toBe(true);
    expect(readdirSync(notes)).toHaveLength(1);
    expect(removeAntigravitySession("*", home, undefined, true)).toBe(false);
    expect(readdirSync(notes)).toHaveLength(1);
  });
});
