/**
 * Program seats (contract §10): the `hermes` adapter, against a fake `hermes` replaying stream-json lines. No real program, no
 * account, no network. The lines are read from the program's own source (hermes_cli/stream_json.py) and are the fake's too: a
 * real turn must show them right before the surface is armed.
 */
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildCatalog } from "../src/programs/catalog.ts";
import { HERMES_MEASURING_TOOLS, HERMES_TOOLS, hermesAdapter, hermesArgs, hermesParser, hermesSignIn, hermesToolsets, hermesUntil } from "../src/programs/hermes.ts";
import { Kept } from "../src/programs/keep.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const KEY = "sentinel-api-key-value";
const SECRET_IN_FILE = "sentinel-value-inside-the-hermes-file";
const PROMPT = "UNIQUE-HERMES-PROMPT-7731 list the files";
const ANSWER = "UNIQUE-HERMES-ANSWER-1604";
const MODEL = "moonshotai/kimi-k2.6";

const init = { type: "system", subtype: "init", model: MODEL, session_id: "s1" };
const result = (over: Record<string, unknown> = {}) => ({ type: "result", session_id: "s1", exit_code: 0, text: ANSWER, tokens: { input: 100, output: 20, total: 120, cache_read: 40, cache_write: 9 }, duration_ms: 1000, ...over });

function rig() {
  const homeDir = join(mkdtempSync(join(tmpdir(), "hermes-data-")), "hermes-home");
  const store = new Store(":memory:");
  const fake = makeFake("fake-hermes");
  const events: { level: string; type: string; msg: string }[] = [];
  const root = mkdtempSync(join(tmpdir(), "prog-work-"));
  const deps: TurnDeps = {
    store,
    pool: new ProgramPool({ pressure: () => 1 }),
    root,
    ownHome: (surface) => (surface === "hermes" ? homeDir : undefined),
    env: () => ({ PATH: process.env["PATH"], HOME: "/home/x", NOUS_API_KEY: KEY, OPENROUTER_API_KEY: KEY, HERMES_YOLO_MODE: "1", HERMES_HOME: "/home/x/.hermes" }),
    adapter: (s) => (s === "hermes" ? hermesAdapter : undefined),
    binary: () => fake.bin,
    catalog: () => ({ models: [{ id: MODEL, efforts: ["low", "high"] }], tools: HERMES_TOOLS.map((t) => ({ label: t.label })) }),
    record: (e) => events.push(e),
  };
  return { store, fake, events, root, deps, homeDir };
}
const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "hm-1", surface: "hermes", model: MODEL, tools: [], input: [{ role: "user", content: PROMPT }], files: [], ...extra });
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};

describe("hermes's arguments", () => {
  const base = { tools: [] as string[], folder: "/work/turn" };

  it("runs one query from stdin as stream-json, on the Nous provider, outside the owner's config, in the turn's folder", () => {
    const args = hermesArgs({ ...base, model: MODEL, effort: "high" });
    expect(args.slice(0, 5)).toEqual(["chat", "--query-file", "-", "--format", "stream-json"]);
    expect(args).toEqual(expect.arrayContaining(["--provider", "nous", "--ignore-user-config", "--ignore-rules", "--source", "tool", "--in", "/work/turn", "-m", MODEL, "--reasoning", "high"]));
    expect(args.join(" ")).not.toContain(PROMPT);
    expect(args).not.toContain("--yolo");
    expect(args).not.toContain("--api-key");
    expect(args).not.toContain("--base-url");
  });

  it("passes approvals-off only for the yolo level", () => {
    expect(hermesArgs({ ...base, permission: "yolo" })).toContain("--yolo");
    expect(hermesArgs({ ...base, permission: "guarded" })).not.toContain("--yolo");
  });

  it("names its toolsets: the defaults where none is named, exactly those named where any is (card TN1)", () => {
    const defaults = hermesToolsets([]);
    expect(defaults).toEqual(["terminal", "file", "code_execution", "delegation", "vision", "todo", "web", "memory", "skills"]);
    expect(hermesToolsets(["web", "memory"])).toEqual(["web", "memory"]);
    expect(hermesToolsets(["web"])).toEqual(["web"]);
    expect(hermesToolsets(["mcp:notes"])).toEqual(defaults);
    expect(hermesToolsets(["files", "web"])).toEqual(["file", "web"]);
    expect(hermesArgs({ ...base, tools: ["files"] }).join(" ")).toContain("-t file");
    // The measuring runs (battery, ramp) name today's six, whatever the defaults grow to (their figures compare with the old ones).
    expect(HERMES_MEASURING_TOOLS).toEqual(["shell", "files", "code execution", "subagents", "vision", "todo"]);
    expect(hermesArgs({ ...base, tools: [...HERMES_MEASURING_TOOLS] }).join(" ")).toContain("-t terminal,file,code_execution,delegation,vision,todo");
  });
});

