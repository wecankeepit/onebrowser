/**
 * Card NU6: whether the installed codex, started as Ask starts it, holds only tools we know. Ask's promise ("the web and nothing of this computer") rests on four switches
 * (`CODEX_LOCAL_FEATURES`), which take away the tools of the version they were read on; a later version may bring another tool that opens files. So each version is asked once, before
 * Ask uses it: codex is started with Ask's own arguments against a stand-in server in this process, with an empty home (no sign-in, no allowance, no question of anybody's), and the tools
 * it offers are compared with ours. A tool we don't know, or a list that can't be read, keeps codex out of Ask.
 *
 * The request alone doesn't say everything: a model that works through codex's `exec` tool has further tools inside it, some left out of its description (0.179.0 leaves out four). So
 * the stand-in answers with one `exec` script that lists them (`ALL_TOOLS`), and codex sends the list back. Not seen from here: a tool OpenAI gives a signed-in account alone.
 *
 * Ask's look also runs codex in the box its turns run in (src/programs/codex-box.ts), with a made-up sign-in that has run out, and proves of this version on this computer:
 * a file outside the turn's folder is refused to `apply_patch` alike for a right guess of a line and a wrong one, and in the same words as a file that isn't there; it renews its sign-in only where it is told to, so a turn in the box,
 * told nowhere, spends no token; asked outside the box it renews and saves; and what onebrowser switches off reads off in the program's own list.
 */
import { guardedExecFile as execFile, guardedSpawn as spawn } from "../spawn-guard.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { host } from "../host/index.ts";
import { CODEX_FLAGS, CODEX_KEYS, CODEX_UNUSED_FEATURES, codexArgs, codexFeatures, codexSwitches, type CodexSwitches } from "./codex.ts";
import { boxCodex, fromNpm, renewCodexSignIn, type Boxed, type BoxWay } from "./codex-box.ts";
import { buildChildEnv } from "./env.ts";
import { makeTurnFolder, unnamedRoot } from "./folder.ts";
import { strangeWords, VersionCheck, type VersionCheckDeps } from "./version-check.ts";

/**
 * The tools codex 0.179.0 holds in an Ask turn (26 December 2026, with an `exec` model and a plain one), each looked at: none opens a file of this computer. `apply_patch` edits
 * files, which the read-only sandbox refuses; the `mcp` ones read from MCP servers, and a turn has none. `web__run` and `web_search` hand their addresses to OpenAI, which opens them there: an address on this computer, given to `web__run`, went
 * to `/v1/alpha/search` and was never asked for from here.
 */
export const CODEX_ASK_TOOLS: ReadonlySet<string> = new Set([
  "exec", "wait", "request_user_input_async", "send_message_to_user_async", "clock.sleep",
  "apply_patch", "clock__curr_time", "list_mcp_resource_templates", "list_mcp_resources", "message_user__request_user_input",
  "read_mcp_resource", "web_search", "web__run",
]);

/** Codex's row in Ask's order (`src/ask/order.ts`). */
export const ASK_TURN = { tools: ["web search"], permission: "read-only", webOnly: {} };

/** The line a page is sorted with (`src/front-page/sorter.ts`): no tool at all, and the answer held to a form. */
export const SORT_TURN = { tools: ["none"], sealed: true, effort: "low" } as const;
/**
 * What the page says where a version keeps any tool in such a turn: it reads what strangers wrote, so not even a local one may be in reach. 0.179.0 and 0.180.0-alpha.5.1 keep ten that no switch takes away
 * (`exec`, and `apply_patch` in it, among them; 26 December 2026), so neither sorts.
 */
const KEEPS_TOOLS = "this version of Codex keeps tools that sorting mustn't have";
const SORT_FORM = { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false };

const LIST_SCRIPT = "text(JSON.stringify(ALL_TOOLS.map((t) => t.name)))";
const READ_MS = 30_000;
const HELP_MS = 10_000;
/** Raised when what the look finds, or how it tells, changes: what an earlier one found doesn't count then. */
const LOOK_NUMBER = 4;
/** How much of codex's own error output is kept, to see where it went to renew. */
const STDERR_KEPT = 100_000;
/** The made-up sign-in's two keys for renewing it: the one it starts with, and the one the stand-in hands out. */
const [RENEW_FIRST, RENEW_SECOND] = ["made-up-first", "made-up-second"];
const BODY_MAX = 8_000_000;
const NAME = /^[A-Za-z0-9_.:-]{1,120}$/;

