/**
 * Every start of `claude` carries the variables of src/claude-env.ts, and what that drops is said at the flags (26 December 2026). No program is started here.
 * The seat's start is also run through its runner in test/seat-turn.test.ts, and a whole program turn in test/programs-claude.test.ts.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { SpawnOptions } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { BrowseRunner, browseEnv, CHROME_WORDS, type BrowseRequest } from "../src/browse/run.ts";
import { MENTIONS_STAY_TEXT } from "../src/claude-env.ts";
import { browseSchema } from "../src/config/schema.ts";
import { claudeAdapter, claudeArgs, PLAN_WORDS } from "../src/programs/claude-code.ts";

const VARIABLE = "CLAUDE_CODE_DISABLE_ATTACHMENTS";
const before = process.env[VARIABLE];
afterEach(() => {
  if (before === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = before;
});

describe("the variable", () => {
  it("is put on over whatever the daemon inherited", () => {
    expect(MENTIONS_STAY_TEXT).toEqual({ [VARIABLE]: "1" });
    expect(browseEnv({ [VARIABLE]: "0" })[VARIABLE]).toBe("1");
    expect(claudeAdapter.fixedEnv!({ tools: [], folder: "/x" })).toEqual({ DISABLE_UPDATES: "1", [VARIABLE]: "1", ENABLE_TOOL_SEARCH: "false" });
  });

  for (const mode of ["search", "answer", undefined] as const) {
    it(`is on the ${mode ?? "browse"} call's start`, async () => {
      process.env[VARIABLE] = "0";
      const starts: { args: string[]; options: SpawnOptions }[] = [];
      const config = browseSchema.parse({ devices: ["0b5e0000-0000-4000-8000-00000000b001"], effort: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-haiku-5-5" }])) });
      const runner = new BrowseRunner({
        config: () => config,
        spawn: (_command, args, options) => {
          starts.push({ args, options });
          throw new Error("no program in a test");
        },
        deps: { record: () => {}, appendPacerHistory: () => {}, noteBrowseDevice: () => {}, noteTabsLeft: () => {} },
      });
      await runner.run({ ...(mode ? { mode } : {}), effort: 1, prompt: "x", maxSteps: 2, timeoutMs: 5_000 } as BrowseRequest)!.catch(() => undefined);
      expect(starts).toHaveLength(1);
      expect(starts[0]!.options.env![VARIABLE]).toBe("1");
      // Only a call that drives Chrome is told its tools' names; an answer call runs no command or skill by its first word.
      expect(starts[0]!.args.includes(CHROME_WORDS)).toBe(mode === undefined);
      expect(starts[0]!.args.includes("--disable-slash-commands")).toBe(mode === "answer");
    });
  }
});

describe("what the variable drops is said at the flags", () => {
  it("names Chrome's tools in full, for a call to load", () => {
    for (const tool of ["list_connected_browsers", "select_browser", "tabs_context_mcp", "tabs_close_mcp", "navigate", "find", "computer", "javascript_tool", "file_upload"]) {
      expect(CHROME_WORDS).toContain(`mcp__claude-in-chrome__${tool}`);
    }
    expect(CHROME_WORDS).not.toContain("browser_batch");
  });

  it("gives plan mode its instruction, and no other turn", () => {
    const planned = claudeArgs({ tools: [], permission: "plan", folder: "/x" });
    expect(planned[planned.indexOf("--append-system-prompt") + 1]).toBe(PLAN_WORDS);
    expect(planned[planned.indexOf("--permission-mode") + 1]).toBe("plan");
    for (const permission of [undefined, "acceptEdits", "bypassPermissions"]) {
      expect(claudeArgs({ tools: [], ...(permission ? { permission } : {}), folder: "/x" })).not.toContain("--append-system-prompt");
    }
  });
});

describe("no start without it", () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|mjs|js|sh)$/.test(entry.name) ? [join(dir, entry.name)] : []));
  const WORDS = /browseArgs\(|claudeArgs\(|claudeAdapter\.argv\(|claudeBinary\(|--no-session-persistence|--permission-prompts|"--input-format"|--output-format/;

  it("claude is started in these files and no other: a new start sets the variable, then is named here", () => {
    const found = [...sources("src"), ...sources("scripts")].filter((file) => WORDS.test(readFileSync(file, "utf8"))).sort();
    expect(found).toEqual(["scripts/first-line.mjs", "scripts/tools-offered.ts", "src/browse/run.ts", "src/browse/stream.ts", "src/programs/claude-code.ts", "src/programs/claude-gate-look.ts", "src/programs/update-runtime.ts", "src/seats/turn.ts"]);
    // The measuring script starts a turn with the adapter's own variables; the updater asks `update` and `--version` only, which take no prompt.
    expect(readFileSync("src/programs/claude-gate-look.ts", "utf8")).toContain("...claudeAdapter.fixedEnv!(settings), ...deps.start?.env, ...gate");
    expect(readFileSync("scripts/tools-offered.ts", "utf8")).toContain("...claudeAdapter.fixedEnv!(settings)");
    expect(readFileSync("src/programs/update-runtime.ts", "utf8")).not.toMatch(/"-p"|"--print"|stdin\.(write|end)/);
  });

  it("every spawn with claude's arguments hands it the variable", () => {
    const spawns = ["src/browse/run.ts", "src/seats/turn.ts"].flatMap((file) => readFileSync(file, "utf8").split("\n").filter((line) => /spawn\w*\(.*browseArgs\(/.test(line)));
    // A search or answer call's arguments and environment are looked at before its start, so they stand on lines of their own.
    const run = readFileSync("src/browse/run.ts", "utf8");
    expect(run).toContain("const env = { ...browseEnv(), ...gate?.env };");
    expect(run.match(/#spawn\(/g)).toHaveLength(2);
    expect(run).toContain("this.#spawn(binary, argv, { cwd, env,");
    expect(spawns).toHaveLength(2);
    for (const line of spawns) expect(line).toMatch(/env: (\{ \.\.\.)?(browseEnv\(\)|process\.env, \.\.\.MENTIONS_STAY_TEXT)/);
  });
});
