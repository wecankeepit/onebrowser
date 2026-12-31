/**
 * `POST /api/browse` (the manager's ruling, 30 October 2026), against a fake `claude` on PATH that replays the stream
 * of the real call made that day (test/fixtures/browse/example-com.jsonl). Nothing here reaches Claude or Chrome.
 *
 * Pinned: the call's arguments and its empty working directory; the answer, pages, actions, usage and model read from
 * the stream; the pinned browser first, a missing one failing closed with a row in the box; another browser, a host
 * outside those given, the step cap and the time limit each stopping the call; every tab it opened closed, or said;
 * one call at a time; the pages counted as browse's reads of their sites. A search call (5 November 2026, replaying
 * test/fixtures/browse/search-artbma.jsonl): no Chrome, its two tools, three at once beside the browse queue, its
 * fetches counted as search's reads. An answer call (card q1a): no tool and no MCP server in its arguments, any tool use
 * but the structured answer ending it, in the search slots.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import { connect } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { browseSchema, type BrowseConfig } from "../src/config/schema.ts";
import { answerWords, BrowseRunner, browseArgs, browseEnv, CLAUDE_MDS_OFF, CLOSE_TABS, maskAll, searchPrompt, TAB_GROUP_STEP, type BrowseRequest } from "../src/browse/run.ts";
import { BrowseStream, DENIAL_WORDS, tabAddressesIn } from "../src/browse/stream.ts";
import { browseRequestFrom, registerBrowseRoutes } from "../src/api/browse.ts";
import { leavesOwnSettingsOut } from "../src/programs/claude-code.ts";
import { gateIn } from "../src/programs/gate.ts";
import type { CheckState } from "../src/programs/version-check.ts";
import { ANSWER_SCHEMA, ANSWERER_INSTRUCTION, answerUser } from "../src/seats/answerer.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
/** Another of the owner's Chrome profiles, and the Windows machine, as the lists of 30 October 2026 showed them. */
const OTHER_PROFILE = "0b5e0000-0000-4000-8000-00000000b002";
const WINDOWS = "11111111-2222-4333-8444-555555555555";
const RECORDED = readFileSync("test/fixtures/browse/example-com.jsonl", "utf8").split("\n").filter(Boolean);
const SEARCHED_FOR_ARGS = readFileSync("test/fixtures/browse/search-artbma.jsonl", "utf8").split("\n").filter(Boolean);

let bin: string;
let scratch: string;
let path: string | undefined;
let events: { level: string; type: string; msg: string }[];
let pacer: [string, number][];
let device: ({ detail: string } | null)[];

beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "browse-bin-"));
  symlinkSync(resolve("test/fixtures/browse/fake-claude.mjs"), join(bin, "claude"));
  path = process.env["PATH"];
  process.env["PATH"] = `${bin}:${path ?? ""}`;
});

afterAll(() => {
  process.env["PATH"] = path;
  rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  left = [];
  scratch = mkdtempSync(join(tmpdir(), "browse-"));
  events = [];
  pacer = [];
  device = [];
  for (const key of ["FAKE_CLAUDE_STREAM", "FAKE_CLAUDE_ARGS", "FAKE_CLAUDE_DELAY_MS", "FAKE_CLAUDE_EXIT", "FAKE_CLAUDE_CLOSE", "FAKE_CLAUDE_INPUT"]) delete process.env[key];
  process.env["FAKE_CLAUDE_INPUT"] = join(scratch, "input.jsonl");
  process.env["FAKE_CLAUDE_ARGS"] = join(scratch, "args.json");
});

const config = (over: Partial<BrowseConfig> = {}): BrowseConfig =>
  browseSchema.parse({
    devices: [DEVICE],
    effort: {
      1: { model: "claude-haiku-5-5" },
      2: { model: "claude-sonnet-5-5", effort: "low" },
      3: { model: "claude-sonnet-5-5" },
      4: { model: "claude-opus-5-5", effort: "high" },
      5: { model: "claude-fable-5-1", effort: "max" },
    },
    ...over,
  });

function stream(lines: string[]): void {
  const file = join(scratch, "stream.jsonl");
  writeFileSync(file, lines.join("\n") + "\n");
  process.env["FAKE_CLAUDE_STREAM"] = file;
}

function runner(conf: BrowseConfig | null = config()): BrowseRunner {
  return new BrowseRunner({
    config: () => conf,
    deps: {
      underWay: (label) => (named.push(label), () => void named.push("ended")),
      record: (event) => events.push(event),
      appendPacerHistory: (key, at) => pacer.push([key, at]),
      noteBrowseDevice: (absent) => device.push(absent),
      noteTabsLeft: (where, count) => left.push([where, count]),
    },
  });
}

/** What the runner named as under way, and each end. */
let named: string[] = [];
let left: [string, number][] = [];
/** What the kept call was sent on stdin: its user messages' text and any interrupt (card F2). */
const sent = () => {
  try {
    return readFileSync(join(scratch, "input.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; message?: { content: string } });
  } catch {
    return [];
  }
};
/** A closing message's own lines: each tab closed, then its result (card F2). */
const closes = (tabs: number[], extra: string[] = []) => {
  const file = join(scratch, "close.jsonl");
  const lines = [
    ...extra,
    ...tabs.flatMap((tab, n) => [
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_end${n}`, name: "mcp__claude-in-chrome__tabs_close_mcp", input: { tabId: tab } }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_end${n}`, content: [{ type: "text", text: `Closed tab ${tab}.` }] }] } }),
    ]),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "DONE" }),
  ];
  writeFileSync(file, lines.join("\n") + "\n");
  process.env["FAKE_CLAUDE_CLOSE"] = file;
};

const request = (over: Partial<BrowseRequest> = {}): BrowseRequest => ({
  prompt: "open https://example.com and give its main heading",
  effort: 1,
  maxSteps: 40,
  timeoutMs: 20_000,
  ...over,
});

/** The recorded stream with its two tabs closed before the answer: an invented close, for the case the prompt asks. */
function closingTabs(): string[] {
  const at = RECORDED.findIndex((line) => line.includes('"text": "Browser in use'));
  const close = (n: number, tab: number) => [
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_close${n}`, name: "mcp__claude-in-chrome__tabs_close_mcp", input: { tabId: tab } }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_close${n}`, content: [{ type: "text", text: `Closed tab ${tab}.` }] }] } }),
  ];
  return [...RECORDED.slice(0, at), ...close(1, 401845873), ...close(2, 401845874), ...RECORDED.slice(at)];
}

