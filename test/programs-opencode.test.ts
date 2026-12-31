/**
 * Program seats (contract §10): the `opencode` adapter, against a fake `opencode` replaying JSON lines. No real program, no
 * account, no network. The line shapes are read from the binary's strings and are the fake's too: a real turn must show them
 * right before the surface is armed.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalog } from "../src/programs/catalog.ts";
import { OPENCODE_EFFORTS, OPENCODE_NONE, OPENCODE_TOOLS, opencodeAdapter, opencodeArgs, opencodeConfig, opencodeParser, opencodeUntil } from "../src/programs/opencode.ts";
import { Kept, REMOVE_MS } from "../src/programs/keep.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { checkRequest, runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const KEY = "sentinel-api-key-value";
const PROMPT = "UNIQUE-OPENCODE-PROMPT-4417 list the files";
const ANSWER = "UNIQUE-OPENCODE-ANSWER-2208";
const MODEL = "opencode-go/kimi-k2.6";

const stepStart = { type: "step_start", sessionID: "s1", part: { type: "step-start" } };
const answer = (text: string) => ({ type: "text", sessionID: "s1", part: { type: "text", text, time: { start: 1, end: 2 } } });
const finish = (reason = "stop") => ({ type: "step_finish", sessionID: "s1", part: { type: "step-finish", reason, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 40, write: 9 } } } });

function rig(catalog?: TurnDeps["catalog"]) {
  const store = new Store(":memory:");
  const fake = makeFake("fake-opencode");
  const events: { level: string; type: string; msg: string }[] = [];
  const root = mkdtempSync(join(tmpdir(), "prog-work-"));
  const cleaned: { command: string; args: string[]; cwd: string; envNames: string[] }[] = [];
  const deps: TurnDeps = {
    store,
    pool: new ProgramPool({ pressure: () => 1 }),
    root,
    env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"], OPENCODE_API_KEY: KEY, OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY, OPENCODE_CONFIG_CONTENT: "{}" }),
    adapter: (s) => (s === "opencode" ? opencodeAdapter : undefined),
    binary: () => fake.bin,
    catalog: catalog ?? (() => ({ models: [{ id: MODEL, efforts: ["low", "high"] }, { id: "opencode-go/glm-5.2", efforts: [] }, { id: "opencode/gpt-x", efforts: [] }], tools: [...OPENCODE_TOOLS, OPENCODE_NONE].map((t) => ({ label: t.label })) })),
    record: (e) => events.push(e),
    runCleanup: async (command, args, options) => void cleaned.push({ command, args, cwd: options.cwd, envNames: Object.keys(options.env) }),
  };
  return { store, fake, events, root, deps, cleaned };
}
const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "oc-1", surface: "opencode", model: MODEL, tools: [], input: [{ role: "user", content: PROMPT }], files: [], ...extra });
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};

describe("opencode's arguments and its own config", () => {
  const base = { tools: [] as string[], folder: "/work/turn" };

  it("runs headless as json on a private server, archived, with the variant on the model and the prompt on stdin", () => {
    const args = opencodeArgs({ ...base, model: MODEL, effort: "high" });
    expect(args.slice(0, 5)).toEqual(["run", "--format", "json", "--standalone", "--archived"]);
    expect(args).toEqual(expect.arrayContaining(["-m", `${MODEL}#high`]));
    // v2.4.3 has no --pure, --dir or --variant: the folder is the working directory.
    for (const gone of ["--pure", "--dir", "--variant"]) expect(args).not.toContain(gone);
    expect(opencodeArgs({ ...base, model: MODEL })).toContain(MODEL);
    expect(args.join(" ")).not.toContain(PROMPT);
  });

  it("is the desktop app's own CLI unless the config moves it", () => {
    expect(opencodeAdapter.defaultBinary).toBe("/Applications/OpenCode.app/Contents/Resources/opencode-cli");
  });

  it("maps the permission levels: plan agent, build agent, auto-approve", () => {
    expect(opencodeArgs({ ...base, permission: "plan" }).join(" ")).toContain("--agent plan");
    expect(opencodeArgs({ ...base, permission: "build" }).join(" ")).toContain("--agent build");
    expect(opencodeArgs({ ...base, permission: "auto" })).toContain("--auto");
    const none = opencodeArgs(base);
    expect(none).not.toContain("--auto");
    expect(none).not.toContain("--agent");
  });

  const DENY_FIRST = { "*": "deny" };
  const BASE = { read: "allow", glob: "allow", grep: "allow" };
  it("names no permission at all where no tool is named: the program's own whole tool set (contract §19)", () => {
    expect(JSON.parse(opencodeConfig({ tools: [] }))).toEqual({ enabled_providers: ["opencode-go"], mcp: {} });
  });

  it("writes an allowlist when tools are named: every tool denied first, then exactly the tools named, and the reads only where the request carries files (card TN1)", () => {
    const config = JSON.parse(opencodeConfig({ tools: ["shell"], files: true }));
    const permission = { ...DENY_FIRST, ...BASE, bash: "allow", shell: "allow" };
    expect(config).toEqual({ enabled_providers: ["opencode-go"], mcp: {}, permission, agent: { onebrowser: { mode: "primary", permission } } });
    expect(JSON.parse(opencodeConfig({ tools: ["shell"] })).permission).toEqual({ ...DENY_FIRST, bash: "allow", shell: "allow" });
    expect(JSON.parse(opencodeConfig({ tools: ["web"] })).permission).toEqual({ ...DENY_FIRST, webfetch: "allow", websearch: "allow" });
    expect(JSON.parse(opencodeConfig({ tools: ["none"], files: true })).permission).toEqual(DENY_FIRST);
    // The deny-all comes first: a later allow overrides it, so its place in the object matters.
    expect(Object.keys(config.permission)[0]).toBe("*");
    const of = (tools: string[]) => JSON.parse(opencodeConfig({ tools, files: true })).permission;
    expect(of(["subagents"])).toEqual({ ...DENY_FIRST, ...BASE, subagent: "allow", task: "allow" });
    expect(of(["web"])).toEqual({ ...DENY_FIRST, ...BASE, webfetch: "allow", websearch: "allow" });
    expect(of(["file edits"])).toEqual({ ...DENY_FIRST, ...BASE, edit: "allow", patch: "allow", "opencode_worktree_*": "allow" });
    expect(of(["automation"])).toEqual({ ...DENY_FIRST, ...BASE, "automation_*": "allow" });
    expect(of(["browse"])).toEqual({ ...DENY_FIRST, ...BASE, "browse_*": "allow" });
    expect(of(["shell", "web"])).toEqual({ ...DENY_FIRST, ...BASE, bash: "allow", shell: "allow", webfetch: "allow", websearch: "allow" });
  });

  it("never allows code mode, skills, questions or the program's session and MCP tools in a named list", () => {
    for (const tools of [["web"], ["shell"], ["subagents"], ["file edits"], ["automation"], ["browse"], ["shell", "subagents", "web", "file edits", "automation", "browse"], ["none"]]) {
      const permission = JSON.parse(opencodeConfig({ tools })).permission as Record<string, string>;
      expect(permission["*"]).toBe("deny");
      const allowed = Object.entries(permission).filter(([, v]) => v === "allow").map(([k]) => k);
      for (const never of ["execute", "question", "skill", "opencode_*", "opencode_session_move", "opencode_list_mcp_events"]) expect(allowed).not.toContain(never);
      expect(Object.values(permission).every((v) => v === "allow" || v === "deny")).toBe(true);
    }
  });

  it("has every tool on by default, and a request for any of them is accepted", () => {
    const labels = OPENCODE_TOOLS.map((t) => t.label);
    expect(labels).toEqual(["shell", "file edits", "subagents", "web", "automation", "browse"]);
    expect(OPENCODE_TOOLS.every((t) => t.default)).toBe(true);
    const doc = buildCatalog("opencode", { parallel: 2, readAt: new Date("2026-12-07T12:00:00Z"), codexHome: "/x", mcpNames: [], models: [{ id: MODEL, efforts: ["low"] }] });
    for (const label of labels) expect(checkRequest(request({ tools: [label] }), opencodeAdapter, doc)).toBeNull();
  });

  it("turns the shell off with the shell's names, and none off by a wildcard deny that no level overrides", () => {
    expect(JSON.parse(opencodeConfig({ tools: ["subagents", "web"] })).permission).not.toHaveProperty("shell");
    expect(JSON.parse(opencodeConfig({ tools: ["none"] }))).toEqual({ enabled_providers: ["opencode-go"], mcp: {}, permission: { "*": "deny" }, agent: { onebrowser: { mode: "primary", permission: { "*": "deny" } } } });
    // The level is an argument, not part of the config: the same deny goes with every level.
    for (const permission of ["plan", "build", "auto"]) expect(opencodeArgs({ ...base, tools: ["none"], permission })).toBeDefined();
    expect(opencodeAdapter.fixedEnv!({ ...base, tools: ["none"] })["OPENCODE_CONFIG_CONTENT"]).toContain('"*":"deny"');
  });

  it("sets the share, auto-update and project-config switches and carries no key", () => {
    const env = opencodeAdapter.fixedEnv!({ ...base });
    expect(env).toMatchObject({ OPENCODE_DISABLE_SHARE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" });
    expect(Object.values(env).join(" ")).not.toMatch(/key|token|secret/i);
  });

  it("does not move the program's database: its plan login is kept there", () => {
    expect(opencodeAdapter.fixedEnv!({ ...base })).not.toHaveProperty("OPENCODE_DB");
  });

  it("names every variant the plan's listing shows, and no model list of its own", () => {
    for (const name of ["none", "minimal", "thinking", "max"]) expect(OPENCODE_EFFORTS).toContain(name);
  });

  it("refuses a model that is not the plan's", () => {
    expect(opencodeAdapter.checkModel!("opencode/gpt-x")).toMatch(/leave the plan/);
    expect(opencodeAdapter.checkModel!("anthropic/claude-sonnet-5")).toMatch(/leave the plan/);
    expect(opencodeAdapter.checkModel!(MODEL)).toBeNull();
  });
});

describe("opencode's lines", () => {
  const feed = (lines: object[], clock?: () => number) => {
    const p = opencodeParser(clock);
    for (const l of lines) p.feed(JSON.stringify(l));
    return p.state();
  };

  it("reads the answer, the tools, the usage and the end of the turn", () => {
    const state = feed([stepStart, { type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: "ls" } } } }, finish("tool-calls"), stepStart, answer(ANSWER), finish("stop")]);
    expect(state).toMatchObject({ text: ANSWER, done: true, allowance: null, authRequired: false, failure: null });
    expect(state.usage).toEqual({ inputTokens: 200, outputTokens: 40, reasoningTokens: 10, cachedInputTokens: 80, cacheWrite: 18 });
    expect(state.trace.map((t) => t.kind)).toEqual(["tool_use", "tool_result", "message"]);
    expect(state.trace[0]).toMatchObject({ name: "bash", summary: "command: ls" });
  });

  it("is not done while the last step was a tool call", () => {
    expect(feed([answer("part"), finish("tool-calls")]).done).toBe(false);
  });

  it("reads the plan's limit as the allowance, with the reset it gives", () => {
    const now = Date.parse("2026-12-06T12:00:00Z");
    const state = feed([{ type: "error", error: { name: "APIError", data: { message: "monthly usage limit reached. It will reset in 2 days 3 hours 5 minutes. To continue using this model now, enable usage from your available balance" } } }], () => now);
    expect(state.allowance).toEqual({ until: new Date(now + (2 * 86_400 + 3 * 3_600 + 300) * 1000).toISOString() });
    expect(feed([{ type: "error", error: { name: "GoUsageLimitError", data: { message: "x" } } }]).allowance).toEqual({});
    expect(opencodeUntil("nothing here", 0)).toBeUndefined();
  });

  it("reads a missing or bad key as signed out, and another error as a failure", () => {
    expect(feed([{ type: "error", error: { name: "Unauthorized", data: { message: "invalid api key" } } }]).authRequired).toBe(true);
    const other = feed([{ type: "error", error: { name: "Boom", data: { message: "the model is down" } } }]);
    expect(other).toMatchObject({ authRequired: false, allowance: null });
    expect(other.failure).toContain("the model is down");
  });

  it("stops on a line that shows a provider other than the plan's, and not on the plan's own", () => {
    expect(feed([stepStart, { type: "step_start", part: { providerID: "opencode-go", modelID: "kimi-k2.6" } }]).stop).toBeNull();
    const off = feed([{ type: "step_start", sessionID: "s1", part: { providerID: "opencode", modelID: "gpt-x" } }]);
    expect(off.stop).toBe("off_plan");
    expect(off.failure).toContain('"opencode"');
    expect(feed([{ type: "text", model: { providerID: "openrouter" }, part: { text: "x" } }]).stop).toBe("off_plan");
  });

  it("reads v2.4.3's error line: an unrouted model is a missing login, and its session id is kept", () => {
    const parsed = feed([{ type: "error", sessionID: "ses_abc", error: { type: "provider.no-route", message: "Model unavailable: opencode-go/hy4-flash" } }]);
    expect(parsed.authRequired).toBe(true);
    expect(parsed.failure).toContain("Model unavailable");
    expect(parsed.session).toBe("ses_abc");
    expect(feed([{ type: "step_start", sessionID: "ses_one", part: { sessionID: "ses_one" } }, { type: "step_start", part: { sessionID: "ses_two" } }]).session).toBe("ses_one");
  });

  it("reads a v2.4.3 turn whole: tokens summed over steps, the last text, the cost field ignored", () => {
    const step = (reason: string, input: number) => ({ type: "step_finish", sessionID: "s1", part: { type: "step-finish", reason, cost: 0, tokens: { input, output: 10, reasoning: 0, cache: { read: 100, write: 0 } } } });
    const tool = { type: "tool_use", sessionID: "s1", part: { type: "tool", tool: "shell", state: { status: "completed", input: { command: "pwd" }, output: "/x" } } };
    const parsed = feed([stepStart, tool, step("tool-calls", 7000), stepStart, answer("done"), step("stop", 300)]);
    expect(parsed).toMatchObject({ text: "done", done: true, usage: { inputTokens: 7300, outputTokens: 20, cachedInputTokens: 200 }, stop: null, failure: null });
    expect(parsed.trace.map((t) => t.kind)).toEqual(["tool_use", "tool_result", "message"]);
  });

  it("stops the turn as allowance when a step reports a cost above 0, and not for a cost of 0", () => {
    const step = (cost: number) => ({ type: "step_finish", sessionID: "s1", part: { type: "step-finish", reason: "tool-calls", cost, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } });
    const billed = feed([stepStart, step(0), step(0.0004)]);
    expect(billed).toMatchObject({ stop: "overage", allowance: {}, failure: "the program reported a cost on this turn" });
    expect(feed([stepStart, step(0), step(0)])).toMatchObject({ stop: null, allowance: null, failure: null });
    // A cost on a line that is not a step finish is not read.
    expect(feed([{ type: "text", part: { text: "x", cost: 5 } }]).stop).toBeNull();
  });

  it("ignores lines that are not JSON", () => {
    const p = opencodeParser();
    p.feed("banner text");
    p.feed("");
    expect(p.state().trace).toEqual([]);
  });
});

describe("an opencode turn naming no model (contract §16, default_model)", () => {
  it("runs the configured default model with no variant, names it in by.model and says default", async () => {
    const r = rig();
    r.deps.defaultModel = (surface) => (surface === "opencode" ? MODEL : undefined);
    r.fake.scenario({ lines: [stepStart, answer(ANSWER), finish("stop")] });
    const result = ok(await runProgramTurn(r.deps, request({ model: undefined })));
    expect(result.by).toMatchObject({ surface: "opencode", model: MODEL, effort: null, default: true });
    // The model goes in the argv with no `#variant`.
    expect(r.fake.seen().argv).toEqual(expect.arrayContaining(["-m", MODEL]));
    expect(r.store.programTurns()[0]).toMatchObject({ model: MODEL, effort: null });
  });
  it("keeps the current answer where an effort is named with no model, and where no default_model is set", async () => {
    const withKey = rig();
    withKey.deps.defaultModel = () => MODEL;
    expect(failed(await runProgramTurn(withKey.deps, request({ model: undefined, effort: "high" })))).toMatchObject({ error: "invalid", detail: "opencode needs a model named" });
    const bare = rig();
    expect(failed(await runProgramTurn(bare.deps, request({ model: undefined })))).toMatchObject({ error: "invalid", detail: "opencode needs a model named" });
  });
  it("is not default where a model is named, and a default that the catalog does not hold is refused as any model is", async () => {
    const named = rig();
    named.deps.defaultModel = () => "opencode-go/glm-5.2";
    named.fake.scenario({ lines: [stepStart, answer(ANSWER), finish("stop")] });
    const result = ok(await runProgramTurn(named.deps, request({ model: MODEL })));
    expect(result.by.model).toBe(MODEL);
    expect(result.by.default).toBeUndefined();
    const off = rig();
    off.deps.defaultModel = () => "opencode-go/not-in-catalog";
    expect(failed(await runProgramTurn(off.deps, request({ model: undefined })))).toMatchObject({ error: "invalid" });
  });
});

describe("an opencode turn", () => {
  it("answers with the program's text, in a fresh folder, with only the allowlisted environment and the turn's own config", async () => {
    const r = rig();
    r.fake.scenario({ lines: [stepStart, answer(ANSWER), finish("stop")] });
    const result = ok(await runProgramTurn(r.deps, request({ effort: "high", permission: "build" })));
    expect(result.text).toBe(ANSWER);
    expect(result.by).toMatchObject({ surface: "opencode", model: MODEL, effort: "high", permissions: "build" });
    const seen = r.fake.seen();
    expect(seen.prompt).toBe(PROMPT);
    expect(seen.argv).toEqual(expect.arrayContaining(["run", "--format", "json", "--standalone", "--agent", "build", "-m", `${MODEL}#high`]));
    expect(seen.envNames).toEqual(expect.arrayContaining(["OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_SHARE", "OPENCODE_DISABLE_PROJECT_CONFIG"]));
    expect(seen.envNames).not.toContain("OPENCODE_API_KEY");
    expect(seen.envNames).not.toContain("OPENAI_API_KEY");
    expect(seen.envNames).not.toContain("ANTHROPIC_API_KEY");
    expect(JSON.stringify(r.events)).not.toContain(KEY);
    expect(JSON.stringify(r.events)).not.toContain(ANSWER);
    result.cleanup();
  });

  it("deletes the session the turn made, with the turn's environment and folder, once it has ended", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ ...stepStart, sessionID: "ses_made" }, answer(ANSWER), finish("stop")] });
    const result = ok(await runProgramTurn(r.deps, request()));
    expect(r.cleaned).toHaveLength(1);
    expect(r.cleaned[0]).toMatchObject({ command: r.fake.bin, args: ["session", "delete", "ses_made", "--standalone"] });
    expect(r.cleaned[0]!.envNames).toContain("OPENCODE_CONFIG_CONTENT");
    expect(r.cleaned[0]!.envNames).not.toContain("OPENCODE_API_KEY");
    result.cleanup();
  });

  it("answers the turn even when the cleanup fails", async () => {
    const r = rig();
    r.deps.runCleanup = async () => {
      throw new Error("no server");
    };
    r.fake.scenario({ lines: [{ ...stepStart, sessionID: "ses_made" }, answer(ANSWER), finish("stop")] });
    ok(await runProgramTurn(r.deps, request())).cleanup();
  });

  it("takes none, alone, and refuses it with another tool, before anything starts", async () => {
    const r = rig();
    r.fake.scenario({ lines: [stepStart, answer(ANSWER), finish("stop")] });
    ok(await runProgramTurn(r.deps, request({ tools: ["none"] }))).cleanup();
    expect(r.fake.runs()).toBe(1);
    const clash = failed(await runProgramTurn(r.deps, request({ tools: ["none", "web"], requestId: "oc-3" })));
    expect(clash).toMatchObject({ error: "invalid" });
    expect(clash.detail).toMatch(/cannot be combined/);
    expect(r.fake.runs()).toBe(1);
  });

  it("refuses, before anything starts, a model off the plan, no model, an unknown tool and a clashing request", async () => {
    const r = rig();
    for (const bad of [{ model: "opencode/gpt-x" }, { model: undefined }, { tools: ["teleport"] }, { model: "opencode-go/not-listed" }, { effort: "ultra" }, { permission: "yolo" }]) {
      expect(failed(await runProgramTurn(r.deps, request(bad as Partial<ProgramRequest>)))).toMatchObject({ error: "invalid" });
    }
    expect(r.fake.runs()).toBe(0);
  });

  it("answers allowance when the plan is out, and keeps that for the next ask", async () => {
    const r = rig();
    r.fake.scenario({ lines: [stepStart, { type: "error", error: { name: "GoUsageLimitError", data: { message: "weekly usage limit reached. It will reset in 3 hours" } } }], code: 1 });
    const result = failed(await runProgramTurn(r.deps, request()));
    expect(result).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect((result as { until?: string }).until).toBeTruthy();
    const again = failed(await runProgramTurn(r.deps, request({ requestId: "oc-2" })));
    expect(again).toMatchObject({ kind: "allowance" });
    expect(r.fake.runs()).toBe(1);
  });

  it("kills the turn and answers allowance, with the cost words, when a step reports a cost", async () => {
    const r = rig();
    const billedStep = { type: "step_finish", sessionID: "ses_billed", part: { type: "step-finish", reason: "tool-calls", cost: 0.02, tokens: { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } };
    r.fake.scenario({ lines: [{ ...stepStart, sessionID: "ses_billed" }, billedStep, answer(ANSWER)], code: "hang" });
    const result = failed(await runProgramTurn(r.deps, request({ deadlineMs: Date.now() + 30_000 })));
    expect(result).toMatchObject({ error: "unavailable", kind: "allowance", detail: "the program reported a cost on this turn" });
    expect(r.events.some((e) => e.type === "program.stopped" && e.msg.includes("overage"))).toBe(true);
    // Only the session this turn's own stream named is deleted, by that id.
    expect(r.cleaned.map((c) => c.args)).toEqual([["session", "delete", "ses_billed", "--standalone"]]);
  });

  it("kills the turn and answers invalid when a line shows another provider, and never says allowance for it", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ type: "step_start", part: { providerID: "opencode", modelID: "gpt-x" } }, answer(ANSWER)], code: "hang" });
    const result = failed(await runProgramTurn(r.deps, request({ deadlineMs: Date.now() + 30_000 })));
    expect(result).toMatchObject({ error: "invalid", kind: "off_plan" });
    expect(result.detail).toContain("opencode");
    expect(r.events.some((e) => e.type === "program.stopped" && e.msg.includes("off_plan"))).toBe(true);
    expect(r.store.programSurface("opencode")?.allowanceOut ?? false).toBe(false);
  });

  it("answers auth_required when the program says it has no key", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ type: "error", error: { name: "Unauthorized", data: { message: "invalid api key" } } }], code: 1 });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "auth_required" });
  });
});

describe("opencode's catalog", () => {
  const at = new Date("2026-12-06T12:00:00Z");
  it("offers none as a tool of its own that is not on by default, with a does that says what it measured to", () => {
    const doc = buildCatalog("opencode", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
    expect(doc.tools.find((t) => t.label === "none")).toMatchObject({ default: false, does: expect.stringContaining("no tools at all") });
    expect(doc.tools.filter((t) => t.default).map((t) => t.label)).toEqual(["shell", "file edits", "subagents", "web", "automation", "browse"]);
  });
  it("lists no model of its own (the owner's config names them), every tool on by default", () => {
    const doc = buildCatalog("opencode", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
    expect(doc).toMatchObject({ site: "opencode", provider: "opencode", permissions: ["plan", "build", "auto"], levels: {} });
    expect(doc.models).toEqual([]);
    expect(doc.tools.filter((t) => t.default).map((t) => t.label)).toEqual(["shell", "file edits", "subagents", "web", "automation", "browse"]);
    expect(doc.tools.find((t) => t.label === "automation")).toMatchObject({ default: true });
  });
  it("accepts none, thinking and minimal where a model lists them, and nowhere else", () => {
    const held = { models: [{ id: MODEL, efforts: ["none", "thinking"] }, { id: "opencode-go/muse", efforts: ["minimal", "low"] }], tools: [] };
    const asks = (model: string, effort: string) => checkRequest(request({ model, effort }), opencodeAdapter, held);
    expect(asks(MODEL, "none")).toBeNull();
    expect(asks(MODEL, "thinking")).toBeNull();
    expect(asks("opencode-go/muse", "minimal")).toBeNull();
    expect(asks("opencode-go/muse", "none")).toMatch(/has no effort "none"/);
    expect(asks(MODEL, "high")).toMatch(/has no effort "high"/);
  });
  it("takes the owner's own list, with each model's efforts, and holds a level against it", () => {
    const doc = buildCatalog("opencode", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [], models: [{ id: MODEL, efforts: ["low", "high"] }], levels: { "1": { model: MODEL, effort: "low" }, "2": { model: MODEL, effort: "max" } } });
    expect(doc.models).toEqual([{ id: MODEL, label: MODEL, efforts: ["low", "high"], provider: "moonshot" }]);
    expect(Object.keys(doc.levels)).toEqual(["1"]);
  });
});

describe("opencode's login look", () => {
  const look = opencodeAdapter.loginCheck!;
  it("is the local model listing for the plan's provider, with no request", () => {
    expect(look.args).toEqual(["models", "--standalone"]);
  });
  it("reads the plan's provider in the listing as signed in, and its absence as signed out", () => {
    expect(look.signedIn("opencode-go/hy4-flash\nopencode-go/glm-5.3\n", "", 0)).toBe(true);
    // v2.4.3 lists every provider: the Zen ones are there signed out too.
    expect(look.signedIn("opencode/big-pickle\nopencode/gpt-x\n", "", 0)).toBe(false);
    // Card OC1: a listing with no model line at all is the stall (or a dead line), not a sign-out: not known.
    expect(look.signedIn("", "", 0)).toBeNull();
    expect(look.signedIn("\n", "", 0)).toBeNull();
    expect(look.signedIn("", "Unable to connect. Is the computer able to access the url?", 0)).toBeNull();
    // Other providers listed without the plan's, on any one of them, is the sign-out.
    expect(look.signedIn("anthropic/claude-x\n", "", 0)).toBe(false);
    // A failed exit is not known whatever it printed.
    expect(look.signedIn("opencode/big-pickle\n", "boom", 1)).toBeNull();
  });
  it("says nothing when the look itself failed", () => {
    expect(look.signedIn("", "segfault", 139)).toBeNull();
    expect(look.signedIn("", "", null)).toBeNull();
  });
});

describe("an opencode turn that is to leave nothing (contract program-seats §37)", () => {
  const LOG = "OpenCode's log file";
  const lines = [{ ...stepStart, sessionID: "ses_made" }, answer(ANSWER), finish("stop")];
  const turn = async (says: () => Promise<unknown>, over: Partial<ProgramRequest> = {}, scenario: object[] = lines) => {
    const r = rig();
    const ran: string[][] = [];
    r.deps.runCleanup = async (_command, args) => (ran.push(args), says());
    r.fake.scenario({ lines: scenario });
    const kept = new Kept(300);
    const result = await runProgramTurn(r.deps, request({ keep: false, kept, ...over }));
    if (result.ok) result.cleanup();
    return { r, ran, kept: kept.list(), result };
  };

  it("removes the conversation by its id and names the log file alone", async () => {
    const { r, ran, kept } = await turn(async () => ({ code: 0 }));
    expect(ran).toEqual([["session", "delete", "ses_made", "--standalone"]]);
    expect(kept.map((k) => k.what)).toEqual([LOG]);
    expect(r.store.unkeptTurns()).toEqual([]);
  });

  it("gives the answer all the same where that fails or takes too long, names it without an id or a path, and leaves the turn marked", async () => {
    for (const [says, why] of [[async () => ({ code: 1 }), /couldn't be removed/], [async () => { throw new Error("no server"); }, /couldn't be removed/], [() => new Promise(() => undefined), /took too long/]] as const) {
      const { r, kept, result } = await turn(says as () => Promise<unknown>);
      expect(result).toMatchObject({ ok: true, text: ANSWER });
      expect(kept.map((k) => k.what)).toEqual(["OpenCode's own copy of the conversation", LOG]);
      expect(kept[0]!.why).toMatch(why);
      expect(JSON.stringify(kept)).not.toMatch(/ses_|[/~]/);
      expect(r.store.unkeptTurns()).toMatchObject([{ surface: "opencode", way: "program", session: "ses_made" }]);
    }
  });

  it("says so where the program ended without naming a conversation, and runs nothing", async () => {
    const { ran, kept, result } = await turn(async () => ({ code: 0 }), {}, []);
    expect(result.ok).toBe(false);
    expect(ran).toEqual([]);
    expect(kept.map((k) => k.what)).toEqual(["OpenCode's own copy of the conversation, if it made one", LOG]);
  });

  it("holds an ending for its time in all, whatever number of turns a request took", async () => {
    const kept = new Kept(200);
    const from = performance.now();
    expect(await kept.within(() => new Promise(() => undefined))).toBe("slow");
    let started = false;
    expect(await kept.within(async () => (started = true))).toBe("slow");
    expect(started).toBe(false);
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(REMOVE_MS).toBe(10_000);
  });
});
