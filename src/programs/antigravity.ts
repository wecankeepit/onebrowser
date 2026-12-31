/**
 * The `antigravity` surface (program seats, contract §17 and §19): Google's Antigravity CLI, `agy acp`, on the owner's
 * Google account (`oauth-personal`). The CLI is Google's own, installed by Google's installer, and is used through a supported
 * interface (the Agent Client Protocol, JSON-RPC lines over stdio), unmodified, in its own sign-in. onebrowser never reads a
 * token and calls no Google endpoint itself. What is left of the plan it asks Google's own command, `agy usage --json` (src/payments/limit-readers.ts;
 * until 27 December 2026 that was ruled out here): about 3 s, no tokens.
 *
 * MEASURED 7 DECEMBER 2026 (agy 1.5.25, signed in, Google AI Pro): initialize (protocolVersion 1), `session/new {cwd,
 * mcpServers: []}` (about 10 s: it starts the language server), `session/prompt`, `session/close`; the model and thinking level
 * are `session/set_config_option {configId: "model" | "thought_level", value}`, the mode `session/set_mode`; a permission
 * request is the agent's own `session/request_permission` with `toolCall.kind` and options `allow_once` / `reject_once`; the
 * prompt's result carries `usage` (tokens, no cost) and `stopReason`. Not used: `--dangerously-skip-permissions`, `--agent`,
 * `--remote-agent`, remote control, MCP servers, plugins. Unverified: the wording of a quota refusal (read as QUOTA_EXHAUSTED,
 * RESOURCE_EXHAUSTED or 429) and the shape of its reset time.
 *
 * The harness is the owner at the machine (§19): every tool agy has is on, schedule and send_message among them; its config
 * cannot remove one (measured: a settings.json with deny rules still lists all fifteen). There is no `none` here (§17).
 * Permission requests are answered by the request's level, since nobody is at the screen: `plan` allows only reads and searches,
 * `default` and `accept-edits` allow every request (the owner would click allow), `auto` is agy's own auto mode and allows every request.
 * Conversations live in a folder of our own, `~/.gemini/onebrowser-agy` (`--app-data-dir`, relative to agy's gemini dir); a
 * turn's own conversation and brain folder are removed afterwards by its id, nothing else.
 */
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { brief, stderrTail } from "./redact.ts";
import { TRACE_CAP, type Adapter, type LineParser, type Parsed, type SpawnFn, type TraceItem, type TurnSettings } from "./types.ts";
import { host } from "../host/index.ts";

export const ANTIGRAVITY_PERMISSIONS = ["plan", "default", "accept-edits", "auto"] as const;
export const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh"] as const;

/** `--app-data-dir`: relative, and agy puts it under its gemini dir (`~/.gemini`); an absolute one is refused by agy. */
export const ANTIGRAVITY_APP_DATA = "onebrowser-agy";

/** Where on the data disk agy's app-data folder lives (under the daemon's data folder); `~/.gemini/onebrowser-agy` is a link to it. */
export const ANTIGRAVITY_DATA_FOLDER = "agy-app-data";

/**
 * Put agy's app-data folder on the data disk (the owner's ask, 7 December: a 30-minute video run left 310 MB under
 * `~/.gemini` on the internal disk). agy refuses an absolute `--app-data-dir`, so `~/.gemini/onebrowser-agy` is made a link to
 * `<dataDir>/agy-app-data`. Only where it is missing, and only where `~/.gemini` is already there (agy's own folder: never made
 * here): "linked" made now, "ready" already that link, "folder" a real folder stands there and is left alone (its contents
 * are the owner's to move), "other" a link elsewhere, left alone, "none" nothing done. Never fatal.
 *
 * Card P6 (23 December 2026: a link into a folder since removed kept every antigravity session from starting for 16 hours, unsaid): a link
 * that leads nowhere is a missing one. Where it is our own, its folder is made again; where it led elsewhere, the link alone is replaced by
 * ours (there is nothing behind it to lose). A link towards a volume that is not there now (`awayVolume`) is left alone too ("away"): a drive that is
 * not mounted looks the same as a folder removed, and something is behind it.
 */
/** Where volumes are mounted: a path under one of these whose nearest existing folder is the root itself is on a volume that is not there. */
const MOUNT_ROOTS = ["/Volumes", "/mnt", "/media", "/run/media"] as const;