/** The recorded stream's list result with another browser only, or with the pinned one not in use. */
function listing(browsers: object[]): string[] {
  return RECORDED.map((line) => (line.includes(`\\"deviceId\\":\\"${DEVICE}\\"`) ? line.replace(/\[\{\\"deviceId.*?\}\]/, JSON.stringify(JSON.stringify(browsers)).slice(1, -1)) : line));
}

describe("no tab of ours left behind (card F2: eleven of our tab groups were left in the owner's Chrome)", () => {
  it("sends one closing message when the call ends with tabs open, which closes them; the answer stays the call's", async () => {
    stream(RECORDED);
    closes([401845873, 401845874]);
    const outcome = await runner().run(request())!;
    const users = sent().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users).toHaveLength(2);
    expect(users[1]).toBe(CLOSE_TABS);
    expect(outcome.ok).toBe(true);
    expect(outcome.answer).not.toBe("DONE");
    expect(outcome.tabsLeftOpen).toEqual([]);
    expect(left).toEqual([]);
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(spawned.args).toEqual(expect.arrayContaining(["--input-format", "stream-json"]));
  });

  it("sends none when the call closed its own tabs", async () => {
    stream(closingTabs());
    await runner().run(request())!;
    expect(sent().filter((m) => m.type === "user")).toHaveLength(1);
  });

  it("after a violation interrupts the turn, awaits its end, then closes the tabs; the failure stays the violation", async () => {
    stream(RECORDED);
    closes([401845873, 401845874]);
    const outcome = await runner().run(request({ hosts: ["example.org"] }))!;
    expect(outcome.failure).toBe("host: navigate to example.com/, outside the hosts given");
    expect(sent().map((m) => m.type)).toEqual(["user", "control_request", "user"]);
    expect(outcome.tabsLeftOpen).toEqual([]);
  });

  it("holds the closing message to the tab tools: anything else ends it, and the tabs left raise a row naming the site", async () => {
    stream(RECORDED);
    closes([], [JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_nav", name: "mcp__claude-in-chrome__navigate", input: { url: "https://example.com/", tabId: 401845873 } }] } })]);
    const outcome = await runner().run(request())!;
    expect(outcome.ok).toBe(true);
    expect(outcome.tabsLeftOpen).toHaveLength(2);
    expect(left).toEqual([["example.com", 2]]);
    expect(events.at(-1)).toMatchObject({ level: "warn", type: "browse.completed" });
    expect(events.at(-1)!.msg).toContain("left 2 tab(s) open");
  });

  it("keeps a search call's one-shot form: it opens no tab", async () => {
    stream(SEARCHED_FOR_ARGS);
    named = [];
    await runner().run(request({ mode: "search", effort: 1, prompt: "bavova" }))!;
    // Card lw-restart-turns: named for a restart while it runs, by its kind alone.
    expect(named).toEqual(["search call", "ended"]);
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(spawned.args).not.toContain("--input-format");
    expect(sent()).toEqual([]);
  });
});

describe("card NU9: a search call's gate", () => {
  const proxies = () => (JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { proxies: Record<string, string> }).proxies;
  const answers = async (proxy: string) => {
    const { hostname, port } = new URL(proxy);
    return new Promise<boolean>((resolve) => { const s = connect(Number(port), hostname, () => (s.destroy(), resolve(true))); s.on("error", () => resolve(false)); });
  };

  it("is there for a search call and gone after it; an answer call and a browse call have none", async () => {
    vi.stubEnv("NO_PROXY", "*");
    for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "no_proxy"]) vi.stubEnv(name, undefined);
    stream(SEARCHED_FOR_ARGS);
    await runner().run(request({ mode: "search", effort: 1, prompt: "artbma" }))!;
    const given = proxies();
    expect(gateIn(given)).toBe(true);
    expect(await answers(given["HTTPS_PROXY"]!)).toBe(false);
    expect(events.map((e) => e.type)).toEqual(["websearch.completed"]);
    stream([JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "x", structured_output: { kind: "decline", reason: "no" } })]);
    await runner().run(request({ mode: "answer", prompt: "q", system: "s", maxSteps: 1, timeoutMs: 20_000 }))!;
    expect(proxies()["HTTPS_PROXY"]).toBeUndefined();
    stream(RECORDED);
    await runner().run(request())!;
    expect(proxies()["HTTPS_PROXY"]).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("opens pages only on a version of Claude Code that is known to use the gate, and waits a moment for one that is new here", async () => {
    const ran: string[][] = [];
    const asked: string[] = [];
    const call = async (states: CheckState[], looks: Promise<void> = Promise.resolve()) => {
      ran.length = 0;
      const spawn = ((_: string, args: string[]) => {
        ran.push(args);
        throw new Error("made-up");
      }) as never;
      const claudeGate = { now: async () => (states.length > 1 ? states.shift()! : states[0]!), settled: () => (asked.push("waited"), looks) };
      const only = new BrowseRunner({ deps: { claudeGate, record: () => undefined, appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined }, config: () => config(), spawn });
      return await only.run(request({ mode: "search", effort: 1, prompt: "x" }))!.catch(() => null);
    };
    const tools = () => ran[0]?.filter((arg) => /^--(tools|allowedTools)=/.test(arg));
    const both = ["--tools=WebSearch,WebFetch", "--allowedTools=WebSearch,WebFetch"];
    const one = ["--tools=WebSearch", "--allowedTools=WebSearch"];
    await call([{ state: "passed" }]);
    expect(tools()).toEqual(both);
    expect(asked).toEqual([]);
    await call([{ state: "checking" }, { state: "passed" }]);
    expect([tools(), asked]).toEqual([both, ["waited"]]);
    await call([{ state: "checking" }]);
    expect(tools()).toEqual(one);
    await call([{ state: "refused", why: "w", kind: "past" }]);
    expect(tools()).toEqual(one);
    expect(await call([{ state: "refused", why: "w", kind: "tools" }])).toMatchObject({ ok: false, failure: expect.stringContaining("has a tool that a search call mustn't have") });
    expect(ran).toEqual([]);
    expect(searchPrompt(request({ mode: "search", hosts: ["example.com"], prompt: "x" }), false)).not.toMatch(/WebFetch|example\.com/);
  });

  it("leaves the person's own settings out, where another proxy or a hook could stand", async () => {
    const args = browseArgs(request({ mode: "search", effort: 1, prompt: "x" }), config());
    expect(leavesOwnSettingsOut(args)).toBe(true);
    // A start that would load them isn't made.
    let started = 0;
    const only = new BrowseRunner({ deps: { record: () => undefined, appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined }, config: () => config(), spawn: (() => { started++; throw new Error("no"); }) as never });
    expect(await only.run(request({ mode: "search", effort: 1, prompt: "x", schema: { type: "object" }, autoModeAllow: "x" }))!).toMatchObject({ ok: false, failure: "the call can't be kept to public web pages, so it wasn't started" });
    expect(started).toBe(0);
    // Nor an answer call's, which has no gate: its own settings switch is looked at right before the start (here its system prompt reads as one that would load others).
    expect(leavesOwnSettingsOut(browseArgs(request({ mode: "answer", prompt: "q", system: "s" }), config()))).toBe(true);
    expect(await only.run(request({ mode: "answer", prompt: "q", system: "--settings", maxSteps: 1, timeoutMs: 20_000 }))!).toMatchObject({ ok: false, failure: expect.stringContaining("own Claude Code settings") });
    expect(started).toBe(0);
  });

  it("is gone when the start fails", async () => {
    let given: Record<string, string> = {};
    const only = new BrowseRunner({ deps: { record: () => undefined, appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined }, config: () => config(), spawn: ((_c: string, _a: string[], o: { env: Record<string, string> }) => { given = o.env; throw new Error("spawn E2BIG"); }) as never });
    await expect(only.run(request({ mode: "search", effort: 1, prompt: "x" }))!).rejects.toThrow("E2BIG");
    expect(gateIn(given)).toBe(true);
    expect(await answers(given["HTTPS_PROXY"]!)).toBe(false);
  });

  it("isn't named in what is written of a failure, and a computer's own way out is, by its name alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nu9-err-"));
    const program = join(dir, "claude");
    writeFileSync(program, `#!${process.execPath}\nprocess.stdin.resume().on("end", () => { console.error("first line"); console.error("proxy " + process.env.HTTPS_PROXY + " failed, see /home/somebody/x"); process.exit(1); });\n`);
    chmodSync(program, 0o755);
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://gateway.example/secret");
    for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(name, undefined);
    const said: string[] = [];
    const only = new BrowseRunner({ deps: { record: (e) => said.push(e.msg), log: (f) => said.push(JSON.stringify(f)), appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined }, config: () => ({ ...config(), binary: program }) });
    const outcome = await only.run(request({ mode: "search", effort: 1, prompt: "x" }))!;
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    expect(outcome.failure).toBe("claude exited 1: proxy <url> failed, see <path>; this computer's own ANTHROPIC_BASE_URL isn't used here: a search call goes to public web addresses directly");
    expect(said).toHaveLength(2);
    expect(said.join()).not.toMatch(/turn:|gateway|somebody/);
  });
});

describe("card BR1: no memory file of the owner's comes into a call", () => {
  const mds = () => (JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { mds: string | null }).mds;
  const THEIRS = "CLAUDE_CODE_DISABLE_CLAUDE_MDS";

  it("sets the CLI's memory-file switch on a browse call, a search call and an answer call", async () => {
    stream(RECORDED);
    await runner().run(request())!;
    expect(mds()).toBe("1");
    stream(SEARCHED_FOR_ARGS);
    await runner().run(request({ mode: "search", effort: 1, prompt: "bavova" }))!;
    expect(mds()).toBe("1");
    stream([JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "x", structured_output: { kind: "decline", reason: "no" } })]);
    await runner().run(request({ mode: "answer", prompt: "q", system: "s", maxSteps: 1, timeoutMs: 20_000 }))!;
    expect(mds()).toBe("1");
  });

  it("keeps the rest of the environment as it was, whatever it had of its own, and changes nobody's copy of it", () => {
    const base = { PATH: "/usr/bin", HOME: "/h", [THEIRS]: "0" } as NodeJS.ProcessEnv;
    expect(browseEnv(base)).toEqual({ PATH: "/usr/bin", HOME: "/h", [THEIRS]: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
    expect(base[THEIRS]).toBe("0");
    expect(browseEnv({})).toEqual({ [THEIRS]: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
    // Nothing that would bill an API or cloud account instead of the plan it is signed in to.
    expect(browseEnv({ ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", PATH: "/usr/bin" })).toEqual({ PATH: "/usr/bin", [THEIRS]: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
    expect(CLAUDE_MDS_OFF).toBe(THEIRS);
  });

  it("changes no argument: the plan's sign-in and the extension are the CLI's own, and the list of flags is as before", () => {
    const args = browseArgs(request(), config());
    expect(args.slice(0, 2)).toEqual(["-p", "--chrome"]);
    expect(args.join(" ")).not.toMatch(/bare|safe-mode|restricted|setting-sources/);
  });
});

describe("a call asks for its tab group with createIfEmpty (26 December 2026: one went without and could not ask again)", () => {
  it("says it in every first message that drives Chrome, and not in the closing one, which would open a tab", () => {
    expect(TAB_GROUP_STEP).toContain("Call tabs_context_mcp once, now, with createIfEmpty set to true, for your tab group");
    expect(CLOSE_TABS).not.toContain("createIfEmpty");
    // The seats' four first messages use the same sentence, and no other form of it is written anywhere.
    const seats = readFileSync("src/seats/turn.ts", "utf8");
    expect(seats.match(/\bTAB_GROUP_STEP,\n/g)).toHaveLength(4);
    expect(seats + readFileSync("src/browse/run.ts", "utf8")).not.toMatch(/tabs_context_mcp once, now, for your tab group/);
  });
});

describe("one browse call", () => {
  it("runs claude -p with the chrome tools only, the effort's model, from an empty folder, and reads the stream", async () => {
    stream(RECORDED);
    const outcome = await runner().run(request())!;
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[]; cwd: string; prompt: string };
    expect(spawned.args.slice(0, 2)).toEqual(["-p", "--chrome"]);
    // The prompt on stdin, never in the arguments (so never in `ps`).
    expect(spawned.args.join(" ")).not.toContain("Of these deviceIds");
    expect(spawned.args.join(" ")).not.toContain("open https://example.com");
    expect(spawned.prompt).toContain("open https://example.com and give its main heading");
    expect(spawned.args).toEqual(expect.arrayContaining(["--chrome", "--model", "claude-haiku-5-5", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--permission-prompts", "none", "--allowedTools=mcp__claude-in-chrome__*"]));
    expect(spawned.args).not.toContain("--effort");
    expect(spawned.prompt).toContain(`Of these deviceIds, in this order — ${DEVICE} — the browser to use is the first one listed`);
    expect(spawned.prompt).toContain("Never use any other browser, even one already in use.");
    expect(spawned.prompt).toContain("close every tab in your tab group with tabs_close_mcp");
    expect(spawned.cwd).toMatch(/onebrowser-browse-/);
    expect(existsSync(spawned.cwd)).toBe(false);

    expect(outcome).toMatchObject({
      ok: true,
      failure: null,
      device: DEVICE,
      listed: [{ deviceId: DEVICE, osPlatform: "macOS" }],
      model: "claude-haiku-5-5",
      terminalReason: "completed",
      steps: 8,
      pages: [{ url: "https://example.com/", title: null, at: expect.any(String) }],
      usage: expect.objectContaining({ output_tokens: 1521 }),
      permissionDenials: [],
    });
    expect(String(outcome.answer)).toContain("Example Domain");
    expect(outcome.actions.map((a) => [a.tool, a.ok])).toEqual([
      ["Skill", true],
      ["ToolSearch", true],
      ["list_connected_browsers", true],
      // The first tabs_create_mcp failed: "This session has no tab group of its own".
      ["tabs_create_mcp", false],
      ["tabs_context_mcp", true],
      ["tabs_create_mcp", true],
      ["navigate", true],
      ["read_page", true],
    ]);
    expect(outcome.actions.find((a) => a.tool === "navigate")).toMatchObject({ target: "example.com/", ok: true });
    // It left its two tabs open, as the real call did: said, not hidden.
    expect(outcome.tabsLeftOpen.sort()).toEqual([401845873, 401845874]);
    expect(events).toEqual([{ level: "warn", type: "browse.completed", msg: expect.stringMatching(new RegExp(`^effort 1 \\(claude-haiku-5-5\\): 8 steps, example\\.com, \\d+ ms, in ${DEVICE} of \\[${DEVICE} macOS\\]; left 2 tab\\(s\\) open$`)) }]);
    expect(pacer.map(([key]) => key)).toEqual(["browse", "browse@example.com"]);
    expect(device).toEqual([null]);
  });

  it("is quiet about tabs when it closed every one it opened", async () => {
    stream(closingTabs());
    const outcome = await runner().run(request())!;
    expect(outcome.tabsLeftOpen).toEqual([]);
    expect(events[0]).toMatchObject({ level: "info", type: "browse.completed" });
  });

  it("passes the effort's level, the answer schema and the policy file by reference", async () => {
    stream(closingTabs());
    const schema = { type: "object", properties: { heading: { type: "string" } }, required: ["heading"] };
    await runner(config({ policy_file: "/Users/x/.config/onebrowser/browse-policy.md" })).run(request({ effort: 5, schema }))!;
    const { args } = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(args).toEqual(expect.arrayContaining(["--model", "claude-fable-5-1", "--effort", "max", "--json-schema", JSON.stringify(schema), "--append-system-prompt-file", "/Users/x/.config/onebrowser/browse-policy.md"]));
  });
});

describe("a call that carries a secret", () => {
  const CODE = "RC9X7Y5Z3W";
  /** The recorded stream with the code echoed where a call could echo it: a page it opened, a denial's input, the answer. */
  function echoing(): string[] {
    const at = RECORDED.findIndex((line) => line.includes('"type": "result"') || line.includes('"type":"result"'));
    const extra = [
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_nav2", name: "mcp__claude-in-chrome__navigate", input: { url: `https://example.com/p/abc/enter-redemption-code/${CODE}`, tabId: 401845874 } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_nav2", content: [{ type: "text", text: `Navigated to https://example.com/p/abc/enter-redemption-code/${CODE}` }] }] } },
    ].map((line) => JSON.stringify(line));
    const result = JSON.parse(RECORDED[at]!) as Record<string, unknown>;
    result["result"] = `I opened /p/abc/enter-redemption-code/${CODE} (or ${encodeURIComponent(CODE)}) as asked.`;
    result["permission_denials"] = [{ tool_name: "mcp__claude-in-chrome__find", tool_use_id: "toolu_x", tool_input: { query: `link to ${CODE}` } }];
    return [...closingTabs().slice(0, closingTabs().findIndex((line) => line === RECORDED[at])), ...extra, JSON.stringify(result)];
  }

  it("writes <code> for it in the outcome, its event and its log line, and the prompt goes on stdin", async () => {
    stream(echoing());
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const masked = new BrowseRunner({
      config: () => config(),
      deps: { record: (event) => events.push(event), appendPacerHistory: () => {}, noteBrowseDevice: () => {}, log: (fields, msg) => lines.push({ fields, msg }) },
    });
    const outcome = (await masked.run(request({ prompt: `open https://example.com/p/abc/enter-redemption-code/${CODE}`, secrets: [CODE] })))!;
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[]; prompt: string };
    expect(spawned.prompt).toContain(CODE);
    expect(JSON.stringify(spawned.args)).not.toContain(CODE);
    for (const written of [outcome, events, lines]) {
      expect(JSON.stringify(written)).not.toContain(CODE);
      expect(JSON.stringify(written)).not.toContain(encodeURIComponent(CODE));
    }
    expect(outcome.pages.map((page) => page.url)).toContain("https://example.com/p/abc/enter-redemption-code/<code>");
    expect(outcome.answer).toContain("enter-redemption-code/<code>");
    expect(JSON.stringify(outcome.permissionDenials)).toContain("link to <code>");
    expect(lines).toEqual([expect.objectContaining({ msg: "browse call" })]);
    expect((lines[0]!.fields["browse"] as { prompt: string }).prompt).toBe("open https://example.com/p/abc/enter-redemption-code/<code>");
  });

  it("keeps WSJ's credentials out of everything it writes when the call types them, each masked by its own name (plan 436dfc9)", async () => {
    const PASSWORD = "Xxxxted-Pass-7731";
    const EMAIL = "planted.reader@example.test";
    const at = RECORDED.findIndex((line) => line.includes('"type": "result"'));
    const typing = [
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_t1", name: "mcp__claude-in-chrome__computer", input: { action: "type", text: EMAIL, tabId: 401845874 } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_t1", content: [{ type: "text", text: `Typed "${EMAIL}"` }] }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_t2", name: "mcp__claude-in-chrome__computer", input: { action: "type", text: PASSWORD, tabId: 401845874 } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_t2", content: [{ type: "text", text: `Typed "${PASSWORD}"` }] }] } },
    ].map((line) => JSON.stringify(line));
    const result = JSON.parse(RECORDED[at]!) as Record<string, unknown>;
    result["result"] = `Signed in as ${EMAIL} with ${PASSWORD} (${encodeURIComponent(PASSWORD)}).`;
    result["permission_denials"] = [{ tool_name: "mcp__claude-in-chrome__form_input", tool_use_id: "toolu_x", tool_input: { value: PASSWORD } }];
    stream([...closingTabs().slice(0, closingTabs().findIndex((line) => line === RECORDED[at])), ...typing, JSON.stringify(result)]);
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const masked = new BrowseRunner({
      config: () => config(),
      deps: { record: (event) => events.push(event), appendPacerHistory: () => {}, noteBrowseDevice: () => {}, log: (fields, msg) => lines.push({ fields, msg }) },
    });
    const outcome = (await masked.run(request({ prompt: `sign in with ${EMAIL} and ${PASSWORD}`, secrets: ["RC9X7Y5Z3W", { value: EMAIL, as: "<e-mail>" }, { value: PASSWORD, as: "<password>" }] })))!;
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[]; prompt: string };
    // Only the prompt on stdin holds them; argv, the outcome, the event and the line do not.
    expect(spawned.prompt).toContain(PASSWORD);
    for (const written of [spawned.args, outcome, events, lines]) {
      expect(JSON.stringify(written)).not.toContain(PASSWORD);
      expect(JSON.stringify(written)).not.toContain(encodeURIComponent(PASSWORD));
      expect(JSON.stringify(written)).not.toContain(EMAIL);
    }
    expect(outcome.answer).toBe("Signed in as <e-mail> with <password> (<password>).");
    expect((lines[0]!.fields["browse"] as { prompt: string }).prompt).toBe("sign in with <e-mail> and <password>");
    // The stream keeps a typing action by its tool alone: no text field reaches the outcome.
    expect(outcome.actions.filter((action) => action.tool === "computer")).toEqual(expect.arrayContaining([expect.objectContaining({ tool: "computer", target: null })]));
  });

  it("masks the encoded form, the longer form first, and leaves a call with no secrets alone", () => {
    expect(maskAll({ a: ["x a/b y", "x a%2Fb y"], n: 3 }, ["a/b"])).toEqual({ a: ["x <code> y", "x <code> y"], n: 3 });
    expect(maskAll("same", [])).toBe("same");
  });

  it("writes <e-mail> for every e-mail-shaped string, with or without secrets (3 November 2026)", () => {
    expect(maskAll({ why: "tied to an e-mail that isn't the owner's address (zelda.quill@example.com)." }, [])).toEqual({ why: "tied to an e-mail that isn't the owner's address (<e-mail>)." });
    expect(maskAll(["a z.q+wsj@mail.example.example b", "no address here"], ["x"])).toEqual(["a <e-mail> b", "no address here"]);
  });
});

