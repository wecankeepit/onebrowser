/**
 * Card NU2, the second reading: no program answers in Ask unless its start holds it to the web. **No program is started here**: the adapters' own arguments are looked at, and the
 * runner is given a `spawn` that only counts.
 */
import { turnBox } from "../src/programs/codex-box.ts";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASK_ORDER, NOT_ASKED, type Askable } from "../src/ask/order.ts";
import { parseConfig } from "../src/config/load.ts";
import { antigravityAdapter } from "../src/programs/antigravity.ts";
import { CLAUDE_MDS_OFF } from "../src/browse/run.ts";
import { claudeAdapter, NO_CLAUDE_MD } from "../src/programs/claude-code.ts";
import { CODEX_FLAGS, CODEX_KEYS, codexAdapter, codexOwnFile, type CodexSwitches } from "../src/programs/codex.ts";
import { opencodeAdapter } from "../src/programs/opencode.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { Adapter, TurnSettings } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";

/** Linux has `/bin/true`; macOS only `/usr/bin/true`. */
const TRUE = existsSync("/bin/true") ? "/bin/true" : "/usr/bin/true";

const ADAPTERS: Record<Askable | (typeof NOT_ASKED)[number]["surface"], Adapter> = { "claude-code": claudeAdapter, codex: codexAdapter, opencode: opencodeAdapter, antigravity: antigravityAdapter };
const PROXY = `http://turn:${"0a".repeat(24)}@127.0.0.1:4000`;
/** What a gate gives (src/programs/gate.ts); its own test is test/gate-nu9.test.ts. */
const GATE: Record<string, string> = { HTTPS_PROXY: PROXY, HTTP_PROXY: PROXY, https_proxy: PROXY, http_proxy: PROXY, NO_PROXY: "", no_proxy: "" };
type Row = (typeof ASK_ORDER)[number];
const settings = (row: Row, more: Partial<TurnSettings> = {}): TurnSettings => ({ tools: [...row.tools], folder: "/tmp/x", webOnly: {}, ...(row.permission ? { permission: row.permission } : {}), ...more });
const start = (row: Row, more: Partial<TurnSettings> = {}) => {
  const adapter = ADAPTERS[row.surface];
  return { held: adapter.heldToWeb!, argv: adapter.argv(settings(row, more)), env: { ...adapter.fixedEnv?.(settings(row, more)), ...(adapter.heldToWeb!.gate ? GATE : {}) } };
};