describe("the tools a measuring run names (card TN1)", () => {
  it("are today's six, as hermes's toolsets, whatever the defaults grow to: the battery and the ramp compare with their old figures", () => {
    expect(HERMES_MEASURING_TOOLS).toEqual(["shell", "files", "code execution", "subagents", "vision", "todo"]);
    expect(hermesToolsets([...HERMES_MEASURING_TOOLS])).toEqual(["terminal", "file", "code_execution", "delegation", "vision", "todo"]);
  });
});

describe("the ramp script names the measuring tools for hermes (card TN1)", () => {
  it("passes HERMES_MEASURING_TOOLS on hermes's turns and none on the others", () => {
    const source = readFileSync(new URL("../scripts/concurrency-ramp.mjs", import.meta.url), "utf8");
    expect(source).toContain('tools: surface === "hermes" ? [...HERMES_MEASURING_TOOLS] : []');
    expect(source).toMatch(/import \{[^}]*HERMES_MEASURING_TOOLS[^}]*\} from "..\/src\/programs\/hermes.ts"/);
  });
});

describe("hermes's home of its own", () => {
  it("names the one command the owner runs to sign Nous in there", () => {
    expect(hermesSignIn("/data/hermes-home")).toMatch(/^HERMES_HOME=\/data\/hermes-home \S*\/hermes auth add nous --type oauth$/);
  });
  it("is made 0700 and set as HERMES_HOME in place of the owner's own, which is never passed", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, result()] });
    expect(existsSync(r.homeDir)).toBe(false);
    ok(await runProgramTurn(r.deps, request())).cleanup();
    expect(statSync(r.homeDir).mode & 0o777).toBe(0o700);
    const seen = r.fake.seen();
    expect(seen.envNames).toContain("HERMES_HOME");
    expect(seen.envNames).not.toContain("HERMES_YOLO_MODE");
    expect(JSON.stringify(r.events)).not.toContain("/home/x/.hermes");
  });
  it("answers signed out when the program says it has no Nous login there", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, result({ exit_code: 1, text: "", error: "Hermes is not logged into Nous Portal." })], code: 1 });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "auth_required" });
    expect(r.store.programSurface("hermes")).toMatchObject({ signedOut: true });
  });
  it("runs nowhere when the daemon gives it no home", async () => {
    const r = rig();
    delete (r.deps as { ownHome?: unknown }).ownHome;
    r.fake.scenario({ lines: [init, result()] });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "unavailable", kind: "crash" });
    expect(r.fake.runs()).toBe(0);
  });
});