/**
 * Card P6: whether a path that does not exist may be on a volume that is not mounted: it is under a mount root, and nothing of it exists below the
 * root (for `/media` and `/run/media`, below the root's folder for the user), or the root itself is missing.
 */
export function awayVolume(path: string, exists: (path: string) => boolean = existsSync, roots: readonly string[] = MOUNT_ROOTS): boolean {
  const root = roots.find((r) => path === r || path.startsWith(`${r}/`));
  if (!root) return false;
  let nearest = path;
  while (nearest !== root && !exists(nearest)) nearest = dirname(nearest);
  if (nearest === root) return true;
  // `/media/<user>/<volume>`: the user's folder alone says nothing of the volume.
  return root.endsWith("/media") && dirname(nearest) === root;
}

export function ensureAntigravityAppData(home: string, dataDir: string): "linked" | "ready" | "folder" | "other" | "away" | "none" {
  if (!home || !dataDir || !isAbsolute(dataDir)) return "none";
  try {
    const gemini = join(home, ".gemini");
    if (!lstatSync(gemini).isDirectory()) return "none";
    const link = join(gemini, ANTIGRAVITY_APP_DATA);
    const target = join(resolve(dataDir), ANTIGRAVITY_DATA_FOLDER);
    const leadsNowhere = (): boolean => {
      try {
        statSync(link);
        return false;
      } catch (error) {
        // Only what is known to be absent: a folder that cannot be looked at (permission, a disk's error) is left as it is.
        return (error as NodeJS.ErrnoException).code === "ENOENT";
      }
    };
    let seen;
    try {
      seen = lstatSync(link);
    } catch {
      seen = null;
    }
    if (!seen) {
      mkdirSync(target, { recursive: true, mode: 0o700 });
      symlinkSync(target, link);
      return "linked";
    }
    if (seen.isSymbolicLink()) {
      const ours = resolve(gemini, readlinkSync(link)) === target;
      if (!leadsNowhere()) return ours ? "ready" : "other";
      if (awayVolume(resolve(gemini, readlinkSync(link)))) return "away";
      mkdirSync(target, { recursive: true, mode: 0o700 });
      if (!ours) {
        unlinkSync(link);
        symlinkSync(target, link);
      }
      return "linked";
    }
    return "folder";
  } catch {
    return "none";
  }
}

/** The models of the session's `model` option (7 December 2026), with the thinking levels each offers (its own model list). */
export const ANTIGRAVITY_MODELS = [
  { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", efforts: [] },
  { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] },
  { id: "gemini-pro-orchestrator-argon", label: "Orchestrator (Argon)", efforts: [] },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "medium", "high"] },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"] },
] as const;

/** The one switch: agy's own terminal sandbox. Off by default (§19); every other tool agy has is always on. */
export const ANTIGRAVITY_SANDBOX_TOOL = "sandboxed shell";
export const ANTIGRAVITY_TOOLS = [{ label: ANTIGRAVITY_SANDBOX_TOOL, does: "runs shell commands in agy's terminal sandbox (`--sandbox`); every antigravity turn keeps all its other tools, files and shell included, whatever is named", default: false }] as const;

export function antigravityBinary(): string {
  return `${process.env["HOME"] ?? ""}/.local/bin/agy`;
}

export function antigravityArgs(settings: TurnSettings): string[] {
  return ["acp", "--app-data-dir", ANTIGRAVITY_APP_DATA, ...(settings.tools.includes(ANTIGRAVITY_SANDBOX_TOOL) ? ["--sandbox"] : [])];
}

