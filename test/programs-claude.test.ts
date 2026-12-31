/**
 * Program seats, commit 2 (plan 09565ab): the runner and the `claude-code` adapter, against a fake `claude` (a node script
 * replaying stream-json lines). No real program, no account, no network.
 */
import { chmodSync, existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLAUDE_EFFORTS, CLAUDE_PERMISSIONS, CLAUDE_TOOLS, claudeAdapter, claudeArgs, claudeParser, isoOf } from "../src/programs/claude-code.ts";
import { makeTurnFolder } from "../src/programs/folder.ts";
import { FOLDER_STAYS, Kept } from "../src/programs/keep.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, sweepProgramWork, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake, type Fake, type Scenario } from "./programs-fake.ts";

const KEY = "sentinel-api-key-value";
const PROMPT = "UNIQUE-PROMPT-SENTINEL-8841 summarise the folder";
const ANSWER = "UNIQUE-ANSWER-SENTINEL-2207";

const init = { type: "system", subtype: "init", model: "claude-opus-5-5", permissionMode: "default", apiKeySource: "none", mcp_servers: [], tools: ["Bash"] };
const assistantText = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const resultOk = (text: string) => ({ type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 7 }, total_cost_usd: 0.01, num_turns: 1 });

interface Rig {
  deps: TurnDeps;
  store: Store;
  fake: Fake;
  events: { level: string; type: string; msg: string }[];
  root: string;
}

function rig(options: { catalog?: TurnDeps["catalog"]; pool?: ProgramPool; mcp?: TurnDeps["mcpServers"]; fetchFile?: TurnDeps["fetchFile"] } = {}): Rig {
  const store = new Store(":memory:");
  const fake = makeFake("fake-claude");
  const events: Rig["events"] = [];
  const root = mkdtempSync(join(tmpdir(), "prog-work-"));
  const deps: TurnDeps = {
    store,
    pool: options.pool ?? new ProgramPool({ pressure: () => 1 }),
    root,
    env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"], ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: KEY, OPENAI_API_KEY: KEY, SOME_OTHER_VAR: "x" }),
    adapter: (surface) => (surface === "claude-code" ? claudeAdapter : undefined),
    binary: () => fake.bin,
    catalog: options.catalog ?? (() => ({ models: [{ id: "claude-opus-5-5" }, { id: "claude-haiku-5-5" }], tools: [...CLAUDE_TOOLS.map((t) => ({ label: t.label })), { label: "none" }, { label: "mcp:notes" }] })),
    record: (event) => events.push(event),
    ...(options.mcp ? { mcpServers: options.mcp } : {}),
    ...(options.fetchFile ? { fetchFile: options.fetchFile } : {}),
  };
  return { deps, store, fake, events, root };
}

const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "req-1", surface: "claude-code", tools: [], input: [{ role: "user", content: PROMPT }], files: [], ...extra });
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};

