/** Card NU6: a codex whose tools we don't know stays out of Ask. The codex here is made up: a script that does what the real one does towards the stand-in server, and nothing else. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AskService } from "../src/ask/index.ts";
import { ASK_ORDER } from "../src/ask/order.ts";
import { ASK_TURN, CODEX_ASK_TOOLS, CodexToolCheck, listedTools, offeredTools, readCodexTools, type ToolsRead } from "../src/programs/codex-tools.ts";
import { CODEX_FLAGS, CODEX_KEYS, codexAdapter, codexArgs, codexSwitches, searchOf } from "../src/programs/codex.ts";
import { LOOK_AGAIN_MS } from "../src/programs/version-check.ts";
import type { SurfaceHeartbeat } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { whoWords } from "../src/ui/ask-view.js";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "nu6-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** As `codex exec --help` lists them (0.180.0; the wording is ours). */
const HELP = (flags: readonly string[]) => ["Usage: codex exec [OPTIONS] [PROMPT]", "", "Options:", "  -c, --config <key=value>", "          Deprecated. Prefer --web-search over a key.", "      --disable <FEATURE>", "  -s, --sandbox <MODE>", "      --ignore-user-config", ...flags.map((f) => `      ${f}`)].join("\n");
const NEW = ["--web-search <MODE>", "--effort <LEVEL>", "--no-subagents"];

interface Made { help?: string | null; tools?: object[]; developer?: object[]; inside?: string[] | null; coding?: "zstd" | "gzip"; quits?: boolean; hangs?: boolean; strict?: boolean; features?: string[] | null; stuck?: string }
/** A codex that offers these tools, runs the one script it is given by listing `inside`, and leaves what it saw of its arguments and environment in `seen.json`. */
function madeUp(made: Made): string {
  const file = join(dir, "codex");
  writeFileSync(file, `#!${process.execPath}
const { writeFileSync } = require("node:fs"); const zlib = require("node:zlib"); const made = ${JSON.stringify(made)};
const args = process.argv.slice(2);
if (args.join(" ") === "exec --help") { if (made.help === null) process.exit(2); console.log(made.help ?? ${JSON.stringify(HELP(["--no-subagents"]))}); process.exit(0); }
if (args[0] === "features") { if (made.features === null) process.exit(2); const off = args.filter((a, i) => args[i - 1] === "--disable" && a !== made.stuck); console.log((made.features ?? ["unrelated"]).map((n) => n + "   stable   " + !off.includes(n)).join("\\n")); process.exit(0); }
writeFileSync(${JSON.stringify(join(dir, "seen.json"))}, JSON.stringify({ args, env: process.env, cwd: process.cwd() }));
if (made.quits) process.exit(3);
if (made.hangs) setInterval(() => {}, 1000); else (async () => {
  const base = /openai_base_url="([^"]+)"/.exec(args.join(" "))[1];
  const send = async (body) => { let raw = Buffer.from(JSON.stringify(body)); const h = { "content-type": "application/json" }; if (made.coding) { raw = made.coding === "zstd" ? zlib.zstdCompressSync(raw) : zlib.gzipSync(raw); h["content-encoding"] = made.coding; } return (await fetch(base + "/responses", { method: "POST", headers: h, body: raw })).text(); };
  const said = await send({ model: "m", ...(made.strict ? { text: { format: { type: "json_schema", strict: true, schema: {} } } } : {}), ...(made.tools ? { tools: made.tools } : {}), input: [...(made.developer ? [{ type: "additional_tools", role: "developer", tools: made.developer }] : []), { type: "message", role: "user" }] });
  const call = /"call_id":"([^"]+)"/.exec(said);
  if (call && made.inside !== undefined) await send({ model: "m", input: [{ type: "custom_tool_call_output", call_id: call[1], output: made.inside === null ? "unsupported custom tool call: exec" : [{ type: "input_text", text: "Script completed" }, { type: "input_text", text: JSON.stringify(made.inside) }] }] });
})();
`);
  chmodSync(file, 0o755);
  return file;
}
/** What the help above gives where nothing else is said: 0.179.0's. */
const MIXED = { search: "key", effort: "key", helpers: "flag" };
const read = (made: Made, more: object = {}) => readCodexTools({ binary: madeUp(made), env: { PATH: process.env["PATH"], OPENAI_API_KEY: "MADEUP" }, root: join(dir, "root"), ...more });
const EXEC = { developer: [{ name: "functions", type: "namespace", tools: [{ name: "exec", type: "custom" }, { name: "wait", type: "function" }] }, { name: "clock", type: "namespace", tools: [{ name: "sleep", type: "function" }] }] };