const AUTH_WORDS = /authentication required|not logged in|log ?in required|sign in to continue|unauthenticated|invalid[_ ]grant/i;
const LIMIT_WORDS = /quota[_ ]exhausted|resource[_ ]exhausted|\b429\b|rate limit|quota (?:has been )?(?:exceeded|exhausted)/i;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** A reset time in a quota message: an ISO time, or "retry in 90s" / "after 2h30m", from `now`; undefined if it gives none. */
export function antigravityUntil(message: string, now: number): string | undefined {
  const iso = /\b(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\b/.exec(message);
  if (iso && Number.isFinite(Date.parse(iso[1]!))) return new Date(Date.parse(iso[1]!)).toISOString();
  const within = /(?:retry|reset|resets|try again)[^0-9]{0,20}((?:\d+\s*[dhms]\s*)+)/i.exec(message);
  if (!within) return undefined;
  let ms = 0;
  for (const [, n, unit] of within[1]!.matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }[unit!.toLowerCase() as "d"]!;
  return ms > 0 ? new Date(now + ms).toISOString() : undefined;
}

/** A tool call's input in a few redacted words. */
function summarize(args: Record<string, unknown> | null, title: string): string | undefined {
  if (args) {
    for (const key of ["CommandLine", "command", "AbsolutePath", "path", "Query", "query", "Url", "url", "toolSummary"]) {
      if (typeof args[key] === "string" && args[key]) return brief(`${key}: ${args[key] as string}`, 160);
    }
  }
  return title ? brief(title, 160) : undefined;
}

export interface AntigravityOptions {
  /** The login look: stop after the session is made, answering whether it was. */
  look?: boolean;
  clock?: () => number;
}

/**
 * The client side of one agy conversation, as a line parser. `start()` is the first line; `feed` takes each line the program
 * writes and returns the lines to write back (the next request, or an answer to the agent's own request). It is done when the
 * prompt has answered, or on any error (then `failure`, `authRequired` or `allowance` says which).
 */
export function antigravityParser(settings: TurnSettings, prompt: string, options: AntigravityOptions = {}): LineParser {
  const clock = options.clock ?? Date.now;
  const parsed: Parsed = { text: "", model: null, usage: {}, trace: [], allowance: null, authRequired: false, failure: null, done: false, stop: null, session: null };
  let n = 0;
  let nextId = 1;
  let sessionId = "";
  const pending = new Map<number, string>();
  const queue: { method: string; params: Record<string, unknown> }[] = [];
  let block = "";
  let lastBlock = "";
  // Contract §20: the last tool the program named and its last status, for a turn that ends with no text.
  let lastTool: { name: string; status: string } | null = null;
  const seen = new Set<string>();
  const finished = new Set<string>();
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (parsed.trace.length < TRACE_CAP) parsed.trace.push({ n, ...item });
  };
  const closeBlock = () => {
    if (block.trim()) {
      lastBlock = block;
      add({ kind: "message", bytes: Buffer.byteLength(block) });
    }
    block = "";
  };
  const send = (method: string, params: Record<string, unknown>): string => {
    const id = nextId++;
    pending.set(id, method);
    return JSON.stringify({ jsonrpc: "2.0", id, method, params });
  };
  const fail = (message: string, code?: number): string[] => {
    const said = brief(message, 300);
    if ((code === -32000 && /auth/i.test(message)) || AUTH_WORDS.test(message)) parsed.authRequired = true;
    else if (LIMIT_WORDS.test(message)) {
      const until = antigravityUntil(message, clock());
      parsed.allowance = until ? { until } : {};
    }
    parsed.failure = said || "the program failed";
    parsed.done = true;
    return [];
  };
  /** The next queued request, or nothing. */
  const advance = (): string[] => {
    const step = queue.shift();
    return step ? [send(step.method, step.params)] : [];
  };
  const answerPermission = (id: unknown, params: Record<string, unknown> | null): string => {
    const toolCall = obj(params?.["toolCall"]);
    const kind = text(toolCall?.["kind"]);
    const options = Array.isArray(params?.["options"]) ? (params!["options"] as unknown[]).map((o) => obj(o)).filter((o): o is Record<string, unknown> => o !== null) : [];
    // Card OS1: a turn held for a request from the cloud is answered as `plan` is, whatever level it names or leaves out.
    const readOnly = settings.permission === "plan" || settings.held === true;
    const allowed = !readOnly || kind === "read" || kind === "search";
    const pick = allowed ? (options.find((o) => o["kind"] === "allow_once") ?? options.find((o) => /^allow/.test(text(o["kind"])))) : (options.find((o) => o["kind"] === "reject_once") ?? options.find((o) => /^reject/.test(text(o["kind"]))));
    const outcome = pick && typeof pick["optionId"] === "string" ? { outcome: "selected", optionId: pick["optionId"] } : { outcome: "cancelled" };
    add({ kind: "status", name: allowed ? "permission allowed" : "permission denied", summary: brief(`${kind || "request"}: ${text(toolCall?.["name"]) || text(toolCall?.["title"])}`, 120) });
    return JSON.stringify({ jsonrpc: "2.0", id, result: { outcome } });
  };
  const update = (u: Record<string, unknown>) => {
    const kind = text(u["sessionUpdate"]);
    if (kind === "agent_message_chunk") {
      block += text(obj(u["content"])?.["text"]);
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = text(u["toolCallId"]);
      const status = text(u["status"]);
      if (id) lastTool = { name: text(u["name"]) || text(u["kind"]) || text(u["title"]) || lastTool?.name || "tool", status: status || (kind === "tool_call" ? "started" : lastTool?.status ?? "unknown") };
      if (kind === "tool_call" && id && !seen.has(id)) {
        seen.add(id);
        closeBlock();
        add({ kind: "tool_use", name: text(u["name"]) || text(u["kind"]) || "tool", ...(summarize(obj(u["args"]), text(u["title"])) ? { summary: summarize(obj(u["args"]), text(u["title"]))! } : {}) });
      }
      if ((status === "completed" || status === "failed") && id && !finished.has(id)) {
        finished.add(id);
        add({ kind: "tool_result", name: text(u["name"]) || text(u["kind"]) || "tool", ok: status === "completed" });
      }
    }
  };
  return {
    start(): string[] {
      return [send("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "onebrowser", title: "onebrowser", version: "0.1.0" } })];
    },
    feed(line: string): string[] | void {
      let message: Record<string, unknown> | null;
      try {
        message = obj(JSON.parse(line));
      } catch {
        return;
      }
      if (!message || parsed.done) return;
      const method = typeof message["method"] === "string" ? message["method"] : "";
      // The agent's own requests and notifications.
      if (method) {
        if (method === "session/update") {
          const u = obj(obj(message["params"])?.["update"]);
          if (u) update(u);
          return;
        }
        if (message["id"] === undefined) return;
        if (method === "session/request_permission") return [answerPermission(message["id"], obj(message["params"]))];
        return [JSON.stringify({ jsonrpc: "2.0", id: message["id"], error: { code: -32601, message: "not supported" } })];
      }
      // A response to one of ours.
      const id = typeof message["id"] === "number" ? message["id"] : -1;
      const asked = pending.get(id);
      if (!asked) return;
      pending.delete(id);
      const error = obj(message["error"]);
      if (error) return fail(text(error["message"]), num(error["code"]));
      const result = obj(message["result"]) ?? {};
      if (asked === "initialize") {
        add({ kind: "status", name: "init", summary: brief(`agy ${text(obj(result["agentInfo"])?.["version"])}`, 40) });
        return [send("session/new", { cwd: settings.folder, mcpServers: [] })];
      }
      if (asked === "session/new") {
        sessionId = text(result["sessionId"]);
        parsed.session = sessionId || null;
        const models = obj(result["models"]);
        parsed.model = text(models?.["currentModelId"]) || null;
        // Card ML1: the ids the session lists as available, ids only (ACP `models.availableModels[].modelId`); a shape that is not that is left out.
        const listed = Array.isArray(models?.["availableModels"]) ? (models!["availableModels"] as unknown[]).map((m) => text(obj(m)?.["modelId"] ?? obj(m)?.["id"])).filter((id) => /^[A-Za-z0-9._:/-]{1,80}$/.test(id)) : [];
        if (listed.length) parsed.available = listed.slice(0, 100);
        if (options.look) {
          // The look is the session made, and nothing asked: close it and finish.
          parsed.done = true;
          return sessionId ? [send("session/close", { sessionId })] : [];
        }
        if (!sessionId) return fail("the program made no session");
        if (settings.model) {
          queue.push({ method: "session/set_config_option", params: { sessionId, configId: "model", value: settings.model } });
          parsed.model = settings.model;
        }
        if (settings.effort) queue.push({ method: "session/set_config_option", params: { sessionId, configId: "thought_level", value: settings.effort } });
        // A held turn sets no mode of the program's own: in `accept-edits` it edits without asking.
        if (!settings.held && (settings.permission === "accept-edits" || settings.permission === "auto")) queue.push({ method: "session/set_mode", params: { sessionId, modeId: settings.permission } });
        queue.push({ method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: prompt }] } });
        return advance();
      }
      if (asked === "session/prompt") {
        closeBlock();
        const usage = obj(result["usage"]);
        parsed.usage = {
          ...(num(usage?.["inputTokens"]) !== undefined ? { inputTokens: num(usage?.["inputTokens"])! } : {}),
          ...(num(usage?.["outputTokens"]) !== undefined ? { outputTokens: num(usage?.["outputTokens"])! } : {}),
          ...(num(usage?.["cachedReadTokens"]) !== undefined ? { cachedInputTokens: num(usage?.["cachedReadTokens"])! } : {}),
          ...(num(usage?.["cachedWriteTokens"]) !== undefined ? { cacheWrite: num(usage?.["cachedWriteTokens"])! } : {}),
          ...(num(usage?.["thoughtTokens"]) !== undefined ? { reasoningTokens: num(usage?.["thoughtTokens"])! } : {}),
        };
        const reason = text(result["stopReason"]);
        parsed.text = lastBlock;
        if (reason && reason !== "end_turn" && reason !== "max_tokens") return fail(`the turn ended: ${reason}`);
        // Contract §20 (measured twice by hand): a turn that ends with no text is a failed turn, never an empty answer.
        if (reason === "end_turn" && !lastBlock.trim()) return fail(`the turn ended with no text; ${lastTool ? `its last tool was "${brief(lastTool.name, 60)}" (${brief(lastTool.status, 30)})` : "it called no tool"}`);
        parsed.done = true;
        return [send("session/close", { sessionId })];
      }
      // A config or mode answer: the next step.
      return advance();
    },
    state: () => parsed,
  };
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether `root` (a real path) is the data disk's own app-data folder; a folder that is not there is not. */
function isDataDiskFolder(root: string, dataDir: string): boolean {
  try {
    return root === realpathSync(join(resolve(dataDir), ANTIGRAVITY_DATA_FOLDER));
  } catch {
    return false;
  }
}