describe("claude's arguments", () => {
  const base = { tools: [] as string[], folder: "/x" };

  it("starts a turn clean and puts no prompt in the arguments", () => {
    const args = claudeArgs(base);
    expect(args).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config"]));
    expect(args.join(" ")).toContain("--permission-prompts none");
    expect(args.join(" ")).toContain("--setting-sources project,local");
    expect(args).not.toContain("--bare");
    expect(args.some((a) => a.startsWith("--tools"))).toBe(false);
  });

  it("has every tool on with none named, the outward ones included (contract §19), and naming tools is the exact list", () => {
    const off = (args: string[]) => (args.find((a) => a.startsWith("--disallowedTools=")) ?? "").slice("--disallowedTools=".length).split(",").filter(Boolean);
    expect(CLAUDE_TOOLS.every((t) => t.default)).toBe(true);
    expect(off(claudeArgs(base))).toEqual([]);
    expect(claudeArgs(base).some((a) => a.startsWith("--tools"))).toBe(false);
    // Naming tools is the exact list, an outward one among them, at any permission level.
    const exact = claudeArgs({ ...base, tools: ["file reads", "scheduled runs"], permission: "plan" });
    expect(exact).toContain("--tools=Read,Glob,Grep,ScheduleWakeup,CronCreate,CronDelete,CronList");
    expect(off(exact)).toEqual([]);
    const outward = claudeArgs({ ...base, tools: ["monitors", "notify phone"] });
    expect(outward).toContain("--tools=PushNotification,Monitor");
  });

  it("passes the model, the effort and each permission level in the program's own words", () => {
    expect(claudeArgs({ ...base, model: "claude-haiku-5-5", effort: "max" }).join(" ")).toContain("--model claude-haiku-5-5 --effort max");
    for (const level of CLAUDE_PERMISSIONS.filter((p) => p !== "bypassPermissions")) expect(claudeArgs({ ...base, permission: level }).join(" ")).toContain(`--permission-mode ${level}`);
    const bypass = claudeArgs({ ...base, permission: "bypassPermissions" });
    expect(bypass).toContain("--dangerously-skip-permissions");
    expect(bypass).not.toContain("--permission-mode");
  });

  it("holds the whole effort and permission lists, least permission first", () => {
    expect(CLAUDE_EFFORTS).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(CLAUDE_PERMISSIONS[0]).toBe("plan");
    expect(CLAUDE_PERMISSIONS.at(-1)).toBe("bypassPermissions");
  });

  it("switches on only the tools named, in one argument each, and an MCP server through the turn's own file", () => {
    const args = claudeArgs({ ...base, tools: ["web search", "file reads", "mcp:notes"], mcpFile: "/aside/mcp.json" });
    expect(args).toContain("--tools=Read,Glob,Grep,WebSearch");
    expect(args).toContain("--allowedTools=mcp__notes__*");
    expect(args).toContain("--mcp-config=/aside/mcp.json");
    expect(claudeArgs({ ...base, tools: ["mcp:notes"], mcpFile: "/a" })).toContain("--tools=");
  });

  it("takes `none`, alone, as an empty tool set: `--tools=` and nothing to switch off (contract §15)", () => {
    const args = claudeArgs({ ...base, tools: ["none"], permission: "plan" });
    expect(args).toContain("--tools=");
    expect(args.some((a) => a.startsWith("--disallowedTools") || a.startsWith("--allowedTools") || a.startsWith("--mcp-config"))).toBe(false);
    expect(args).toContain("--strict-mcp-config");
  });
});

describe("a prompt that begins with a slash", () => {
  const off = "--disable-slash-commands";
  it("is no command of the program's wherever the turn's tools are a list, and what holds a turn refuses a start without that", () => {
    for (const more of [{ tools: ["none"] }, { tools: ["none"], sealed: true as const }, { tools: ["web search"] }, { tools: ["web search", "web fetch"], webOnly: {} }, { tools: ["file reads"] }, { tools: ["mcp:notes"], mcpFile: "/a" }]) {
      expect(claudeArgs({ folder: "/x", ...more }).filter((a) => a === off), more.tools.join()).toHaveLength(1);
    }
    // One that names no tool has the program whole, as its person has it.
    expect(claudeArgs({ folder: "/x", tools: [] })).not.toContain(off);
    const sealed = { folder: "/x", tools: ["none"], sealed: true as const };
    const argv = claudeArgs(sealed);
    const env = claudeAdapter.fixedEnv!(sealed);
    expect(claudeAdapter.heldToNothing!.holds(argv, env)).toBe(true);
    expect(claudeAdapter.heldToNothing!.holds(argv.filter((a) => a !== off), env)).toBe(false);
  });
});