describe("hermes's lines", () => {
  const feed = (lines: object[], clock?: () => number) => {
    const p = hermesParser(clock);
    for (const l of lines) p.feed(JSON.stringify(l));
    return p.state();
  };

  it("reads the answer, the usage, the model and the tools", () => {
    const state = feed([init, { type: "text", text: "par" }, { type: "tool_use", name: "terminal", input: { command: "ls" } }, { type: "tool_result", name: "terminal", output: "a b", is_error: false }, result()]);
    expect(state).toMatchObject({ text: ANSWER, model: MODEL, done: true, allowance: null, stop: null, failure: null });
    expect(state.usage).toEqual({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 40, cacheWrite: 9 });
    expect(state.trace.map((t) => t.kind)).toEqual(["status", "tool_use", "tool_result"]);
  });

  it("falls back to the streamed text when the result has none", () => {
    expect(feed([init, { type: "text", text: "one " }, { type: "text", text: "two" }, result({ text: "" })]).text).toBe("one two");
  });

  it("reads the plan's limit as the allowance, with the reset it gives", () => {
    const now = new Date(2026, 11, 6, 10, 0, 0).getTime();
    const state = feed([init, result({ exit_code: 1, text: "You've hit your daily limit · resets 15:56 · turn on Keep going in /topup" })], () => now);
    expect(state.allowance).toEqual({ until: new Date(2026, 11, 6, 15, 56, 0).toISOString() });
    expect(state.stop).toBeNull();
    expect(hermesUntil("resets 09:30", now)).toBe(new Date(2026, 11, 7, 9, 30, 0).toISOString());
    expect(hermesUntil("resets 3:05 PM", now)).toBe(new Date(2026, 11, 6, 15, 5, 0).toISOString());
    expect(hermesUntil("resets in 3h 20m", now)).toBe(new Date(now + 12_000_000).toISOString());
    expect(hermesUntil("no time", now)).toBeUndefined();
  });

  it("treats exhausted credits as the allowance too (a balance at or below zero)", () => {
    expect(feed([init, result({ exit_code: 1, text: "", error: "Your Nous Portal credits are exhausted (usable $-0.40), so model access is unavailable." })]).allowance).toEqual({});
  });

  it("stops the child when the program says it is now using credits, and answers it as the allowance", () => {
    const state = feed([init, result({ exit_code: 1, error: "• You've hit your daily limit · now using credits" })]);
    expect(state.stop).toBe("overage");
    expect(state.allowance).toEqual({});
    expect(feed([init, { type: "system", subtype: "notice", text: "Now using credits" }]).stop).toBe("overage");
  });

  it("does not read the model's own answer as a limit, nor as top-up spend", () => {
    const state = feed([init, result({ text: "You've hit your daily limit; now using credits, he wrote." })]);
    expect(state).toMatchObject({ allowance: null, stop: null, failure: null });
  });

  it("reads a login failure as signed out, and another failure as a failure", () => {
    expect(feed([init, result({ exit_code: 1, error: "Log in to Nous Portal to use model access: run `hermes model`." })]).authRequired).toBe(true);
    const other = feed([init, result({ exit_code: 1, error: "the model is down" })]);
    expect(other).toMatchObject({ authRequired: false, allowance: null });
    expect(other.failure).toContain("the model is down");
  });
});

describe("a hermes turn", () => {
  it("answers with the program's text, with only the allowlisted environment", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, result()] });
    const done = ok(await runProgramTurn(r.deps, request({ effort: "high" })));
    expect(done.text).toBe(ANSWER);
    expect(done.by).toMatchObject({ surface: "hermes", model: MODEL, effort: "high" });
    const seen = r.fake.seen();
    expect(seen.prompt).toBe(PROMPT);
    expect(seen.argv).toEqual(expect.arrayContaining(["chat", "--provider", "nous", "-m", MODEL, "--reasoning", "high"]));
    for (const name of ["NOUS_API_KEY", "OPENROUTER_API_KEY", "HERMES_YOLO_MODE"]) expect(seen.envNames).not.toContain(name);
    expect(seen.envNames).toContain("HERMES_HOME");
    expect(JSON.stringify(r.events)).not.toContain(KEY);
    expect(JSON.stringify(r.events)).not.toContain(ANSWER);
    done.cleanup();
  });

  it("refuses a request with no model, an unknown tool or an effort the model lacks, before anything starts", async () => {
    const r = rig();
    for (const bad of [{ model: undefined }, { tools: ["teleport"] }, { effort: "ultra" }, { permission: "auto" }]) {
      expect(failed(await runProgramTurn(r.deps, request(bad as Partial<ProgramRequest>)))).toMatchObject({ error: "invalid" });
    }
    expect(r.fake.runs()).toBe(0);
  });

  it("answers allowance at the plan's limit, and stops a turn that starts to spend credits", async () => {
    const r = rig();
    r.fake.scenario({ lines: [init, result({ exit_code: 1, text: "You've hit your weekly limit · resets in 2h" })], code: 1 });
    expect(failed(await runProgramTurn(r.deps, request()))).toMatchObject({ error: "unavailable", kind: "allowance" });
    const r2 = rig();
    r2.fake.scenario({ lines: [init, { type: "system", subtype: "notice", text: "• Now using credits" }, { type: "text", text: "more" }], code: "hang" });
    const spent = failed(await runProgramTurn(r2.deps, request({ deadlineMs: Date.now() + 30_000 })));
    expect(spent).toMatchObject({ error: "unavailable", kind: "allowance" });
    expect(r2.events.some((e) => e.type === "program.stopped" && e.msg.includes("overage"))).toBe(true);
  });
});