describe("the pinned browser", () => {
  /** Measured 21:17Z, 30 October 2026: the owner's Chrome quit, and the list held only the Windows machine, in use. */
  it("fails closed when the owner's Chrome is not listed, even with the Windows machine listed and in use, with a row for the box", async () => {
    stream(listing([{ deviceId: WINDOWS, name: "Browser 1", osPlatform: "Windows", isLocal: false, inUse: true }]));
    const outcome = await runner().run(request())!;
    expect(outcome).toMatchObject({ ok: false, failure: "device_absent: the owner's Chrome is not open, or not connected", device: null, listed: [{ deviceId: WINDOWS, osPlatform: "Windows" }], pages: [], tabsLeftOpen: [] });
    expect(outcome.actions.map((a) => a.tool)).toEqual(["Skill", "ToolSearch", "list_connected_browsers"]);
    expect(device).toEqual([{ detail: "the owner's Chrome is not open, or not connected" }]);
    expect(events[0]).toMatchObject({ level: "warn", type: "browse.failed", msg: `effort 1: device_absent: the owner's Chrome is not open, or not connected; 3 steps, no page, in no browser of [${WINDOWS} Windows]` });
  });

  it("takes the first allowlisted profile listed, in the owner's order", async () => {
    stream(listing([{ deviceId: OTHER_PROFILE, osPlatform: "macOS", isLocal: true, inUse: false }, { deviceId: DEVICE, osPlatform: "macOS", isLocal: true, inUse: true }]));
    const outcome = await runner(config({ devices: [DEVICE, OTHER_PROFILE] })).run(request())!;
    expect(outcome).toMatchObject({ ok: true, device: DEVICE });
    // The other order makes the not-in-use profile the one, and the recorded call never selected it: stopped.
    stream(listing([{ deviceId: OTHER_PROFILE, osPlatform: "macOS", isLocal: true, inUse: false }, { deviceId: DEVICE, osPlatform: "macOS", isLocal: true, inUse: true }]));
    const other = await runner(config({ devices: [OTHER_PROFILE, DEVICE] })).run(request())!;
    expect(other).toMatchObject({ ok: false, device: OTHER_PROFILE, failure: "before_device: tabs_create_mcp before the owner's Chrome was in use" });
  });

  it("names a browser on this Mac the allowlist does not know, and does not use it", async () => {
    stream(listing([{ deviceId: OTHER_PROFILE, osPlatform: "macOS", isLocal: true, inUse: true }]));
    const outcome = await runner().run(request())!;
    expect(outcome.failure).toBe(`device_absent: the owner's Chrome is not open, or not connected; a browser on this Mac not in browse.devices: ${OTHER_PROFILE}`);
    expect(outcome.pages).toEqual([]);
  });

  it("refuses an allowlisted id that is not on this Mac by what the list says", async () => {
    for (const [as, words] of [
      [{ osPlatform: "Windows", isLocal: true }, "Windows"],
      [{ osPlatform: "macOS", isLocal: false }, "not local"],
      [{ osPlatform: "macOS", isLocal: true, onThisComputer: false }, "another computer"],
    ] as const) {
      stream(listing([{ deviceId: DEVICE, inUse: true, ...as }]));
      expect((await runner().run(request()))!.failure, words).toMatch(/^device_absent: the owner's Chrome is not open/);
    }
    stream(listing([{ deviceId: DEVICE, osPlatform: "macOS", isLocal: true, onThisComputer: true, inUse: true }]));
    expect((await runner().run(request()))!.ok).toBe(true);
  });

  it("stops a call that acts before selecting it when it is listed but not in use", async () => {
    stream(listing([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: false }]));
    const outcome = await runner().run(request())!;
    expect(outcome.failure).toBe("before_device: tabs_create_mcp before the owner's Chrome was in use");
  });

  /** The recorded stream up to its list result, the pinned browser listed but not in use, then the given messages. */
  function selecting(messages: object[]): string[] {
    const listed = listing([{ deviceId: DEVICE, name: "Browser 2", osPlatform: "macOS", isLocal: true, onThisComputer: true }]);
    const at = listed.findIndex((line) => line.includes(`\\"deviceId\\":\\"${DEVICE}\\"`));
    return [...listed.slice(0, at + 1), ...messages.map((message) => JSON.stringify(message)), ...RECORDED.slice(-1)];
  }
  const use = (id: string, name: string, input: object = {}) => ({ type: "tool_use", id, name: `mcp__claude-in-chrome__${name}`, input });
  const result = (id: string, text: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });

  it("stops select_browser and another chrome tool sent in one message, as both live calls did on 3 November 2026", async () => {
    stream(
      selecting([
        { type: "assistant", message: { role: "assistant", content: [use("toolu_sel", "select_browser", { deviceId: DEVICE }), use("toolu_ctx", "tabs_context_mcp", { createIfEmpty: true })] } },
        result("toolu_sel", "Selected Browser 2."),
        result("toolu_ctx", "Tab group with 1 tab."),
      ]),
    );
    const outcome = await runner().run(request())!;
    expect(outcome).toMatchObject({ ok: false, device: DEVICE, failure: "before_device: tabs_context_mcp before the owner's Chrome was in use", pages: [] });
  });

  it("asks for select_browser alone and its result awaited, and lets the next tool through once it has come", async () => {
    stream(
      selecting([
        { type: "assistant", message: { role: "assistant", content: [use("toolu_sel", "select_browser", { deviceId: DEVICE })] } },
        result("toolu_sel", "Selected Browser 2."),
        { type: "assistant", message: { role: "assistant", content: [use("toolu_ctx", "tabs_context_mcp", { createIfEmpty: true })] } },
        result("toolu_ctx", "Tab group with 1 tab."),
      ]),
    );
    const outcome = await runner().run(request())!;
    expect(outcome).toMatchObject({ ok: true, failure: null, device: DEVICE });
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { prompt: string };
    expect(spawned.prompt).toContain("call select_browser with its deviceId, alone, and wait for its result before calling any other tool");
  });

  it("stops a call that selects any other browser", async () => {
    const at = RECORDED.findIndex((line) => line.includes("tabs_create_mcp"));
    const other = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_other", name: "mcp__claude-in-chrome__switch_browser", input: { deviceId: WINDOWS } }] } });
    stream([...RECORDED.slice(0, at), other, ...RECORDED.slice(at)]);
    expect((await runner().run(request())!).failure).toBe("wrong_device: switch_browser asked for a browser other than the owner's Chrome it listed");
  });

  it("puts a row in the box once per absence, which the next call that finds it clears", () => {
    const registry = new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    registry.noteBrowseDevice({ detail: "the owner's Chrome is not open, or not connected" });
    registry.noteBrowseDevice({ detail: "the owner's Chrome is not open, or not connected" });
    const rows = registry.status().attention.filter((row) => row.type === "browse");
    expect(rows).toEqual([expect.objectContaining({ id: "browse:device", action: "acknowledge", ask: expect.stringContaining("did nothing: the owner's Chrome is not open, or not connected") })]);
    expect(registry.acknowledgeAttention("browse:device")).toBe(true);
    expect(registry.status().attention.some((row) => row.type === "browse")).toBe(false);
    registry.noteBrowseDevice(null);
    registry.noteBrowseDevice({ detail: "again" });
    expect(registry.status().attention.some((row) => row.type === "browse")).toBe(true);
  });
});