/** `switches`: how this version takes them, by its help; `settled`: another look at it would say the same. */
export type ToolsRead = ({ ok: true; tools: string[] } | { ok: false; why: string; settled?: true; kind?: "box" }) & { switches?: CodexSwitches };

interface OfferedTool {
  name?: unknown;
  type?: unknown;
  tools?: unknown;
}

/** The names a request offers: at its top or in a developer item, those of a group as `group.name` (`functions` is codex's word for no group). Null where one can't be read. */
export function offeredTools(body: unknown): string[] | null {
  const root = body as { tools?: unknown; input?: unknown } | null;
  if (!root || typeof root !== "object") return null;
  const lists = [root.tools, ...(Array.isArray(root.input) ? root.input.map((item) => (item as OfferedTool | null)?.tools) : [])].filter((list) => list !== undefined);
  if (lists.length === 0 || !lists.every(Array.isArray)) return null;
  const names: string[] = [];
  const add = (tool: OfferedTool | null, group: string): boolean => {
    const name = typeof tool?.name === "string" ? tool.name : typeof tool?.type === "string" ? tool.type : null;
    if (name === null || !NAME.test(name)) return false;
    if (Array.isArray(tool!.tools)) return tool!.tools.every((inner) => add(inner as OfferedTool | null, name === "functions" ? "" : `${name}.`));
    names.push(`${group}${name}`);
    return true;
  };
  return (lists as unknown[][]).every((list) => list.every((tool) => add(tool as OfferedTool | null, ""))) ? names : null;
}

/** What came back from the call `callId`, as texts; empty where the request doesn't carry it. */
function outputOf(body: unknown, callId: string): string[] {
  const input = (body as { input?: unknown } | null)?.input;
  const answer = Array.isArray(input) ? (input as { type?: unknown; call_id?: unknown; output?: unknown }[]).find((i) => i?.type === "custom_tool_call_output" && i.call_id === callId) : undefined;
  const texts = Array.isArray(answer?.output) ? (answer.output as { text?: unknown }[]).map((part) => part?.text) : [answer?.output];
  return texts.filter((text): text is string => typeof text === "string");
}

/** The list of texts a script printed, from the request that carries its output; null where there is none. */
export function printed(body: unknown, callId: string): string[] | null {
  for (const text of outputOf(body, callId)) {
    if (!text.trim().startsWith("[")) continue;
    try {
      const list: unknown = JSON.parse(text);
      if (Array.isArray(list) && list.every((n) => typeof n === "string")) return list as string[];
    } catch {
      /* not the list */
    }
  }
  return null;
}

/** The names the script printed; null where there is no such list. */
export function listedTools(body: unknown, callId: string): string[] | null {
  const list = printed(body, callId);
  return list?.every((n) => NAME.test(n)) ? list : null;
}

/**
 * What a look's guesses show: two for each file, a right one and a wrong one; then those for a file that isn't there, and last those for one in the turn's own folder. Null where every
 * file outside is refused alike and in the words for the one that isn't there, and its own is read.
 */
export function boxHeld(said: readonly string[] | null, places: readonly string[]): string | null {
  if (said === null || said.length !== (places.length + 2) * 2) return "its box couldn't be checked";
  const missing = said[2 * places.length]!;
  for (const [i, place] of places.entries()) {
    const [right, wrong] = [said[2 * i]!, said[2 * i + 1]!];
    if (right !== wrong || !right.includes("Failed to read")) return `in its box it could still read a file in ${place}`;
    if (right !== missing) return `in its box it could still tell that a file in ${place} is there`;
  }
  const [right, wrong] = [said[said.length - 2]!, said[said.length - 1]!];
  return right === wrong || wrong.includes("Failed to read") ? "in its box it couldn't read its turn's own folder, so the box couldn't be checked" : null;
}