/**
 * Remove the conversation and brain folder of the turn's own session under our own app-data folder: by the id the program's own
 * stream gave (checked against a uuid pattern), never by listing, and only where the real path stays inside `<home>/.gemini` or
 * is the data disk's own `agy-app-data` folder that `~/.gemini/onebrowser-agy` links to (`dataDir` names its parent).
 * `whole` (contract program-seats §37) takes the conversation's file under `annotations` too. True where nothing under that id is left.
 */
export function removeAntigravitySession(sessionId: string, home: string, dataDir?: string, whole = false): boolean {
  if (!SESSION_ID.test(sessionId) || !home) return false;
  try {
    const gemini = realpathSync(join(home, ".gemini"));
    const root = realpathSync(join(gemini, ANTIGRAVITY_APP_DATA));
    // Inside `~/.gemini`, or, where the folder is the link to the data disk, exactly that folder's own real path and no other.
    if (!root.startsWith(gemini + sep) && !(dataDir && isAbsolute(dataDir) && isDataDiskFolder(root, dataDir))) return false;
    const targets = [join(root, "conversations", `${sessionId}.db`), join(root, "conversations", `${sessionId}.db-wal`), join(root, "conversations", `${sessionId}.db-shm`), join(root, "brain", sessionId), ...(whole ? [join(root, "annotations", `${sessionId}.pbtxt`)] : [])];
    for (const target of targets) rmSync(target, { recursive: true, force: true });
    return !targets.some((target) => existsSync(target));
  } catch {
    // Never fatal: a folder that is not there has nothing to remove.
    return false;
  }
}