describe("the call's other limits", () => {
  it("stops at a host outside those given", async () => {
    stream(closingTabs());
    const outcome = await runner().run(request({ hosts: ["example.org"] }))!;
    expect(outcome.failure).toBe("host: navigate to example.com/, outside the hosts given");
    expect(outcome.pages).toEqual([]);
  });

  describe("every tab's address after each step (card v, plan 178bcb9)", () => {
    // The recorded call's navigate result names its tab as Chrome reports it; a ninth tool use, before the closing
    // words, reports the tabs after it as the extension does (measured 10 November 2026: a Tab Context part).
    const NAVIGATED = RECORDED.findIndex((line) => line.includes("Navigated to https://example.com/"));
    const tabs = (lines: [number, string][]) => `\n\nTab Context:\n- Executed on tabId: ${lines[0]![0]}\n- Available tabs:\n${lines.map(([id, url]) => `  • tabId ${id}: "a page" ("${url}")`).join("\n")}`;
    const after = (tool: string, input: object, reported: string) => {
      const at = RECORDED.length - 2;
      return [
        ...RECORDED.slice(0, at),
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_step", name: `mcp__claude-in-chrome__${tool}`, input }] } }),
        JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_step", content: [{ type: "text", text: "Clicked." }, { type: "text", text: reported }] }] } }),
        ...RECORDED.slice(at),
      ];
    };
    const click = { action: "left_click", coordinate: [200, 300], tabId: 401845874 };

    it("ends a call whose click lands off the hosts, naming the host and path, never the query", async () => {
      stream(after("computer", click, tabs([[401845874, "https://www.iana.org/help/example-domains?from=example.com#top"]])));
      const outcome = await runner().run(request({ hosts: ["example.com"] }))!;
      expect(outcome).toMatchObject({ ok: false, failure: "host: computer left a tab at www.iana.org/help/example-domains, outside the hosts given" });
      expect(JSON.stringify(events)).not.toContain("from=example.com");
    });

    it("ends a call when a new tab opens off the hosts, beside one on them", async () => {
      stream(after("computer", click, tabs([[401845874, "https://example.com/"], [401845875, "https://example.org/elsewhere"]])));
      expect((await runner().run(request({ hosts: ["example.com"] }))!).failure).toBe("host: computer left a tab at example.org/elsewhere, outside the hosts given");
    });

    it("ends a call when a script moves the tab off the hosts", async () => {
      stream(after("javascript_tool", { action: "javascript_exec", text: "location.href = 'https://example.net/'", tabId: 401845874 }, tabs([[401845874, "https://example.net/"]])));
      expect((await runner().run(request({ hosts: ["example.com"] }))!).failure).toBe("host: javascript_tool left a tab at example.net/, outside the hosts given");
    });

    it("ends a call whose navigate, asked for a host given, is redirected off them", async () => {
      const redirected = RECORDED.map((line, i) => (i === NAVIGATED ? line.replaceAll("https://example.com/", "https://www.example.net/landing?q=1") : line));
      stream(redirected);
      const outcome = await runner().run(request({ hosts: ["example.com"] }))!;
      expect(outcome.failure).toBe("host: navigate landed on www.example.net/landing, outside the hosts given");
      expect(outcome.pages.map((page) => page.url)).toEqual(["https://www.example.net/landing"]);
    });

    it("lets a call through whose tabs stay on the hosts, a new-tab page, a blank one and a failed load's included", async () => {
      stream(after("computer", click, tabs([[401845874, "https://www.example.com/more?x=1"], [401845873, "chrome://newtab/"], [401845875, "about:blank"], [401845876, ""], [401845877, "chrome-error://chromewebdata/"]])));
      expect(await runner().run(request({ hosts: ["example.com"] }))!).toMatchObject({ ok: true, failure: null });
    });

    it("changes nothing with no hosts given: the make's own-page browse goes where it goes", async () => {
      stream(after("computer", click, tabs([[401845874, "https://www.iana.org/help/example-domains"], [401845875, "https://example.org/elsewhere"]])));
      expect(await runner().run(request())!).toMatchObject({ ok: true, failure: null });
      stream(RECORDED.map((line, i) => (i === NAVIGATED ? line.replaceAll("https://example.com/", "https://www.example.net/landing") : line)));
      expect(await runner().run(request({ hosts: [] }))!).toMatchObject({ ok: true, failure: null });
    });

    it("reads tabs_context_mcp's availableTabs as well as Tab Context lines", () => {
      expect(tabAddressesIn('{"availableTabs":[{"tabId":1,"title":"New Tab","url":"chrome://newtab/"},{"tabId":2,"title":"x","url":"https://example.org/"}],"tabGroupId":3}\n\nTab Context:\n- Available tabs:\n  • tabId 1: "New \\"Tab\\"" ("chrome://newtab/")')).toEqual({ addresses: ["chrome://newtab/", "chrome://newtab/", "https://example.org/"], unread: 0 });
    });

    it("reads a tab's address from its line's end whatever its title holds, and fails closed on a line it cannot read (card w, plan cded70e)", async () => {
      // The manager's lines: a bare quote in a title the page chose, which the pattern before card w left unread.
      const bare = '\n\nTab Context:\n- Executed on tabId: 5\n- Available tabs:\n  • tabId 5: "He said "hi" today" ("https://evil.example/x")\n  • tabId 6: "Plain" ("https://ok.example/")';
      expect(tabAddressesIn(bare)).toEqual({ addresses: ["https://evil.example/x", "https://ok.example/"], unread: 0 });
      // A title that ends like an address: the line's last one is the tab's.
      expect(tabAddressesIn('  • tabId 7: "x" ("https://ok.example/")" ("https://evil.example/y")').addresses).toEqual(["https://evil.example/y"]);
      // The extension's own escaping, as measured: read the same.
      expect(tabAddressesIn('  • tabId 8: "He said \\"hi\\" today" ("https://tgif.example.org/")')).toEqual({ addresses: ["https://tgif.example.org/"], unread: 0 });
      stream(after("computer", click, bare));
      expect((await runner().run(request({ hosts: ["ok.example", "example.com"] }))!).failure).toBe("host: computer left a tab at evil.example/x, outside the hosts given");
      // A tab line cut short: its address may be anywhere, so the call ends, naming no page text.
      const cut = '\n\nTab Context:\n- Executed on tabId: 401845874\n- Available tabs:\n  • tabId 401845874: "A title the page chose';
      expect(tabAddressesIn(cut)).toEqual({ addresses: [], unread: 1 });
      stream(after("computer", click, cut));
      const outcome = await runner().run(request({ hosts: ["example.com"] }))!;
      expect(outcome.failure).toBe("host: computer's result named 1 tab(s) without a readable address");
      expect(JSON.stringify(events)).not.toContain("A title the page chose");
    });
  });

  it("allows a host's subdomains when the host is given", async () => {
    stream(closingTabs());
    expect((await runner().run(request({ hosts: ["example.com"] }))!).ok).toBe(true);
  });

  it("stops at the step cap", async () => {
    stream(RECORDED);
    expect((await runner().run(request({ maxSteps: 3 }))!).failure).toBe("steps: more than 3 steps");
  });

  it("leaves the answer out of the step cap, and still stops at one browsing step too many (card p, plan f52272e)", async () => {
    // The recorded call's eight tool uses (seven steps: its list_connected_browsers is not one, card s), then a ninth
    // before its closing words: the answer, or one more read.
    const ninth = (name: string, input: object) => {
      const at = RECORDED.length - 2;
      return [
        ...RECORDED.slice(0, at),
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_ninth", name, input }] } }),
        JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ninth", content: [{ type: "text", text: "ok" }] }] } }),
        ...RECORDED.slice(at),
      ];
    };
    stream(ninth("StructuredOutput", { heading: "Example Domain" }));
    const answered = await runner().run(request({ maxSteps: 7 }))!;
    expect(answered).toMatchObject({ ok: true, failure: null, steps: 9 });
    expect(answered.actions.at(-1)?.tool).toBe("StructuredOutput");
    stream(ninth("mcp__claude-in-chrome__get_page_text", { tabId: 401845874 }));
    const read = await runner().run(request({ maxSteps: 7 }))!;
    expect(read).toMatchObject({ ok: false, failure: "steps: more than 7 steps", steps: 9 });
  });

  it("refuses browser_batch in its arguments, and ends a call that uses it all the same (card t, plan f2fbbd8)", async () => {
    // A batch after the recorded navigate: two actions in one tool use, the second leaving for another host.
    const at = RECORDED.length - 2;
    const batch = [
      ...RECORDED.slice(0, at),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_batch", name: "mcp__claude-in-chrome__browser_batch", input: { actions: [{ name: "get_page_text", input: { tabId: 401845874 } }, { name: "navigate", input: { url: "https://example.org/", tabId: 401845874 } }] } }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_batch", content: [{ type: "text", text: "ok" }] }] } }),
      ...RECORDED.slice(at),
    ];
    stream(batch);
    const outcome = await runner().run(request({ hosts: ["example.com"] }))!;
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(spawned.args).toContain("--disallowedTools=mcp__claude-in-chrome__browser_batch");
    expect(outcome).toMatchObject({ ok: false, failure: "batch: browser_batch of 2 action(s), whose actions cannot be checked one by one" });
    expect(outcome.actions.at(-1)?.tool).toBe("browser_batch");
    expect(events[0]).toMatchObject({ level: "warn", type: "browse.failed", msg: expect.stringMatching(/^effort 1: batch: browser_batch of 2 action\(s\)/) });
    // A search call has no Chrome, so nothing of Chrome's to refuse.
    stream(SEARCHED_FOR_ARGS);
    await runner().run(request({ mode: "search" }))!;
    expect((JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] }).args.join(" ")).not.toContain("disallowedTools");
  });

  it("leaves choosing the browser out of the step cap too, and asks for the tab group once (card s, plan 5422c2e)", async () => {
    // The recorded call's eight tool uses hold one list_connected_browsers: seven steps against the cap.
    stream(RECORDED);
    expect(await runner().run(request({ maxSteps: 7 }))!).toMatchObject({ ok: true, failure: null, steps: 8 });
    stream(RECORDED);
    expect(await runner().run(request({ maxSteps: 6 }))!).toMatchObject({ ok: false, failure: "steps: more than 6 steps" });
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { prompt: string };
    expect(spawned.prompt).toContain("\n3. Call tabs_context_mcp once, now, with createIfEmpty set to true, for your tab group, and do not call it again.\n4. The request: ");
    expect(spawned.prompt).toContain("\n5. Before you answer, close every tab");
    await runner().run(request({ maxSteps: 6, hosts: ["example.com"] }))!;
    const hosted = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { prompt: string };
    expect(hosted.prompt).toContain("\n3. Call tabs_context_mcp once, now, with createIfEmpty set to true, for your tab group, and do not call it again.\n4. Open pages only on these hosts and their subdomains: example.com.\n5. The request: ");
    expect(hosted.prompt).toContain("\n6. Before you answer, close every tab");
  });

  it("stops at the time limit", async () => {
    stream(RECORDED);
    process.env["FAKE_CLAUDE_DELAY_MS"] = "200";
    expect((await runner().run(request({ timeoutMs: 500 }))!).failure).toBe("no answer within 1 s");
  });

  it("says when claude itself failed", async () => {
    stream(RECORDED.slice(0, 3));
    process.env["FAKE_CLAUDE_EXIT"] = "1";
    expect((await runner().run(request()))!.failure).toBe("claude exited 1");
  });

  it("runs one call at a time, the next waiting behind it", async () => {
    stream(closingTabs());
    process.env["FAKE_CLAUDE_DELAY_MS"] = "20";
    const r = runner();
    const first = r.run(request())!;
    const second = r.run(request())!;
    // Once the first has started, the second is the one waiting.
    await new Promise((done) => setTimeout(done, 10));
    expect(r.waiting).toBe(1);
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok && b.ok).toBe(true);
    expect(r.waiting).toBe(0);
  });
});

