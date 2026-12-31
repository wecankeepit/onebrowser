import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { BrowseConfig } from "../config/schema.ts";
import type { EventLevel } from "../api/status.ts";
import { MENTIONS_STAY_TEXT } from "../claude-env.ts";
import { siteOf } from "../registry/index.ts";
import { DECLINE_WHYS } from "../seats/answerer.ts";
import { leavesOwnSettingsOut } from "../programs/claude-code.ts";
import { gateIn, openGate } from "../programs/gate.ts";
import type { CheckState } from "../programs/version-check.ts";
import { stderrTail } from "../programs/redact.ts";
import { BATCH, BrowseStream, refusedWords, type BrowseRules, type BrowseSummary } from "./stream.ts";

export type Effort = 1 | 2 | 3 | 4 | 5;

/** A browse call drives the owner's Chrome; a search call only searches and fetches; an answer call only answers. */
export type BrowseMode = "browse" | "search" | "answer";

/** Search calls run at once, beside the one browse call (the manager's card, 5 November 2026). */
export const SEARCH_CONCURRENCY = 3;

export interface BrowseRequest {
  prompt: string;
  effort: Effort;
  /** Absent, a browse call. */
  mode?: BrowseMode;
  /** A JSON Schema the answer must meet (`--json-schema`). */
  schema?: Record<string, unknown>;
  /** An answer call's system prompt (`--system-prompt`), in place of Claude Code's; ignored in the other modes. */
  system?: string;
  /** Hosts the call may open, subdomains included; absent, any. */
  hosts?: string[];
  /**
   * The prompt and the answer are the caller's alone (payments card P2c: the owner's pasted record): the call's log
   * line and its event hold sizes, counts and times, never the prompt, the answer's words or the CLI's own failure text.
   * Internal: the HTTP route never sets it.
   */
  private?: boolean;
  maxSteps: number;
  timeoutMs: number;
  /**
   * Values the prompt carries that nothing written may (bcpl-wsj's redemption code, 3 November 2026): each, and its
   * URL-encoded form, is `<code>` in the outcome, its event and its log line. Internal: the HTTP route never sets it.
   */
  secrets?: readonly BrowseSecret[];
  /**
   * A seat's rules on the stream (card r1): its snippets, and the keys it forbids. Internal: the HTTP route never sets
   * them. See BrowseRules.
   */
  rules?: Pick<BrowseRules, "snippets" | "forbidKeys" | "gate">;
  /**
   * One prose exception to the CLI's auto mode check, the owner's own authorisation for one exact action (card w3,
   * plan a7d58bf: bcpl-wsj's REGISTER, ruled by the owner on 12 November 2026): passed as `--settings` with
   * `autoMode.allow: ["$defaults", this]` and nothing else. Internal: the HTTP route never sets it.
   */
  autoModeAllow?: string;
  /**
   * Card s1: tools denied on this spawn beside `browser_batch` (`--disallowedTools`, per invocation, never a settings
   * file): a seat's PAGE_READS. Internal: the HTTP route never sets it.
   */
  disallow?: readonly string[];
}

/** A value nothing written may carry: a bare string is `<code>`; one with `as` is written as that (`<password>`). */
export type BrowseSecret = string | { value: string; as: string };

/**
 * E-mail-shaped text, always `<e-mail>` in what the runner writes (the manager's ruling, plan f11a455): the model knows
 * the account it runs under and wrote that address into an answer on 3 November 2026.
 */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Every string in a value with each secret, and its URL-encoded form, as its mask, and every e-mail as `<e-mail>`. */
export function maskAll<T>(value: T, secrets: readonly BrowseSecret[]): T {
  const formsOf = (list: readonly { value: string; as: string }[]) =>
    [...new Map(list.filter((secret) => secret.value.length > 0).flatMap((secret) => [[secret.value, secret.as], [encodeURIComponent(secret.value), secret.as]] as const)).entries()].sort(
      (a, b) => b[0].length - a[0].length,
    );
  const named = formsOf(secrets.filter((secret): secret is { value: string; as: string } => typeof secret !== "string"));
  const codes = formsOf(secrets.filter((secret): secret is string => typeof secret === "string").map((value) => ({ value, as: "<code>" })));
  const replace = (text: string, forms: (readonly [string, string])[]) => forms.reduce((out, [form, as]) => out.split(form).join(as), text);
  // Named secrets first, so a password is masked by its own name; then any e-mail, whole, before a short code could
  // split one apart; then the codes.
  const mask = (text: string) => replace(replace(text, named).replace(EMAIL, "<e-mail>"), codes);
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return mask(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, inner]) => [key, walk(inner)]));
    return node;
  };
  return walk(value) as T;
}