describe("claude's stream", () => {
  const feed = (lines: object[]) => {
    const parser = claudeParser();
    for (const line of lines) parser.feed(JSON.stringify(line));
    return parser.state();
  };

  it("reads the model, the last message, the steps and the usage", () => {
    const s = feed([init, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls /Users/someone/secret" } }] } }, { type: "user", message: { content: [{ type: "tool_result", content: "abc", is_error: false }] } }, assistantText("working"), resultOk(ANSWER)]);
    expect(s).toMatchObject({ text: ANSWER, model: "claude-opus-5-5", done: true, usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 3, cacheWrite: 7, listUsd: 0.01 } });
    expect(s.trace.map((t) => t.kind)).toEqual(["status", "tool_use", "tool_result", "message"]);
    expect(s.trace[1]).toMatchObject({ name: "Bash", summary: "command: ls <path>" });
    expect(s.trace[2]).toMatchObject({ bytes: 3, ok: true });
    expect(JSON.stringify(s.trace)).not.toContain("someone");
  });

  it("reads a rejected plan window's reset, in seconds or milliseconds", () => {
    const s = feed([init, { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796000000, rateLimitType: "five_hour" } }]);
    expect(s.allowance).toEqual({ until: "2026-11-30T00:53:20.000Z" });
    expect(isoOf(1796000000000)).toBe(isoOf(1796000000));
    expect(feed([{ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1796000000, rateLimitType: "five_hour" } }]).allowance).toBeNull();
  });

  it("stops at overage, with the plan window's reset", () => {
    const s = feed([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796000000, rateLimitType: "seven_day" } }, { type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1799999999, rateLimitType: "overage" } }]);
    expect(s.stop).toBe("overage");
    expect(s.allowance).toEqual({ until: "2026-11-30T00:53:20.000Z" });
  });

  it("stops at the CLI's own usage-credits line, but not at a model's text that quotes it", () => {
    expect(feed([{ type: "system", subtype: "notice", text: "Now using usage credits for this request" }]).stop).toBe("overage");
    expect(feed([init, assistantText("The CLI says: Now using usage credits for this request"), resultOk("Now using usage credits is the line you asked about")]).stop).toBeNull();
  });

  it("reads a limit and a sign-in failure from an error result", () => {
    expect(feed([{ type: "result", is_error: true, result: "You've hit your limit ∙ resets 4pm" }]).allowance).toEqual({});
    expect(feed([{ type: "result", is_error: true, result: "Not logged in · Please run /login" }]).authRequired).toBe(true);
    expect(feed([{ type: "result", is_error: true, result: "something else broke" }])).toMatchObject({ authRequired: false, allowance: null, failure: "something else broke" });
  });

  it("ignores a line that is not JSON", () => {
    const parser = claudeParser();
    parser.feed("not json");
    parser.feed("");
    expect(parser.state().trace).toEqual([]);
  });
});

