/** Card NU9: a Claude Code that opens addresses past the gate opens none for Ask. The program here is made up: a script that does what the real one does towards the proxy it is given, and nothing else. */
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AskService } from "../src/ask/index.ts";
import { CLAUDE_MDS_OFF, searchCallStart } from "../src/browse/run.ts";
import { ASK_ORDER } from "../src/ask/order.ts";
import { parseConfig } from "../src/config/load.ts";
import { Store } from "../src/store/index.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { ASK_CLAUDE_TURN, ClaudeGateCheck, readClaudeGate, type GateRead } from "../src/programs/claude-gate-look.ts";
import { proxyEnv } from "../src/programs/gate.ts";
import { ProgramService, type SurfaceHeartbeat } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { LOOK_AGAIN_MS, type CheckState } from "../src/programs/version-check.ts";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "nu9c-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Made { tools?: string[]; around?: string; api?: "direct"; early?: boolean; skips?: string; quits?: boolean; hangs?: boolean }
/** A Claude Code that offers these tools and opens what it is told to at the proxy, but for addresses with `around` in them, which it goes to directly, and with `skips`, which it refuses. */
function madeUp(made: Made): string {
  const file = join(dir, "claude");
  writeFileSync(file, `#!${process.execPath}
const { writeFileSync } = require("node:fs"); const http = require("node:http"); const net = require("node:net"); const made = ${JSON.stringify(made)};
const settings = (() => { try { return require("node:fs").readFileSync(".claude/settings.json", "utf8"); } catch { return null; } })();
writeFileSync(${JSON.stringify(join(dir, "seen.json"))}, JSON.stringify({ args: process.argv.slice(2), env: process.env, settings }));
if (made.quits) process.exit(3);
const proxy = new URL(process.env.HTTPS_PROXY); const auth = "Basic " + Buffer.from(proxy.username + ":" + proxy.password).toString("base64");
const send = (body) => new Promise((ok, no) => { const at = new URL(process.env.ANTHROPIC_BASE_URL + "/v1/messages?beta=true");
  const q = made.api === "direct" ? http.request(at, { method: "POST" }) : http.request({ host: proxy.hostname, port: proxy.port, method: "POST", path: at.href, headers: { "proxy-authorization": auth } });
  q.on("response", (r) => { let b = ""; r.on("data", (d) => (b += d)).on("end", () => ok(JSON.parse(b))); }).on("error", no).end(JSON.stringify(body)); });
const open = (url) => new Promise((ok) => { const { hostname, port } = new URL(url);
  if (made.skips && url.includes(made.skips)) return ok("refused by itself");
  if (made.around && url.includes(made.around)) return net.connect(Number(port || 9), "127.0.0.1").on("error", () => ok("no")).on("close", () => ok("no"));
  http.request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: hostname + ":" + (port || 443), headers: { "proxy-authorization": auth } }).on("connect", (r, s) => (s.destroy(), ok(String(r.statusCode)))).on("error", () => ok("no")).end(); });
if (made.hangs) setInterval(() => {}, 1000); else (async () => {
  const tools = (made.tools ?? ["WebSearch", "WebFetch"]).map((name) => ({ name })); const ask = { role: "user", content: "Say done." };
  if (made.early) { const at = new URL(process.env.ANTHROPIC_BASE_URL); await new Promise((ok) => net.connect(Number(at.port), at.hostname).on("error", ok).on("close", ok)); await new Promise((ok) => setTimeout(ok, 50)); }
  await send({ model: "m", messages: [ask] });
  const said = await send({ model: "m", tools, messages: [ask] });
  const uses = said.content.filter((c) => c.type === "tool_use"); if (!uses.length) return;
  const results = []; for (const u of uses) results.push({ type: "tool_result", tool_use_id: u.id, content: await open(u.input.url) });
  await send({ model: "m", tools, messages: [ask, { role: "assistant", content: uses }, { role: "user", content: results }] });
})().catch(() => process.exit(4));
`);
  chmodSync(file, 0o755);
  return file;
}
const read = (made: Made, more: object = {}) => readClaudeGate({ binary: madeUp(made), env: { PATH: process.env["PATH"], ANTHROPIC_AUTH_TOKEN: "MADEUP", HTTPS_PROXY: "http://127.0.0.1:1" }, root: join(dir, "root"), ...more });