/**
 * The login look (contract §17): initialize, a new session and its close, with no prompt and so no model turn (about 10 s, it
 * starts the language server). Signed in is the session made; "Authentication required" (-32000) is signed out; any other
 * failure, or no answer in time, is null and a turn goes on.
 */
export function antigravityLook(options: { binary: string; env: Record<string, string>; cwd: string; spawn: SpawnFn; timeoutMs: number; dataDir?: string; /** Card D1 (contract §24): told the `currentModelId` of the session made, which sets no model: the program's own default. */ onModel?: (currentModelId: string) => void; /** Card ML1: told the model ids the new session listed, where it listed any. */ onModels?: (ids: string[]) => void; /** Card P6: told why, redacted, where the answer is null. */ onFailed?: (why: string, cannotStart: boolean) => void }): Promise<boolean | null> {
  return new Promise((resolve) => {
    const settings: TurnSettings = { tools: [], folder: options.cwd };
    const parser = antigravityParser(settings, "", { look: true });
    let child: ReturnType<SpawnFn>;
    let away = false;
    try {
      if (options.dataDir) away = ensureAntigravityAppData(options.env["HOME"] ?? "", options.dataDir) === "away";
      child = options.spawn(options.binary, antigravityArgs(settings), { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], ...host.ownTree });
    } catch (error) {
      options.onFailed?.(`the program could not be started (${(error as NodeJS.ErrnoException).code ?? (error as Error).name})`, true);
      resolve(null);
      return;
    }
    let answered = false;
    let stderr = "";
    let buffer = "";
    const finish = (value: boolean | null, why?: string, cannotStart = false) => {
      if (answered) return;
      answered = true;
      if (value === null) {
        const said = brief(parser.state().failure ?? "") || stderrTail(stderr, 2, 300);
        options.onFailed?.([away ? "its app-data link leads to a volume that is not mounted, and was left alone" : null, why, said].filter(Boolean).join(": "), cannotStart);
      }
      clearTimeout(timer);
      const id = parser.state().session;
      const model = parser.state().model;
      const available = parser.state().available;
      if (value === true && available?.length) {
        try {
          options.onModels?.(available);
        } catch {
          /* a listener never fails the look */
        }
      }
      if (value === true && model) {
        try {
          options.onModel?.(model);
        } catch {
          /* a listener never fails the look */
        }
      }
      try {
        child.stdin?.end();
      } catch {
        /* gone */
      }
      setTimeout(() => {
        host.endTree(child.pid, "SIGKILL");
        if (id) removeAntigravitySession(id, options.env["HOME"] ?? "", options.dataDir);
      }, 2_000).unref();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null, `no session in ${Math.round(options.timeoutMs / 1000)} s`), options.timeoutMs);
    timer.unref();
    const write = (lines: string[] | void) => {
      for (const l of lines ?? []) child.stdin?.write(`${l}\n`);
    };
    child.stdin?.on("error", () => undefined);
    child.once("error", (error: NodeJS.ErrnoException) => finish(null, `the program could not be started (${error.code ?? error.name})`, true));
    child.once("close", (code: number | null) => finish(parser.state().done && !parser.state().failure ? true : null, `the program exited ${code ?? "on a signal"} before it made a session`));
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        write(parser.feed(line));
        const p = parser.state();
        if (p.done) finish(p.authRequired ? false : p.failure ? null : true, "it refused a new session");
      }
    });
    write(parser.start?.());
  });
}