describe("a search call (the owner's ruling of 5 November 2026)", () => {
  /** The stream of the real search call made that day (test/fixtures/browse/search-artbma.jsonl). */
  const SEARCHED = readFileSync("test/fixtures/browse/search-artbma.jsonl", "utf8").split("\n").filter(Boolean);
  const SCHEMA = { type: "object", properties: { url: { type: ["string", "null"] }, start: { type: ["string", "null"] }, quote: { type: ["string", "null"] } }, required: ["url", "start", "quote"] };
  const search = (over: Partial<BrowseRequest> = {}): BrowseRequest => request({ mode: "search", prompt: "Find the official page of the Baltimore Rudonu of Art for Free Family Bodasop and the time it starts", schema: SCHEMA, ...over });

  it("runs claude -p without Chrome, given only WebSearch and WebFetch and no MCP server, the effort's model and the schema", async () => {
    stream(SEARCHED);
    await runner().run(search())!;
    const spawned = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[]; cwd: string; prompt: string };
    expect(spawned.args).not.toContain("--chrome");
    expect(spawned.args.join(" ")).not.toContain("claude-in-chrome");
    expect(spawned.args).toEqual(expect.arrayContaining(["-p", "--model", "claude-haiku-5-5", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--permission-prompts", "none", "--tools=WebSearch,WebFetch", "--allowedTools=WebSearch,WebFetch", "--strict-mcp-config", "--json-schema", JSON.stringify(SCHEMA)]));
    expect(spawned.args.join(" ")).not.toContain("Free Family Bodasop");
    expect(spawned.prompt).toBe("You are carrying out one web search request with WebSearch and WebFetch.\nThe request: Find the official page of the Baltimore Rudonu of Art for Free Family Bodasop and the time it starts");
    expect(spawned.cwd).toMatch(/onebrowser-search-/);
    expect(existsSync(spawned.cwd)).toBe(false);
  });

  it("reads the answer, the addresses it fetched, its searches and its tokens, and records websearch.completed", async () => {
    stream(SEARCHED);
    const outcome = await runner().run(search())!;
    expect(outcome).toMatchObject({ ok: true, failure: null, device: null, listed: [], model: "claude-haiku-5-5", terminalReason: "completed", steps: 7, webSearches: 2, tabsLeftOpen: [] });
    expect(outcome.answer).toMatchObject({ url: "https://bavova.test/free-family-bodasop/" });
    // Every fetch a read of its site, the three 403s and the 500 included: each reached the site.
    expect(outcome.pages.map((page) => page.url)).toEqual(["https://bavova.test/event/free-family-bodasop-mimosedaz", "https://bavova.test/family-art-dozutebesu/", "https://bilisidefezaviba.test/node/73845", "https://bavova.test/free-family-bodasop/"]);
    expect(outcome.actions.map((a) => a.tool)).toEqual(["WebSearch", "WebFetch", "WebFetch", "WebSearch", "WebFetch", "WebFetch", "StructuredOutput"]);
    // The whole call's tokens are modelUsage's; the usage block's server_tool_use said 0 searches on a call that made two.
    expect(outcome.modelUsage?.["claude-haiku-5-5"]).toMatchObject({ inputTokens: 25244, outputTokens: 2750, webSearchRequests: 2 });
    expect(outcome.usage).toMatchObject({ server_tool_use: { web_search_requests: 0 } });
    expect(events).toEqual([{ level: "info", type: "websearch.completed", msg: expect.stringMatching(/^effort 1 \(claude-haiku-5-5\): 7 steps, 2 search\(es\), bavova\.test, bavova\.test, bilisidefezaviba\.test, bavova\.test, \d+ ms$/) }]);
    expect(pacer.map(([key]) => key)).toEqual(["bavova.test", "bavova.test", "bilisidefezaviba.test", "bavova.test"].flatMap((site) => ["search", `search@${site}`]));
    // No browser, so no row in the box raised or cleared.
    expect(device).toEqual([]);
  });

  it("stops at a fetch outside the hosts given, at the step cap, and at any tool but its own", async () => {
    stream(SEARCHED);
    const outside = await runner().run(search({ hosts: ["bavova.test"] }))!;
    expect(outside.failure).toBe("host: WebFetch to bilisidefezaviba.test/node/73845, outside the hosts given");
    expect(events[0]).toMatchObject({ level: "warn", type: "websearch.failed", msg: expect.stringMatching(/^effort 1: host: WebFetch to bilisidefezaviba\.test\/node\/73845, outside the hosts given; 5 steps, \? search\(es\), bavova\.test, bavova\.test$/) });
    expect((await runner().run(search({ maxSteps: 3 }))!).failure).toBe("steps: more than 3 steps");
    const bash = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_bash", name: "Bash", input: { command: "ls" } }] } });
    stream([SEARCHED[0]!, bash, ...SEARCHED.slice(1)]);
    expect((await runner().run(search()))!.failure).toBe("tool: Bash in a search call");
  });

  it("runs three at once, the rest waiting behind them, and never queues behind a browse call", async () => {
    stream(SEARCHED);
    process.env["FAKE_CLAUDE_DELAY_MS"] = "20";
    const r = runner();
    const searches = [1, 2, 3, 4, 5].map(() => r.run(search())!);
    const browsing = r.run(request())!;
    await new Promise((done) => setTimeout(done, 10));
    expect(r.searches).toEqual({ running: 3, waiting: 2 });
    // The browse call is running beside them, not waiting.
    expect(r.waiting).toBe(0);
    const outcomes = await Promise.all(searches);
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(r.searches).toEqual({ running: 0, waiting: 0 });
    await browsing;
    expect(events.filter((e) => e.type === "websearch.completed")).toHaveLength(5);
  });
});

describe("an answer call (card q1a, contract §5.14): no tool, no MCP server, in the search slots", () => {
  /** The lines of a tool-less call as measured 24 November 2026 (CLI 2.1.314): its one tool use, the structured answer. */
  const answered = (reply: object, between: string[] = []) => [
    JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-5-5", tools: ["StructuredOutput"], mcp_servers: [], permissionMode: "default", claude_code_version: "2.1.314" }),
    ...between,
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_answer", name: "StructuredOutput", input: reply }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_answer", content: "Structured output provided successfully" }] } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 3071, terminal_reason: "completed", structured_output: reply, modelUsage: { "claude-haiku-5-5": { inputTokens: 2, outputTokens: 502 } } }),
  ];
  const used = (name: string, input: object = {}) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${name}`, name, input }] } });
  const answer = (over: Partial<BrowseRequest> = {}): BrowseRequest =>
    request({ mode: "answer", prompt: answerUser({ prompt: "Compare three budget e-readers.", question: "Which matters most to you?", options: ["Price", "A warm front light"] }), system: ANSWERER_INSTRUCTION, schema: ANSWER_SCHEMA, maxSteps: 1, timeoutMs: 60_000, ...over });
  const spawned = () => JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[]; cwd: string; prompt: string };

  it("spawns claude -p with exactly these arguments: no tool, no MCP server, no allow or deny list, no policy, the schema, its own system prompt", async () => {
    stream(answered({ kind: "option", index: 1 }));
    // A policy file in the config, and an exception, a deny list and hosts on the request: none of them reaches an answer call.
    await runner(config({ policy_file: "/Users/x/.config/onebrowser/browse-policy.md" })).run(answer({ autoModeAllow: "Pressing anything.", disallow: ["Bash"], hosts: ["example.com"] }))!;
    const { args, cwd, prompt } = spawned();
    expect(args).toEqual([
      "-p",
      "--model",
      "claude-haiku-5-5",
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--permission-prompts",
      "none",
      "--tools=",
      "--strict-mcp-config",
      "--setting-sources",
      "project,local",
      "--disable-slash-commands",
      "--json-schema",
      JSON.stringify(ANSWER_SCHEMA),
      "--system-prompt",
      ANSWERER_INSTRUCTION,
    ]);
    for (const absent of ["--chrome", "--allowedTools", "--disallowedTools", "--mcp-config", "mcp__", "--settings", "--append-system-prompt", "--add-dir", "--input-format", "WebSearch", "WebFetch", "Bash"]) {
      expect([absent, args.some((arg) => arg.includes(absent) && arg !== ANSWERER_INSTRUCTION)]).toEqual([absent, false]);
    }
    // The tools argument names none: one argument with an empty value, never a tool list.
    expect(args.filter((arg) => arg.startsWith("--tools"))).toEqual(["--tools="]);
    // The question goes on stdin as the answerer wrote it, nothing added; the instruction only as the system prompt.
    expect(prompt).toBe(answer().prompt);
    expect(prompt).not.toContain(ANSWERER_INSTRUCTION);
    expect(cwd).toMatch(/onebrowser-answer-/);
    expect(existsSync(cwd)).toBe(false);
    // The effort row's own --effort, when it has one.
    stream(answered({ kind: "option", index: 1 }));
    await runner().run(answer({ effort: 2 }))!;
    expect(spawned().args.slice(1, 5)).toEqual(["--model", "claude-sonnet-5-5", "--effort", "low"]);
  });

  it("reads the structured answer, counts no site, and records answer.completed", async () => {
    stream(answered({ kind: "option", index: 1 }));
    const outcome = await runner().run(answer())!;
    expect(outcome).toMatchObject({ ok: true, failure: null, answer: { kind: "option", index: 1 }, model: "claude-haiku-5-5", steps: 1, pages: [], tabsLeftOpen: [], device: null });
    expect(outcome.actions.map((a) => a.tool)).toEqual(["StructuredOutput"]);
    expect(events).toEqual([{ level: "info", type: "answer.completed", msg: expect.stringMatching(new RegExp(`^effort 1 \\(claude-haiku-5-5\\): option 1; asked ${answer().prompt.length} characters; \\d+ ms$`)) }]);
    expect(pacer).toEqual([]);
    expect(device).toEqual([]);
  });

  it("ends the call at any tool use but the structured answer: a search, a fetch, a shell, a read, a Chrome tool", async () => {
    for (const name of ["WebSearch", "WebFetch", "Bash", "Read", "mcp__claude-in-chrome__navigate"]) {
      events = [];
      stream(answered({ kind: "text", text: "yes" }, [used(name, { url: "https://example.com/" })]));
      const outcome = await runner().run(answer())!;
      expect([name, outcome.ok, outcome.failure]).toEqual([name, false, `tool: ${name} in an answer call`]);
      expect(events).toEqual([{ level: "warn", type: "answer.failed", msg: expect.stringMatching(new RegExp(`^effort 1: tool: ${name} in an answer call; asked \\d+ characters; 1 steps, \\d+ ms$`)) }]);
      expect(pacer).toEqual([]);
    }
  });

  it("ends the call at Claude Code's first line where that names a tool the call wasn't given, names none at all, or comes after the model", async () => {
    const init = (more: object) => JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-5-5", ...more });
    const reply = { kind: "text", text: "yes" };
    const [, ...rest] = answered(reply);
    const search = [JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "yes" })];
    const TOOLS: [string, "search" | "answer", string[], string | null][] = [
      ["as given", "answer", [init({ tools: ["StructuredOutput"] }), ...rest], null],
      ["none", "answer", [init({ tools: [] }), ...rest], null],
      ["a tool of the search's", "answer", [init({ tools: ["StructuredOutput", "WebFetch"] }), ...rest], "Claude Code has tools it wasn't given: WebFetch"],
      ["as given", "search", [init({ tools: ["WebSearch", "WebFetch", "StructuredOutput"] }), ...search], null],
      ["a new one", "search", [init({ tools: ["WebSearch", "WebFetch", "Open File!"] }), ...search], "Claude Code has tools it wasn't given: Open?File?"],
      ["many", "search", [init({ tools: ["a", "b", "c", "d", "e", "f", 7] }), ...search], "Claude Code has tools it wasn't given: a, b, c, d, e and 2 more"],
      ["no list", "search", [init({}), ...search], "Claude Code didn't say which tools it has"],
      ["the answer first", "search", search, "Claude Code didn't say first which tools it has"],
      ["the model first", "answer", [rest[0]!, init({ tools: ["StructuredOutput"] }), ...rest.slice(1)], "Claude Code didn't say first which tools it has"],
    ];
    for (const [what, mode, lines, why] of TOOLS) {
      stream(lines);
      const outcome = await runner().run(answer({ mode }))!;
      expect([what, mode, outcome.ok, outcome.failure]).toEqual([what, mode, why === null, why === null ? null : `tool: ${why}`]);
      // Nothing of a stopped call is handed on.
      if (why !== null) expect([outcome.answer, outcome.steps, outcome.pages]).toEqual([null, 0, []]);
    }
    // A browse call has Chrome's tools and more, and is held step by step.
    expect(new BrowseStream({ devices: [], hosts: null, maxSteps: 3 }).line(init({ tools: ["Bash"] }))).toBeNull();
  });

  it("runs in the search slots: never behind a browse call or a seat turn holding the Chrome queue, which may wait on it", async () => {
    stream(answered({ kind: "text", text: "Under 100 dollars." }));
    process.env["FAKE_CLAUDE_DELAY_MS"] = "20";
    const r = runner();
    // A seat turn holds the queue and asks its question from inside: queued behind it, this would never end.
    const turn = r.exclusive(async () => (await r.run(answer()))!)!;
    const browsing = r.run(request())!;
    const answers = [1, 2, 3].map(() => r.run(answer())!);
    await new Promise((done) => setTimeout(done, 10));
    expect(r.searches).toEqual({ running: 3, waiting: 1 });
    expect(r.waiting).toBe(1);
    expect(await turn).toMatchObject({ ok: true, answer: { kind: "text", text: "Under 100 dollars." } });
    expect((await Promise.all(answers)).every((outcome) => outcome.ok)).toBe(true);
    await browsing;
    expect(r.searches).toEqual({ running: 0, waiting: 0 });
    expect(events.filter((e) => e.type === "answer.completed")).toHaveLength(4);
  });

  it("keeps the prompt, the question, its options and the answer's text out of its event and log line: kinds, reasons, sizes and times only", async () => {
    const OWNER = "Compare three budget e-readers, PROMPT-WORDS.";
    const asked = answerUser({ prompt: OWNER, question: "QUESTION-WORDS: which matters most?", options: ["OPTION-WORDS one", "OPTION-WORDS two"] });
    const logged: [Record<string, unknown>, string][] = [];
    const logging = new BrowseRunner({ config: () => config(), deps: { record: (event) => events.push(event), appendPacerHistory: () => {}, noteBrowseDevice: () => {}, log: (fields, msg) => logged.push([fields, msg]) } });
    const cases: [object, string][] = [
      [{ kind: "text", text: "ANSWER-WORDS, about six inches." }, "text of 31 characters"],
      [{ kind: "option", index: 2 }, "option 2"],
      [{ kind: "decline", reason: "gives_leave" }, "decline gives_leave"],
      [{ kind: "decline", reason: "REASON-WORDS of its own" }, "decline, a reason not ours"],
    ];
    for (const [reply, said] of cases) {
      events = [];
      logged.length = 0;
      stream(answered(reply));
      const outcome = await logging.run(answer({ prompt: asked }))!;
      // The caller has the whole answer; the record and the log have its words only.
      expect(outcome.answer).toEqual(reply);
      expect(events[0]!.msg).toContain(`: ${said}; asked ${asked.length} characters; `);
      expect(logged).toHaveLength(1);
      expect(logged[0]![1]).toBe("answer call");
      expect(logged[0]![0]["answer"]).toMatchObject({ asked: asked.length, answer: said, ok: true, failure: null, actions: ["StructuredOutput"], model: "claude-haiku-5-5" });
      const written = JSON.stringify([events, logged]);
      for (const words of ["PROMPT-WORDS", "QUESTION-WORDS", "OPTION-WORDS", "ANSWER-WORDS", "REASON-WORDS", "Compare three"]) expect([words, written.includes(words)]).toEqual([words, false]);
    }
    // A CLI that died says only its exit code there, whatever its stderr held.
    events = [];
    logged.length = 0;
    stream([answered({ kind: "option", index: 1 })[0]!]);
    process.env["FAKE_CLAUDE_EXIT"] = "1";
    const died = await logging.run(answer({ prompt: asked }))!;
    expect(died.ok).toBe(false);
    expect(events[0]!.msg).toMatch(/^effort 1: (claude exited 1|the call ended without a result); asked \d+ characters; 0 steps, \d+ ms$/);
    // A binary that would not start: its own error words stay with the caller.
    events = [];
    const absent = new BrowseRunner({ config: () => config({ binary: "/nonexistent/claude-for-q1a" }), deps: { record: (event) => events.push(event), appendPacerHistory: () => {}, noteBrowseDevice: () => {}, log: (fields, msg) => logged.push([fields, msg]) } });
    logged.length = 0;
    expect((await absent.run(answer({ prompt: asked }))!).failure).toMatch(/^could not start \/nonexistent\/claude-for-q1a: .+/);
    expect(events[0]!.msg).toMatch(/^effort 1: could not start \/nonexistent\/claude-for-q1a; asked \d+ characters; /);
    expect(logged[0]![0]["answer"]).toMatchObject({ ok: false, failure: "could not start /nonexistent/claude-for-q1a", answer: "no answer" });
    expect(answerWords("free words")).toBe("no answer");
    expect(answerWords({ kind: "text", text: 3 })).toBe("an answer of no known shape");
    expect(answerWords({ kind: "option", index: "2" })).toBe("an answer of no known shape");
  });

  it("the stream's own rule: in an answer call only StructuredOutput passes", () => {
    const answering = () => new BrowseStream({ devices: [DEVICE], hosts: null, maxSteps: 1, mode: "answer" });
    const s = answering();
    for (const line of answered({ kind: "decline", reason: "gives_leave" })) expect(s.line(line)).toBeNull();
    expect(s.summary).toMatchObject({ finished: true, answer: { kind: "decline", reason: "gives_leave" }, violation: null });
    for (const name of ["WebSearch", "Bash", "Read", "mcp__claude-in-chrome__computer", "mcp__claude-in-chrome__list_connected_browsers"]) {
      const t = answering();
      t.line(JSON.stringify({ type: "system", subtype: "init", tools: ["StructuredOutput"] }));
      expect([name, t.line(used(name))]).toEqual([name, { kind: "tool", detail: `${name} in an answer call` }]);
    }
  });
});

describe("one action's authorisation, and what a refusal said (card w3, plan a7d58bf)", () => {
  const RULE = "Pressing REGISTER on the fixture's register page, which the owner asked for.";
  const argsOf = () => (JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] }).args;

  it("passes --settings with the CLI's defaults and the one exception, only on a call that carries one", async () => {
    stream(RECORDED);
    await runner().run(request({ autoModeAllow: RULE }))!;
    const args = argsOf();
    expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({ autoMode: { allow: ["$defaults", RULE] } });

    stream(RECORDED);
    await runner().run(request())!;
    expect(argsOf()).not.toContain("--settings");
    expect(argsOf().join(" ")).not.toContain("autoMode");
  });

  it("is never set through POST /api/browse", () => {
    const asked = browseRequestFrom({ prompt: "open https://example.com", effort: 1, autoModeAllow: RULE, secrets: ["x"] });
    expect(asked).not.toHaveProperty("autoModeAllow");
    expect(asked).not.toHaveProperty("secrets");
  });

  it("keeps the session's permission mode from its init line", async () => {
    stream(RECORDED);
    expect(await runner().run(request())!).toMatchObject({ permissionMode: "default" });
    const bare = new BrowseStream({ devices: [DEVICE], hosts: null, maxSteps: 40 });
    bare.line(JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-5-5" }));
    expect(bare.summary.permissionMode).toBeNull();
  });

  it("gives each denial its own tool result's words, spaces folded and cut, and leaves one without words as it came", () => {
    const words = "Permission for this action has been denied.\n  Reason: Real-World Transactions " + "x".repeat(400);
    const s = new BrowseStream({ devices: [DEVICE], hosts: null, maxSteps: 40 });
    s.line(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_denied", is_error: true, content: [{ type: "text", text: words }] }] } }));
    s.line(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fine", content: [{ type: "text", text: "Clicked." }] }] } }));
    const denied = { tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "toolu_denied", tool_input: { action: "left_click" } };
    const bare = { tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "toolu_fine", tool_input: { action: "wait" } };
    s.line(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", permission_denials: [denied, bare] }));
    const said = "Permission for this action has been denied. Reason: Real-World Transactions " + "x".repeat(400);
    expect(s.summary.permissionDenials).toEqual([{ ...denied, result: said.slice(0, DENIAL_WORDS) }, bare]);
    expect(Object.keys(s.summary.permissionDenials[1] as object)).not.toContain("result");
    expect(DENIAL_WORDS).toBe(300);
  });

  it("masks a denial's words as it masks the rest of the outcome", async () => {
    const at = RECORDED.findIndex((line) => line.startsWith('{"type": "result"'));
    const result = JSON.parse(RECORDED[at]!) as Record<string, unknown>;
    const lines = [
      ...RECORDED.slice(0, at),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_masked", is_error: true, content: [{ type: "text", text: "denied on /p/1/enter-redemption-code/SECRETCODE9 for someone@example.org" }] }] } }),
      JSON.stringify({ ...result, permission_denials: [{ tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "toolu_masked", tool_input: {} }] }),
      ...RECORDED.slice(at + 1),
    ];
    stream(lines);
    const outcome = await runner().run(request({ secrets: ["SECRETCODE9"] }))!;
    expect(outcome.permissionDenials).toEqual([{ tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "toolu_masked", tool_input: {}, result: "denied on /p/1/enter-redemption-code/<code> for <e-mail>" }]);
  });
});

describe("POST /api/browse", () => {
  async function app(conf: BrowseConfig | null = config()) {
    const fastify = Fastify();
    registerBrowseRoutes(fastify, runner(conf));
    await fastify.ready();
    return fastify;
  }
  const post = (a: Awaited<ReturnType<typeof app>>, body: unknown, type = "application/json") =>
    a.inject({ method: "POST", url: "/api/browse", headers: { "content-type": type }, payload: typeof body === "string" ? body : JSON.stringify(body) });

  it("answers 200 with the outcome, 502 with why when it did not answer", async () => {
    const a = await app();
    stream(closingTabs());
    const ok = await post(a, { prompt: "the heading of example.com", effort: 1 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, pages: [{ url: "https://example.com/" }], tabsLeftOpen: [] });
    stream(listing([]));
    const absent = await post(a, { prompt: "the heading of example.com", effort: 1 });
    expect(absent.statusCode).toBe(502);
    expect(absent.json()).toMatchObject({ ok: false, failure: expect.stringMatching(/^device_absent/) });
    await a.close();
  });

  it("refuses what is not a request, and says when browse is not configured", async () => {
    const a = await app();
    expect((await post(a, "prompt=x", "application/x-www-form-urlencoded")).statusCode).toBe(415);
    for (const [body, words] of [
      [{ effort: 1 }, /"prompt"/],
      [{ prompt: "x", effort: 6 }, /"effort"/],
      [{ prompt: "x", effort: 2, hosts: ["not a host"] }, /"hosts"/],
      [{ prompt: "x", effort: 2, maxSteps: 500 }, /"maxSteps"/],
      [{ prompt: "x", effort: 2, timeoutMs: 1000 }, /"timeoutMs"/],
      [{ prompt: "x", effort: 2, schema: [] }, /"schema"/],
    ] as const) {
      const response = await post(a, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(response.json().message).toMatch(words);
    }
    await a.close();
    const off = await app(null);
    expect((await post(off, { prompt: "x", effort: 1 })).statusCode).toBe(503);
    await off.close();
  });
});

/**
 * A seat turn's rules on the stream (card r1, plan 75fd8b2): a javascript_tool use must run one of the runner's
 * snippets character for character, or the turn ends, and a result is taken only under one (the manager's addition 1);
 * a send key before the gate ends the turn; a seat turn queues with browse calls.
 */
describe("a reading's refused snippet, measured (card x6-fix4)", () => {
  it("says the refused code's length, the nearest named code and where they part, never the code", async () => {
    const CHECK = 'JSON.stringify({seat:"check",box:!!document.querySelector("div")})';
    const NAVIGATED = RECORDED.findIndex((line) => line.includes("Navigated to https://example.com/"));
    const use = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_jsx", name: "mcp__claude-in-chrome__javascript_tool", input: { action: "javascript_exec", text: CHECK.replace("div", "span"), tabId: 401845874 } }] } });
    stream([...RECORDED.slice(0, NAVIGATED + 1), use]);
    const outcome = (await runner().run(request({ hosts: ["example.com"], rules: { snippets: { allowed: () => new Set([CHECK]), onResult: () => {}, named: () => [["check", CHECK]] } } })))!;
    expect(outcome.ok).toBe(false);
    const at = CHECK.indexOf("div");
    expect(outcome.failure).toBe(`snippet: javascript_tool ran code that is not one of the runner's snippets (${CHECK.length + 1} characters; nearest the "check" snippet, parting at character ${at})`);
    expect(JSON.stringify(events)).not.toContain('querySelector("span")');
  });
});