export interface BrowseOutcome
  extends Pick<BrowseSummary, "device" | "listed" | "answer" | "pages" | "actions" | "steps" | "usage" | "modelUsage" | "webSearches" | "model" | "terminalReason" | "permissionDenials" | "tabsLeftOpen"> {
  ok: boolean;
  /** Why not, when not ok: a rule broken, the time limit, or the call's own failure. */
  failure: string | null;
  effort: Effort;
  ms: number;
  /** The session's permission mode by its init line (card w3); absent from an outcome made elsewhere. */
  permissionMode?: string | null;
}

/** What the runner needs of the daemon: its events, the pacing history, and the device's attention row. */
export interface BrowseDeps {
  /** Whether the installed Claude Code still sends every address a search call opens through the gate (`ClaudeGateCheck` with `searchCallStart`). Absent: not asked. */
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  claudeGate?: { now(): Promise<CheckState>; settled(): Promise<void> };
  record(event: { level: EventLevel; type: string; msg: string }): void;
  /** The "browse call" line: the whole prompt and the outcome, masked. */
  log?(fields: Record<string, unknown>, msg: string): void;
  appendPacerHistory(key: string, at: number): void;
  /** The owner's Chrome was not connected (a row in the box), or was again (the row gone). */
  noteBrowseDevice(absent: { detail: string } | null): void;
  /** Tabs of a call left open in the owner's Chrome after its closing message (card F2): a row naming the sites. */
  noteTabsLeft?(where: string, count: number): void;
}

/**
 * Step 3 of every first message that drives Chrome, one session's only look for its tabs. `createIfEmpty` is said here: the extension's own
 * instructions said it, and they no longer reach a call (`MENTIONS_STAY_TEXT`). Without it a call may get no tab group and not ask again
 * (26 December 2026). The closing message (`CLOSE_TABS`) asks without it, or closing would open a tab.
 */
export const TAB_GROUP_STEP = "3. Call tabs_context_mcp once, now, with createIfEmpty set to true, for your tab group, and do not call it again.";

/** The words around the caller's prompt: the owner's Chrome first, the hosts, and closing what it opened last. */
export function browsePrompt(request: BrowseRequest, devices: readonly string[]): string {
  return [
    "You are carrying out one browse request with Claude in Chrome. Follow these steps in order.",
    `1. Call list_connected_browsers. Of these deviceIds, in this order — ${devices.join(", ")} — the browser to use is the first one listed. If none of them is listed, stop at once and answer only: the owner's Chrome is not open. Never use any other browser, even one already in use.`,
    // "Alone, and wait": the stream admits no other chrome tool until select_browser's result (3 November 2026: two calls
    // sent it and tabs_context_mcp in one message, and both were stopped before a tab opened).
    "2. Unless that browser is already in use, call select_browser with its deviceId, alone, and wait for its result before calling any other tool. Never select or switch to any other browser.",
    // Once (card s, plan 5422c2e): run 58's 35 calls made it 49 times, some two or three times, one not at all.
    TAB_GROUP_STEP,
    ...(request.hosts?.length ? [`4. Open pages only on these hosts and their subdomains: ${request.hosts.join(", ")}.`] : []),
    `${request.hosts?.length ? 5 : 4}. The request: ${request.prompt}`,
    `${request.hosts?.length ? 6 : 5}. Before you answer, close every tab in your tab group with tabs_close_mcp, the one tabs_context_mcp created included.`,
  ].join("\n");
}

/** The words around a search call's prompt: its tools, and the hosts. `pages`: whether it may open any (see `BrowseDeps.claudeGate`). */
export function searchPrompt(request: BrowseRequest, pages = true): string {
  return [
    pages ? "You are carrying out one web search request with WebSearch and WebFetch." : "You are carrying out one web search request with WebSearch. You can't open pages, so answer from what the searches give.",
    ...(pages && request.hosts?.length ? [`Fetch pages only on these hosts and their subdomains: ${request.hosts.join(", ")}.`] : []),
    `The request: ${request.prompt}`,
  ].join("\n");
}