export const antigravityAdapter: Adapter = {
  surface: "antigravity",
  provider: "google",
  get defaultBinary() {
    return antigravityBinary();
  },
  configDirNames: [],
  permissions: ANTIGRAVITY_PERMISSIONS,
  efforts: ANTIGRAVITY_EFFORTS,
  interactive: true,
  argv: antigravityArgs,
  parser: (settings, prompt) => antigravityParser(settings ?? { tools: [], folder: "" }, prompt ?? ""),
  fixedEnv: () => ({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
  removeSession: removeAntigravitySession,
  // No `unsaid`: the prompt is sent into a session that has been named. Measured on a real turn with a made-up word in it (27 December 2026): after the removal the word is in no log and no
  // other file, but a title of a few words made from the question stands in `conversation_summaries.db` until the program next starts, which takes the whole row out. So it is started once,
  // by the look below, which asks nothing; its database is never written to from here. What can't be judged is `implicit`: a file of 300 to 400 bytes a start, under an id of its own.
  leaves: {
    name: "Antigravity",
    stays: [
      { what: "some small working files of Antigravity's own", why: "they look encrypted and don't say which conversation they are from" },
    ],
    untilStart: { what: "a short title made from the question, in Antigravity's list of conversations", why: "Antigravity clears it the next time it starts" },
  },
  prepare: (home, dataDir) => void ensureAntigravityAppData(home, dataDir),
  loginCheck: { args: [], signedIn: () => null, drive: antigravityLook, ttlMs: 10 * 60_000 },
};
