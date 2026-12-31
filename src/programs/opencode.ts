/**
 * The `opencode` surface (program seats, contract §10): OpenCode Go, `opencode run`, on the owner's $10 plan.
 *
 * THE PROGRAM IS THE OPENCODE DESKTOP APP'S OWN CLI, v2.4.3 (`/Applications/OpenCode.app/Contents/Resources/opencode-cli`),
 * MEASURED 7 DECEMBER 2026 with the owner signed in to OpenCode Go. The Sept 15 dev build in ~/.local/bin fails every `run`
 * inside the program (a TypeError in its system-prompt step) whatever the environment, so it is not used. v2.4.3 differs:
 * no `--pure`, no `--dir` (the turn's folder is the working directory), no `--variant` (a model is `provider/model#variant`),
 * `models` takes no provider argument, and without `--standalone` it talks to the owner's background service (the owner's own
 * server, the owner's config), so every call here is `--standalone`. Measured: the prompt on stdin works; lines are `step_start`,
 * `tool_use`, `text`, `step_finish` as parsed below (part.tokens, part.cost 0 on the plan); no line names a provider, so the
 * plan pin is the model's prefix and the turn's own `enabled_providers`; a signed-out or unrouted model is an `error` line
 * `{type:"provider.no-route", message:"Model unavailable: …"}`; the plan's login lives in the program's database, so
 * `OPENCODE_DB` cannot move to an aside (a fresh one has no login: no-route), and each turn's session is deleted afterwards
 * with `session delete`. A `cost` above 0 on a step stops the turn as allowance (it reads 0 on the plan). Unverified: what a plan limit looks like in this format.
 *
 * Plan only (the manager's ruling, plan 6 December 2026). The plan is the `opencode-go` provider; a second provider,
 * `opencode` (Zen, pay per use), takes the same OPENCODE_API_KEY name, so the pin is the model's own prefix: a model not
 * starting `opencode-go/` is refused before anything starts. The turn's config (OPENCODE_CONFIG_CONTENT) enables that one
 * provider and names no MCP server of its own; its `mcp: {}` takes none away, so an ordinary turn starts the person's own
 * (contract §19; measured with a made-up one, 26 December 2026), and only a turn held to the web or to nothing, whose settings
 * folder is an empty one of its own, has none. The share, auto-update and project-config switches are set off. "Extra usage" is a
 * console setting this program neither shows nor sets: it cannot tell plan spend from balance spend, so the owner keeps
 * it off.
 */
import { join } from "node:path";
import { brief } from "./redact.ts";
import { TRACE_CAP, type Adapter, type LineParser, type Parsed, type TraceItem, type TurnSettings } from "./types.ts";

export const OPENCODE_PERMISSIONS = ["plan", "build", "auto"] as const;
/** Every variant name the plan's listing shows (7 December 2026); a model's own `variants` are the truth (the config's `models`). */
export const OPENCODE_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "thinking"] as const;
export const OPENCODE_PLAN_PREFIX = "opencode-go/";

/**
 * What a request may switch, by catalog label (contract §19: the owner sits at the machine, so a request naming no tool
 * gets the program's own whole tool set and every tool here is `default: true`). `config` are the program's own permission names
 * the tool ALLOWS when a request names tools: naming any tool is the exact list, every other permission denied by the `"*"` rule.
 * The program's default list also holds `opencode_*` session and worktree tools, `skill` and `question`; those are in the turn
 * only when no tool is named, and are never a catalog tool of their own.
 */
export const OPENCODE_TOOLS = [
  // v2.4.3 names the shell `shell` (the direct tool) and, in older builds, `bash`; code mode (`execute`) is never allowed by a named list.
  { label: "shell", does: "runs shell commands", config: ["bash", "shell"], default: true },
  { label: "file edits", does: "writes and edits files, and creates, lists and removes worktrees (its `opencode_worktree_create`, `_list` and `_remove`, looked at on opencode 2.6.7)", config: ["edit", "patch", "opencode_worktree_*"], default: true },
  { label: "subagents", does: "starts subagents inside the turn", config: ["subagent", "task"], default: true },
  { label: "web", does: "fetches web pages and searches the web", config: ["webfetch", "websearch"], default: true },
  { label: "automation", does: "creates and runs automations that fire after the turn", config: ["automation_*"], default: true },
  { label: "browse", does: "drives a browser", config: ["browse_*"], default: true },
] as const;

/**
 * Allowed when tools are named and the request carries files (card TN1; a named list is `"*": "deny"` plus these and the named tools): read-only file
 * access in the turn's folder, for the files the request brought. Without files a named list is exactly what it names. With no tool named the program's
 * own whole set runs and none of this applies.
 */
export const OPENCODE_BASE_ALLOW = ["read", "glob", "grep"] as const;