/**
 * Card BR1 (23 December 2026): the environment of every spawn of the CLI here. `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` (documented in Claude Code's
 * environment variables: "prevent loading any CLAUDE.md memory files into context, including user, project, and auto memory files") keeps
 * the owner's own `~/.claude/CLAUDE.md` out of a browse, search or answer call. That file is written for the owner's sessions: its ledger section asks
 * each to `git pull` the desk and read it, which a headless call tried on linuxbox (refused by the allowed tools, but it costs steps and its words
 * reached the client in the answer). The plan's sign-in (OAuth), the extension and the allowed tools are not memory files and are not touched.
 * Program seats do not use this: there the owner's own defaults are wanted (contract §19).
 */
export const CLAUDE_MDS_OFF = "CLAUDE_CODE_DISABLE_CLAUDE_MDS";
/**
 * What a call that drives Chrome is told in place of what `MENTIONS_STAY_TEXT` drops: the names of its tools, which are loaded on demand, and two of the
 * extension's own rules. A tool named here that a call may not use stays refused.
 */
const CHROME_TOOLS = ["list_connected_browsers", "select_browser", "tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "navigate", "computer", "find", "read_page", "get_page_text", "form_input", "javascript_tool", "file_upload", "upload_image"];
export const CHROME_WORDS = [
  "Your Claude in Chrome tools are not loaded yet. Before your first use of one, load those you need with one ToolSearch call, naming them in full:",
  `select:${CHROME_TOOLS.map((tool) => `mcp__claude-in-chrome__${tool}`).join(",")}`,
  "Work only in tabs of your own tab group, never in a tab that was already open. Do nothing that opens a JavaScript alert, confirm or prompt box: it stops the extension.",
].join("\n");
/** What would have Claude Code bill somebody's API or cloud account in place of the plan it is signed in to: never handed on. */
const PAID_BY = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const;

export function browseEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, [CLAUDE_MDS_OFF]: "1", ...MENTIONS_STAY_TEXT };
  for (const name of PAID_BY) delete env[name];
  return env;
}

const SEARCH_TOOLS = "WebSearch,WebFetch";

/** How a search call is started, for the look at each version of Claude Code: its arguments on `model`, and its environment without the gate. */
export function searchCallStart(model: string): { argv: string[]; env: NodeJS.ProcessEnv } {
  const level = { model };
  const config: BrowseConfig = { binary: "", devices: [], effort: { 1: level, 2: level, 3: level, 4: level, 5: level } };
  return { argv: browseArgs({ mode: "search", prompt: "", effort: 1, maxSteps: 1, timeoutMs: 1 }, config), env: browseEnv({}) };
}

export function browseArgs(request: BrowseRequest, config: BrowseConfig, pages = true): string[] {
  const level = config.effort[request.effort];
  const search = request.mode === "search";
  // An answer call: the same output and permission flags, and no tool, no MCP server, no policy, no exception.
  if (request.mode === "answer") {
    return [
      "-p",
      "--model",
      level.model,
      ...(level.effort ? ["--effort", level.effort] : []),
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--permission-prompts",
      "none",
      "--tools=",
      "--strict-mcp-config",
      // The person's own settings and hooks have no part in an answer made for somebody else's page.
      "--setting-sources",
      "project,local",
      // The prompt is the client's own words: one that begins with "/" is not one of the owner's commands or skills.
      "--disable-slash-commands",
      ...(request.schema ? ["--json-schema", JSON.stringify(request.schema)] : []),
      ...(request.system ? ["--system-prompt", request.system] : []),
    ];
  }
  // The prompt goes on stdin (the manager's ruling, 3 November 2026), so no prompt shows in `ps`.
  return [
    "-p",
    ...(search ? [] : ["--chrome"]),
    "--model",
    level.model,
    ...(level.effort ? ["--effort", level.effort] : []),
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--permission-prompts",
    "none",
    // One argument with `=`: --allowedTools is variadic and would swallow what followed. A search call is also given
    // only its two tools, and no MCP server (none named, so --strict-mcp-config loads none).
    // browser_batch refused (card t, plan f2fbbd8): its actions sit inside one tool use, past the stream's step cap, hosts
    // and pages; with every chrome tool in view a measured call folded navigate and its read into one. BrowseStream also
    // ends a call that uses it, so each holds without the other.
    ...(search ? [`--tools=${pages ? SEARCH_TOOLS : "WebSearch"}`, `--allowedTools=${pages ? SEARCH_TOOLS : "WebSearch"}`, "--strict-mcp-config", "--setting-sources", "project,local"] : ["--allowedTools=mcp__claude-in-chrome__*", `--disallowedTools=${[BATCH, ...(request.disallow ?? [])].join(",")}`, "--append-system-prompt", CHROME_WORDS]),
    ...(request.schema ? ["--json-schema", JSON.stringify(request.schema)] : []),
    ...(config.policy_file ? ["--append-system-prompt-file", config.policy_file] : []),
    // Only a call that carries one, and only this list: the defaults kept, one exception added (card w3).
    ...(request.autoModeAllow ? ["--settings", JSON.stringify({ autoMode: { allow: ["$defaults", request.autoModeAllow] } })] : []),
  ];
}

