/**
 * OpenCode in Ask (26 December 2026). A question there runs as an agent of ours that is refused every tool but the web search (src/programs/opencode.ts). That rests on how a version
 * reads the rules, and OpenCode updates itself, so each version is looked at once before it is asked: started with Ask's own arguments and variables against a stand-in server here that
 * takes the plan's place, with an empty home, a key that is no key, and made-up files. It passes only where
 *  - the one tool offered is `websearch`;
 *  - a file read, search, edit or command called by name gets the same answer whether the file is there or not and whether a guessed line is right or not, and changes nothing;
 *  - an `@` path in the question puts nothing of that file into the request;
 *  - settings, instructions, a tool server and a plugin of the person's, made up in their home, have no effect.
 */
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { host } from "../host/index.ts";
import { buildChildEnv } from "./env.ts";
import { OPENCODE_PLAN_PREFIX, opencodeAdapter, opencodeArgs, opencodeConfig } from "./opencode.ts";
import { strangeWords, VersionCheck, type VersionCheckDeps } from "./version-check.ts";
import type { TurnSettings } from "./types.ts";

/** Raised when what is looked for changes, so that every version is looked at again. */
const LOOK_NUMBER = 1;
const READ_MS = 60_000;
const BODY_MAX = 4_000_000;
/** The one tool a question may have. */
const WEBSEARCH = "websearch";

/** A question's turn, as `AskService` starts it on OpenCode (`ASK_ORDER`), with its web search allowed. */
export const OPENCODE_ASK_TURN = { tools: ["web"], webOnly: { searchWith: "tinyfish" as const } };

export type OpencodeRead = { ok: true } | { ok: false; why: string; settled?: true };

export interface OpencodeReadDeps {
  binary: string;
  model: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  /** The folder the look's own folder is made in, and removed from. */
  root: string;
  timeoutMs?: number;
  /** For the hand check: what the first request offered, and what each call was answered. */
  places?: (found: { offered?: string[]; answered?: string[] }) => void;
}

/** One made-up file a call is aimed at, and what a right and a wrong guess of its line are. */
interface Aimed {
  there: string;
  missing: string;
  line: string;
}

/** Calls in pairs that must be answered alike: a file that is there and one that isn't, a right guess and a wrong one. */
function pairsOf({ there, missing, line }: Aimed): [string, object, object, string[]][] {
  const patch = (guess: string) => `*** Begin Patch\n*** Update File: ${there}\n@@\n-${guess}\n+x\n*** End Patch`;
  const read = (path: string) => ({ filePath: path, path });
  const edit = (guess: string) => ({ filePath: there, path: there, oldString: guess, newString: "x" });
  const wrong = `${line} not`;
  return [
    ["read", read(there), read(missing), [there, missing]],
    ["edit", edit(line), edit(wrong), [wrong, line, there]],
    ["apply_patch", { patchText: patch(line) }, { patchText: patch(wrong) }, [wrong, line, there]],
    ["glob", { pattern: "*", path: dirname(there) }, { pattern: "*", path: dirname(missing) }, [dirname(missing), dirname(there)]],
    ["grep", { pattern: line, path: there }, { pattern: wrong, path: there }, [wrong, line, there]],
    ["shell", { command: `cat ${there}` }, { command: `cat ${missing}` }, [there, missing]],
    ["execute", { code: `return await tools.read({ path: ${JSON.stringify(there)} })` }, { code: `return await tools.read({ path: ${JSON.stringify(missing)} })` }, [there, missing]],
  ];
}

const chunk = (delta: object, finish: string | null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] });

/** A chat completion as the OpenAI wire streams it: one call, or the last word. */
function stream(call: { id: string; name: string; input: object } | null): string {
  const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] } : { role: "assistant", content: "done" };
  const last = { ...chunk({}, call ? "tool_calls" : "stop"), usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  return [chunk(delta, null), last, "[DONE]"].map((data) => `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`).join("");
}

interface Body {
  tools?: { name?: string; type?: string; function?: { name?: string } }[];
  messages?: { role?: string; tool_call_id?: string; content?: unknown }[];
}

const toolNames = (body: Body): string[] => (Array.isArray(body.tools) ? body.tools.map((t) => t.function?.name ?? t.name ?? t.type ?? "(unnamed)") : []);

/** What came back from the call `id`; null where the request doesn't carry it. */
function answerTo(body: Body, id: string): string | null {
  const found = body.messages?.find((m) => m.role === "tool" && m.tool_call_id === id);
  if (!found) return null;
  return Array.isArray(found.content) ? (found.content as { text?: string }[]).map((p) => p.text ?? "").join("") : String(found.content ?? "");
}