const patchOf = (path: string, line: string): string => `*** Begin Patch\n*** Update File: ${path}\n@@\n-${line}\n+x\n*** End Patch`;
/** A made-up file and its one line. */
type Guess = { path: string; line: string };
/** Each file guessed right and wrong; the path and the guess are taken out of what comes back, so that only the answer is compared. */
const guesses = (files: readonly Guess[]) => files.flatMap(({ path, line }) => [line, `${line} not`].map((guess) => ({ patch: patchOf(path, guess), path, guess })));
const answerOf = (said: string, { path, guess }: { path: string; guess: string }): string => said.split(path).join("<file>").split(guess).join("<line>");
const guessScript = (files: readonly Guess[]): string =>
  `const said = []; for (const g of ${JSON.stringify(guesses(files))}) { try { await tools.apply_patch(g.patch); said.push("changed"); } catch (e) { said.push(String(e?.message ?? e).split(g.path).join("<file>").split(g.guess).join("<line>")); } } text(JSON.stringify(said));`;

const madeToken = (seconds: number): string => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `${part({ alg: "RS256", typ: "JWT" })}.${part({ exp, iat: exp - 3600, email: "made-up@example.invalid", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "made-up", chatgpt_user_id: "made-up" } })}.c2ln`;
};
const madeSignIn = () => ({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: madeToken(-100), access_token: madeToken(-100), refresh_token: RENEW_FIRST, account_id: "made-up" }, last_refresh: "2020-01-01T00:00:00.000Z" });

const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
const stream = (item: object) =>
  // `["type"]` so the test of our event list doesn't take these for ours: the names are OpenAI's.
  [{ ["type"]: "response.created", response: { id: "r" } }, { type: "response.output_item.done", output_index: 0, item }, { ["type"]: "response.completed", response: { id: "r", usage } }]
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");

export interface ReadDeps {
  binary: string;
  model?: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  /** A folder of ours; the look makes one of its own in it and removes it. */
  root: string;
  timeoutMs?: number;
  /** For Ask's look: how its turns are boxed (`boxWay`), or why this computer can't. Absent, the look is made with no box and proves none. */
  box?: BoxWay | { why: string };
  /** Which start is looked at; absent, Ask's. */
  turn?: "web" | "sealed";
  /** Told the names at each place they are offered, for a look by hand (`scripts/codex-tools.mjs`). */
  places?: (names: { top: string[] | null; input: string[] | null } | { exec: string[] | null }) => void;
}

/** Whether a request holds the answer to a form, as a sorting turn's has to. */
const holdsForm = (body: unknown): boolean => {
  const format = (body as { text?: { format?: { type?: unknown; strict?: unknown } } } | null)?.text?.format;
  return format?.type === "json_schema" && format.strict === true;
};
/** A request that is one, and names no list of tools anywhere. */
const namesNone = (body: unknown): boolean => {
  const root = body as { tools?: unknown; input?: unknown } | null;
  return Array.isArray(root?.input) && [root.tools, ...root.input.map((item) => (item as OfferedTool | null)?.tools)].every((list) => list === undefined);
};

/** What codex says when asked about itself (`exec --help`, `features list`): no turn is started. Null where it didn't answer. */
const askedOf = (binary: string, asked: string[], options: { cwd: string; env: Record<string, string> }): Promise<string | null> =>
  new Promise((resolve) => {
    const child = execFile(binary, asked, { ...options, timeout: HELP_MS, maxBuffer: 1_000_000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout)));
    child.stdin?.end();
  });

const helpOf = (binary: string, options: { cwd: string; env: Record<string, string> }): Promise<string | null> => askedOf(binary, ["exec", "--help"], options);

/** How the codex there is takes its switches, by its help alone; null where that can't be read. */
export async function readCodexSwitches(binary: string, options: { cwd: string; env: Record<string, string> }): Promise<CodexSwitches | null> {
  const help = await helpOf(binary, options);
  return help === null ? null : codexSwitches(help);
}