/**
 * An answer call's answer in words that carry none of its text: its kind, an option's number, a text's length, a
 * decline's reason when it is one of ours.
 */
export function answerWords(answer: unknown): string {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return "no answer";
  const reply = answer as Record<string, unknown>;
  if (reply["kind"] === "option" && Number.isInteger(reply["index"])) return `option ${reply["index"]}`;
  if (reply["kind"] === "text" && typeof reply["text"] === "string") return `text of ${reply["text"].length} characters`;
  if (reply["kind"] === "decline") return typeof reply["reason"] === "string" && (DECLINE_WHYS as readonly string[]).includes(reply["reason"]) ? `decline ${reply["reason"]}` : "decline, a reason not ours";
  return "an answer of no known shape";
}

const STDERR_KEPT = 2_000;
/** How long a search call waits for the look at a version of Claude Code that is new here. */
const LOOK_WAIT_MS = 20_000;
/** Names of variables that send the CLI somewhere else first. A search call's gate takes their place, so a computer that needs one gets no answer, and is told why by these names. */
const OWN_WAY_OUT = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "ANTHROPIC_BASE_URL"] as const;
/** How the CLI ended, with its last stderr line: addresses, paths and e-mails taken out, for it could name the gate's with its password. */
const exitWords = (code: number | null, stderr: string): string => {
  const last = stderrTail(stderr, 1, 300);
  return `claude exited ${code}${last ? `: ${last}` : ""}`;
};
/** A kept call's closing message (card F2): its words, steps and time; how long an interrupted turn is given to end; and how long the CLI is given to end by itself once stdin is closed. */
export const CLOSE_TABS = "Close every tab in your tab group with tabs_close_mcp (call tabs_context_mcp once first if you need their ids). Do nothing else. Answer DONE.";
export const CLOSE_STEPS = 6;
export const CLOSE_MS = 30_000;
const INTERRUPT_MS = 20_000;
const END_MS = 5_000;

export class BrowseRunner {
  readonly #deps: BrowseDeps;
  readonly #config: () => BrowseConfig | null;
  readonly #spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  readonly #platform: NodeJS.Platform;
  #tail: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #searching = 0;
  readonly #searchQueue: (() => void)[] = [];

  constructor(options: { deps: BrowseDeps; config: () => BrowseConfig | null; spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess; /** Card P1: the OS the daemon runs on (src/main.ts passes `process.platform`); absent, a Mac's, as before. */ platform?: NodeJS.Platform }) {
    this.#deps = options.deps;
    this.#config = options.config;
    this.#spawn = options.spawn ?? spawn;
    this.#platform = options.platform ?? "darwin";
  }

  #jobs = 0;

  /** Card PU3: calls and jobs running now that start the claude program (browse, a seat turn run in the same queue, search and answer calls): a program update does not switch under them. */
  get active(): number {
    return this.#jobs + this.#searching;
  }

  /** Whether a job begun now would wait for the browser: a browse call, a seat turn or a catalog reading holds it, or waits for it. */
  get held(): boolean {
    return this.#jobs + this.#waiting > 0;
  }

  /** Browse calls waiting behind the one running. */
  get waiting(): number {
    return this.#waiting;
  }