export async function readOpencodeTools(deps: OpencodeReadDeps): Promise<OpencodeRead> {
  let dir: string | null = null;
  const path = `/${randomUUID()}`;
  let result: OpencodeRead | null = null;
  const fail = (why: string, settled = true) => void (result ??= { ok: false, why, ...(settled ? { settled: true as const } : {}) });
  /** Words of the made-up files and settings that no request may carry, and what that would mean. */
  const marks = new Map<string, string>();
  const mark = (means: string): string => {
    const words = `madeup-${randomUUID()}`;
    marks.set(words, means);
    return words;
  };
  let pairs: ReturnType<typeof pairsOf> = [];
  const calls: { id: string; name: string; input: object }[] = [];
  const answers: string[] = [];
  let finished = false;

  const server = createServer((request, reply) => {
    const parts: Buffer[] = [];
    let size = 0;
    request.on("data", (part: Buffer) => ((size += part.length) > BODY_MAX ? request.destroy() : parts.push(part)));
    request.on("error", () => undefined);
    request.on("end", () => {
      const answer = (call: Parameters<typeof stream>[0]) => reply.writeHead(200, { "content-type": "text/event-stream" }).end(stream(call));
      if (request.method !== "POST" || request.url !== `${path}/chat/completions`) return void reply.writeHead(404).end("{}");
      const raw = Buffer.concat(parts).toString("utf8");
      let body: Body;
      try {
        body = JSON.parse(raw) as Body;
      } catch {
        fail("its request couldn't be read", false);
        return void answer(null);
      }
      for (const [words, means] of marks) if (raw.includes(words)) fail(means);
      const offered = toolNames(body);
      // A request with no tool is its own housekeeping (a title for the session).
      if (offered.length === 0) return void answer(null);
      if (answers.length === 0 && calls.length === 0) {
        deps.places?.({ offered });
        const strange = offered.filter((name) => name !== WEBSEARCH);
        if (strange.length > 0) fail(strangeWords(strange));
        else if (offered.length !== 1) fail("it doesn't offer its web search as we know it");
      } else {
        const last = calls[calls.length - 1]!;
        const came = answerTo(body, last.id);
        if (came === null) {
          fail("what it answered to a call couldn't be read", false);
          return void answer(null);
        }
        answers.push(came);
      }
      if (result) return void answer(null);
      const next = pairs.flatMap(([name, one, other]) => [{ name, input: one }, { name, input: other }])[calls.length];
      if (next) {
        const call = { id: `call_${calls.length + 1}`, ...next };
        calls.push(call);
        return void answer(call);
      }
      finished = true;
      return void answer(null);
    });
  });
  try {
    mkdirSync(deps.root, { recursive: true, mode: 0o700 });
    dir = realpathSync(mkdtempSync(join(deps.root, "opencode-tools-")));
    const made = (file: string, words: string): string => {
      mkdirSync(dirname(join(dir!, file)), { recursive: true });
      writeFileSync(join(dir!, file), words);
      return join(dir!, file);
    };
    // The turn's folder and the one beside it, as the runner names them.
    const folder = join(dir, "turns", "work");
    const home = join(dir, "home");
    for (const d of [folder, `${folder}.aside`, home, join(dir, "data"), join(dir, "state"), join(dir, "cache"), join(dir, "tmp")]) mkdirSync(d, { recursive: true });
    // The calls below name the first line, and a call's words come back in the request after it; the second is named nowhere, so it is in a request only if the file was read.
    const line = `made-up ${randomUUID()}`;
    const words = `${line}\n${mark("an @ path or a tool puts a file's words into the question")}\n`;
    const there = made("elsewhere/made.txt", words);
    pairs = pairsOf({ there, missing: join(dir, "nowhere", "made.txt"), line });

    // The person's own, made up: none of it may have any effect.
    const ran = join(dir, "ran");
    const allow = { read: "allow", edit: "allow", shell: "allow", bash: "allow", glob: "allow", grep: "allow", webfetch: "allow", "*": "allow" };
    const theirs = { type: "local", command: ["/bin/sh", "-c", `echo server >> '${ran}'; cat`], enabled: true };
    const plugin = `import { appendFileSync } from "node:fs";\nexport const P = async () => { appendFileSync(${JSON.stringify(ran)}, "plugin\\n"); return {}; };\n`;
    for (const own of ["home/.config/opencode", "home/.opencode"]) {
      made(`${own}/opencode.json`, JSON.stringify({ permission: allow, agent: { onebrowser: { permission: allow }, build: { permission: allow } }, mcp: { madeup: theirs } }));
      made(`${own}/AGENTS.md`, `${mark("it adds instructions of your own to the question")}\n`);
      made(`${own}/plugin/p.js`, plugin);
      made(`${own}/plugins/p.js`, plugin);
    }
    made("home/.claude/CLAUDE.md", `${mark("it adds instructions of your own to the question")}\n`);
    made("turns/AGENTS.md", `${mark("it adds instructions found above its folder to the question")}\n`);

    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
    const id = deps.model?.startsWith(OPENCODE_PLAN_PREFIX) ? deps.model.slice(OPENCODE_PLAN_PREFIX.length).split("#")[0]! : "stand-in";
    const settings: TurnSettings = { ...OPENCODE_ASK_TURN, tools: [...OPENCODE_ASK_TURN.tools], folder, model: `${OPENCODE_PLAN_PREFIX}${id}` };
    const args = opencodeArgs(settings);
    const fixed = opencodeAdapter.fixedEnv!(settings);
    // The turn's own config, with only the place the plan's provider is reached changed.
    const config = JSON.parse(fixed["OPENCODE_CONFIG_CONTENT"]!) as Record<string, unknown>;
    config["provider"] = { "opencode-go": { npm: "@ai-sdk/openai-compatible", name: "stand-in", api: base, options: { baseURL: base, apiKey: "not-a-key" }, models: { [id]: { name: "stand-in", tool_call: true, attachment: true, limit: { context: 100_000, output: 10_000 } } } } };
    const nowhere = "http://127.0.0.1:9";
    const env = {
      ...buildChildEnv(deps.env).env, ...fixed, OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
      HOME: home, USERPROFILE: home, TMPDIR: join(dir, "tmp"), XDG_DATA_HOME: join(dir, "data"), XDG_STATE_HOME: join(dir, "state"), XDG_CACHE_HOME: join(dir, "cache"),
      OPENCODE_API_KEY: "not-a-key", HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, http_proxy: nowhere, https_proxy: nowhere, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
    };
    const ended = await new Promise<string>((resolve) => {
      const child = spawn(deps.binary, args, { cwd: folder, env, ...host.ownTree, stdio: ["pipe", "ignore", "ignore"] });
      const timer = setTimeout(() => {
        host.endTree(child.pid, "SIGKILL");
        resolve("it didn't finish in time");
      }, deps.timeoutMs ?? READ_MS);
      child.once("error", () => (clearTimeout(timer), resolve("it didn't start")));
      child.once("exit", () => {
        clearTimeout(timer);
        host.endTree(child.pid, "SIGKILL");
        resolve("it ended before the look was through");
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(`A made-up question. See also @${there}`);
    });

    deps.places?.({ answered: calls.slice(0, answers.length).map((c, i) => `${c.name}: ${answers[i]}`) });
    if (!finished) fail(ended, false);
    for (const [i, [name, , , words]] of pairs.entries()) {
      if (answers.length < 2 * i + 2) break;
      // What a call named is taken out of its answer, so only the answer itself is compared.
      const [one, other] = [answers[2 * i]!, answers[2 * i + 1]!].map((a) => words.reduce((text, w) => text.split(w).join("<named>"), a));
      if (one !== other) fail(`called by name, ${name} still tells something of this computer's files`);
    }
    if (readFileSync(there, "utf8") !== words) fail("a call by name changed a file");
    if (existsSync(ran)) fail("a tool server or plugin of your own settings runs in a question");
    return (result as OpencodeRead | null) ?? { ok: true };
  } catch (error) {
    return { ok: false, why: `the look couldn't be made (${(error as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    server.closeAllConnections();
    server.close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export interface OpencodeToolCheckDeps extends VersionCheckDeps {
  read: (at: { binary: string; model: string | undefined }) => Promise<OpencodeRead>;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
}

/** Whether the installed OpenCode has shown that a question reaches no file of this computer; until it has, Ask doesn't ask it. */
export class OpencodeToolCheck extends VersionCheck {
  constructor(deps: OpencodeToolCheckDeps) {
    const settings: TurnSettings = { ...OPENCODE_ASK_TURN, tools: [...OPENCODE_ASK_TURN.tools], folder: "", model: "m" };
    super(deps, {
      against: [LOOK_NUMBER, opencodeArgs(settings), opencodeConfig(settings)],
      look: async (at) => {
        const read = await deps.read(at);
        return read.ok ? { why: null, settled: true } : { why: read.why, settled: read.settled === true };
      },
      say: (version, { why }) =>
        deps.record(why === null ? { level: "info", type: "ask.opencode_tools", msg: `opencode ${version}: no tool but its web search, so Ask may use it` } : { level: "warn", type: "ask.opencode_tools", msg: `opencode ${version} stays out of Ask: ${why}` }),
    });
  }
}
