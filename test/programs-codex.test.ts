/**
 * Program seats, commit 3 (plan 09565ab): the `codex` adapter, against a fake `codex` replaying JSONL. No real program, no
 * account, no network. The event names and wording are read from help and strings and are the fake's too: a real turn
 * must show them right before the surface is armed.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { CODEX_EFFORTS, CODEX_FLAGS, CODEX_KEYS, CODEX_PERMISSIONS, CODEX_TOOLS, codexAdapter, codexArgs, codexParser, codexUntil } from "../src/programs/codex.ts";
import { Kept } from "../src/programs/keep.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const KEY = "sentinel-api-key-value";
const PROMPT = "UNIQUE-CODEX-PROMPT-5530 list the files";
const ANSWER = "UNIQUE-CODEX-ANSWER-9912";

const started = { type: "thread.started", thread_id: "t1" };
const message = (text: string) => ({ type: "item.completed", item: { id: "i1", type: "agent_message", text } });
const completed = { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 9, output_tokens: 20, reasoning_output_tokens: 7 } };

function rig(catalog?: TurnDeps["catalog"]) {
  const store = new Store(":memory:");
  const fake = makeFake("fake-codex");
  const events: { level: string; type: string; msg: string }[] = [];
  const root = mkdtempSync(join(tmpdir(), "prog-work-"));
  const deps: TurnDeps = {
    store,
    pool: new ProgramPool({ pressure: () => 1 }),
    root,
    env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"], OPENAI_API_KEY: KEY, CODEX_API_KEY: KEY, CODEX_HOME: "/cfg/codex", ANTHROPIC_API_KEY: KEY }),
    adapter: (s) => (s === "codex" ? codexAdapter : undefined),
    binary: () => fake.bin,
    catalog: catalog ?? (() => ({ models: [{ id: "gpt-6-luna", efforts: ["low", "medium", "high", "xhigh", "max"] }, { id: "gpt-6.2-sol", efforts: [...CODEX_EFFORTS.slice(1)] }], tools: [...CODEX_TOOLS.map((t) => ({ label: t.label })), { label: "none" }] })),
    record: (e) => events.push(e),
  };
  return { store, fake, events, root, deps };
}
const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "cx-1", surface: "codex", tools: [], input: [{ role: "user", content: PROMPT }], files: [], ...extra });
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};

describe("codex's arguments", () => {
  const base = { tools: [] as string[], folder: "/work/turn" };

  it("starts clean, outside the shared server, with the prompt on stdin and none in the arguments", () => {
    const args = codexArgs(base);
    expect(args.slice(0, 2)).toEqual(["--no-daemon", "exec"]);
    expect(args).toEqual(expect.arrayContaining(["--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-C", "/work/turn"]));
    expect(args.at(-1)).toBe("-");
  });

  it("passes the model and the effort", () => {
    expect(codexArgs({ ...base, model: "gpt-6-luna", effort: "max" }).join(" ")).toContain('-m gpt-6-luna -c model_reasoning_effort="max"');
  });

  it("maps each permission level to the program's own flags, none of them a cap", () => {
    expect(codexArgs({ ...base, permission: "read-only" }).join(" ")).toContain('-s read-only -c approval_policy="never"');
    expect(codexArgs({ ...base, permission: "workspace-write" }).join(" ")).toContain("-s workspace-write");
    expect(codexArgs({ ...base, permission: "approve-for-me" })).toContain("--approve-for-me");
    expect(codexArgs({ ...base, permission: "danger-full-access" }).join(" ")).toContain("-s danger-full-access");
    expect(codexArgs({ ...base, permission: "bypass" })).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(CODEX_PERMISSIONS[0]).toBe("read-only");
    expect(CODEX_PERMISSIONS.at(-1)).toBe("bypass");
    expect(codexArgs(base).join(" ")).not.toContain("-s ");
  });

  it("has web search and network access on with none named (contract §19), and naming tools is exactly those", () => {
    const line = (tools: string[]) => codexArgs({ ...base, tools }).join(" ");
    expect(line([])).toContain('web_search="live"');
    expect(line([])).toContain("sandbox_workspace_write.network_access=true");
    expect(line(["web search", "network access"])).toContain("network_access=true");
    expect(line(["web search"])).toContain('web_search="live"');
    expect(line(["web search"])).toContain("network_access=false");
    expect(line(["network access"])).toContain('web_search="disabled"');
    expect(line(["network access"])).toContain("network_access=true");
  });

  it("hands the turn's images over with --image=, one each, so the `-` that ends the line is not read as a file (contract ed966f0)", () => {
    const args = codexArgs({ ...base, images: ["/w/inbox/1-a.png", "/w/inbox/2-b b.jpg"] });
    expect(args).toContain("--image=/w/inbox/1-a.png");
    expect(args).toContain("--image=/w/inbox/2-b b.jpg");
    expect(args.at(-1)).toBe("-");
    expect(codexArgs(base).some((a) => a.startsWith("--image"))).toBe(false);
    // The read-only `none` turn is given them too: an image is input, not a tool.
    const none = codexArgs({ ...base, tools: ["none"], images: ["/w/inbox/1-a.png"] });
    expect(none).toContain("--image=/w/inbox/1-a.png");
    expect(none.at(-1)).toBe("-");
  });

  it("takes `none`, alone, as the read-only sandbox with no search and no network (contract §15)", () => {
    const args = codexArgs({ ...base, tools: ["none"] });
    const line = args.join(" ");
    expect(line).toContain("-s read-only");
    expect(line).toContain('approval_policy="never"');
    expect(line).toContain('web_search="disabled"');
    expect(line).not.toContain("network_access");
    expect(line).not.toContain("bypass");
    expect(args.at(-1)).toBe("-");
    // The level asked for is overridden to read-only at the argv; the request check refuses a different one first.
    expect(codexArgs({ ...base, tools: ["none"], permission: "read-only" }).join(" ")).toContain("-s read-only");
  });
});

describe("codex's stream", () => {
  const feed = (lines: object[]) => {
    const p = codexParser();
    for (const l of lines) p.feed(JSON.stringify(l));
    return p.state();
  };

  it("reads the last agent message, the steps and the usage", () => {
    const s = feed([started, { type: "item.started", item: { type: "command_execution", command: "ls /Users/someone/x" } }, { type: "item.completed", item: { type: "command_execution", command: "ls", aggregated_output: "abc", exit_code: 0 } }, { type: "item.started", item: { type: "web_search", query: "weather" } }, message(ANSWER), completed]);
    expect(s).toMatchObject({ text: ANSWER, done: true, usage: { inputTokens: 100, cachedInputTokens: 40, cacheWrite: 9, outputTokens: 20, reasoningTokens: 7 } });
    expect(s.trace.map((t) => t.kind)).toEqual(["status", "command", "tool_result", "search", "message"]);
    expect(s.trace[1]!.summary).toBe("ls <path>");
  });

  it("reads the plan's limit from an error, with a reset time when it gives one", () => {
    expect(feed([{ type: "error", message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits" }]).allowance).toEqual({});
    const s = feed([{ type: "turn.failed", error: { message: "You've hit your usage limit. Try again at Dec 7, 2026 2:15 AM." } }]);
    expect(s.allowance).toEqual({ until: new Date("Dec 7, 2026 2:15 AM").toISOString() });
    expect(codexUntil('{"error":{"type":"usage_limit_reached","resets_at":1796000000}}')).toBe("2026-11-30T00:53:20.000Z");
    expect(codexUntil("nothing here")).toBeUndefined();
  });

  describe("a bare reset time (the Linux worker's report of 22 December 2026)", () => {
    const WORDING = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:23 PM.";
    const local = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min);

    it("reads today's wording as the next 3:23 PM after now: later today, or tomorrow once it has passed", () => {
      expect(codexUntil(WORDING, local(2026, 12, 22, 9, 0).getTime())).toBe(local(2026, 12, 22, 15, 23).toISOString());
      expect(codexUntil(WORDING, local(2026, 12, 22, 17, 0).getTime())).toBe(local(2026, 12, 23, 15, 23).toISOString());
    });

    it("a time that passed less than an hour ago is none (the flat hour), a refusal read a little late is not a day's wait", () => {
      const read = (h: number, min: number, sec = 0) => codexUntil(WORDING, new Date(2026, 11, 22, h, min, sec).getTime());
      expect(read(15, 23, 0)).toBeUndefined(); // at the minute
      expect(read(15, 23, 5)).toBeUndefined(); // five seconds in
      expect(read(15, 28)).toBeUndefined(); // 5 minutes late
      expect(read(16, 22)).toBeUndefined(); // 59 minutes late
      expect(read(16, 23)).toBe(local(2026, 12, 23, 15, 23).toISOString()); // exactly an hour: tomorrow's
      expect(read(16, 24)).toBe(local(2026, 12, 23, 15, 23).toISOString()); // 61 minutes late
      expect(read(15, 22)).toBe(local(2026, 12, 22, 15, 23).toISOString()); // a minute early
    });

    it("11:50 PM read at 12:05 AM is late, not the next day; and across a month and year end", () => {
      expect(codexUntil("try again at 11:50 PM.", local(2026, 12, 23, 0, 5).getTime())).toBeUndefined();
      expect(codexUntil("try again at 11:50 PM.", local(2027, 1, 1, 0, 5).getTime())).toBeUndefined();
      expect(codexUntil("try again at 11:50 PM.", local(2026, 12, 23, 1, 0).getTime())).toBe(local(2026, 12, 23, 23, 50).toISOString());
      expect(codexUntil("try again at 11:50 PM.", local(2026, 12, 22, 23, 0).getTime())).toBe(local(2026, 12, 22, 23, 50).toISOString());
    });

    it("a structured resets_at wins over a bare clock time and over a full date in the same message", () => {
      const now = local(2026, 12, 22, 9, 0).getTime();
      const epoch = Math.floor(local(2026, 12, 25, 6, 0).getTime() / 1000);
      expect(codexUntil(`{"resets_at":${epoch}} ${WORDING}`, now)).toBe(new Date(epoch * 1000).toISOString());
      expect(codexUntil(`${WORDING} {"resets_at":${epoch}}`, now)).toBe(new Date(epoch * 1000).toISOString());
      expect(codexUntil(`try again at Dec 7, 2027 2:15 AM or try again at 3:23 PM`, now)).toBe(new Date("Dec 7, 2027 2:15 AM").toISOString());
    });

    it("reads a time across midnight, and the month's and year's end", () => {
      expect(codexUntil("try again at 12:10 AM.", local(2026, 12, 22, 23, 50).getTime())).toBe(local(2026, 12, 23, 0, 10).toISOString());
      expect(codexUntil("or try again at 12:10 AM", local(2026, 12, 31, 23, 50).getTime())).toBe(local(2027, 1, 1, 0, 10).toISOString());
      expect(codexUntil("try again at 12:30 PM", local(2026, 12, 22, 11, 0).getTime())).toBe(local(2026, 12, 22, 12, 30).toISOString());
      expect(codexUntil("Try again at 9:05 am", local(2026, 12, 22, 8, 0).getTime())).toBe(local(2026, 12, 22, 9, 5).toISOString());
    });

    it("leaves the full-date form as it was, whatever the clock", () => {
      expect(codexUntil("Try again at Dec 7, 2026 2:15 AM.", local(2026, 12, 22, 9, 0).getTime())).toBe(new Date("Dec 7, 2026 2:15 AM").toISOString());
      expect(codexUntil("Try again at Dec 7, 2026 2:15 AM.")).toBe(new Date("Dec 7, 2026 2:15 AM").toISOString());
    });

    it("keeps the flat fallback (no time) for a time it cannot read", () => {
      const now = local(2026, 12, 22, 9, 0).getTime();
      for (const text of ["try again at 13:23 PM", "try again at 0:30 AM", "try again at 3:75 PM", "try again at 3 PM", "try again at 15:23", "try again later", ""]) expect(codexUntil(text, now), text).toBeUndefined();
      expect(codexUntil("try again at 3:23 PM", Number.NaN)).toBeUndefined();
    });

    it("gives the parser's allowance its until, from the clock it was given", () => {
      const now = local(2026, 12, 22, 9, 0).getTime();
      const p = codexParser(undefined, undefined, () => now);
      p.feed(JSON.stringify({ type: "turn.failed", error: { message: WORDING } }));
      expect(p.state().allowance).toEqual({ until: local(2026, 12, 22, 15, 23).toISOString() });
      // With no time in the words, the allowance has none and the surface keeps its flat hour.
      const q = codexParser(undefined, undefined, () => now);
      q.feed(JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit. Upgrade to Pro, visit https://chatgpt.com/settings/usage to purchase more credits" } }));
      expect(q.state().allowance).toEqual({});
    });
  });

  it("takes any wording about credits or a purchase as the allowance", () => {
    expect(feed([{ type: "error", message: "Add credits: purchase a plan to continue" }]).allowance).toEqual({});
  });

  it("reads a sign-in failure, and any other failure as its own words", () => {
    expect(feed([{ type: "turn.failed", error: { message: "Not logged in. Run codex login" } }]).authRequired).toBe(true);
    expect(feed([{ type: "turn.failed", error: { message: "the model fell over" } }])).toMatchObject({ authRequired: false, allowance: null, failure: "the model fell over", done: false });
  });
});

describe("a codex turn", () => {
  it("leaves by.model null when the request named none, and does not guess it", async () => {
    const r = rig();
    r.fake.scenario({ lines: [started, message(ANSWER), completed] });
    const result = ok(await runProgramTurn(r.deps, request({})));
    expect(result.by.model).toBeNull();
    // Contract §16: no model and no effort named is the program's own default, and the answer says so.
    expect(result.by.default).toBe(true);
  });

  it("says default only when neither a model nor an effort was named", async () => {
    for (const named of [{ model: "gpt-6-luna" }, { effort: "high" }, { model: "gpt-6-luna", effort: "high" }]) {
      const r = rig();
      r.fake.scenario({ lines: [started, message(ANSWER), completed] });
      expect(ok(await runProgramTurn(r.deps, request(named))).by.default).toBeUndefined();
    }
  });

  it("answers with the final message in a fresh folder, with only the allowlisted environment, and nothing of the prompt recorded", async () => {
    const r = rig();
    r.fake.scenario({ lines: [started, message("draft"), message(ANSWER), completed], writes: { "out.txt": "o" } });
    const result = ok(await runProgramTurn(r.deps, request({ model: "gpt-6-luna", effort: "high", permission: "bypass", tools: ["web search"] })));
    expect(result.text).toBe(ANSWER);
    expect(result.by).toEqual({ surface: "codex", model: "gpt-6-luna", effort: "high", tools: ["web search"], permissions: "bypass" });
    expect(result.usage).toMatchObject({ inputTokens: 100, reasoningTokens: 7 });
    expect(result.artifacts.map((a) => a.name)).toEqual(["out.txt"]);
    const seen = r.fake.seen();
    expect(seen.argv.slice(0, 2)).toEqual(["--no-daemon", "exec"]);
    expect(seen.argv.join(" ")).not.toContain("UNIQUE-CODEX");
    expect(seen.envNames.filter((n) => /KEY|TOKEN|OPENAI|ANTHROPIC/.test(n))).toEqual([]);
    expect(seen.envNames).toContain("CODEX_HOME");
    expect(seen.prompt).toBe(PROMPT);
    expect(seen.cwd.startsWith(realpathSync(r.root))).toBe(true);
    const dump = JSON.stringify([r.store.programTurns(), r.events]);
    expect(dump).not.toContain("UNIQUE-CODEX");
    expect(dump).not.toContain(KEY);
    result.cleanup();
    expect(existsSync(seen.cwd)).toBe(false);
  });

  it("a sealed turn with a shape names a file of ours that holds it, gone with the turn; one without names none", async () => {
    const r = rig();
    r.deps.switches = async (_surface, held) => (held === "sealed" ? { ...CODEX_KEYS, shape: true } : null);
    r.fake.scenario({ lines: [started, message("{}"), completed] });
    const sealed = { tools: ["none"], sealed: true as const, withOwnFile: true as const };
    const result = ok(await runProgramTurn(r.deps, request({ ...sealed, answerShape: { type: "OBJECT", properties: { n: { type: "INTEGER" } }, required: ["n"] } })));
    const { argv, cwd } = r.fake.seen();
    const file = argv[argv.indexOf("--output-schema") + 1]!;
    expect(dirname(file)).toBe(`${cwd}.aside`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ type: "object", properties: { n: { type: "integer" } }, required: ["n"], additionalProperties: false });
    result.cleanup();
    expect(existsSync(file)).toBe(false);
    ok(await runProgramTurn(r.deps, request({ ...sealed, requestId: "cx-2" }))).cleanup();
    expect(r.fake.seen().argv).not.toContain("--output-schema");
  });

  it("answers allowance, with the reset it states, and answers it again without a turn", async () => {
    const r = rig();
    const until = new Date(Date.now() + 3 * 3_600_000);
    const words = `${until.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric" })} ${until.toLocaleString("en-US", { hour: "numeric", minute: "2-digit" })}`;
    r.fake.scenario({ lines: [started, { type: "turn.failed", error: { message: `You've hit your usage limit. Try again at ${words}.` } }], code: 1 });
    const first = failed(await runProgramTurn(r.deps, request()));
    expect(first).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(Math.abs(Date.parse((first as { until: string }).until) - until.getTime())).toBeLessThan(60_000);
    expect(failed(await runProgramTurn(r.deps, request({ requestId: "cx-2" })))).toMatchObject({ kind: "allowance" });
    expect(r.fake.runs()).toBe(1);
  });

  it("answers allowance with no reset time when it gives none, and is not told the surface is out forever", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ type: "error", message: "You've hit your usage limit. Visit settings to purchase more credits" }], code: 1 });
    const first = failed(await runProgramTurn(r.deps, request()));
    expect(first).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect("until" in first).toBe(false);
    await runProgramTurn(r.deps, request({ requestId: "cx-2" }));
    expect(r.fake.runs()).toBe(2);
  });

  it("answers auth_required, a crash with redacted words, and refuses what its catalog lacks", async () => {
    const r = rig();
    r.fake.scenario({ lines: [{ type: "turn.failed", error: { message: "Not logged in. Run codex login" } }], code: 1 });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "auth_required" });
    r.fake.scenario({ lines: [started], code: 3, stderr: "panic at /Users/someone/src/x.rs from https://example.com/p\n" });
    const crash = failed(await runProgramTurn(r.deps, request({ requestId: "cx-3" })));
    expect(crash).toMatchObject({ error: "unavailable", kind: "crash" });
    expect(crash.detail).not.toContain("someone");
    expect(failed(await runProgramTurn(r.deps, request({ model: "gpt-6-luna", effort: "ultra" })))).toMatchObject({ error: "invalid" });
    expect(failed(await runProgramTurn(r.deps, request({ tools: ["mcp:notes"] })))).toMatchObject({ error: "invalid" });
    // `none` stands alone, and on codex it is read-only: another level clashes.
    expect(failed(await runProgramTurn(r.deps, request({ tools: ["none", "web search"] })))).toMatchObject({ error: "invalid" });
    expect(failed(await runProgramTurn(r.deps, request({ tools: ["none"], permission: "workspace-write" })))).toMatchObject({ error: "invalid" });
    expect(readdirSync(r.root)).toEqual([]);
  });
});

describe("a codex turn that is to leave nothing (contract program-seats §37)", () => {
  const lines = [{ type: "item.completed", item: { id: "i", type: "agent_message", text: ANSWER } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }];
  it("names Codex's own log, once it ran, and nothing where it was never started", async () => {
    const r = rig();
    r.fake.scenario({ lines });
    const kept = new Kept();
    ok(await runProgramTurn(r.deps, request({ keep: false, kept }))).cleanup();
    expect(kept.list()).toEqual([{ what: "Codex's own log", why: "what it holds isn't known yet, and it is one log for all its turns" }]);
    const none = new Kept();
    r.deps.binary = () => "/no/such/codex";
    failed(await runProgramTurn(r.deps, request({ keep: false, kept: none })));
    expect(none.list()).toEqual([]);
  });

  it("doesn't name it for a turn in the box, whose Codex home goes with the turn", async () => {
    const r = rig();
    r.fake.scenario({ lines });
    r.deps.switches = async () => CODEX_FLAGS;
    r.deps.box = () => ({ command: r.fake.bin, prefix: [], env: { HOME: r.root, CODEX_HOME: r.root, TMPDIR: r.root, CODEX_REFRESH_TOKEN_URL_OVERRIDE: "x" }, unrenewed: "x" });
    const kept = new Kept();
    ok(await runProgramTurn(r.deps, request({ keep: false, kept, tools: ["web search"], permission: "read-only", webOnly: {} }))).cleanup();
    expect(kept.list()).toEqual([]);
  });
});