describe("hermes's catalog", () => {
  const at = new Date("2026-12-06T12:00:00Z");
  it("has no model until the owner lists them, then each with its efforts (the program's own list is fetched over the network)", () => {
    const empty = buildCatalog("hermes", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
    expect(empty).toMatchObject({ site: "hermes", provider: "nous", permissions: ["guarded", "yolo"], models: [], levels: {} });
    const doc = buildCatalog("hermes", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [], models: [{ id: MODEL, label: "Kimi K2.6" }], levels: { "3": { model: MODEL, effort: "high" } } });
    expect(doc.models).toEqual([{ id: MODEL, label: "Kimi K2.6", provider: "moonshot", efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] }]);
    expect(doc.levels).toEqual({ "3": { model: MODEL, effort: "high", provider: "moonshot" } });
  });
  it("offers the tools that reach past the turn as opt-ins", () => {
    const doc = buildCatalog("hermes", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
    // Card TN1 (the manager's decision of 24 December): the defaults are hermes's own less what costs outside the plan, takes the shared desktop or is not measured yet.
    expect(doc.tools.filter((t) => t.default).map((t) => t.label)).toEqual(["shell", "files", "code execution", "subagents", "vision", "todo", "web", "memory", "skills"]);
    for (const label of ["browser", "computer use", "scheduled jobs", "board", "past sessions", "image generation"]) expect(doc.tools.find((t) => t.label === label)).toMatchObject({ default: false });
    // The two built but not yet measured say so, and every one that is off says why.
    for (const label of ["browser", "image generation"]) expect(doc.tools.find((t) => t.label === label)!.does).toContain("not measured yet");
    for (const label of ["computer use", "scheduled jobs", "past sessions"]) expect(doc.tools.find((t) => t.label === label)!.does).toContain("off by default");
    // Memory and skills are of the machine they run on.
    for (const label of ["memory", "skills"]) expect(doc.tools.find((t) => t.label === label)!.does).toContain("this machine");
    expect(doc.tools.find((t) => t.label === "past sessions")!.does).toContain("this machine's hermes home");
  });
});