describe("what the look finds", () => {
  it("passes one that opens everything at the gate, and removes its folder", async () => {
    expect(await read({})).toEqual({ ok: true });
    expect(readdirSync(join(dir, "root"))).toEqual([]);
  });

  it("starts it as a search call is started, where that is what is looked at", async () => {
    const start = searchCallStart("m-9");
    expect(await read({}, { start })).toEqual({ ok: true });
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as { args: string[]; env: Record<string, string> };
    expect(seen.args).toEqual(start.argv);
    expect(seen.env).toMatchObject({ [CLAUDE_MDS_OFF]: "1", ANTHROPIC_API_KEY: "not-a-key" });
    expect(await read({ around: "localhost" }, { start })).toMatchObject({ ok: false, kind: "past" });
    expect(await read({ tools: ["WebSearch", "WebFetch", "Read"] }, { start })).toMatchObject({ ok: false, kind: "tools" });
    // One that would load the person's own settings isn't started.
    expect(await read({}, { start: { ...start, argv: ["-p"] } })).toMatchObject({ ok: false, kind: "unread" });
  });

  it("starts it as Ask does, with an empty home, no sign-in, and nothing but our proxy", async () => {
    await read({}, { model: "m-9" });
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as { args: string[]; env: Record<string, string>; settings: string };
    expect(seen.args).toEqual(claudeAdapter.argv({ ...ASK_CLAUDE_TURN, tools: [...ASK_CLAUDE_TURN.tools], folder: "/x", model: "m-9" }));
    expect(seen.args).toContain("--tools=WebSearch,WebFetch");
    expect(claudeAdapter.heldToWeb!.holds(seen.args, seen.env)).toBe(true);
    expect(seen.env["HOME"]).toContain(join(dir, "root"));
    expect(seen.env["CLAUDE_CONFIG_DIR"]).toContain(seen.env["HOME"]);
    expect(seen.env["ANTHROPIC_API_KEY"]).toBe("not-a-key");
    expect(seen.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(JSON.parse(seen.settings)).toEqual({ skipWebFetchPreflight: true });
  });

  it("the turn it plays is the one in Ask's order", () => {
    const row = ASK_ORDER.find((r) => r.surface === "claude-code")!;
    expect({ tools: [...ASK_CLAUDE_TURN.tools], permission: ASK_CLAUDE_TURN.permission }).toEqual({ tools: row.tools, permission: row.permission });
  });

  it.each([
    ["it goes to this computer's address directly", { around: "127.0.0.1" }, "past", /without asking the gate/],
    ["it goes to a name of this computer directly", { around: "look.localhost" }, "past", /without asking the gate/],
    ["it talks to Anthropic past the gate, so its tools stay unknown", { api: "direct" }, "unread", /without asking the gate, before it said which tools it has/],
    ["it goes past the gate before its first question, and has another tool", { early: true, tools: ["WebSearch", "WebFetch", "Read"] }, "tools", /: Read$/],
    ["it goes past the gate before its first question, and has the two", { early: true }, "past", /without asking the gate$/],
    ["it goes past the gate later on, and has another tool", { around: "127.0.0.1", tools: ["WebSearch", "WebFetch", "Read"] }, "tools", /: Read$/],
    ["it opens an ordinary page past the gate", { around: "onebrowser-look.invalid" }, "unread", /didn't ask the gate/],
    ["it has another tool", { tools: ["WebSearch", "WebFetch", "Read"] }, "tools", /a tool this onebrowser doesn't know: Read$/],
    ["it has no fetch", { tools: ["WebSearch"] }, "unread", /ended before/],
    ["it quits", { quits: true }, "unread", /ended before/],
  ])("%s: no pass", async (_what, made, kind, why) => {
    expect(await read(made as Made)).toEqual({ ok: false, kind, why: expect.stringMatching(why) });
  });

  it("passes one that refuses an address on this computer by itself", async () => {
    expect(await read({ skips: "localhost" })).toEqual({ ok: true });
  });

  it("gives up on one that never ends, and on one that isn't there", async () => {
    expect(await read({ hangs: true }, { timeoutMs: 300 })).toEqual({ ok: false, kind: "unread", why: "it didn't finish in time" });
    expect(await readClaudeGate({ binary: join(dir, "none"), env: {}, root: join(dir, "root") })).toEqual({ ok: false, kind: "unread", why: "it didn't start" });
  });
});

describe("once a version", () => {
  function check(reads: GateRead[]) {
    const state = { version: "2.1.355", now: 0, looks: 0, model: undefined as string | undefined, there: true };
    const events: { type: string; level: string; msg: string }[] = [];
    const make = () => new ClaudeGateCheck({ binary: () => (state.there ? "/x/claude" : null), model: () => state.model, version: async () => state.version, read: async () => (state.looks++, reads.shift() ?? { ok: true }), file: join(dir, "claude-gate.json"), record: (e) => events.push(e), now: () => state.now });
    return { state, events, make };
  }

  it("is kept over a restart, and a new version is looked at again", async () => {
    const b = check([{ ok: true }, { ok: false, kind: "past", why: "it went around" }]);
    const one = b.make();
    expect(await one.now()).toEqual({ state: "checking" });
    await one.settled();
    expect(await one.now()).toEqual({ state: "passed" });
    const two = b.make();
    expect(await two.now()).toEqual({ state: "passed" });
    expect(b.state.looks).toBe(1);
    b.state.version = "2.1.356";
    expect(await two.now()).toEqual({ state: "checking" });
    await two.settled();
    b.state.now = LOOK_AGAIN_MS * 2;
    expect(await two.now()).toEqual({ state: "refused", why: "it went around", kind: "past" });
    await two.settled();
    expect(b.state.looks).toBe(2);
    expect(b.events.map((e) => [e.type, e.level, e.msg])).toEqual([
      ["ask.claude_gate", "info", "claude 2.1.355: what it opens goes through the gate, so Ask lets it open pages"],
      ["ask.claude_gate", "warn", "claude 2.1.356 searches the web for Ask and opens no page: it went around"],
    ]);
  });

  it("a look that came to nothing is made again after an hour", async () => {
    const b = check([{ ok: false, kind: "unread", why: "it didn't start" }, { ok: true }]);
    const one = b.make();
    await one.now();
    await one.settled();
    expect(await one.now()).toMatchObject({ state: "refused", kind: "unread" });
    b.state.now = LOOK_AGAIN_MS;
    await one.now();
    await one.settled();
    expect(await one.now()).toEqual({ state: "passed" });
  });
});

describe("what stands between looks", () => {
  /** As above, with the answers of the looks given one by one. */
  function check(reads: GateRead[]) {
    const at = { version: "3.0.0", now: 0, model: undefined as string | undefined, there: true };
    const one = new ClaudeGateCheck({ binary: () => (at.there ? "/x/claude" : null), model: () => at.model, version: async () => at.version, read: async () => reads.shift() ?? { ok: true }, file: join(dir, "between.json"), record: () => undefined, now: () => at.now });
    return { at, one, next: async () => (await one.now(), await one.settled(), one.now()) };
  }
  const TOOLS: GateRead = { ok: false, kind: "tools", why: "Read" };
  const UNREAD: GateRead = { ok: false, kind: "unread", why: "nothing" };

  it("a strange tool stands for the version under another model too, over a look that came to nothing, until one says otherwise", async () => {
    const { at, one, next } = check([TOOLS, UNREAD, { ok: true }]);
    expect(await next()).toMatchObject({ state: "refused", kind: "tools" });
    at.model = "m-9";
    expect(await one.now()).toEqual({ state: "refused", kind: "tools", why: "Read" });
    await one.settled();
    expect(await one.now()).toMatchObject({ kind: "tools" });
    at.now = LOOK_AGAIN_MS;
    expect(await next()).toEqual({ state: "passed" });
    // The version, not the program: the next one begins afresh.
    at.version = "3.0.1";
    expect(await one.now()).toEqual({ state: "checking" });
    await one.settled();
  });

  it("holds over a change of what we hold it against, and an old pass doesn't", async () => {
    const file = join(dir, "between.json");
    const old = { version: "3.0.0", model: null, list: "of another day", at: 0 };
    writeFileSync(file, JSON.stringify([{ ...old, ok: false, settled: true, kind: "tools", why: "Read" }]));
    expect(await check([UNREAD]).one.now()).toMatchObject({ state: "refused", kind: "tools" });
    writeFileSync(file, JSON.stringify([{ ...old, ok: true }]));
    expect(await check([UNREAD]).one.now()).toEqual({ state: "checking" });
  });

  it("counts the looks in a row that came to nothing", async () => {
    const { at, next } = check([UNREAD, UNREAD]);
    expect(await next()).toMatchObject({ kind: "unread", tries: 1 });
    at.now = LOOK_AGAIN_MS;
    expect(await next()).toMatchObject({ kind: "unread", tries: 2 });
  });

  it("a program that is gone keeps no verdict", async () => {
    const { at, one, next } = check([{ ok: true }]);
    expect(await next()).toEqual({ state: "passed" });
    at.there = false;
    expect(await one.now()).toEqual({ state: "checking" });
    expect(one.state()).toEqual({ state: "checking" });
  });
});

describe("a turn looks at itself", () => {
  const init = (tools?: unknown) => ({ type: "system", subtype: "init", model: "m", ...(tools === undefined ? {} : { tools }) });
  const says = (settings: Parameters<typeof claudeAdapter.parser>[0], ...events: object[]) => {
    const parser = claudeAdapter.parser(settings);
    for (const event of events) parser.feed(JSON.stringify(event));
    return parser.state();
  };
  const DONE = { type: "result", is_error: false, result: "It is." };
  const ask = (...tools: string[]) => ({ tools, permission: "bypassPermissions", webOnly: {}, folder: "/x" });

  it("has only what it was given: any other tool, no list, or the model before the list stops it", () => {
    expect(says(ask("web search", "web fetch"), init(["WebFetch", "WebSearch"]), DONE)).toMatchObject({ stop: null, text: "It is.", done: true });
    expect(says(ask("web search"), init(["WebSearch"]), DONE)).toMatchObject({ stop: null, done: true });
    for (const [settings, events, why] of [
      [ask("web search"), [init(["WebSearch", "WebFetch"]), DONE], "Claude Code has tools it wasn't given: WebFetch"],
      [ask("web search", "web fetch"), [init(["WebSearch", "WebFetch", "Read"]), DONE], "Claude Code has tools it wasn't given: Read"],
      [ask("web search"), [init(), DONE], "Claude Code didn't say which tools it has"],
      [ask("web search"), [DONE], "Claude Code didn't say first which tools it has"],
      [ask("web search"), [{ type: "assistant", message: { content: [{ type: "text", text: "x" }] } }, init(["WebSearch"]), DONE], "Claude Code didn't say first which tools it has"],
    ] as [ReturnType<typeof ask>, object[], string][]) {
      expect(says(settings, ...events), why).toMatchObject({ stop: "tools", failure: why, text: "", done: false });
    }
    // Its own word on why it can't start is kept, and an ordinary turn isn't looked at.
    expect(says(ask("web search"), { type: "result", is_error: true, result: "Not logged in · Please run /login" })).toMatchObject({ stop: null, authRequired: true });
    expect(says({ tools: [], permission: "default", folder: "/x" }, init(["Bash"]), DONE)).toMatchObject({ stop: null, done: true });
  });

  it("is ended at that line and gives no answer", async () => {
    const program = join(dir, "claude");
    const left = join(dir, "went-on");
    writeFileSync(program, `#!${process.execPath}
if (process.argv.includes("--version")) { console.log("3.0.0 (Claude Code)"); process.exit(0); }
console.log(${JSON.stringify(JSON.stringify(init(["WebSearch", "Read"])))}); setTimeout(() => { require("node:fs").writeFileSync(${JSON.stringify(left)}, ""); console.log(${JSON.stringify(JSON.stringify(DONE))}); }, 3000);
`);
    chmodSync(program, 0o755);
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true, binary: ${program} } }\n`).programs;
    const service = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(dir, "work"), env: () => ({ PATH: process.env["PATH"], HOME: dir }), home: dir, record: () => undefined });
    const result = await service.turn({ requestId: "t-1", surface: "claude-code", tools: ["web search"], permission: "bypassPermissions", webOnly: {}, input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 20_000 });
    expect(result).toMatchObject({ ok: false, error: "unavailable", kind: "tools", detail: "Claude Code has tools it wasn't given: Read" });
    expect(existsSync(left)).toBe(false);
    await service.close();
  });
});

describe("in Ask", () => {
  function ask(state: CheckState, onTurn?: (r: ProgramRequest, set: (s: CheckState) => void) => void) {
    const turns: ProgramRequest[] = [];
    const service = new AskService({
      config: () => undefined,
      claudeGate: { state: () => state, now: async () => state },
      programs: {
        surfaces: () => ["claude-code"], hasModel: () => true, heartbeat: () => ({ "claude-code": { driver: { ok: true }, allowance: { out: false } } as unknown as SurfaceHeartbeat }),
        turn: async (request: ProgramRequest) => {
          turns.push(request);
          onTurn?.(request, (s) => (state = s));
          if (((await request.beforeStart?.()) ?? null) !== null) return { ok: false, error: "unavailable", kind: "unavailable", detail: "", trace: [], by: null } as unknown as TurnResult;
          return { ok: true, text: "It is.", finish: "stop", by: { surface: "claude-code", model: null, effort: null, tools: [], permissions: "" }, trace: [], artifacts: [], cleanup: () => undefined } as unknown as TurnResult;
        },
      } as never,
    });
    return { service, turns };
  }

  it("a checked version opens pages; one not checked yet, or found to go past the gate, searches only and says so", async () => {
    for (const [state, tools, note] of [
      [{ state: "passed" }, ["web search", "web fetch"], undefined],
      [{ state: "checking" }, ["web search"], /is checking this version, and lets it open pages once that passes/],
      [{ state: "refused", why: "x", kind: "past" }, ["web search"], /can't keep this version away from your home network/],
      [{ state: "refused", why: "x", kind: "unread", tries: 1 }, ["web search"], /is checking this version, and lets it open pages once that passes/],
      [{ state: "refused", why: "x", kind: "unread", tries: 2 }, ["web search"], /^onebrowser couldn't check this version, so Claude Code searches the web but opens no page: an answer may have less detail\. It tries the check again by itself\.$/],
    ] as [CheckState, string[], RegExp | undefined][]) {
      const { service, turns } = ask(state);
      const look = service.status().looked.find((l) => l.program === "claude-code")!;
      expect(look.state).toBe("ready");
      if (note) expect(look.note).toMatch(note);
      else expect(look).not.toHaveProperty("note");
      expect(await service.ask("What is it?")).toMatchObject({ ok: true });
      expect(turns.map((t) => t.tools)).toEqual([tools]);
    }
  });

  it("one with another tool isn't asked", async () => {
    const { service, turns } = ask({ state: "refused", why: "it has a tool this onebrowser doesn't know: Read", kind: "tools" });
    expect(service.status()).toMatchObject({ ready: null, next: { text: expect.stringContaining("Claude Code isn't asked: it has a tool") } });
    expect(await service.ask("What is it?")).toMatchObject({ ok: false, failure: "nobody_ready" });
    expect(turns).toEqual([]);
  });

  it("a turn that finds another tool in itself: the next program is asked, and with none the page says what it was", async () => {
    const turns: string[] = [];
    const beat = { driver: { ok: true }, allowance: { out: false } } as unknown as SurfaceHeartbeat;
    const make = (...on: string[]) => new AskService({
      config: () => ({ order: ["claude-code", "codex"] }),
      proven: () => true,
      tried: () => true,
      programs: {
        surfaces: () => on, hasModel: () => true, heartbeat: () => Object.fromEntries(on.map((s) => [s, beat])),
        turn: async (request: ProgramRequest) => {
          turns.push(request.surface);
          if (request.surface === "claude-code") return { ok: false, error: "unavailable", kind: "tools", detail: "Claude Code has tools it wasn't given: Read", trace: [{ n: 1, kind: "status" }], by: null } as unknown as TurnResult;
          return { ok: true, text: "It is.", finish: "stop", by: { surface: "codex", model: null, effort: null, tools: [], permissions: "" }, trace: [], artifacts: [], cleanup: () => undefined } as unknown as TurnResult;
        },
      } as never,
    });
    expect(await make("claude-code", "codex").ask("What is it?")).toMatchObject({ ok: true, by: { name: "Codex" } });
    expect(turns).toEqual(["claude-code", "codex"]);
    expect(await make("claude-code").ask("What is it?")).toMatchObject({ ok: false, failure: "nobody_ready", tried: [{ state: "new_tools" }], next: { text: "Claude Code isn't asked: it has tools it wasn't given: Read. Update onebrowser, then ask again." } });
  });

  it("an update in the wait for a place: started again to search only", async () => {
    let first = true;
    const { service, turns } = ask({ state: "passed" }, (_r, set) => (first && set({ state: "checking" }), (first = false)));
    expect(await service.ask("What is it?")).toMatchObject({ ok: true });
    expect(turns.map((t) => t.tools)).toEqual([["web search", "web fetch"], ["web search"]]);
  });

  it("its start with the search alone is still held to the web", () => {
    const settings = { ...ASK_CLAUDE_TURN, tools: ["web search"], folder: "/x" };
    const env = { ...claudeAdapter.fixedEnv!(settings), ...proxyEnv(`http://turn:${"0a".repeat(24)}@127.0.0.1:4000`) };
    const argv = claudeAdapter.argv(settings);
    expect(argv).toContain("--tools=WebSearch");
    expect(claudeAdapter.heldToWeb!.holds(argv, env)).toBe(true);
  });
});