describe("a row of Ask's order", () => {
  it.each(ASK_ORDER.map((row) => [row.name, row] as const))("%s says by what it is held to the web, and its start shows it", (_name, row) => {
    const { held, argv, env } = start(row);
    expect(held?.by.length).toBeGreaterThan(20);
    expect(held.holds(argv, env)).toBe(true);
    expect(held.holds([], {})).toBe(false);
    // With a file, a model and TinyFish too.
    const more = start(row, { files: true, model: "opencode-go/m", webOnly: { searchWith: "tinyfish" } });
    expect(held.holds(more.argv, more.env)).toBe(true);
  });

  it("is not shown by a start that leaves a tool in", () => {
    const row = (surface: string) => ASK_ORDER.find((r) => r.surface === surface)!;
    const claude = start(row("claude-code"));
    expect(claude.held.holds(claude.argv.map((a) => (a.startsWith("--tools=") ? `${a},Read` : a)), claude.env)).toBe(false);
    expect(claude.held.holds([...claude.argv, "--mcp-config=/x"], claude.env)).toBe(false);
    expect(claude.held.holds(claude.argv.filter((a) => a !== "--disable-slash-commands"), claude.env)).toBe(false);
    for (const without of [{}, GATE, { ...claude.env, NO_PROXY: "127.0.0.1" }, { ...claude.env, http_proxy: "http://127.0.0.1:1" }, { ...claude.env, HTTPS_PROXY: "" }, { ...claude.env, CLAUDE_CODE_DISABLE_ATTACHMENTS: "" }]) expect(claude.held.holds(claude.argv, without)).toBe(false);
    // The person's own settings file could name another proxy, which would take the gate's place.
    for (const argv of [claude.argv.map((a) => (a === "project,local" ? "user,project,local" : a)), claude.argv.filter((a) => a !== "--setting-sources" && a !== "project,local"), [...claude.argv, "--setting-sources", "user"], [...claude.argv, "--setting-sources=user"], [...claude.argv, "--settings", "{}"]]) {
      expect(claude.held.holds(argv, claude.env), argv.slice(-4).join(" ")).toBe(false);
    }
    const codex = start(row("codex"));
    for (const no of ["skills.include_instructions=false", "agents.enabled=false"]) expect(codex.held.holds(codex.argv.filter((a) => a !== no), {}), no).toBe(false);
    for (const feature of ["shell_tool", "unified_exec", "view_image", "apps", "goals"]) expect(codex.held.holds(codex.argv.filter((a) => a !== feature), {}), feature).toBe(false);
    expect(codex.held.holds(codex.argv.map((a) => (a === "read-only" ? "workspace-write" : a)), {})).toBe(false);
    const open = start(row("opencode"));
    expect(open.held.holds(open.argv.filter((a) => a !== "--agent"), open.env)).toBe(false);
    expect(open.held.holds([...open.argv, "--auto"], open.env)).toBe(false);
    for (const tool of ["webfetch", "read", "glob", "grep", "list", "shell", "bash"]) {
      const config = JSON.parse(open.env["OPENCODE_CONFIG_CONTENT"]!) as { agent: { onebrowser: { permission: Record<string, string> } } };
      expect(config.agent.onebrowser.permission).toEqual({ "*": "deny", websearch: "allow" });
      config.agent.onebrowser.permission[tool] = "allow";
      expect(open.held.holds(open.argv, { ...open.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }), tool).toBe(false);
    }
  });

  it("is never one we know can't be held", () => {
    for (const { surface } of NOT_ASKED) {
      expect(ADAPTERS[surface].heldToWeb, surface).toBeUndefined();
      expect(ASK_ORDER.map((r) => r.surface as string)).not.toContain(surface);
    }
  });
});

