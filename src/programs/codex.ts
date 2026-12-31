/**
 * The `codex` surface (program seats, plan 09565ab): Codex CLI, `codex exec`, on the owner's ChatGPT plan. It is the copy
 * inside ChatGPT.app, which is not on PATH.
 *
 * Read from `--help` and the binary's strings (2 December 2026, 0.171.0-alpha.13.2) and UNVERIFIED until a turn is armed:
 * the JSONL event names, the item kinds, the limit wording and the flags below. A turn starts clean (`--ignore-user-config`,
 * `--ignore-rules`, `--ephemeral`): the owner's plugins, MCP servers and rules stay out. `--no-daemon` is always passed
 * (the manager's ruling): a turn runs in our child, with our folder and our environment, not in the ChatGPT app's shared
 * server. The prompt goes on stdin (`-`).
 *
 * The plan's limit: "You've hit your usage limit" in its variants, with " Try again at <Mon D, YYYY H:MM AM>" in the mini's
 * local time when it says; any wording about credits or a purchase is the same answer (the owner's account has no
 * credits, but a turn must never draw on any).
 */
import { NO_RENEWAL, renewCodexSignIn, turnBox } from "./codex-box.ts";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { TRACE_CAP, type Adapter, type LineParser, type Parsed, type TraceItem, type TurnSettings } from "./types.ts";
import { brief } from "./redact.ts";
import { isoOf } from "./claude-code.ts";

export const CODEX_BINARY = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
/** The enum in the binary; each model lists its own subset (the catalog reads codex's own models cache). */
export const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
/** Least to most: the sandbox levels, approvals through review, then no sandbox, then no sandbox and no prompts. */
export const CODEX_PERMISSIONS = ["read-only", "workspace-write", "approve-for-me", "danger-full-access", "bypass"] as const;
/**
 * `tools: ["none"]`, alone (contract §15): a shell cannot be taken out of codex, so it is the read-only sandbox with no
 * network and no search. The shell still runs, and reads what the sandbox lets it read; it writes nothing.
 */
export const CODEX_NONE = { label: "none", does: "no web search and no network; the shell remains, in the read-only sandbox: it can read files but write nothing, so the permission level is read-only whatever else is asked" } as const;
/** Both are on by default (contract §19, 7 December 2026: the owner sits at the machine); naming tools narrows to those named. */
export const CODEX_TOOLS = [
  { label: "web search", does: "searches the live web; naming it does not take the shell away: the turn keeps a shell that reads what its sandbox lets it", default: true },
  { label: "network access", does: "lets its shell commands reach the network from a workspace-write sandbox", default: true },
] as const;

/**
 * Card NU1: what reaches past the web, switched off for one turn on its command line (codex 0.179.0, its tool list read with a stand-in server, 26 December 2026): the shell in both
 * its forms, the tool that opens a picture file, the apps connected to the account, and goals, which let a turn go on by itself. What is left that touches a file is `apply_patch`, which the read-only sandbox refuses.
 */
export const CODEX_LOCAL_FEATURES = ["shell_tool", "unified_exec", "view_image", "apps", "goals"] as const;

/**
 * What a question has no use for, switched off where the version has it (26 December 2026). Which of them a version has is read from its own list (`codex features list`), since it refuses
 * to start on a name it doesn't know, and the look checks that each then reads off (src/programs/codex-tools.ts).
 */