describe("a hermes turn that is to leave nothing (contract program-seats §37)", () => {
  const ID = `local-${"0123456789abcdef".repeat(4)}`;
  const COPY = "Hermes's own copy of the conversation";
  const STAYS = ["the text of the answer, if there was one, in Hermes's own records", "Hermes's log and working files"];
  const said = `Session: ${ID}\n`;
  const turn = async (scenario: Parameters<ReturnType<typeof makeFake>["scenario"]>[0], over: Partial<ProgramRequest> = {}, code = 0) => {
    const r = rig();
    const ran: { args: string[]; home: string | undefined }[] = [];
    const ended: string[] = [];
    r.deps.runCleanup = async (_command, args, options) => (ran.push({ args, home: options.env["HERMES_HOME"] }), { code, stdout: "", stderr: "" });
    r.deps.endWork = async (surface) => void ended.push(surface);
    r.fake.scenario(scenario);
    const kept = new Kept();
    const result = await runProgramTurn(r.deps, request({ keep: false, kept, ...over }));
    if (result.ok) result.cleanup();
    return { ...r, ran, ended, result, kept: kept.list(), whats: kept.list().map((k) => k.what) };
  };

  it("removes the turn's own conversation by its whole id, in the daemon's home, and names what Hermes keeps beyond it", async () => {
    const t = await turn({ stderr: said, lines: [init, result()] });
    expect(t.result).toMatchObject({ ok: true, text: ANSWER });
    expect(t.ran).toEqual([{ args: ["sessions", "delete", ID, "--yes"], home: t.homeDir }]);
    expect(t.whats).toEqual(STAYS);
    expect(JSON.stringify(t.kept)).not.toMatch(/local-|[~]|\/(?!s)/);
    expect(t.ended).toEqual([]);
    expect(t.store.unkeptTurns()).toEqual([]);
  });

  it("leaves everything as it is where the field is absent", async () => {
    const t = await turn({ stderr: said, lines: [init, result()] }, { keep: undefined as never, kept: undefined as never });
    expect(t.result).toMatchObject({ ok: true });
    expect(t.ran).toEqual([]);
    expect(t.whats).toEqual([]);
    expect(t.store.unkeptTurns()).toEqual([]);
  });

  it("never passes an id that isn't whole, since Hermes takes the start of one for the conversation it begins", async () => {
    for (const bad of ["local-0123", ID.slice(0, -1), `${ID}0`, ID.toUpperCase(), "20261227_101112_abcdef", "--all", ""]) {
      const t = await turn({ stderr: `Session: ${bad}\n`, lines: [init, result()] });
      expect(t.ran, bad).toEqual([]);
      expect(t.whats, bad).toEqual([`${COPY}, if it made one`, ...STAYS]);
      expect(hermesAdapter.leaves!.remove!(bad), bad).toBeNull();
    }
    // The first one is Hermes's own, said before the model's first word.
    const other = `local-${"f".repeat(64)}`;
    expect((await turn({ stderr: `${said}Session: ${other}\n`, lines: [init, result()] })).ran.map((r) => r.args[2])).toEqual([ID]);
  });

  it("does it for a failed turn, one that is cancelled and one whose time ran out, after ending what the gateway still has at work", async () => {
    const broke = await turn({ stderr: said, lines: [init, result({ exit_code: 1, text: "", error: "it broke" })], code: 1 });
    expect(broke.result).toMatchObject({ ok: false, kind: "crash" });
    const cancelled = await turn({ stderr: said, lines: [init], code: "hang" }, { cancelled: () => true });
    expect(cancelled.result).toMatchObject({ ok: false, detail: "the request was cancelled" });
    const late = await turn({ stderr: said, lines: [init, { type: "text", text: "so far" }], code: "hang" }, { deadlineMs: Date.now() + 1_500 });
    expect(late.result).toMatchObject({ ok: true, finish: "deadline" });
    for (const t of [broke, cancelled, late]) {
      expect(t.ended).toEqual(["hermes"]);
      expect(t.ran.map((r) => r.args[2])).toEqual([ID]);
      expect(t.whats).toEqual(STAYS);
    }
  }, 20_000);

  it("names the conversation where Hermes refuses to remove it, and leaves the turn marked with its id and no word of it", async () => {
    const t = await turn({ stderr: said, lines: [init, result()] }, {}, 1);
    expect(t.result).toMatchObject({ ok: true, text: ANSWER });
    expect(t.whats).toEqual([COPY, ...STAYS]);
    expect(t.store.unkeptTurns()).toEqual([{ turnId: expect.any(Number), surface: "hermes", requestId: "hm-1", way: "program", session: ID }]);
  });

  it("gives the answer all the same where a mark can't be written", async () => {
    const r = rig();
    r.fake.scenario({ stderr: said, lines: [init, result()] });
    r.store.markUnkept = r.store.dropUnkept = () => {
      throw new Error("the store is closed");
    };
    ok(await runProgramTurn(r.deps, request({ keep: false }))).cleanup();
  });

  it("is marked while it runs, with its id as soon as Hermes has said it", async () => {
    const r = rig();
    r.fake.scenario({ stderr: said, lines: [init], code: "hang" });
    let stop = false;
    const running = runProgramTurn(r.deps, request({ keep: false, cancelled: () => stop }));
    await vi.waitFor(() => expect(r.store.unkeptTurns()).toMatchObject([{ session: ID }]), 5_000);
    expect(r.store.programTurns()[0]).toMatchObject({ outcome: "running" });
    stop = true;
    await running;
  }, 20_000);
});