describe("a claude turn", () => {
  it("answers with the program's text, what was used, the trace, and runs in a fresh folder with only the allowlisted environment", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, assistantText("thinking"), resultOk(ANSWER)], writes: { "report.md": "# out" } });
    const result = ok(await runProgramTurn(r.deps, request({ model: "claude-opus-5-5", effort: "high", permission: "acceptEdits", tools: ["web search"] })));
    expect(result.text).toBe(ANSWER);
    expect(result.finish).toBe("stop");
    // Card D1 (contract §24): the reported model is a listed id with no effort in its name, so it is that id and a null effort.
    expect(result.by).toEqual({ surface: "claude-code", model: "claude-opus-5-5", effort: "high", tools: ["web search"], permissions: "acceptEdits", defaultModel: "claude-opus-5-5", defaultEffort: null });
    expect(result.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    expect(result.trace.length).toBeGreaterThan(0);
    expect(result.artifacts.map((a) => a.name)).toEqual(["report.md"]);
    const seen = r.fake.seen();
    expect(seen.envNames.filter((n) => /KEY|TOKEN|OPENAI|ANTHROPIC|SOME_OTHER/.test(n))).toEqual([]);
    expect(seen.envNames).toEqual(expect.arrayContaining(["PATH", "HOME", "CLAUDE_CODE_DISABLE_ATTACHMENTS", "ENABLE_TOOL_SEARCH"]));
    expect(seen.cwd.startsWith(realpathSync(r.root))).toBe(true);
    expect(seen.argv.join(" ")).not.toContain("UNIQUE-PROMPT");
    expect(seen.prompt).toBe(PROMPT);
    expect(existsSync(seen.cwd)).toBe(true);
    result.cleanup();
    expect(existsSync(seen.cwd)).toBe(false);
  });

  it("keeps no prompt and no answer text in the record or the events, only settings, sizes and step names", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `echo ${PROMPT}` } }] } }, resultOk(ANSWER)] });
    ok(await runProgramTurn(r.deps, request({ model: "claude-opus-5-5" }))).cleanup();
    const dump = JSON.stringify([r.store.programTurns(), r.events]);
    expect(dump).not.toContain("UNIQUE-PROMPT");
    expect(dump).not.toContain("UNIQUE-ANSWER");
    expect(dump).not.toContain(KEY);
    const row = r.store.programTurns()[0]!;
    expect(row).toMatchObject({ surface: "claude-code", requestId: "req-1", model: "claude-opus-5-5", outcome: "ok", finish: "stop", exitCode: 0, inputChars: PROMPT.length, replyChars: ANSWER.length });
    expect(row.env).toMatchObject({ dropped: expect.any(Number) });
    expect(JSON.stringify(row.env)).not.toContain("ANTHROPIC");
    expect(r.events.map((e) => e.type)).toEqual(["program.started", "program.finished"]);
  });

  it("answers allowance, with the reset, when the plan's limit is reached, and then answers it again without a turn", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" } }, { type: "result", is_error: true, result: "You've hit your limit ∙ resets soon" }], code: 1 });
    const first = failed(await runProgramTurn(r.deps, request()));
    expect(first).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(Date.parse((first as { until: string }).until)).toBeGreaterThan(Date.now());
    expect(r.store.programSurface("claude-code")).toMatchObject({ allowanceOut: true });
    expect(r.fake.runs()).toBe(1);
    const second = failed(await runProgramTurn(r.deps, request({ requestId: "req-2" })));
    expect(second).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(r.fake.runs()).toBe(1);
  });

  it("clears the allowance when a turn succeeds after the reset", async () => {
    const r = rig();
    r.store.setProgramSurface({ surface: "claude-code", allowanceOut: true, allowanceUntil: new Date(Date.now() - 1000).toISOString(), signedOut: false });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    ok(await runProgramTurn(r.deps, request())).cleanup();
    expect(r.store.programSurface("claude-code")).toMatchObject({ allowanceOut: false, allowanceUntil: null });
  });

  it("stops the child at overage and answers allowance with the plan window's reset; nothing is left running", async () => {
    const r = rig();
    const reset = Math.floor(Date.now() / 1000) + 7200;
    r.fake.scenario({ lines: [init, { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: reset, rateLimitType: "seven_day" } }, { type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: reset + 99999, rateLimitType: "overage" } }], code: "hang" });
    const result = failed(await runProgramTurn(r.deps, request()));
    expect(result).toMatchObject({ error: "unavailable", kind: "allowance", until: new Date(reset * 1000).toISOString() });
    const pid = r.fake.seen().pid;
    await new Promise((res) => setTimeout(res, 100));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(r.events.some((e) => e.type === "program.stopped" && /overage/.test(e.msg))).toBe(true);
    expect(readdirSync(r.root)).toEqual([]);
  });

  it("answers auth_required for a program that is not signed in, and remembers it", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ type: "result", is_error: true, result: "Not logged in · Please run /login" }], code: 1 });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "auth_required" });
    expect(r.store.programSurface("claude-code")).toMatchObject({ signedOut: true });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    ok(await runProgramTurn(r.deps, request())).cleanup();
    expect(r.store.programSurface("claude-code")).toMatchObject({ signedOut: false });
  });

  it("answers a crash with the program's last words, redacted, and removes the folder", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init], code: 2, stderr: "boom at https://api.example.com/v1?key=abc in /Users/someone/work\nfatal: gave up\n" });
    const result = failed(await runProgramTurn(r.deps, request()));
    expect(result).toMatchObject({ error: "unavailable", kind: "crash" });
    expect(result.detail).toContain("<url>");
    expect(result.detail).toContain("<path>");
    expect(result.detail).not.toContain("someone");
    expect(readdirSync(r.root)).toEqual([]);
    expect(r.store.programTurns()[0]).toMatchObject({ outcome: "failed", kind: "crash", exitCode: 2 });
  });

  it("stops at the deadline and keeps the last message", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, assistantText("the last thing it said")], code: "hang" });
    const result = ok(await runProgramTurn(r.deps, request({ deadlineMs: Date.now() + 1500 })));
    expect(result.finish).toBe("deadline");
    expect(result.text).toBe("the last thing it said");
    result.cleanup();
    expect(r.store.programTurns()[0]).toMatchObject({ outcome: "ok", finish: "deadline" });
  });

  it("stops when its caller cancels", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init], code: "hang" });
    let cancelled = false;
    setTimeout(() => (cancelled = true), 300);
    const result = failed(await runProgramTurn(r.deps, request({ cancelled: () => cancelled })));
    expect(result.detail).toMatch(/cancelled/);
    expect(readdirSync(r.root)).toEqual([]);
  });

  it("refuses an unknown model, effort, permission or tool before anything starts", async () => {
    const r = rig();
    for (const bad of [{ model: "claude-nope" }, { effort: "ultra" }, { permission: "yolo" }, { tools: ["teleport"] }, { tools: ["web search", "web search"] }, { tools: ["none", "web search"] }, { tools: ["mcp:notes", "none"] }, { input: [{ role: "system" as const, content: "x" }] }]) {
      expect(failed(await runProgramTurn(r.deps, request(bad)))).toMatchObject({ error: "invalid" });
    }
    expect(failed(await runProgramTurn(r.deps, request({ surface: "codex" })))).toMatchObject({ error: "invalid" });
    expect(r.fake.runs()).toBe(0);
    expect(r.store.programTurns()).toEqual([]);
  });

  it("holds a model's own effort subset", async () => {
    const r = rig({ catalog: () => ({ models: [{ id: "m1", efforts: ["low"] }], tools: [] }) });
    expect(failed(await runProgramTurn(r.deps, request({ model: "m1", effort: "max" })))).toMatchObject({ error: "invalid", detail: expect.stringContaining("no effort") });
  });

  it("answers busy when no slot comes before the deadline, and starts nothing", async () => {
    const r = rig({ pool: new ProgramPool({ pressure: () => 4, setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 20)) }) });
    const result = failed(await runProgramTurn(r.deps, request({ deadlineMs: Date.now() + 150 })));
    expect(result).toMatchObject({ error: "unavailable", kind: "busy" });
    expect(r.fake.runs()).toBe(0);
  });

  it("gives the child the MCP server a request names, from a file of the turn's own, and writes no value of its entry anywhere", async () => {
    const r = rig({ mcp: (names) => (names.every((n) => n === "notes") ? { notes: { command: "node", args: ["srv.js"], env: { TOKEN: "mcp-xxxxet-value" } } } : null) });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    const result = ok(await runProgramTurn(r.deps, request({ tools: ["mcp:notes"] })));
    const seen = r.fake.seen();
    expect(seen.mcp).toContain("mcp-xxxxet-value");
    expect(seen.argv).toContain("--allowedTools=mcp__notes__*");
    expect(seen.argv.join(" ")).not.toContain("mcp-xxxxet-value");
    expect(result.artifacts.map((a) => a.name)).toEqual([]);
    expect(JSON.stringify([r.store.programTurns(), r.events])).not.toContain("mcp-xxxxet-value");
    result.cleanup();
    const missing = failed(await runProgramTurn(rig({ mcp: () => null }).deps, request({ tools: ["mcp:notes"] })));
    expect(missing).toMatchObject({ error: "invalid", kind: "tool" });
  });

  it("puts a request's files in the inbox after checking them against their claims", async () => {
    const data = Buffer.from("file body");
    const { createHash } = await import("node:crypto");
    const claim = { n: 1, name: "../notes.txt", mime: "text/plain", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: "bridge-outbox/o/req-1/1" };
    const r = rig({ fetchFile: async () => data });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    const result = ok(await runProgramTurn(r.deps, request({ files: [claim] })));
    expect(result.artifacts).toEqual([]);
    expect(readdirSync(join(r.fake.seen().cwd, "inbox"))).toEqual(["1-notes.txt"]);
    result.cleanup();
    const bad = failed(await runProgramTurn(rig({ fetchFile: async () => Buffer.from("other") }).deps, request({ files: [claim] })));
    expect(bad).toMatchObject({ error: "invalid", kind: "file" });
  });

  it("gives a turn without tools its picture in the message, and doesn't send it to a file", async () => {
    const data = Buffer.from("a poster");
    const { createHash } = await import("node:crypto");
    const claim = { n: 1, name: "p.png", mime: "image/png", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: "" };
    const r = rig({ fetchFile: async () => data });
    r.fake.scenario({ lines: [{ ...init, tools: [] }, resultOk(ANSWER)] });
    ok(await runProgramTurn(r.deps, request({ files: [claim], tools: ["none"], sealed: true }))).cleanup();
    const [picture, words] = JSON.parse(r.fake.seen().prompt).message.content;
    expect(picture).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: data.toString("base64") } });
    expect(words.text).toContain("One picture comes with this message");
    expect(words.text).not.toMatch(/inbox|file tools/);
  });

  // Contract program-seats §20 (a2fde4d): the file is streamed to its inbox path, checked as written, and a partial one is removed.
  it("takes a streamed file into the inbox by its length and sum as written, and removes the partial file of a mismatch or a failure", async () => {
    const { createHash } = await import("node:crypto");
    const { writeFileSync, existsSync } = await import("node:fs");
    const data = Buffer.from("streamed bytes of our own");
    const claim = { n: 1, name: "clip.mp4", mime: "video/mp4", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: "bridge-outbox/o/req-1/1" };
    const streamed = (made: Buffer, calls: string[]): TurnDeps["fetchFileTo"] => async (_id, _claim, dest) => {
      calls.push(dest);
      writeFileSync(dest, made);
      return { bytes: made.length, sha256: createHash("sha256").update(made).digest("hex") };
    };
    const bufferCalled: string[] = [];
    const r = rig({ fetchFile: async () => (bufferCalled.push("buffer"), data) });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    const to: string[] = [];
    const result = ok(await runProgramTurn({ ...r.deps, fetchFileTo: streamed(data, to) }, request({ files: [claim] })));
    expect(to).toHaveLength(1);
    expect(to[0]).toMatch(/\/inbox\/1-clip\.mp4$/);
    expect(bufferCalled).toEqual([]);
    expect(readdirSync(join(r.fake.seen().cwd, "inbox"))).toEqual(["1-clip.mp4"]);
    result.cleanup();
    // A body that is not the claim's: refused as a mismatch, the partial file gone.
    const wrong: string[] = [];
    const bad = failed(await runProgramTurn({ ...r.deps, fetchFileTo: streamed(Buffer.from("other bytes"), wrong) }, request({ requestId: "req-2", files: [claim] })));
    expect(bad).toMatchObject({ error: "invalid", detail: "file 1 does not match its claim" });
    expect(existsSync(wrong[0]!)).toBe(false);
    // A stream that fails part-way: could not be fetched, the partial file gone.
    const broke: string[] = [];
    const failing = failed(await runProgramTurn({ ...r.deps, fetchFileTo: async (_id, _c, dest) => { broke.push(dest); writeFileSync(dest, "part"); throw new Error("reset"); } }, request({ requestId: "req-3", files: [claim] })));
    expect(failing).toMatchObject({ error: "invalid", detail: "file 1 could not be fetched" });
    expect(existsSync(broke[0]!)).toBe(false);
  });

  it("names each attached file in the prompt, with its path inside the folder, its type and size, and nothing where there are none (contract ed966f0)", async () => {
    const { createHash } = await import("node:crypto");
    const files = [Buffer.from("png bytes"), Buffer.from("note")].map((data, i) => ({ data, claim: { n: i + 1, name: i === 0 ? "pic.png" : "a b.txt", mime: i === 0 ? "image/png" : "text/plain", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: `bridge-outbox/o/req-1/${i + 1}` } }));
    const r = rig({ fetchFile: async (_id, c) => files.find((f) => f.claim.n === c.n)!.data });
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    ok(await runProgramTurn(r.deps, request({ files: files.map((f) => f.claim) }))).cleanup();
    const prompt = r.fake.seen().prompt;
    expect(prompt.startsWith(PROMPT)).toBe(true);
    expect(prompt).toContain("Attached files, in your working folder");
    expect(prompt).toContain("- inbox/1-pic.png (image/png, 9 bytes)");
    expect(prompt).toContain("- inbox/2-a_b.txt (text/plain, 4 bytes)");
    const none = rig();
    none.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    ok(await runProgramTurn(none.deps, request())).cleanup();
    expect(none.fake.seen().prompt).not.toContain("Attached files");
  });

  it("takes twenty files, as the bridge does, and refuses a twenty-first before anything starts", async () => {
    const claim = (n: number) => ({ n, name: `f${n}.png`, mime: "image/png", bytes: 1, sha256: "h", path: `p/${n}` });
    const r = rig();
    const over = failed(await runProgramTurn(r.deps, request({ files: Array.from({ length: 21 }, (_, i) => claim(i + 1)) })));
    expect(over).toMatchObject({ error: "invalid", detail: "at most 20 files go in a turn" });
    expect(r.fake.runs()).toBe(0);
  });

  it("sweeps a dead turn's folders at start", () => {
    const r = rig();
    
    makeTurnFolder(r.root, "dead");
    sweepProgramWork(r.root, (e) => r.events.push(e));
    expect(readdirSync(r.root)).toEqual([]);
    expect(r.events[0]).toMatchObject({ type: "program.swept" });
  });
});