  /** Search calls running, and waiting behind those. */
  get searches(): { running: number; waiting: number } {
    return { running: this.#searching, waiting: this.#searchQueue.length };
  }

  /**
   * Run a job that holds the owner's Chrome as a browse call does (a seat turn, card r1), in the same queue: after
   * any call or job already queued, and before any queued after it. Null when browsing is not configured.
   */
  exclusive<T>(job: (config: BrowseConfig) => Promise<T>): Promise<T> | null {
    const config = this.#config();
    if (!config) return null;
    this.#waiting++;
    const turn = this.#tail.then(() => {
      this.#waiting--;
      this.#jobs++;
      return Promise.resolve(job(config)).finally(() => this.#jobs--);
    });
    this.#tail = turn.catch(() => undefined);
    return turn;
  }

  /** Run one request, after any already queued. Null when browsing is not configured. */
  run(request: BrowseRequest): Promise<BrowseOutcome> | null {
    const config = this.#config();
    if (!config) return null;
    if (request.mode === "search" || request.mode === "answer") return this.#search(request, config);
    this.#waiting++;
    const turn = this.#tail.then(() => {
      this.#waiting--;
      this.#jobs++;
      const ended = this.#deps.underWay?.("browse call");
      return this.#runNow(request, config).finally(() => {
        this.#jobs--;
        ended?.();
      });
    });
    this.#tail = turn.catch(() => undefined);
    return turn;
  }

  /** A search or answer call once one of SEARCH_CONCURRENCY slots is free; a finished call hands its slot to the next. */
  async #search(request: BrowseRequest, config: BrowseConfig): Promise<BrowseOutcome> {
    if (this.#searching < SEARCH_CONCURRENCY) this.#searching++;
    else await new Promise<void>((go) => this.#searchQueue.push(go));
    const ended = this.#deps.underWay?.(`${request.mode} call`);
    try {
      return await this.#runNow(request, config);
    } finally {
      ended?.();
      const next = this.#searchQueue.shift();
      if (next) next();
      else this.#searching--;
    }
  }

  /**
   * What a search call may do on the Claude Code installed now: `pages` where its version sends what it opens through the gate, `search` alone where that isn't shown, `no` where
   * it holds a tool we don't know. A version that is new here is waited for a moment: the look takes seconds, and the answer is the better for its pages.
   */
  async #searchMay(): Promise<"pages" | "search" | "no"> {
    const check = this.#deps.claudeGate;
    if (!check) return "pages";
    const unknown = (): CheckState => ({ state: "checking" });
    let found = await check.now().catch(unknown);
    if (found.state === "checking") {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([check.settled().catch(() => undefined), new Promise<void>((done) => (timer = setTimeout(done, LOOK_WAIT_MS)))]);
      clearTimeout(timer);
      found = await check.now().catch(unknown);
    }
    return found.state === "passed" ? "pages" : found.state === "refused" && found.kind === "tools" ? "no" : "search";
  }

  /** A search or answer call: the prompt on stdin, closed, the CLI killed on a violation or the time limit (it opens no tab). */
  async #oneShot(request: BrowseRequest, config: BrowseConfig, prompt: string, stream: BrowseStream, cwd: string, pages: boolean): Promise<{ failure: string | null; stderr: string }> {
    let failure: string | null = null;
    let stderr = "";
    const binary = config.binary;
    // Card NU9: a search call's WebFetch opens addresses from this computer, and `hosts` is only looked at once the CLI has named one; the gate refuses this computer and home networks first.
    const gate = request.mode === "search" ? await openGate() : null;
    try {
      const argv = browseArgs(request, config, pages);
      const env = { ...browseEnv(), ...gate?.env };
      // The person's own settings could name another proxy in the gate's place, so a start that would load them isn't made.
      if (gate && !(leavesOwnSettingsOut(argv) && gateIn(env as Record<string, string>))) return { failure: "the call can't be kept to public web pages, so it wasn't started", stderr };
      if (!leavesOwnSettingsOut(argv)) return { failure: "the call would load this computer's own Claude Code settings, so it wasn't started", stderr };
      const child = this.#spawn(binary, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      child.stdin?.on("error", () => {});
      child.stdin?.end(prompt);
      const stop = (why: string) => {
        failure ??= why;
        child.kill("SIGTERM");
      };
      const timer = setTimeout(() => stop(`no answer within ${Math.round(request.timeoutMs / 1000)} s`), request.timeoutMs);
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT);
      });
      const exited = new Promise<number | null>((done) => {
        child.on("error", (error) => {
          failure ??= `could not start ${binary}: ${error.message}`;
          done(null);
        });
        child.on("close", (code) => done(code));
      });
      if (child.stdout) {
        for await (const line of createInterface({ input: child.stdout })) {
          const violation = stream.line(line);
          if (violation) stop(this.#violationWords(violation, stream, request));
        }
      }
      const code = await exited;
      clearTimeout(timer);
      if (!failure && code !== 0) failure = exitWords(code, stderr);
    } finally {
      gate?.close();
    }
    if (gate) {
      const { opened, refused } = gate.counts();
      // Said only where it refused something: most calls name public pages alone.
      if (refused > 0) this.#deps.record({ level: "info", type: "websearch.gate", msg: `${opened} connections opened, ${refused} refused (not a public https address)` });
      const own = OWN_WAY_OUT.filter((name) => process.env[name]);
      if (failure && !stream.summary.violation && opened === 0 && own.length > 0) failure += `; this computer's own ${own.join(", ")} isn't used here: a search call goes to public web addresses directly`;
    }
    return { failure, stderr };
  }

  /**
   * A browse call in a kept session (card F2: eleven of our tab groups were left in the owner's Chrome): the prompt
   * as a stream-json user message; at its end, or on a violation or the time limit (the turn interrupted and its own end
   * awaited), one closing message under rules that allow only the tab tools, CLOSE_STEPS and CLOSE_MS, when the call has
   * tabs open; then stdin ended. A kill only when the CLI does not end by itself.
   */
  async #kept(request: BrowseRequest, config: BrowseConfig, prompt: string, stream: BrowseStream, cwd: string): Promise<{ failure: string | null; stderr: string }> {
    let failure: string | null = null;
    let stderr = "";
    const binary = config.binary;
    const child = this.#spawn(binary, [...browseArgs(request, config), "--input-format", "stream-json"], { cwd, env: browseEnv(), stdio: ["pipe", "pipe", "pipe"] });
    child.stdin?.on("error", () => {});
    const write = (event: object) => child.stdin?.write(JSON.stringify(event) + "\n");
    const say = (content: string) => write({ type: "user", message: { role: "user", content } });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT);
    });
    let exited = false as boolean;
    let code = null as number | null;
    const ended = new Promise<void>((done) => {
      child.on("error", (error) => {
        failure ??= `could not start ${binary}: ${error.message}`;
        exited = true;
        done();
      });
      child.on("close", (c) => {
        code = c;
        exited = true;
        done();
      });
    });
    // The phases a line is read in: the call's work, the interrupted turn's own end, the closing message.
    let phase = "call" as "call" | "interrupting" | "closing";
    let wake = null as ((why: "result" | "violation" | "timeout" | "exit") => void) | null;
    const next = (ms: number) =>
      new Promise<"result" | "violation" | "timeout" | "exit">((done) => {
        if (exited) return done("exit");
        const timer = setTimeout(() => {
          wake = null;
          done("timeout");
        }, ms);
        wake = (why) => {
          clearTimeout(timer);
          wake = null;
          done(why);
        };
      });
    void ended.then(() => wake?.("exit"));
    const pump = (async () => {
      if (!child.stdout) return;
      for await (const line of createInterface({ input: child.stdout })) {
        if (phase !== "interrupting") {
          const violation = stream.line(line);
          if (violation) {
            if (phase === "call") failure ??= this.#violationWords(violation, stream, request);
            wake?.("violation");
            continue;
          }
        }
        let type: unknown = null;
        try {
          type = (JSON.parse(line) as { type?: unknown }).type;
        } catch {
          // not a whole event
        }
        if (type === "result") wake?.("result");
      }
    })();
    say(prompt);
    const first = await next(request.timeoutMs);
    if (first === "timeout") failure ??= `no answer within ${Math.round(request.timeoutMs / 1000)} s`;
    if ((first === "violation" || first === "timeout") && !exited) {
      // The turn interrupted, and its own end awaited (aborted_tools, measured 10 November 2026 at 11.2 s), so the
      // closing message is not taken for it; lines in between are not read against the rules.
      phase = "interrupting";
      write({ type: "control_request", request_id: "browse_interrupt", request: { subtype: "interrupt" } });
      await next(INTERRUPT_MS);
    }
    if (!exited && stream.tabsOpen.length) {
      phase = "closing";
      stream.closing(CLOSE_STEPS);
      say(CLOSE_TABS);
      await next(CLOSE_MS);
    }
    child.stdin?.end();
    let killed = false;
    if (!exited) {
      const killer = setTimeout(() => {
        killed = true;
        child.kill("SIGTERM");
      }, END_MS);
      await ended;
      clearTimeout(killer);
    }
    await pump;
    if (!failure && !killed && code !== 0) failure = exitWords(code, stderr);
    return { failure, stderr };
  }

  /** A violation in the runner's words; a refused snippet measured against the allowed codes, never the code itself. */
  #violationWords(violation: { kind: string; detail: string }, stream: BrowseStream, request: BrowseRequest): string {
    return `${violation.kind}: ${violation.detail}${violation.kind === "snippet" && stream.rejectedCode !== null ? refusedWords(stream.rejectedCode, request.rules?.snippets?.named?.() ?? [...(request.rules?.snippets?.allowed() ?? [])].map((c, i) => [`allowed #${i + 1}`, c] as const)) : ""}`;
  }

  /** An outcome for a call that was never run: no page, no step, and the reason. */
  #refused(request: BrowseRequest, started: number, failure: string): BrowseOutcome {
    return { ok: false, failure, device: null, listed: [], effort: request.effort, ms: Date.now() - started, answer: null, pages: [], actions: [], steps: 0, usage: null, modelUsage: null, webSearches: 0, model: null, terminalReason: null, permissionMode: null, tabsLeftOpen: [], permissionDenials: [] };
  }

  async #runNow(request: BrowseRequest, config: BrowseConfig): Promise<BrowseOutcome> {
    const started = Date.now();
    const mode: BrowseMode = request.mode === "search" || request.mode === "answer" ? request.mode : "browse";
    // Card P1: a call that drives Chrome on a node whose config names no Chrome profile is refused by name, before anything is spawned.
    if (mode === "browse" && config.devices.length === 0) return this.#refused(request, started, "no_device: browse.devices names no Chrome profile on this computer, so a call that drives Chrome is not run here");
    const may = mode === "search" ? await this.#searchMay() : "pages";
    if (may === "no") return this.#refused(request, started, "this version of Claude Code has a tool that a search call mustn't have, so it wasn't started");
    const pages = may === "pages";
    const prompt = mode === "answer" ? request.prompt : mode === "search" ? searchPrompt(request, pages) : browsePrompt(request, config.devices);
    const stream = new BrowseStream({ devices: config.devices, hosts: request.hosts?.length ? request.hosts : null, maxSteps: request.maxSteps, mode, platform: this.#platform, ...request.rules });
    const cwd = mkdtempSync(join(tmpdir(), `onebrowser-${mode}-`));
    let failure: string | null = null;
    let stderr = "";
    try {
      if (mode !== "browse") {
        ({ failure, stderr } = await this.#oneShot(request, config, prompt, stream, cwd, pages));
      } else {
        ({ failure, stderr } = await this.#kept(request, config, prompt, stream, cwd));
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }

    const summary = stream.summary;
    if (!failure && !summary.finished) failure = "the call ended without a result";
    if (!failure && summary.isError) failure = `the call failed: ${summary.terminalReason ?? "error"}`;
    // The pinned browser's row: raised when it was not there, cleared when a call found it. A search call has none.
    if (mode === "browse") {
      if (summary.violation?.kind === "device_absent") this.#deps.noteBrowseDevice({ detail: summary.violation.detail });
      else if (summary.actions.some((action) => action.tool === "list_connected_browsers" && action.ok)) this.#deps.noteBrowseDevice(null);
    }

    // Every page it opened or fetched, a read of its site by browse or search, so the per-site history sees it beside
    // the profiles' reads.
    for (const page of summary.pages) {
      const at = Date.parse(page.at);
      const site = siteOf(page.url);
      this.#deps.appendPacerHistory(mode, at);
      if (site) this.#deps.appendPacerHistory(`${mode}@${site}`, at);
    }

    const unmasked: BrowseOutcome = {
      ok: failure === null,
      failure,
      device: summary.device,
      listed: summary.listed,
      effort: request.effort,
      ms: Date.now() - started,
      answer: summary.answer,
      pages: summary.pages,
      actions: summary.actions,
      steps: summary.steps,
      usage: summary.usage,
      modelUsage: summary.modelUsage,
      webSearches: summary.webSearches,
      model: summary.model,
      terminalReason: summary.terminalReason,
      permissionMode: summary.permissionMode,
      permissionDenials: summary.permissionDenials,
      tabsLeftOpen: summary.tabsLeftOpen,
    };
    const outcome = maskAll(unmasked, request.secrets ?? []);
    if (mode === "answer") {
      // Sizes and kinds only: the prompt, the question, its options and the answer's text stay with the caller.
      const said = answerWords(outcome.answer);
      const asked = `asked ${request.prompt.length} characters`;
      // The CLI's own stderr is the one failure text our code did not write: its exit code only.
      const failed = outcome.failure?.replace(/^(claude exited -?\d+|could not start [^:]*):[\s\S]*$/, "$1") ?? null;
      this.#deps.log?.({ answer: { asked: request.prompt.length, effort: request.effort, model: outcome.model, ok: outcome.ok, failure: failed, answer: said, steps: outcome.steps, actions: outcome.actions.map((action) => action.tool), ms: outcome.ms, usage: outcome.usage, modelUsage: outcome.modelUsage, terminalReason: outcome.terminalReason } }, "answer call");
      this.#deps.record(
        outcome.ok
          ? { level: "info", type: "answer.completed", msg: `effort ${request.effort} (${outcome.model ?? "?"}): ${said}; ${asked}; ${outcome.ms} ms` }
          : { level: "warn", type: "answer.failed", msg: `effort ${request.effort}: ${failed}; ${asked}; ${outcome.steps} steps, ${outcome.ms} ms` },
      );
      return outcome;
    }
    // A private call's failure is in our words: the CLI's own text (its last stderr line) is not ours to keep.
    const failed = request.private ? (outcome.failure?.replace(/^(claude exited -?\d+|could not start [^:]*):[\s\S]*$/, "$1") ?? null) : outcome.failure;
    if (request.private) {
      this.#deps.log?.(
        { [mode]: { private: true, asked: request.prompt.length, effort: request.effort, model: outcome.model, ok: outcome.ok, failure: failed, steps: outcome.steps, pages: outcome.pages.length, webSearches: outcome.webSearches, ms: outcome.ms, usage: outcome.usage, modelUsage: outcome.modelUsage, terminalReason: outcome.terminalReason } },
        `${mode} call`,
      );
    } else this.#deps.log?.({ [mode]: { prompt: maskAll(request.prompt, request.secrets ?? []), hosts: request.hosts ?? null, maxSteps: request.maxSteps, ...outcome } }, `${mode} call`);
    const tabs = outcome.tabsLeftOpen.length ? `; left ${outcome.tabsLeftOpen.length} tab(s) open` : "";
    const where = outcome.pages.map((page) => new URL(page.url).host).join(", ") || "no page";
    if (mode === "browse" && outcome.tabsLeftOpen.length) this.#deps.noteTabsLeft?.([...new Set(outcome.pages.map((page) => new URL(page.url).host))].join(", ") || (request.hosts ?? []).join(", ") || "no page", outcome.tabsLeftOpen.length);
    if (mode === "search") {
      const searched = `${outcome.webSearches ?? "?"} search(es)`;
      this.#deps.record(
        outcome.ok
          ? { level: "info", type: "websearch.completed", msg: `effort ${request.effort} (${outcome.model ?? "?"}): ${outcome.steps} steps, ${searched}, ${where}, ${outcome.ms} ms` }
          : { level: "warn", type: "websearch.failed", msg: `effort ${request.effort}: ${failed}; ${outcome.steps} steps, ${searched}, ${where}` },
      );
      return outcome;
    }
    // Which browser it used, and every one the list named, so a wrong one is seen in the events too.
    const seen = `in ${outcome.device ?? "no browser"} of [${outcome.listed.map((b) => `${b.deviceId} ${b.osPlatform ?? "?"}`).join(", ")}]`;
    this.#deps.record(
      outcome.ok
        ? { level: tabs ? "warn" : "info", type: "browse.completed", msg: `effort ${request.effort} (${outcome.model ?? "?"}): ${outcome.steps} steps, ${where}, ${outcome.ms} ms, ${seen}${tabs}` }
        : { level: "warn", type: "browse.failed", msg: `effort ${request.effort}: ${outcome.failure}; ${outcome.steps} steps, ${where}, ${seen}${tabs}` },
    );
    return outcome;
  }
}