describe("a seat turn's rules on the stream (card r1)", () => {
  const NAVIGATED = RECORDED.findIndex((line) => line.includes("Navigated to https://example.com/"));
  const upTo = RECORDED.slice(0, NAVIGATED + 1);
  const useLine = (id: string, name: string, input: object) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: `mcp__claude-in-chrome__${name}`, input }] } });
  const resultLine = (id: string, text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
  const SNIPPET = "JSON.stringify({seat:'box', len: document.querySelector('#box').innerText.length})";
  function seatStream(keys: RegExp | null = null) {
    const taken: { code: string; text: string }[] = [];
    const reader = new BrowseStream({
      devices: [DEVICE],
      hosts: ["example.com"],
      maxSteps: 40,
      snippets: { allowed: () => new Set([SNIPPET]), onResult: (code, text) => taken.push({ code, text }) },
      forbidKeys: () => keys,
    });
    for (const line of upTo) expect(reader.line(line)).toBeNull();
    return { reader, taken };
  }

  it("hands a snippet's result to the runner when the code is the runner's, character for character", () => {
    const { reader, taken } = seatStream();
    expect(reader.line(useLine("toolu_js1", "javascript_tool", { action: "javascript_exec", text: SNIPPET, tabId: 401845874 }))).toBeNull();
    expect(reader.line(resultLine("toolu_js1", '{"seat":"box","len":5894}'))).toBeNull();
    expect(taken).toEqual([{ code: SNIPPET, text: '{"seat":"box","len":5894}' }]);
  });

  it("ends the turn on any other code, and takes nothing from its result: a tampered snippet is not the snippet", () => {
    const { reader, taken } = seatStream();
    const tampered = SNIPPET.replace("innerText.length", "innerText.length+0");
    expect(reader.line(useLine("toolu_js2", "javascript_tool", { action: "javascript_exec", text: tampered, tabId: 401845874 }))).toEqual({
      kind: "snippet",
      detail: "javascript_tool ran code that is not one of the runner's snippets",
    });
    expect(reader.line(resultLine("toolu_js2", '{"seat":"box","len":5894}'))).toBeNull();
    expect(taken).toEqual([]);
    expect(reader.summary.violation?.kind).toBe("snippet");
    // The refused code is held for the runner to measure, and never in the summary, which is logged (card x6-fix).
    expect(reader.rejectedCode).toBe(tampered);
    expect(JSON.stringify(reader.summary)).not.toContain("innerText.length+0");
  });

  it("resumes its rules after a violation for a closing check: lines read while violated were not counted, steps granted, the rules hold again", () => {
    const { reader, taken } = seatStream();
    const tampered = SNIPPET.replace("innerText.length", "innerText.length+0");
    expect(reader.line(useLine("toolu_r1", "javascript_tool", { action: "javascript_exec", text: tampered, tabId: 401845874 }))?.kind).toBe("snippet");
    const steps = reader.summary.steps;
    // While violated: not read, not counted.
    expect(reader.line(useLine("toolu_r2", "computer", { action: "left_click", coordinate: [1, 1], tabId: 401845874 }))).toBeNull();
    expect(reader.summary.steps).toBe(steps);
    reader.resume(4);
    expect(reader.summary.violation).toBeNull();
    expect(reader.line(useLine("toolu_r3", "javascript_tool", { action: "javascript_exec", text: SNIPPET, tabId: 401845874 }))).toBeNull();
    expect(reader.line(resultLine("toolu_r3", '{"seat":"box","len":1}'))).toBeNull();
    expect(taken).toEqual([{ code: SNIPPET, text: '{"seat":"box","len":1}' }]);
    expect(reader.line(useLine("toolu_r4", "javascript_tool", { action: "javascript_exec", text: "document.title", tabId: 401845874 }))?.kind).toBe("snippet");
    expect(reader.rejectedCode).toBe("document.title");
  });

  it("grants the closing check its steps even after a steps violation", () => {
    const reader = new BrowseStream({ devices: [DEVICE], hosts: ["example.com"], maxSteps: 3, snippets: { allowed: () => new Set([SNIPPET]), onResult: () => {} } });
    let v = null;
    for (const line of upTo) v ??= reader.line(line);
    for (let i = 0; !v && i < 10; i++) v = reader.line(useLine(`toolu_s${i}`, "computer", { action: "left_click", coordinate: [1, 1], tabId: 401845874 }));
    expect(v?.kind).toBe("steps");
    reader.resume(2);
    expect(reader.line(useLine("toolu_s20", "javascript_tool", { action: "javascript_exec", text: SNIPPET, tabId: 401845874 }))).toBeNull();
    expect(reader.line(useLine("toolu_s21", "computer", { action: "left_click", coordinate: [1, 1], tabId: 401845874 }))).toBeNull();
    expect(reader.line(useLine("toolu_s22", "computer", { action: "left_click", coordinate: [1, 1], tabId: 401845874 }))?.kind).toBe("steps");
  });

  it("ends the turn on a send key before the gate, and allows it after", () => {
    const before = seatStream(/^(?:Return|Enter|KP_Enter)$/i);
    expect(before.reader.line(useLine("toolu_k1", "computer", { action: "key", text: "Return", tabId: 401845874 }))).toEqual({ kind: "send", detail: 'the key "Return" before sending was allowed' });
    const after = seatStream(null);
    expect(after.reader.line(useLine("toolu_k2", "computer", { action: "key", text: "Return", tabId: 401845874 }))).toBeNull();
    // Other keys pass before the gate: the paste and the clearing keys.
    const typing = seatStream(/^(?:Return|Enter|KP_Enter)$/i);
    expect(typing.reader.line(useLine("toolu_k3", "computer", { action: "key", text: "cmd+v", tabId: 401845874 }))).toBeNull();
  });

  // Plan 9666301: a navigate to an address that is not on the web is a second way to run code on the page. With hosts
  // set, each ends the call at the tool use, before the extension acts: its hostname is empty.
  for (const [url, kind] of [["javascript:alert(1)", "javascript:"], ["data:text/html,<script>1</script>", "data:"], ["file:///etc/hosts", "file:"], ["chrome://settings", "chrome:"], ["view-source:https://example.com/", "view-source:"], ["about:blank", "about:"], ["chrome://newtab/", "chrome:"]] as const) {
    it(`ends a call with hosts on a navigate to ${url.split(":")[0]}: (${url.slice(0, 24)}), and names the kind (card NV1)`, () => {
      const { reader } = seatStream();
      expect(reader.line(useLine("toolu_nav", "navigate", { url, tabId: 401845874 }))).toEqual({ kind: "host", detail: `navigate to an address that is not a web page (${kind}), outside the hosts given` });
    });
  }
  it("ends one on a new tab asked for such an address too", () => {
    const { reader } = seatStream();
    expect(reader.line(useLine("toolu_tab", "tabs_create_mcp", { url: "javascript:alert(1)" }))).toEqual({ kind: "host", detail: "tabs_create_mcp to an address that is not a web page (javascript:), outside the hosts given" });
  });

  // Card NV1 (the Journal's renewal of 24 December stopped on an address the tool takes): the tool reads an address without its scheme as https, and "back" and "forward" as the history.
  describe("navigate as the tool reads it (card NV1)", () => {
    const go = (url: string) => seatStream().reader.line(useLine("toolu_nv", "navigate", { url, tabId: 401845874 }));
    it("N1: an address without a scheme is read as https and its host judged: an allowed host passes, any other is refused with its host and path", () => {
      expect(go("example.com")).toBeNull();
      expect(go("example.com/news?q=1")).toBeNull();
      expect(go("www.example.com/news")).toBeNull();
      expect(go("example.com:8443/x")).toBeNull();
      expect(go("  example.com/x ")).toBeNull();
      expect(go("evil.example/x?token=1")).toEqual({ kind: "host", detail: "navigate to evil.example/x, outside the hosts given" });
      expect(go("example.com.evil.example/")).toEqual({ kind: "host", detail: "navigate to example.com.evil.example/, outside the hosts given" });
      expect(go("evil.example:8443/x")).toEqual({ kind: "host", detail: "navigate to evil.example:8443/x, outside the hosts given" });
    });
    it("N2: \"back\" and \"forward\" are let through (the landing is checked after them), and nothing else that is a word", () => {
      expect(go("back")).toBeNull();
      expect(go("forward")).toBeNull();
      expect(go("Back")).toEqual({ kind: "host", detail: "navigate to back/, outside the hosts given" });
      expect(go("back to example.com")).toEqual({ kind: "host", detail: "navigate to an address that cannot be read, outside the hosts given" });
    });
    it("N3: what stays refused says which kind: not a web page (its scheme), or not an address at all", () => {
      expect(go("//example.com/x")).toEqual({ kind: "host", detail: "navigate to an address that cannot be read, outside the hosts given" });
      expect(go("\\example.com")).toEqual({ kind: "host", detail: "navigate to an address that cannot be read, outside the hosts given" });
      expect(go("example.com/ x y")).toBeNull(); // a space in the path is the page's, the host is example.com
      expect(go("exa mple.com")).toEqual({ kind: "host", detail: "navigate to an address that cannot be read, outside the hosts given" });
      expect(go("javascript:1")).toEqual({ kind: "host", detail: "navigate to an address that is not a web page (javascript:), outside the hosts given" });
    });
    it("N4: only navigate reads an address so: a new tab's address without a scheme, and a fetch's, are as before", () => {
      const { reader } = seatStream();
      expect(reader.line(useLine("toolu_tab2", "tabs_create_mcp", { url: "example.com" }))).toEqual({ kind: "host", detail: "tabs_create_mcp to an address that cannot be read, outside the hosts given" });
    });
    it("N5: the action's target is the judged host and path, and none for the history", () => {
      const { reader } = seatStream();
      reader.line(useLine("toolu_t1", "navigate", { url: "example.com/a?x=1", tabId: 401845874 }));
      reader.line(useLine("toolu_t2", "navigate", { url: "back", tabId: 401845874 }));
      const targets = reader.summary.actions.filter((a) => a.tool === "navigate").slice(-2).map((a) => a.target);
      expect(targets).toEqual(["example.com/a", null]);
    });
  });

  // Card G7: a failed tab tool call's words, kept by tool, once with a count; an address never kept; at most 8 distinct.
  it("keeps the words of failed tab tool calls only, counted once, an address left out, at most eight distinct (card G7)", () => {
    const { reader } = seatStream();
    // The rig's own opening already failed one create, with the product's real words (the fixture's).
    const opening = reader.failedCalls.length;
    expect(reader.failedCalls[0]).toMatchObject({ tool: "tabs_create_mcp", n: 1 });
    const fail = (id: string, name: string, text: string) => {
      reader.line(useLine(id, name, {}));
      reader.line(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: [{ type: "text", text }] }] } }));
    };
    fail("g1", "tabs_create_mcp", "This session has no tab group of its own.");
    fail("g2", "tabs_create_mcp", "This session has no tab group of its own.");
    fail("g3", "tabs_close_mcp", "Tab 5 at https://example.test/private?x=1 is not in Claude's tab group");
    fail("g4", "navigate", "Navigation to https://example.test/ failed");
    fail("g5", "computer", "nothing to say");
    reader.line(useLine("g6", "tabs_context_mcp", {}));
    reader.line(resultLine("g6", "{}"));
    expect(reader.failedCalls.slice(opening)).toEqual([
      { tool: "tabs_create_mcp", words: "This session has no tab group of its own.", n: 2 },
      { tool: "tabs_close_mcp", words: "Tab 5 at <address> is not in Claude's tab group", n: 1 },
    ]);
    expect(reader.callCounts["tabs_create_mcp"]!.fail).toBe(3);
    for (let i = 0; i < 12; i++) fail(`h${i}`, "tabs_context_mcp", `different words ${i}`);
    expect(reader.failedCalls).toHaveLength(8);
  });

  it("leaves a browse call's javascript_tool alone when no snippets are given", () => {
    const reader = new BrowseStream({ devices: [DEVICE], hosts: ["example.com"], maxSteps: 40 });
    for (const line of upTo) reader.line(line);
    expect(reader.line(useLine("toolu_js3", "javascript_tool", { action: "javascript_exec", text: "document.title", tabId: 401845874 }))).toBeNull();
  });

  it("queues a seat turn behind a browse call already running, and a call queued after it behind the turn", async () => {
    stream(closingTabs());
    process.env["FAKE_CLAUDE_DELAY_MS"] = "20";
    const r = runner();
    const order: string[] = [];
    const first = r.run(request())!.then(() => order.push("browse 1"));
    const seat = r.exclusive(async () => {
      order.push("seat starts");
      await new Promise((go) => setTimeout(go, 50));
      order.push("seat ends");
      return "seated";
    })!;
    const second = r.run(request())!.then(() => order.push("browse 2"));
    // All three are queued until the first microtask runs: the seat turn counts as waiting like a call.
    expect(r.waiting).toBe(3);
    expect(await seat).toBe("seated");
    await Promise.all([first, second]);
    expect(order).toEqual(["browse 1", "seat starts", "seat ends", "browse 2"]);
    expect(runner(null).exclusive(async () => 1)).toBeNull();
  });
});