/** The desktop app's own CLI (v2.4.3 measured); the config's `binary` moves it. */
export const OPENCODE_APP_CLI = "/Applications/OpenCode.app/Contents/Resources/opencode-cli";

/**
 * No tool at all (contract §15). The turn's permission is `"*": "deny"`, which holds at every level (measured 7 December 2026
 * on v2.4.3, `--agent build`, `--agent plan`, `--auto` and none: no `tool_use` line, the model says it has no shell). Naming the
 * five tools one by one did NOT hold: v2's `execute` (code mode) and `read`/`glob` still ran.
 */
export const OPENCODE_NONE = { label: "none", does: "no tools at all: no shell or code execution, no file reads or edits, no web, no subagents; the turn only answers from what it is given" } as const;

export function opencodeBinary(): string {
  return OPENCODE_APP_CLI;
}

/** The tool labels a request names (a list that is not `none`), or null when it names none: the program's own whole set. */
function namedTools(named: readonly string[]): Set<string> | null {
  if (named.includes(OPENCODE_NONE.label)) return new Set();
  const held = named.filter((t) => OPENCODE_TOOLS.some((c) => c.label === t));
  return held.length ? new Set(held) : null;
}

/**
 * Card NU2: a turn with a list of tools runs as an agent of our own, whose rules come last. The rules at the top of the config alone don't hold: a person's own OpenCode settings may give
 * an agent file reads, and an agent's rules win over them (measured on a stand-in model, 26 December 2026: with `agent.build.permission.read: allow` a turn that named the web alone read
 * a file outside its folder, and ran the shell). A turn that names no tool keeps the person's own agent, as it always did.
 */
export const OPENCODE_AGENT = "onebrowser";
/** No `webfetch`: it opens any address from this computer, one on the home network too, also by a name or a redirect that leads there (measured 26 December 2026). */
const WEB_RULES: Record<string, "deny" | "allow"> = { "*": "deny", websearch: "allow" };
/** Card NU8: no tool at all. */
const NO_RULES: Record<string, "deny" | "allow"> = { "*": "deny" };

/** The rules of a turn that names tools, or null for one that names none. */
function rulesOf(settings: Pick<TurnSettings, "tools" | "files" | "webOnly" | "sealed" | "permission">): Record<string, "deny" | "allow"> | null {
  if (settings.sealed) return NO_RULES;
  if (settings.webOnly) return WEB_RULES;
  const on = namedTools(settings.tools);
  if (!on) return null;
  const rules: Record<string, "deny" | "allow"> = { "*": "deny" };
  // Card TN1 (contract program-seats §29): the reads stay only where the request carries files; a named list is otherwise exactly what it names.
  if (on.size && settings.files) for (const name of OPENCODE_BASE_ALLOW) rules[name] = "allow";
  // `plan` is OpenCode's agent that edits nothing; ours takes its place, so a list that names the edits doesn't get them there. A shell named at `plan` writes files, as it did under
  // OpenCode's own agent (both measured with a stand-in model, 2.6.7, 26 December 2026: the rules of the list won over the agent's, for the edits too).
  for (const tool of OPENCODE_TOOLS) if (on.has(tool.label) && !(settings.permission === "plan" && tool.label === "file edits")) for (const name of tool.config) rules[name] = "allow";
  return rules;
}

/**
 * The turn's own config: the plan provider alone and no MCP server of its own (the person's stay, header above). With no tool named, no permission rule at all (the program's
 * own tool set, contract §19). With tools named, every tool denied (`"*"` first) and only the base and the named tools allowed;
 * `none` is `"*": "deny"` alone. Fixed text, no secret in it.
 */
export function opencodeConfig(settings: Pick<TurnSettings, "tools" | "files" | "webOnly" | "sealed" | "permission">): string {
  // Card NU1: its first search asks the person which search company may have their words, and a turn with nobody at the screen is cancelled there. A named company, not "random", which may
  // take one that bills a connected key (Perplexity). TinyFish's key is optional (opencode.ai/docs/websearch, and the program's own keyless mode, 26 December 2026).
  const search = settings.webOnly?.searchWith ? { websearch: { provider: settings.webOnly.searchWith } } : {};
  const permission = rulesOf(settings);
  return JSON.stringify({ enabled_providers: ["opencode-go"], mcp: {}, ...search, ...(permission ? { permission, agent: { [OPENCODE_AGENT]: { mode: "primary", permission } } } : {}) });
}