describe("a turn that is to leave nothing (contract program-seats §37)", () => {
  it("keeps no words in its own row, as ever, removes its folder, and has nothing to say of Claude Code, which stores no session", async () => {
    const r = rig();
    const kept = new Kept();
    r.fake.scenario({ lines: [init, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "echo UNIQUE-STEP-WORDS" } }] } }, { type: "user", message: { content: [{ type: "tool_result", content: "UNIQUE-STEP-WORDS" }] } }, resultOk(ANSWER)], writes: { "note.txt": "n" } });
    const done = ok(await runProgramTurn(r.deps, request({ keep: false, kept })));
    // Whoever asked still gets the steps in full.
    expect(JSON.stringify(done.trace)).toContain("UNIQUE-STEP-WORDS");
    const row = r.store.programTurns()[0]!;
    expect(row).toMatchObject({ outcome: "ok", replyChars: ANSWER.length, model: "claude-opus-5-5" });
    expect((row.trace as { kind: string; name?: string }[]).find((s) => s.kind === "tool_use")).toEqual({ n: 2, kind: "tool_use", name: "Bash" });
    for (const words of [JSON.stringify(row), JSON.stringify(r.events)]) expect(words).not.toMatch(/UNIQUE-/);
    expect(readdirSync(r.root).length).toBeGreaterThan(0);
    done.cleanup();
    expect(readdirSync(r.root)).toEqual([]);
    expect(kept.list()).toEqual([]);
    expect(r.store.unkeptTurns()).toEqual([]);
  });

  it("names a folder it couldn't delete, with no path in the words", async () => {
    const r = rig();
    const kept = new Kept();
    r.fake.scenario({ lines: [init, resultOk(ANSWER)] });
    const done = ok(await runProgramTurn(r.deps, request({ keep: false, kept })));
    chmodSync(r.root, 0o500);
    try {
      done.cleanup();
    } finally {
      chmodSync(r.root, 0o700);
    }
    expect(kept.list()).toEqual([FOLDER_STAYS]);
    expect(JSON.stringify(kept.list())).not.toMatch(/[/~]/);
  });
});