describe("what the look reads", () => {
  it("the tools in the request and those inside exec, whatever the coding, and removes its folder", async () => {
    for (const coding of [undefined, "zstd", "gzip"] as const) {
      expect(await read({ ...EXEC, inside: ["apply_patch", "wait"], ...(coding ? { coding } : {}) })).toEqual({ ok: true, tools: ["exec", "wait", "clock.sleep", "apply_patch"], switches: MIXED });
    }
    expect(readdirSync(join(dir, "root"))).toEqual([]);
  });

  it("switches off, of what a question has no use for, those this version has, and sees in its list that they are off", async () => {
    const features = ["unrelated", "plugins", "hooks"];
    expect(await read({ features, tools: [{ name: "wait" }] })).toEqual({ ok: true, tools: ["wait"], switches: { ...MIXED, off: ["plugins", "hooks"] } });
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as { args: string[] };
    expect(seen.args.join(" ")).toContain("--disable goals --disable plugins --disable hooks -c ");
    expect(await read({ features, stuck: "hooks", tools: [{ name: "wait" }] })).toEqual({ ok: false, why: "what onebrowser switches off stays on: hooks", settled: true });
    expect(await read({ features: null, tools: [{ name: "wait" }] })).toEqual({ ok: false, why: "its list of features couldn't be read" });
  });

  it("the request alone where there is no exec tool, an unnamed tool by its type", async () => {
    expect(await read({ tools: [{ type: "function", name: "apply_patch" }, { type: "web_search" }] })).toEqual({ ok: true, tools: ["apply_patch", "web_search"], switches: MIXED });
  });

  it("starts codex as Ask does, with an empty home, no key, and our server alone", async () => {
    await read({ tools: [{ name: "wait" }] }, { model: "m-9" });
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as { args: string[]; env: Record<string, string>; cwd: string };
    expect(seen.args.join(" ")).toMatch(/-m m-9 .*-s read-only .*--disable shell_tool --disable unified_exec --disable view_image --disable apps --disable goals -c skills\.include_instructions=false --no-subagents --disable multi_agent_v2 -c openai_base_url="http:\/\/127\.0\.0\.1:\d+\/[^"]+" -$/);
    expect(seen.args).toContain("--ignore-user-config");
    expect(seen.env["HOME"]).toBe(seen.env["CODEX_HOME"]);
    expect(seen.env["HOME"]).toContain(join(dir, "root"));
    expect(seen.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(seen.env["CODEX_API_KEY"]).toBe("not-a-key");
  });

  it.each([
    ["no list from exec", { ...EXEC, inside: null }, /didn't list the tools inside/],
    ["it ends at exec", EXEC, /ended before/],
    ["tools that stay hidden", { tools: [{ name: "wait" }, { type: "tool_search" }] }, /stay hidden/],
    ["no tools at all", {}, /names no tools/],
    ["a tool with no name", { tools: [{ name: 7 }] }, /names no tools/],
    ["it quits", { quits: true }, /ended before/],
  ])("%s is no pass", async (_what, made, why) => {
    expect(await read(made as Made)).toEqual({ ok: false, why: expect.stringMatching(why), switches: MIXED });
  });

  it("one that hangs is ended, one that isn't there is said", async () => {
    expect(await read({ hangs: true }, { timeoutMs: 700 })).toEqual({ ok: false, why: "it didn't finish in time", switches: MIXED });
    expect(await readCodexTools({ binary: join(dir, "nothing"), env: {}, root: join(dir, "root") })).toEqual({ ok: false, why: "its help couldn't be read" });
  });

  it("reads nothing but a list as a list", () => {
    expect(offeredTools(null)).toBeNull();
    expect(offeredTools({ input: [{ type: "message" }] })).toBeNull();
    expect(offeredTools({ tools: "x" })).toBeNull();
    expect(listedTools({ input: [{ type: "custom_tool_call_output", call_id: "other", output: "[\"a\"]" }] }, "c")).toBeNull();
    expect(listedTools({ input: [{ type: "custom_tool_call_output", call_id: "c", output: "[1]" }] }, "c")).toBeNull();
  });
});

describe("how a version takes its switches", () => {
  it("is read from its help: its own switch where there is one, the key where there isn't, and nothing where a thing is there in neither", () => {
    expect(codexSwitches(HELP(NEW))).toEqual(CODEX_FLAGS);
    expect(codexSwitches(HELP([]))).toEqual(CODEX_KEYS);
    expect(codexSwitches(HELP(["--no-subagents"]))).toEqual(MIXED);
    // Named in a sentence, or the beginning of another's name, is not listed.
    expect(codexSwitches(HELP(["--effort-names", "--web-searches", "--no-subagents-please"]))).toEqual(CODEX_KEYS);
    const noKeys = (flags: string[]) => HELP(flags).replace("-c, --config <key=value>", "-p, --profile <NAME>");
    expect(codexSwitches(noKeys(NEW))).toEqual(CODEX_FLAGS);
    for (const gone of NEW) expect(codexSwitches(noKeys(NEW.filter((f) => f !== gone))), gone).toBeNull();
    for (const gone of ["--disable <FEATURE>", "-s, --sandbox <MODE>", "--ignore-user-config"]) expect(codexSwitches(HELP(NEW).replace(gone, "")), gone).toBeNull();
    expect(codexSwitches("")).toBeNull();
  });

  it("one form is used, never both, and a start with both or half of one doesn't hold", () => {
    const turn = { ...ASK_TURN, folder: "/x", effort: "low" };
    const holds = codexAdapter.heldToWeb!.holds;
    const keys = codexArgs({ ...turn, switches: CODEX_KEYS });
    const flags = codexArgs({ ...turn, switches: CODEX_FLAGS });
    expect(codexArgs(turn)).toEqual(keys);
    for (const own of ["--web-search", "--effort", "--no-subagents"]) expect([keys.includes(own), flags.includes(own)], own).toEqual([false, true]);
    expect(flags.join(" ")).not.toMatch(/web_search=|model_reasoning_effort|agents\.enabled/);
    expect(flags.join(" ")).toContain("--web-search live");
    expect(codexArgs({ tools: ["none"], folder: "/x", switches: CODEX_FLAGS }).join(" ")).toContain("--web-search disabled");
    expect([holds(keys, {}), holds(flags, {})]).toEqual([true, true]);
    const more = (argv: string[], ...added: string[]) => [...argv.slice(0, -1), ...added, "-"];
    expect(holds(more(flags, "-c", "agents.enabled=false"), {})).toBe(false);
    expect(holds(more(flags, "-c", 'web_search="live"'), {})).toBe(false);
    expect(holds(more(keys, "--no-subagents"), {})).toBe(false);
    expect(holds(flags.filter((a) => a !== "multi_agent_v2"), {})).toBe(false);
    expect(holds(flags.filter((a) => a !== "--no-subagents"), {})).toBe(false);
    expect(searchOf(["--web-search=live"])).toBe("live");
    expect(searchOf(["--web-search", "live", "--web-search", "disabled"])).toBeNull();
  });

  it("the look starts it with those, and a help that can't be read, or lacks one, is no pass and no start", async () => {
    expect(await read({ help: HELP(NEW), tools: [{ name: "wait" }] })).toEqual({ ok: true, tools: ["wait"], switches: CODEX_FLAGS });
    const seen = join(dir, "seen.json");
    expect((JSON.parse(readFileSync(seen, "utf8")) as { args: string[] }).args).toEqual(expect.arrayContaining(["--web-search", "--no-subagents"]));
    rmSync(seen);
    expect(await read({ help: null, tools: [{ name: "wait" }] })).toEqual({ ok: false, why: "its help couldn't be read" });
    expect(await read({ help: "Usage: codex exec", tools: [{ name: "wait" }] })).toEqual({ ok: false, why: expect.stringContaining("no switch we know"), settled: true });
    expect(existsSync(seen)).toBe(false);
  });

  it("is kept with the verdict, over a restart too: for an ordinary turn also where a tool is unknown, for a held one only where it passed", async () => {
    const c = check();
    c.at.answer = { ok: true, tools: ["wait"], switches: CODEX_FLAGS };
    expect(await c.tools.switches(false)).toBeNull();
    await c.tools.settled();
    expect([await c.tools.switches(false), await c.tools.switches(true), await c.make().switches(true)]).toEqual([CODEX_FLAGS, CODEX_FLAGS, CODEX_FLAGS]);
    expect(c.looks).toEqual(["1.0.0"]);
    c.at.version = "2.0.0";
    c.at.answer = { ok: true, tools: ["open_file"], switches: CODEX_FLAGS };
    expect(await c.tools.switches(false)).toBeNull();
    await c.tools.settled();
    expect([await c.tools.switches(true), await c.tools.switches(false)]).toEqual([null, CODEX_FLAGS]);
  });
});

/** A check with a clock, a version and a list of tools of the test's own. */
function check(over: { known?: ReadonlySet<string> } = {}) {
  const at = { now: 1_000_000, version: "1.0.0" as string | null, binary: "/x/codex" as string | null, answer: { ok: true, tools: ["wait"] } as ToolsRead };
  const looks: string[] = [];
  const events: string[] = [];
  const make = () =>
    new CodexToolCheck({ binary: () => at.binary, model: () => undefined, version: async () => at.version, read: async () => (looks.push(at.version ?? "?"), at.answer), file: join(dir, "codex-tools.json"), record: (e) => events.push(`${e.level} ${e.msg}`), now: () => at.now, ...over });
  return { at, looks, events, make, tools: make() };
}

describe("one look a version", () => {
  it("the first answer is `checking`, never a wait; then it has passed, once for good, also after a restart", async () => {
    const c = check();
    expect(await c.tools.now()).toEqual({ state: "checking" });
    await c.tools.settled();
    expect(c.tools.state()).toEqual({ state: "passed" });
    c.at.now += 100 * LOOK_AGAIN_MS;
    expect(await c.tools.now()).toEqual({ state: "passed" });
    expect(await c.make().now()).toEqual({ state: "passed" });
    expect(c.looks).toEqual(["1.0.0"]);
    expect(c.events).toEqual(["info codex 1.0.0: only tools we know, so Ask may use it"]);
    expect(statSync(join(dir, "codex-tools.json")).mode & 0o777).toBe(0o600);
  });

  it("an update is out until its own look has passed, and a tool we don't know keeps it out by name", async () => {
    const c = check();
    await c.tools.now();
    await c.tools.settled();
    c.at.version = "1.1.0";
    c.at.answer = { ok: true, tools: ["wait", "open_file"] };
    expect(await c.tools.now()).toEqual({ state: "checking" });
    await c.tools.settled();
    expect(c.tools.state()).toEqual({ state: "refused", why: "it has a tool this onebrowser doesn't know: open_file" });
    c.at.now += 100 * LOOK_AGAIN_MS;
    await c.tools.now();
    expect(c.looks).toEqual(["1.0.0", "1.1.0"]);
    expect(c.events.at(-1)).toMatch(/^warn codex 1\.1\.0 stays out of Ask/);
    // A onebrowser that knows the tool looks again.
    const newer = check({ known: new Set([...CODEX_ASK_TOOLS, "open_file"]) });
    Object.assign(newer.at, { version: "1.1.0", answer: c.at.answer });
    expect(await newer.tools.now()).toEqual({ state: "checking" });
    await newer.tools.settled();
    expect(newer.tools.state()).toEqual({ state: "passed" });
  });

  it("a list that couldn't be read is out too, tried again after an hour, and said once", async () => {
    const c = check();
    c.at.answer = { ok: false, why: "it didn't start" };
    await c.tools.now();
    await c.tools.settled();
    expect(await c.tools.now()).toEqual({ state: "refused", why: "it didn't start", tries: 1 });
    c.at.now += LOOK_AGAIN_MS;
    await c.tools.now();
    await c.tools.settled();
    expect(c.looks).toHaveLength(2);
    expect(c.events).toHaveLength(1);
    c.at.answer = { ok: true, tools: ["wait"] };
    c.at.now += LOOK_AGAIN_MS;
    await c.tools.now();
    await c.tools.settled();
    expect(c.tools.state()).toEqual({ state: "passed" });
  });

  it("an update in the middle of a look leaves no verdict; no version, or no codex, is no pass and no look", async () => {
    const c = check();
    const tools = new CodexToolCheck({ binary: () => c.at.binary, model: () => undefined, version: async () => c.at.version, read: async () => ((c.at.version = "2.0.0"), c.at.answer), file: join(dir, "b.json"), record: () => undefined });
    await tools.now();
    await tools.settled();
    expect(tools.state()).toEqual({ state: "checking" });
    c.at.version = null;
    expect(await c.tools.now()).toEqual({ state: "checking" });
    c.at.binary = null;
    expect(await c.tools.now()).toEqual({ state: "checking" });
    expect(c.looks).toEqual([]);
  });
});

it("a verdict of a onebrowser that starts codex another way doesn't count, and the look starts it as Ask's own row says", async () => {
  const c = check();
  await c.tools.now();
  await c.tools.settled();
  const file = join(dir, "codex-tools.json");
  const [kept] = JSON.parse(readFileSync(file, "utf8")) as { list: string; ok: boolean }[];
  // The key of the same list of tools alone, as it was made before the arguments were in it.
  const old = createHash("sha256").update([...CODEX_ASK_TOOLS].sort().join("\n")).digest("hex").slice(0, 16);
  expect(kept!.ok).toBe(true);
  expect(kept!.list).not.toBe(old);
  writeFileSync(file, JSON.stringify([{ ...kept, list: old }]));
  expect(await c.make().now()).toEqual({ state: "checking" });
  const row = ASK_ORDER.find((r) => r.surface === "codex")!;
  expect(ASK_TURN).toEqual({ tools: [...row.tools], permission: row.permission, webOnly: {} });
});

describe("the start a page is sorted with", () => {
  const SHAPED = HELP(["--no-subagents", "--output-schema <FILE>"]);
  const sealed = (made: Made) => read({ help: SHAPED, ...made }, { turn: "sealed", model: "m-9" });

  it("is that turn's own line: no search, nothing held back, the answer's form in a file of ours", async () => {
    expect(await sealed({ strict: true })).toEqual({ ok: true, tools: [], switches: { ...MIXED, shape: true } });
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as { args: string[] };
    expect(searchOf(seen.args)).toBe("disabled");
    expect(codexAdapter.heldToNothing!.holds(seen.args, null as never)).toBe(true);
    expect(seen.args[seen.args.indexOf("--output-schema") + 1]).toContain(join(dir, "root"));
  });

  it("isn't made on a version that can't hold an answer to a form, and one that says it can and doesn't is no pass", async () => {
    expect(await read({ strict: true }, { turn: "sealed" })).toEqual({ ok: false, why: "this version can't hold its answer to a form", settled: true, switches: MIXED });
    expect(existsSync(join(dir, "seen.json"))).toBe(false);
    expect(await sealed({})).toMatchObject({ ok: false, why: "it doesn't hold its answer to the form it's given", settled: true });
  });

  it("names every tool that is left, those inside exec too, and any keeps the version from sorting", async () => {
    expect(await sealed({ ...EXEC, inside: ["apply_patch"], strict: true })).toMatchObject({ ok: true, tools: ["exec", "wait", "clock.sleep", "apply_patch"] });
    const said: string[] = [];
    const over = async (tools: string[]) => {
      const look = new CodexToolCheck({ turn: "sealed", binary: () => process.execPath, model: () => "m", version: async () => "1", read: async () => ({ ok: true, tools }), file: join(dir, `v${tools.length}.json`), record: (e) => said.push(e.msg) });
      await look.now();
      await look.settled();
      return look.state();
    };
    expect(await over(["exec", "wait"])).toMatchObject({ state: "refused", why: "this version of Codex keeps tools that sorting mustn't have" });
    expect(await over([])).toMatchObject({ state: "passed" });
    expect(said).toEqual([expect.stringContaining("can't sort"), expect.stringContaining("may sort")]);
  });
});

describe("in Ask", () => {
  const OK = { driver: { ok: true }, allowance: { out: false } } as SurfaceHeartbeat;
  const ask = (state: Awaited<ReturnType<CodexToolCheck["now"]>>, beats: Record<string, SurfaceHeartbeat>) => {
    const asked: string[] = [];
    const turn = async (r: ProgramRequest) => (asked.push(r.surface), { ok: true, text: "yes", finish: "stop", by: { surface: r.surface, model: null }, trace: [], cleanup: () => undefined } as unknown as TurnResult);
    const programs = { surfaces: () => Object.keys(beats), heartbeat: () => beats, hasModel: () => true, turn } as unknown as ConstructorParameters<typeof AskService>[0]["programs"];
    return { asked, service: new AskService({ proven: () => true, tried: () => true, config: () => ({ order: ["codex", "claude-code"] }), programs, codexTools: { state: () => state, now: async () => state } }) };
  };

  it("codex is asked only once it has passed; the next one answers meanwhile", async () => {
    for (const [state, by] of [[{ state: "passed" }, "codex"], [{ state: "checking" }, "claude-code"], [{ state: "refused", why: "x" }, "claude-code"]] as const) {
      const a = ask(state, { codex: OK, "claude-code": OK });
      expect(await a.service.ask("q")).toMatchObject({ ok: true, by: { program: by } });
      expect(a.asked).toEqual([by]);
    }
  });

  it("one that was updated while another program had the question isn't started, nor one updated while it waited for a place", async () => {
    let version = "1.0.0";
    const tools = new CodexToolCheck({ binary: () => "/x/codex", model: () => undefined, version: async () => version, read: async () => (version === "1.0.0" ? { ok: true, tools: ["wait"] } : { ok: true, tools: ["open_file"] }), file: join(dir, "c.json"), record: () => undefined });
    await tools.now();
    await tools.settled();
    const started: string[] = [];
    // As the runner does it: `beforeStart` is asked last.
    const turn = async (r: ProgramRequest) => {
      if (r.surface === "claude-code") version = "2.0.0";
      const against = await r.beforeStart!();
      if (against === null) started.push(r.surface);
      return { ok: false, error: "unavailable", kind: against === null ? "crash" : "unavailable", detail: "x", trace: against === null ? [{ n: 1, kind: "error" }] : [], by: null } as unknown as TurnResult;
    };
    const programs = { surfaces: () => ["claude-code", "codex"], heartbeat: () => ({ codex: OK, "claude-code": OK }), hasModel: () => true, turn } as unknown as ConstructorParameters<typeof AskService>[0]["programs"];
    const service = new AskService({ config: () => ({}), programs, codexTools: tools, proven: () => true, tried: () => true });
    expect(await service.ask("q")).toMatchObject({ ok: false, tried: [{ program: "claude-code" }, { program: "codex", state: "checking" }] });
    expect(started).toEqual(["claude-code"]);
  });

  it("the page says why in one line, whether or not another one answers", () => {
    const why = "it has a tool this onebrowser doesn't know: open_file";
    expect(whoWords(ask({ state: "refused", why }, { codex: OK, "claude-code": OK }).service.status())).toBe(`Claude Code answers, on this computer. Codex isn't asked: ${why}.`);
    expect(ask({ state: "refused", why }, { codex: OK }).service.status().next!.text).toBe(`Codex isn't asked: ${why}. Update onebrowser, then ask again.`);
    expect(ask({ state: "checking" }, { codex: OK }).service.status().next!.text).toMatch(/^Codex was updated.*Ask again in a minute\.$/);
  });
});