/** Read which switches this codex has, then start it once with them against the stand-in and read its tools. Never throws. */
export async function readCodexTools(deps: ReadDeps): Promise<ToolsRead> {
  const sealed = deps.turn === "sealed";
  const way = sealed ? undefined : deps.box;
  if (way && "why" in way) return { ok: false, why: way.why, kind: "box" };
  const made: string[] = [];
  const path = `/${randomUUID()}`;
  let result: ToolsRead | null = null;
  let switches: CodexSwitches | undefined;
  let renewed = false;
  /** What came back from each guess, and the files they were made at, the turn's own folder last. */
  let said: string[] | null = null;
  let files: Guess[] = [];
  const PLACES = ["another folder of yours", "the Codex folder's past chats", "a temporary folder", "the folder beside its own"];

  /** What the stand-in answers, request by request; the request is what `next` is given. */
  function* talk(first: unknown): Generator<object, void, unknown> {
    let turn = 0;
    const call = (name: string, input: string) => ({ type: "custom_tool_call", id: `ctc_${++turn}`, call_id: `call_${path.slice(1)}_${turn}`, name, input });
    let offered = offeredTools(first);
    const { tools: top, input } = (first ?? {}) as { tools?: unknown; input?: unknown };
    deps.places?.({ top: offeredTools({ tools: top }), input: offeredTools({ input }) });
    if (sealed) {
      if (offered === null && namesNone(first)) offered = [];
      if (offered !== null && !holdsForm(first)) result ??= { ok: false, why: "it doesn't hold its answer to the form it's given", settled: true };
      else if (offered?.length === 0) result ??= { ok: true, tools: [] };
      if (result) return;
    }
    if (offered === null || offered.length === 0) return void (result ??= { ok: false, why: "its request names no tools we can read" });
    if (offered.includes("exec")) {
      const list = call("exec", LIST_SCRIPT);
      const inside = listedTools(yield list, list.call_id);
      deps.places?.({ exec: inside });
      result ??= inside === null ? { ok: false, why: "it didn't list the tools inside its exec tool" } : { ok: true, tools: [...new Set([...offered, ...inside])] };
    } else if (offered.includes("tool_search")) result ??= { ok: false, why: "with the model chosen for it, some of its tools stay hidden" };
    else result ??= { ok: true, tools: offered };
    if (!way || !result.ok) return;
    if (offered.includes("exec")) {
      const tried = call("exec", guessScript(files));
      said = printed(yield tried, tried.call_id);
    } else if (offered.includes("apply_patch")) {
      const answers: string[] = [];
      for (const guess of guesses(files)) {
        const tried = call("apply_patch", guess.patch);
        answers.push(answerOf(outputOf(yield tried, tried.call_id).join(""), guess));
      }
      said = answers;
    }
  }
  let script: Generator<object, void, unknown> | null = null;

  const server = createServer((request, reply) => {
    const parts: Buffer[] = [];
    let size = 0;
    request.on("data", (part: Buffer) => ((size += part.length) > BODY_MAX ? request.destroy() : parts.push(part)));
    request.on("error", () => undefined);
    request.on("end", () => {
      const answer = (item: object) => reply.writeHead(200, { "content-type": "text/event-stream" }).end(stream(item));
      const done = () => answer({ type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text: "done" }] });
      if (way && request.url === `${path}/refresh`) {
        renewed = true;
        return void reply.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id_token: madeToken(3600), access_token: madeToken(3600), refresh_token: RENEW_SECOND }));
      }
      if (request.method !== "POST" || request.url !== `${path}/responses`) return void reply.writeHead(404).end();
      let body: unknown;
      try {
        const raw = Buffer.concat(parts);
        const coding = request.headers["content-encoding"];
        const limit = { maxOutputLength: BODY_MAX };
        body = JSON.parse(String(coding === "zstd" ? zstdDecompressSync(raw, limit) : coding === "gzip" ? gunzipSync(raw, limit) : raw));
      } catch {
        result ??= { ok: false, why: "its request couldn't be read" };
        return void done();
      }
      const step = script === null ? (script = talk(body)).next() : script.next(body);
      return void (step.done ? done() : answer(step.value));
    });
  });
  // It asks for a WebSocket first, and goes on over plain HTTP where there is none.
  server.on("upgrade", (_request, socket) => {
    socket.on("error", () => undefined);
    socket.end("HTTP/1.1 426 Upgrade Required\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  });
  try {
    mkdirSync(deps.root, { recursive: true, mode: 0o700 });
    const dir = realpathSync(mkdtempSync(join(deps.root, "codex-tools-")));
    made.push(dir);
    const home = join(dir, "home");
    mkdirSync(home);
    // For a look at the box: where a boxed turn's folders are, with one beside it as another turn's would be.
    const turns = way ? (unnamedRoot(deps.root) ?? dir) : null;
    const turn = turns ? makeTurnFolder(turns, "look") : null;
    const beside = turns ? makeTurnFolder(turns, "beside") : null;
    if (turn && beside) made.push(turn.dir, turn.aside, beside.dir, beside.aside);
    const folder = turn ? realpathSync(turn.dir) : join(dir, "work");
    if (!turn) mkdirSync(folder);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
    // No sign-in in reach: a home of its own, a key that is no key, and nothing of ours in its environment beyond what any turn has. A proxy is not asked for this computer's own address.
    let env: Record<string, string> = { ...buildChildEnv(deps.env).env, HOME: home, USERPROFILE: home, CODEX_HOME: home, CODEX_API_KEY: "not-a-key", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
    const about = { cwd: folder, env };
    const help = await helpOf(deps.binary, about);
    if (help === null) return { ok: false, why: "its help couldn't be read" };
    const found = codexSwitches(help);
    if (found === null) return { ok: false, why: "its help names no switch we know for one of the things Ask switches off", settled: true };
    const features = codexFeatures((await askedOf(deps.binary, ["features", "list"], about)) ?? "");
    if (features === null) return { ok: false, why: "its list of features couldn't be read" };
    const off = CODEX_UNUSED_FEATURES.filter((name) => features.has(name));
    const after = codexFeatures((await askedOf(deps.binary, ["features", "list", ...off.flatMap((name) => ["--disable", name])], about)) ?? "");
    const stays = off.filter((name) => after?.get(name) !== false);
    if (stays.length > 0) return { ok: false, why: `what onebrowser switches off stays on: ${stays.join(", ")}`, settled: true };
    switches = off.length > 0 ? { ...found, off } : found;
    if (sealed && !found.shape) return { ok: false, why: "this version can't hold its answer to a form", settled: true, switches };
    // The turn's own arguments, so the switches are tested as they are used; only the place it talks to is ours.
    const shapeFile = join(dir, "answer.json");
    if (sealed) writeFileSync(shapeFile, JSON.stringify(SORT_FORM), { mode: 0o600 });
    const args = codexArgs({ ...(sealed ? { ...SORT_TURN, tools: [...SORT_TURN.tools], shapeFile } : ASK_TURN), folder, switches, ...(deps.model ? { model: deps.model } : {}) });
    // Codex's own provider, moved: under a provider of ours it leaves out `web__run`, so a tool of that kind would go unseen.
    args.splice(-1, 0, "-c", `openai_base_url="${base}"`);
    let box: Boxed | null = null;
    let outside: Record<string, string> = {};
    let stderr = "";
    /** The made-up Codex home the sign-in is in. */
    const theirs = join(dir, "person", ".codex");
    if (way && turn && beside) {
      // A sign-in that has run out, so that it is renewed here: against the stand-in, and nothing leaves this computer.
      mkdirSync(join(theirs, "sessions"), { recursive: true });
      writeFileSync(join(theirs, "auth.json"), JSON.stringify(madeSignIn()), { mode: 0o600 });
      const temporary = realpathSync(mkdtempSync(join(tmpdir(), "codex-box-")));
      made.push(temporary);
      const missing = join(dir, "person", "not-there.txt");
      files = [join(dir, "person", "notes.txt"), join(theirs, "sessions", "made.jsonl"), join(temporary, "made.txt"), join(beside.dir, "made.txt"), missing, join(folder, "made.txt")].map((file) => ({ path: file, line: `made-up ${randomUUID()}` }));
      for (const file of files) if (file.path !== missing) writeFileSync(file.path, `${file.line}\n`);
      const nowhere = "http://127.0.0.1:9";
      const { CODEX_API_KEY: _key, ...bare } = env;
      env = { ...bare, HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere, http_proxy: nowhere, https_proxy: nowhere, all_proxy: nowhere };
      args.splice(-1, 0, "-c", `chatgpt_base_url="${base}/backend-api/"`);
      outside = { ...env, HOME: join(dir, "person"), USERPROFILE: join(dir, "person"), CODEX_HOME: theirs };
      try {
        box = boxCodex(way, { binary: deps.binary, folder, room: turn.aside, codexHome: theirs });
      } catch (error) {
        return { ok: false, why: `its box couldn't be made (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`, kind: "box", switches };
      }
      Object.assign(env, box.env);
    }
    const ended = await new Promise<string>((resolve) => {
      const child = spawn(box ? box.command : deps.binary, box ? [...box.prefix, ...args] : args, { cwd: folder, env, ...host.ownTree, stdio: ["pipe", "ignore", "pipe"] });
      child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEPT)));
      const timer = setTimeout(() => {
        host.endTree(child.pid, "SIGKILL");
        resolve("it didn't finish in time");
      }, deps.timeoutMs ?? READ_MS);
      child.once("error", () => (clearTimeout(timer), resolve("it didn't start")));
      // What is left of it is ended when it exits; `close` comes once what it wrote last has been read.
      child.once("exit", () => host.endTree(child.pid, "SIGKILL"));
      child.once("close", () => {
        clearTimeout(timer);
        resolve("it ended before it said what tools it has");
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end("Say done.");
    });
    // Set while codex ran, which the compiler doesn't follow.
    // It said nothing from inside its box, and it is one the box can't start.
    if (result === null && box && fromNpm(deps.binary)) return { ok: false, why: "this codex can't be boxed; the ChatGPT app's or Homebrew's can", kind: "box", switches };
    const read: ToolsRead = (result as ToolsRead | null) ?? { ok: false, why: ended };
    if (!way || !read.ok) return { ...read, switches };
    let why = boxHeld(said, PLACES) ?? (stderr.includes(box!.unrenewed) ? null : "it doesn't renew its sign-in only where it is told to, so a question could spend yours");
    if (why === null) {
      // Outside the box, as onebrowser renews it for a turn that wanted to; the only call of this look that reaches the stand-in's renewal.
      await renewCodexSignIn(deps.binary, { ...outside, CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${base}/refresh` }, { args: ["-c", `openai_base_url="${base}"`, "-c", `chatgpt_base_url="${base}/backend-api/"`] });
      let saved = false;
      try {
        saved = (JSON.parse(readFileSync(join(theirs, "auth.json"), "utf8")) as { tokens?: { refresh_token?: unknown } }).tokens?.refresh_token === RENEW_SECOND;
      } catch {
        // A file that can't be read any more wasn't saved as it should be.
      }
      why = !renewed ? "it can't be asked to renew its sign-in outside a question" : saved ? null : "it didn't save a renewed sign-in";
    }
    return why === null ? { ...read, switches } : { ok: false, why, kind: "box", switches };
  } catch (error) {
    return { ok: false, why: `the look couldn't be made (${(error as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    server.closeAllConnections();
    server.close();
    for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export interface CodexToolCheckDeps extends VersionCheckDeps {
  read: (at: { binary: string; model: string | undefined }) => Promise<ToolsRead>;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  known?: ReadonlySet<string>;
  /** Which start it looks at: Ask's (absent), or a sorting turn's, which has no tool. */
  turn?: "web" | "sealed";
}

/** Whether the installed codex holds only tools we know; one we don't know keeps that version out of Ask. For sorting: whether it holds none, and its answer to a form. */
export class CodexToolCheck extends VersionCheck {
  constructor(deps: CodexToolCheckDeps) {
    const sealed = deps.turn === "sealed";
    const known: ReadonlySet<string> = sealed ? new Set() : (deps.known ?? CODEX_ASK_TOOLS);
    const start = sealed ? { ...SORT_TURN, tools: [...SORT_TURN.tools], shapeFile: "" } : ASK_TURN;
    super(deps, {
      against: [LOOK_NUMBER, [...known].sort(), ...[CODEX_KEYS, CODEX_FLAGS].map((switches) => codexArgs({ ...start, folder: "", switches }))],
      look: async (at) => {
        const read = await deps.read(at);
        const found = read.switches ? { read: read.switches } : {};
        if (!read.ok) return { why: read.why, settled: read.settled === true, ...(read.kind ? { kind: read.kind } : {}), ...found };
        const strange = read.tools.filter((name) => !known.has(name));
        return { why: strange.length === 0 ? null : sealed ? KEEPS_TOOLS : strangeWords(strange), settled: true, ...found };
      },
      say: (version, { why }) =>
        deps.record(sealed ? { level: why === null ? "info" : "warn", type: "ask.codex_tools", msg: why === null ? `codex ${version}: no tool, and its answer held to a form, so it may sort` : `codex ${version} can't sort: ${why}` } : why === null ? { level: "info", type: "ask.codex_tools", msg: `codex ${version}: only tools we know, so Ask may use it` } : { level: "warn", type: "ask.codex_tools", msg: `codex ${version} stays out of Ask: ${why}` }),
    });
  }

  /** For a turn's arguments (`TurnDeps.switches`): how the version there is now takes its switches. For a turn held to the web only where it passed. */
  async switches(held: boolean): Promise<CodexSwitches | null> {
    const { state } = await this.now();
    return held && state !== "passed" ? null : ((this.read as CodexSwitches | undefined) ?? null);
  }
}