export function opencodeArgs(settings: TurnSettings): string[] {
  // `--standalone`: a private server, never the owner's background service. `--archived`: a session that stays out of the owner's
  // lists if the cleanup after the turn cannot run. The turn's folder is the working directory (the spawn's cwd).
  const args = ["run", "--format", "json", "--standalone", "--archived"];
  if (rulesOf(settings)) args.push("--agent", OPENCODE_AGENT);
  else if (settings.permission === "plan") args.push("--agent", "plan");
  else if (settings.permission === "build") args.push("--agent", "build");
  if (settings.permission === "auto" && !settings.webOnly && !settings.sealed) args.push("--auto");
  // No tool opens a picture in such a turn, and none is needed: the program itself puts the file into the message.
  if (settings.sealed) for (const image of settings.images ?? []) args.push(`--file=${image}`);
  if (settings.model) args.push("-m", settings.effort ? `${settings.model}#${settings.effort}` : settings.model);
  return args;
}

const LIMIT_WORDS = /usage limit reached|GoUsageLimitError|FreeUsageLimitError|free limit reached|enable usage from your available balance/i;
const AUTH_WORDS = /provider\.no-route|model unavailable|unauthori[sz]ed|invalid[ _-]?api[ _-]?key|missing api key|no api key|not logged in|authentication (?:failed|required)/i;

/** The plan's provider id: a line naming any other is off the plan. */
const PLAN_PROVIDER = "opencode-go";

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** "It will reset in 2 days 3 hours 5 minutes" as an ISO time from `now`; undefined if it says none. */
export function opencodeUntil(message: string, now: number): string | undefined {
  const m = /reset in ([^.\n]+)/i.exec(message);
  if (!m) return undefined;
  let ms = 0;
  for (const [, n, unit] of m[1]!.matchAll(/(\d+)\s*(day|hour|minute|second)s?/gi)) ms += Number(n) * { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1_000 }[unit!.toLowerCase() as "day"]!;
  return ms > 0 ? new Date(now + ms).toISOString() : undefined;
}

function summarize(input: Record<string, unknown> | null): string | undefined {
  if (!input) return undefined;
  for (const key of ["command", "filePath", "file_path", "path", "pattern", "url", "query"]) {
    if (typeof input[key] === "string" && input[key]) return brief(`${key}: ${input[key] as string}`, 160);
  }
  const keys = Object.keys(input);
  return keys.length ? brief(`(${keys.join(", ")})`, 80) : undefined;
}

export function opencodeParser(clock: () => number = Date.now): LineParser {
  const parsed: Parsed = { text: "", model: null, usage: {}, trace: [], allowance: null, authRequired: false, failure: null, done: false, stop: null, session: null };
  let n = 0;
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (parsed.trace.length < TRACE_CAP) parsed.trace.push({ n, ...item });
  };
  const sum = (key: "inputTokens" | "outputTokens" | "cachedInputTokens" | "cacheWrite" | "reasoningTokens", value: number | undefined) => {
    if (value !== undefined) parsed.usage[key] = (parsed.usage[key] ?? 0) + value;
  };
  return {
    feed(line: string) {
      let event: Record<string, unknown> | null;
      try {
        event = obj(JSON.parse(line));
      } catch {
        return;
      }
      if (!event) return;
      const type = text(event["type"]);
      const part = obj(event["part"]);
      parsed.session ??= text(event["sessionID"]) || text(part?.["sessionID"]) || null;
      // Another provider shown by any line is a stop (the manager's ruling): the pins are the model's prefix and the turn's
      // own `enabled_providers`, and this is the check on them.
      for (const holder of [event, part, obj(event["model"]), obj(part?.["model"])]) {
        const shown = text(holder?.["providerID"]);
        if (shown && shown !== PLAN_PROVIDER && !parsed.stop) {
          parsed.stop = "off_plan";
          parsed.failure = brief(`a line showed the provider "${shown}", which is not the plan's`, 200);
        }
      }
      if (type === "text") {
        const words = text(part?.["text"]);
        if (words) {
          parsed.text = words;
          add({ kind: "message", bytes: Buffer.byteLength(words) });
        }
      } else if (type === "tool_use") {
        const state = obj(part?.["state"]);
        const name = text(part?.["tool"]);
        add({ kind: name.includes("_") && name.startsWith("mcp") ? "mcp" : "tool_use", name, ...(summarize(obj(state?.["input"])) ? { summary: summarize(obj(state?.["input"]))! } : {}) });
        if (text(state?.["status"]) === "completed" || text(state?.["status"]) === "error") add({ kind: "tool_result", name, ok: text(state?.["status"]) === "completed" });
      } else if (type === "step_finish") {
        const tokens = obj(part?.["tokens"]);
        const cache = obj(tokens?.["cache"]);
        sum("inputTokens", num(tokens?.["input"]));
        sum("outputTokens", num(tokens?.["output"]));
        sum("reasoningTokens", num(tokens?.["reasoning"]));
        sum("cachedInputTokens", num(cache?.["read"]));
        sum("cacheWrite", num(cache?.["write"]));
        // v2.4.3 has no providerID on any line; its `cost` reads 0 on every step of a plan turn (measured 7 December 2026). A cost
        // above 0 is balance billing until shown otherwise: the child is stopped and the turn answers allowance (the manager's ruling).
        const cost = num(part?.["cost"]);
        if (cost !== undefined && cost > 0 && !parsed.stop) {
          parsed.stop = "overage";
          parsed.allowance = {};
          parsed.failure = "the program reported a cost on this turn";
        }
        const reason = text(part?.["reason"]);
        if (reason && reason !== "tool-calls" && reason !== "tool_calls" && reason !== "unknown") parsed.done = true;
      } else if (type === "error") {
        const error = obj(event["error"]);
        const words = [text(error?.["name"]), text(error?.["type"]), text(obj(error?.["data"])?.["message"]), text(error?.["message"])].filter(Boolean).join(": ") || JSON.stringify(event["error"] ?? "");
        add({ kind: "error", summary: brief(words, 160) });
        if (LIMIT_WORDS.test(words)) {
          const until = opencodeUntil(words, clock());
          parsed.allowance = until ? { until } : {};
        } else if (AUTH_WORDS.test(words)) parsed.authRequired = true;
        parsed.failure = brief(words, 300);
      }
    },
    state: () => parsed,
  };
}