export const CODEX_UNUSED_FEATURES = ["browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "computer_use", "plugins", "remote_plugin", "image_generation", "hooks"] as const;

/** `codex features list`: each feature's name and whether it is on; null where it is no such list. */
export function codexFeatures(list: string): Map<string, boolean> | null {
  const found = new Map(list.split("\n").flatMap((line): [string, boolean][] => {
    const row = /^([a-z0-9_]+) .*\b(true|false)\s*$/.exec(line);
    return row ? [[row[1]!, row[2] === "true"]] : [];
  }));
  return found.size > 0 ? found : null;
}

/** Leaves out the list of the person's own skills, their names, descriptions and paths (`~/.codex/skills`, `~/.agents/skills`; read with made-up ones, codex 0.179.0, 26 December 2026). */
export const CODEX_NO_SKILLS = "skills.include_instructions=false";
/** No helpers: a line on a page could start them on the person's plan. `--disable multi_agent` (and `_v2`) leaves them all in (0.179.0, its tool list, 26 December 2026). */
export const CODEX_NO_HELPERS = "agents.enabled=false";
/** The same by a switch of its own (0.179.0 on). This feature "takes precedence over this preference", in its help's words, so it is switched off beside it. */
export const CODEX_NO_HELPERS_FLAGS = ["--no-subagents", "--disable", "multi_agent_v2"] as const;

/**
 * How this version is told three things: by a switch of its own, or by a `-c` key. Newer versions warn that the keys go (0.180.0 names `--web-search`, `--effort` and `--no-subagents`),
 * and older ones refuse a switch they don't know, so it is read from the version's own help (`codexSwitches`) and one form is used, never both.
 */
export interface CodexSwitches {
  search: "flag" | "key";
  effort: "flag" | "key";
  helpers: "flag" | "key";
  /** It has `--output-schema`, which a page is sorted with; there is no key for it. */
  shape?: true;
  /** Which of `CODEX_UNUSED_FEATURES` it has, for a turn that is held. */
  off?: string[];
}
/** What every version so far takes: for an ordinary turn on one whose help hasn't been read. A turn held to the web isn't started on these. */
export const CODEX_KEYS: CodexSwitches = { search: "key", effort: "key", helpers: "key" };

/** Every switch in its own form, as 0.180.0 has them. */
export const CODEX_FLAGS: CodexSwitches = { search: "flag", effort: "flag", helpers: "flag" };

/** What `codex exec --help` lists; null where one of the three is there in neither form, or it is no help. That it is listed doesn't show that it holds: src/programs/codex-tools.ts looks. */
export function codexSwitches(help: string): CodexSwitches | null {
  const lists = (flag: string) => new RegExp(`^ *(?:-[A-Za-z], )?${flag}(?![\\w-])`, "m").test(help);
  if (!lists("--disable") || !lists("--sandbox") || !lists("--ignore-user-config")) return null;
  const form = (flag: string): "flag" | "key" | null => (lists(flag) ? "flag" : lists("--config") ? "key" : null);
  const [search, effort, helpers] = [form("--web-search"), form("--effort"), form("--no-subagents")];
  return search && effort && helpers ? { search, effort, helpers, ...(lists("--output-schema") ? { shape: true as const } : {}) } : null;
}

const searchArgs = (switches: CodexSwitches, mode: "live" | "disabled"): string[] => (switches.search === "flag" ? ["--web-search", mode] : ["-c", `web_search="${mode}"`]);

/** The one web search mode a start names; null where it names none, or more than one. */
export function searchOf(argv: readonly string[]): string | null {
  const named = argv.flatMap((a, i) => (a === "--web-search" ? [argv[i + 1] ?? ""] : a.startsWith("--web-search=") ? [a.slice(13)] : a.startsWith("web_search=") && argv[i - 1] === "-c" ? [a.slice(11).replaceAll('"', "")] : []));
  return named.length === 1 ? named[0]! : null;
}

const orNull = (one: Record<string, unknown>): Record<string, unknown> =>
  Array.isArray(one["type"]) ? one : { ...one, type: [one["type"], "null"], ...(Array.isArray(one["enum"]) ? { enum: [...(one["enum"] as unknown[]), null] } : {}) };

/**
 * A shape for `--output-schema`. OpenAI holds an answer to a schema only where every object names all its fields as required and allows no other, so a field that may be left out is
 * one that may be null (codex 0.179.0 hands it on as `text.format`, strict, together with every switch of a sealed turn; read with a stand-in server, 26 December 2026).
 */
export function strictShape(shape: object): Record<string, unknown> {
  const { nullable, ...given } = shape as { type: string; nullable?: boolean };
  // Gemini's `nullable`, which OpenAI doesn't know: a value that may be null whether or not its field is required.
  if (nullable) return orNull(strictShape(given));
  const { type: named, items, properties, required, ...rest } = given as { type: string; items?: object; properties?: Record<string, object>; required?: readonly string[] };
  const type = named.toLowerCase();
  if (type === "array") return { ...rest, type, items: strictShape(items!) };
  if (type !== "object") return { ...rest, type };
  const fields = Object.entries(properties ?? {}).map(([name, field]): [string, Record<string, unknown>] => {
    const one = strictShape(field);
    if (required?.includes(name)) return [name, one];
    return [name, orNull(one)];
  });
  return { ...rest, type, properties: Object.fromEntries(fields), required: fields.map(([name]) => name), additionalProperties: false };
}

export function codexArgs(settings: TurnSettings): string[] {
  const args = ["--no-daemon", "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-C", settings.folder];
  const switches = settings.switches ?? CODEX_KEYS;
  const held = [...[...CODEX_LOCAL_FEATURES, ...(switches.off ?? [])].flatMap((feature) => ["--disable", feature]), "-c", CODEX_NO_SKILLS, ...(switches.helpers === "flag" ? CODEX_NO_HELPERS_FLAGS : ["-c", CODEX_NO_HELPERS])];
  if (settings.model) args.push("-m", settings.model);
  if (settings.effort) args.push(...(switches.effort === "flag" ? ["--effort", settings.effort] : ["-c", `model_reasoning_effort="${settings.effort}"`]));
  // `--image` is variadic: each one by itself with `=`, so the `-` (the prompt on stdin) that ends the line is not read as a file.
  for (const image of settings.images ?? []) args.push(`--image=${image}`);
  if (settings.tools.length === 1 && settings.tools[0] === CODEX_NONE.label) {
    args.push("-s", "read-only", "-c", 'approval_policy="never"', ...searchArgs(switches, "disabled"));
    if (settings.sealed) args.push(...held, ...(settings.shapeFile ? ["--output-schema", settings.shapeFile] : []));
    args.push("-");
    return args;
  }
  switch (settings.permission) {
    case "read-only":
    case "workspace-write":
    case "danger-full-access":
      args.push("-s", settings.permission, "-c", 'approval_policy="never"');
      break;
    case "approve-for-me":
      args.push("--approve-for-me");
      break;
    case "bypass":
      args.push("--dangerously-bypass-approvals-and-sandbox");
      break;
  }
  // No tool named is both on; naming any is exactly those named, the other off.
  const named = settings.tools.length > 0;
  args.push(...searchArgs(switches, !named || settings.tools.includes("web search") ? "live" : "disabled"));
  args.push("-c", `sandbox_workspace_write.network_access=${!named || settings.tools.includes("network access")}`);
  if (settings.webOnly) args.push(...held);
  args.push("-");
  return args;
}

export const LIMIT_WORDS = /hit your usage limit|usage_limit_reached|usage limit (?:has been )?(?:reached|exceeded)|purchase more credits|out of credits|\bcredits\b.*\b(?:purchase|buy)\b|\bpurchase\b/i;
export const AUTH_WORDS = /not logged in|log ?in again|run `?codex login|refresh token (?:was |has )?(?:expired|revoked|reused)|authentication (?:failed|required)|unauthorized|sign in to continue|token (?:is )?(?:expired|invalid)/i;

const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** How long after a named clock time a refusal may still be read as "it just ended" rather than as tomorrow's. */
const LATE_MS = 60 * 60_000;

/**
 * The reset time a limit message gives: a structured `resets_at`; else "Try again at Dec 7, 2026 2:15 AM" (local time); else (22 December 2026, the Linux
 * worker's report: "…or try again at 3:23 PM.") a bare clock time, which is the next such local time after `now`, today if it is still ahead and tomorrow
 * if it passed more than an hour ago; one that passed within the hour is none (the caller's flat hour). A time that does not read (an hour past 12, minutes past 59) is none, and the caller keeps its flat hour.
 */
export function codexUntil(message: string, now: number = Date.now()): string | undefined {
  const epoch = /"resets_at"\s*:\s*(\d{9,13})/.exec(message);
  if (epoch) return isoOf(Number(epoch[1]));
  const at = /try again at ([A-Z][a-z]{2,8} \d{1,2}, \d{4},? \d{1,2}:\d{2} ?[AP]M)/i.exec(message);
  if (at) {
    const t = new Date(at[1]!.replace(",  ", ", ")).getTime();
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  const clock = /try again at (\d{1,2}):(\d{2}) ?([AP])\.?M\b/i.exec(message);
  if (clock) {
    const hour12 = Number(clock[1]);
    const minute = Number(clock[2]);
    if (hour12 < 1 || hour12 > 12 || minute > 59 || !Number.isFinite(now)) return undefined;
    const hour = (hour12 % 12) + (clock[3]!.toUpperCase() === "P" ? 12 : 0);
    const today = new Date(now);
    const at = (dayOffset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset, hour, minute).getTime();
    // A time that passed less than an hour ago (a refusal read a little late, or at its own minute) is the moment the limit just ended, not tomorrow's:
    // none, so the caller's flat hour applies. Yesterday's is looked at too, for 11:50 PM read at 12:05 AM.
    for (const offset of [-1, 0]) {
      const late = now - at(offset);
      if (late >= 0 && late < LATE_MS) return undefined;
    }
    const t = at(0) > now ? at(0) : at(1);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return undefined;
}

/** `now` is the clock a bare reset time ("try again at 3:23 PM") is read against: the runner passes neither argument before it, a test passes all three. */
export function codexParser(_settings?: unknown, _prompt?: string, now: () => number = Date.now): LineParser {
  const parsed: Parsed = { text: "", model: null, usage: {}, trace: [], allowance: null, authRequired: false, failure: null, done: false, stop: null };
  let n = 0;
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (parsed.trace.length < TRACE_CAP) parsed.trace.push({ n, ...item });
  };
  const fail = (message: string) => {
    if (LIMIT_WORDS.test(message)) {
      const until = codexUntil(message, now());
      parsed.allowance = until ? { until } : {};
    } else if (AUTH_WORDS.test(message)) parsed.authRequired = true;
    // Looked for before the words are cut: `brief` takes every address out of them.
    if (message.includes(NO_RENEWAL)) parsed.unrenewed = true;
    parsed.failure = brief(message, 300) || parsed.failure;
    add({ kind: "error", summary: brief(message, 160) });
  };
  const item = (it: Record<string, unknown>, phase: "started" | "completed") => {
    const kind = str(it["type"]);
    if (kind === "agent_message" && phase === "completed") {
      parsed.text = str(it["text"]);
      add({ kind: "message", bytes: Buffer.byteLength(parsed.text) });
    } else if (kind === "command_execution") {
      if (phase === "started") add({ kind: "command", name: "shell", summary: brief(str(it["command"]), 160) });
      else add({ kind: "tool_result", name: "shell", bytes: Buffer.byteLength(str(it["aggregated_output"])), ok: it["exit_code"] === 0 || it["exit_code"] === undefined || it["exit_code"] === null });
    } else if (kind === "file_change" && phase === "completed") {
      const changes = Array.isArray(it["changes"]) ? it["changes"].length : 0;
      add({ kind: "file_change", summary: `${changes} files`, ok: str(it["status"]) !== "failed" });
    } else if (kind === "mcp_tool_call" && phase === "started") add({ kind: "mcp", name: `${str(it["server"])}/${str(it["tool"])}` });
    else if (kind === "web_search" && phase === "started") add({ kind: "search", summary: brief(str(it["query"]), 120) });
    else if (kind === "error") fail(str(it["message"]));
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
      const type = str(event["type"]);
      if (type === "thread.started") add({ kind: "status", name: "thread" });
      else if (type === "item.started" || type === "item.completed") {
        const it = obj(event["item"]);
        if (it) item(it, type === "item.started" ? "started" : "completed");
      } else if (type === "turn.completed") {
        parsed.done = true;
        const usage = obj(event["usage"]);
        parsed.usage = {
          ...(typeof usage?.["input_tokens"] === "number" ? { inputTokens: usage["input_tokens"] } : {}),
          ...(typeof usage?.["output_tokens"] === "number" ? { outputTokens: usage["output_tokens"] } : {}),
          ...(typeof usage?.["cached_input_tokens"] === "number" ? { cachedInputTokens: usage["cached_input_tokens"] } : {}),
          ...(typeof usage?.["cache_write_input_tokens"] === "number" ? { cacheWrite: usage["cache_write_input_tokens"] } : {}),
          ...(typeof usage?.["reasoning_output_tokens"] === "number" ? { reasoningTokens: usage["reasoning_output_tokens"] } : {}),
        };
      } else if (type === "turn.failed") fail(str(obj(event["error"])?.["message"]) || str(event["message"]));
      else if (type === "error") fail(str(event["message"]));
    },
    state: () => parsed,
  };
}

/**
 * Codex puts the AGENTS.md of its home folder into every turn, and has no switch against it: `project_doc_max_bytes=0` stops the turn's own folder's file only, `--ignore-user-config` and
 * `--ignore-rules` neither (0.171 to 26 December 2026, measured with made-up files; an empty file adds nothing). So Ask looks for one, by its size alone, and pins the folder it looked in.
 */
export function codexOwnFile(env: Readonly<Record<string, string>>): { file: string | null; env: Record<string, string> } {
  const user = env["HOME"] || homedir();
  const folder = env["CODEX_HOME"] || join(user, ".codex");
  const there = (name: string): boolean => {
    try {
      return statSync(join(folder, name)).size > 0;
    } catch (error) {
      // Only a file that isn't there is none; one we can't look at counts.
      return !["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
    }
  };
  const name = ["AGENTS.override.md", "AGENTS.md"].find(there);
  const shown = folder.startsWith(user + sep) ? join("~", relative(user, folder)) : folder;
  return { file: name ? join(shown, name) : null, env: { CODEX_HOME: folder } };
}

const codexHeld = (argv: readonly string[]): boolean => {
  const off = (feature: string) => argv.some((a, i) => a === "--disable" && argv[i + 1] === feature);
  const key = (words: string) => argv.some((a, i) => a === "-c" && argv[i + 1] === words);
  // In one form or the other: both at once is a start nobody has looked at.
  const flags = argv.includes("--no-subagents");
  const noHelpers = flags ? off("multi_agent_v2") && !key(CODEX_NO_HELPERS) : key(CODEX_NO_HELPERS);
  return CODEX_LOCAL_FEATURES.every(off) && argv[argv.indexOf("-s") + 1] === "read-only" && argv.includes("--ignore-user-config") && key(CODEX_NO_SKILLS) && noHelpers;
};

export const codexAdapter: Adapter = {
  heldToNothing: {
    by: "its command line switches off the web search, the shell, the picture opener and the connected apps, leaves the person's settings and the list of their skills out, and lets it write nothing",
    holds: (argv) => codexHeld(argv) && searchOf(argv) === "disabled",
    ownFile: codexOwnFile,
  },
  heldToWeb: {
    by: "its command line switches off the shell, the picture opener and the connected apps, leaves the person's settings and the list of their skills out, and lets it write nothing; pages are opened by OpenAI, not from here",
    holds: (argv) => codexHeld(argv) && searchOf(argv) === "live",
    ownFile: codexOwnFile,
  },
  surface: "codex",
  provider: "openai",
  // Contract program-seats §37: `--ephemeral` writes no session. Its log is one database for all it does.
  leaves: { name: "Codex", stays: [{ what: "Codex's own log", why: "what it holds isn't known yet, and it is one log for all its turns" }] },
  defaultBinary: CODEX_BINARY,
  configDirNames: ["CODEX_HOME"],
  shape: strictShape,
  switched: true,
  box: turnBox,
  renew: renewCodexSignIn,
  permissions: CODEX_PERMISSIONS,
  efforts: CODEX_EFFORTS,
  argv: codexArgs,
  parser: codexParser,
};