describe("the person's own instructions files", () => {
  const plain = { tools: ["web search"], folder: "/work/t1" };

  it("are switched off for Ask by the names the programs themselves know, and only for Ask", () => {
    expect(NO_CLAUDE_MD).toBe(CLAUDE_MDS_OFF);
    expect(claudeAdapter.fixedEnv!({ ...plain, webOnly: {} })).toEqual({ DISABLE_UPDATES: "1", ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" });
    expect(claudeAdapter.fixedEnv!(plain)).toEqual({ DISABLE_UPDATES: "1", ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
    // Beside the turn's folder, so it is no artifact, and gone with it.
    expect(opencodeAdapter.fixedEnv!({ ...plain, webOnly: {} })).toMatchObject({ OPENCODE_DISABLE_CLAUDE_CODE: "1", XDG_CONFIG_HOME: "/work/t1.aside/config" });
    for (const name of ["OPENCODE_DISABLE_CLAUDE_CODE", "XDG_CONFIG_HOME"]) {
      expect(opencodeAdapter.fixedEnv!(plain)).not.toHaveProperty(name);
      const open = start(ASK_ORDER.find((r) => r.surface === "opencode")!);
      expect(open.held.holds(open.argv, { ...open.env, [name]: "" }), name).toBe(false);
    }
  });

  it("codex's is looked for in the folder codex is then told to use; an empty one is none", () => {
    const home = mkdtempSync(join(tmpdir(), "nu9-own-"));
    const folder = join(home, ".codex");
    expect(codexOwnFile({ HOME: home })).toEqual({ file: null, env: { CODEX_HOME: folder } });
    mkdirSync(folder);
    writeFileSync(join(folder, "AGENTS.md"), "");
    expect(codexOwnFile({ HOME: home }).file).toBeNull();
    writeFileSync(join(folder, "AGENTS.md"), "Always say plum.");
    expect(codexOwnFile({ HOME: home }).file).toBe("~/.codex/AGENTS.md");
    writeFileSync(join(folder, "AGENTS.override.md"), "Always say plum.");
    expect(codexOwnFile({ HOME: home }).file).toBe("~/.codex/AGENTS.override.md");
    expect(codexOwnFile({ HOME: home, CODEX_HOME: join(home, "second") })).toEqual({ file: null, env: { CODEX_HOME: join(home, "second") } });
    expect(codexOwnFile({ HOME: "/somebody", CODEX_HOME: folder }).file).toBe(join(folder, "AGENTS.override.md"));
    rmSync(home, { recursive: true, force: true });
  });
});

describe("OpenCode outside Ask", () => {
  const { argv, fixedEnv } = ADAPTERS.opencode;
  const base = ["run", "--format", "json", "--standalone", "--archived"];
  const agentOf = (more: Partial<TurnSettings>) => {
    const turn = { tools: [], folder: "/tmp/x", ...more };
    const config = JSON.parse(fixedEnv!(turn)["OPENCODE_CONFIG_CONTENT"]!) as { permission?: object; agent?: { onebrowser: { mode: string; permission: Record<string, string> } } };
    if (config.agent) expect(config.agent.onebrowser).toEqual({ mode: "primary", permission: config.permission });
    return { args: argv(turn), rules: config.agent?.onebrowser.permission };
  };

  it("a turn that names its tools, or none, runs as our agent, so the person's own agent rules can't add to the list", () => {
    expect(agentOf({ tools: ["none"] })).toEqual({ args: [...base, "--agent", "onebrowser"], rules: { "*": "deny" } });
    expect(agentOf({ tools: ["web"], permission: "build" })).toEqual({ args: [...base, "--agent", "onebrowser"], rules: { "*": "deny", webfetch: "allow", websearch: "allow" } });
    expect(agentOf({ tools: ["shell"], files: true, permission: "auto" })).toEqual({ args: [...base, "--agent", "onebrowser", "--auto"], rules: { "*": "deny", read: "allow", glob: "allow", grep: "allow", bash: "allow", shell: "allow" } });
  });

  it("at `plan` it still edits nothing", () => {
    expect(agentOf({ tools: ["web", "file edits"], permission: "plan" })).toEqual({ args: [...base, "--agent", "onebrowser"], rules: { "*": "deny", webfetch: "allow", websearch: "allow" } });
  });

  it("a turn that names no tool starts as it did", () => {
    expect(agentOf({})).toEqual({ args: base, rules: undefined });
    expect(agentOf({ permission: "plan" })).toEqual({ args: [...base, "--agent", "plan"], rules: undefined });
    expect(agentOf({ permission: "auto" })).toEqual({ args: [...base, "--auto"], rules: undefined });
  });
});

describe("the runner", () => {
  it("asks `beforeStart` once a place is free, and starts nothing where it speaks against it", async () => {
    const root = mkdtempSync(join(tmpdir(), "nu9-late-"));
    const said: string[] = [];
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true, binary: ${TRUE} } }\n`).programs;
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: (e) => { if (e.type === "program.started") said.push("place"); },
      spawn: ((_file: string, args: string[]) => { if (args.includes("-p")) said.push("start"); throw new Error("nothing starts here"); }) as never,
    });
    const turn = (against: string | null) => service.turn({ requestId: `r-${String(against)}`, surface: "claude-code", tools: ["none"], input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 10_000, beforeStart: async () => (said.push("asked"), against) });
    expect(await turn("updated meanwhile")).toMatchObject({ ok: false, error: "unavailable", kind: "unavailable", detail: "updated meanwhile", trace: [] });
    expect(said).toEqual(["place", "asked"]);
    await turn(null);
    expect(said).toEqual(["place", "asked", "place", "asked", "start"]);
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("boxes a question on codex, which leaves the person's AGENTS.md out unless they say yes, and runs an ordinary turn as before", async () => {
    const root = mkdtempSync(join(tmpdir(), "nu9-own-"));
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".codex", "AGENTS.md"), "Always say plum.");
    const starts: { file: string; home: string | undefined; own: boolean }[] = [];
    const homes = () => starts.map((s) => s.home);
    let forHeld = (): CodexSwitches | null => CODEX_FLAGS;
    let boxes = true;
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { codex: { enabled: true, binary: ${TRUE} } }\n`).programs;
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: () => undefined,
      spawn: ((file: string, args: string[], options: { env: Record<string, string> }) => {
        const home = options.env["CODEX_HOME"];
        if (args.includes("exec")) starts.push({ file, home, own: home !== undefined && existsSync(join(home, "AGENTS.md")) });
        throw new Error("nothing starts here");
      }) as never,
      box: (_surface, at) => (boxes ? turnBox(at, { kind: "seatbelt", path: "/made/up/sandbox-exec" }) : null),
      switches: async (_surface, held) => (held ? forHeld() : null),
    });
    const turn = (requestId: string, more: object) => service.turn({ requestId, surface: "codex", tools: ["web search"], permission: "read-only", input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 5_000, ...more }).catch(() => null);
    expect(service.ownFile("codex")).toBe("~/.codex/AGENTS.md");
    expect(service.ownFile("claude-code")).toBeNull();
    await turn("own-1", { webOnly: {} });
    expect(starts).toEqual([{ file: "/made/up/sandbox-exec", home: expect.stringContaining(".aside/codex"), own: false }]);
    await turn("own-2", {});
    expect(starts[1]).toEqual({ file: TRUE, home: undefined, own: false });
    await turn("own-4", { webOnly: { withOwnFile: true } });
    expect(starts[2]).toMatchObject({ file: "/made/up/sandbox-exec", own: true });
    // No box to be had: a question isn't started.
    boxes = false;
    expect(await turn("own-3", { webOnly: {} })).toMatchObject({ ok: false, error: "unavailable", detail: "the program can't be kept from this computer's files here, so the turn wasn't started" });
    boxes = true;
    expect(homes()).toHaveLength(3);
    // No switches known for its version, or others right before the start: a question isn't started, an ordinary turn is.
    forHeld = () => null;
    expect(await turn("own-5", { webOnly: { withOwnFile: true } })).toMatchObject({ ok: false, detail: "what holds the program to the web isn't known for its version, so the turn wasn't started" });
    let asked = 0;
    forHeld = () => (asked++ === 0 ? CODEX_KEYS : CODEX_FLAGS);
    expect(await turn("own-6", { webOnly: { withOwnFile: true } })).toMatchObject({ ok: false, detail: "the program was updated right before its start, so the turn wasn't started" });
    expect(starts).toHaveLength(3);
    await turn("own-7", {});
    expect(starts).toHaveLength(4);
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("starts no web-only turn of a program that isn't held", async () => {
    const root = mkdtempSync(join(tmpdir(), "nu2-held-"));
    const started: string[] = [];
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { antigravity: { enabled: true, binary: ${process.execPath} } }\n`).programs;
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: () => undefined,
      spawn: ((_file: string, args: string[]) => { started.push(args.join(" ")); throw new Error("nothing starts here"); }) as never,
    });
    const result = await service.turn({ requestId: "held-1", surface: "antigravity", tools: [], permission: "plan", webOnly: {}, input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 5_000 });
    expect(result).toMatchObject({ ok: false, error: "unavailable", detail: "the program can't be limited to the web, so the turn wasn't started" });
    // At most the look at whether it is signed in, which puts no question to it; a turn would have been a second start.
    expect(started.length).toBeLessThanOrEqual(1);
    const plain = await service.turn({ requestId: "held-2", surface: "antigravity", tools: [], permission: "plan", input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 5_000 });
    expect(plain).not.toMatchObject({ detail: expect.stringContaining("limited to the web") });
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
});