const opencodeHeld = (argv: readonly string[], env: Readonly<Record<string, string>>, wanted: Readonly<Record<string, string>>): boolean => {
  if (env["OPENCODE_DISABLE_CLAUDE_CODE"] !== "1" || !env["XDG_CONFIG_HOME"]) return false;
  const config = obj(JSON.parse(env["OPENCODE_CONFIG_CONTENT"] ?? "null"));
  const rules = obj(obj(obj(config?.["agent"])?.[OPENCODE_AGENT])?.["permission"]);
  return argv.filter((a) => a === "--agent").length === 1 && argv[argv.indexOf("--agent") + 1] === OPENCODE_AGENT && !argv.includes("--auto") && JSON.stringify(rules) === JSON.stringify(wanted);
};

export const opencodeAdapter: Adapter = {
  surface: "opencode",
  provider: "opencode",
  get defaultBinary() {
    return opencodeBinary();
  },
  configDirNames: [],
  heldToWeb: {
    by: "it runs as an agent of ours that is refused every tool but its web search, whatever the person's own OpenCode settings allow",
    holds: (argv, env) => opencodeHeld(argv, env, WEB_RULES),
  },
  heldToNothing: {
    by: "it runs as an agent of our own whose rules, the last to count, refuse every tool, with the person's settings left out",
    holds: (argv, env) => opencodeHeld(argv, env, NO_RULES),
  },
  permissions: OPENCODE_PERMISSIONS,
  efforts: OPENCODE_EFFORTS,
  requiresModel: true,
  // The plan's provider is in the listing only with a login in reach (v2.4.3: `models` lists every provider, no argument).
  // Card OC1: "no" only where the listing shows other providers' models and not the plan's (a program signed out lists the free `opencode/…` ones, measured with an empty home folder, exit 0).
  // A listing with no model line at all is the program's stall at start (or a dead line), not a sign-out: not known, and a turn goes on (a program truly signed out says so itself).
  loginCheck: {
    args: ["models", "--standalone"],
    signedIn: (stdout, _stderr, code) => (/^opencode-go\//m.test(stdout) ? true : code === 0 && /^[^\s/]+\/\S+/m.test(stdout) ? false : null),
  },
  checkModel: (model) => (model.startsWith(OPENCODE_PLAN_PREFIX) ? null : `opencode serves the plan's models only (${OPENCODE_PLAN_PREFIX}…); "${model}" would leave the plan`),
  argv: opencodeArgs,
  // For Ask it finds no settings folder of the person's (their AGENTS.md is in it; no switch leaves that out) but an empty one beside the turn's folder, and no ~/.claude/CLAUDE.md
  // (measured with made-up files, 26 December 2026). The sign-in isn't in the settings folder.
  fixedEnv: (settings) => ({
    OPENCODE_CONFIG_CONTENT: opencodeConfig(settings), OPENCODE_DISABLE_SHARE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
    ...(settings.webOnly || settings.sealed ? { OPENCODE_DISABLE_CLAUDE_CODE: "1", XDG_CONFIG_HOME: join(`${settings.folder}.aside`, "config") } : {}),
  }),
  // After a turn the session it made is deleted from the owner's database (its own `session delete`, same private server).
  sessionCleanup: (id) => ["session", "delete", id, "--standalone"],
  leaves: {
    name: "OpenCode",
    unsaid: { what: "OpenCode's own copy of the conversation, if it made one", why: "it ended without saying which of its conversations this was" },
    stays: [{ what: "OpenCode's log file", why: "what it holds isn't known yet, and it is one file for all its turns" }],
  },
  parser: () => opencodeParser(),
};
