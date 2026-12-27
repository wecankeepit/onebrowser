/**
 * Which tools claude-code, opencode and hermes really offer the model for each tool a request may name, without a turn.
 *
 *     node scripts/tools-offered.ts [claude-code] [opencode] [hermes] [--binary <surface>=<path>] [--json <file>] [--against <file>]
 *
 * **Linux only.** It needs Linux's own namespaces (`unshare -rnmpf`, and an overlay mount for hermes), so it is a check for linuxbox and says so and stops on the mini.
 *
 * Each program is started with the very arguments and config the daemon's adapters build (src/programs), in a network of its own that holds nothing but its loopback, with a
 * made-up model server there that writes down the names of the tools it is offered and answers "OK". So no request leaves the machine, no plan is used, and no sign-in is read:
 * the home folder is an empty one made for the run, the environment holds no key, and the key the programs are given is the word "made-up". hermes keeps its program under
 * `~/.hermes`; it is laid under a throw-away layer, so nothing it writes reaches the real folder. The output is tool names and program versions only.
 *
 * What differs from a real turn, since there is no provider: claude's address and key, opencode's provider options, and for hermes `--provider lmstudio` in place of `nous`
 * and a made-up model. The tools a program holds back for a model or a plan are therefore not seen here, and neither is what a subagent is offered in its turn.
 *
 * `--json` writes the reading to a file; `--against` compares with such a file and exits 1 where a list differs: run it after a program's update.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_NONE, CLAUDE_TOOLS, claudeAdapter, claudeArgs } from "../src/programs/claude-code.ts";
import { HERMES_TOOLS, hermesArgs } from "../src/programs/hermes.ts";
import { OPENCODE_NONE, OPENCODE_TOOLS, opencodeAdapter, opencodeArgs, opencodeConfig } from "../src/programs/opencode.ts";

const SURFACES = ["claude-code", "opencode", "hermes"] as const;
type Surface = (typeof SURFACES)[number];
interface Reading { version: string; tools: Record<string, string[]> }
type Readings = Partial<Record<Surface, Reading>>;

const PORT = 8099;
const HERE = `http://127.0.0.1:${PORT}`;
const TURN_MS = 90_000;
const BINARY: Record<Surface, string> = { "claude-code": "claude", opencode: "opencode", hermes: "hermes" };
const LABELS: Record<Surface, readonly string[]> = {
  "claude-code": [CLAUDE_NONE.label, ...CLAUDE_TOOLS.map((t) => t.label)],
  opencode: [OPENCODE_NONE.label, ...OPENCODE_TOOLS.map((t) => t.label)],
  hermes: HERMES_TOOLS.map((t) => t.label),
};
/** The case of a request that names no tool. */
const NO_TOOL_NAMED = "(no tool named)";

const say = (line: string) => process.stdout.write(`${line}\n`);
function stop(line: string): never {
  process.stderr.write(`${line}\n`);
  process.exit(2);
}

/** The first file of that name on PATH, links followed. */
function onPath(name: string): string | null {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) if (dir && existsSync(join(dir, name))) return join(dir, name);
  return null;
}

// ---------------------------------------------------------------- the made-up model server

/** Answers the two request forms the three programs use, always "OK", and gives each request's tool names to `seen`. */
function answer(seen: (names: string[]) => void) {
  return (request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const url = request.url ?? "";
      const json = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      const stream = (events: string[]) => response.writeHead(200, { "content-type": "text/event-stream" }).end(events.join(""));
      if (/\/models/.test(url)) {
        // LM Studio's own listing for hermes, the common one for the others.
        if (/api\/v1/.test(url)) return json({ models: [{ key: "made-up", id: "made-up", type: "llm", max_context_length: 200_000, loaded_instances: [{ id: "made-up", config: { context_length: 200_000 } }] }] });
        return json({ object: "list", data: [{ id: "made-up", object: "model" }] });
      }
      if (/count_tokens/.test(url)) return json({ input_tokens: 10 });
      let asked: { model?: string; stream?: boolean; tools?: { name?: string; type?: string; function?: { name?: string } }[] } = {};
      try {
        asked = JSON.parse(body) as typeof asked;
      } catch {
        // No JSON: no tools.
      }
      if (/\/messages/.test(url)) {
        seen((asked.tools ?? []).map((t) => t.name ?? t.type ?? "?"));
        const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
        return stream([
          event("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: asked.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
          event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
          event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "OK" } }),
          event("content_block_stop", { index: 0 }),
          event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }),
          event("message_stop", {}),
        ]);
      }
      if (/chat\/completions/.test(url)) {
        seen((asked.tools ?? []).map((t) => t.function?.name ?? t.name ?? "?"));
        const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
        if (!asked.stream) return json({ id: "c1", object: "chat.completion", created: 1, model: asked.model, choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage });
        const chunk = (delta: object, end: string | null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: asked.model, choices: [{ index: 0, delta, finish_reason: end }], ...(end ? { usage } : {}) })}\n\n`;
        return stream([chunk({ role: "assistant", content: "OK" }, null), chunk({}, "stop"), "data: [DONE]\n\n"]);
      }
      return json({}, 404);
    });
  };
}

// ---------------------------------------------------------------- one program, one list of tools

interface Start { file: string; args: string[]; env: Record<string, string>; stdin: string }

function start(surface: Surface, file: string, named: string[], home: string, folder: string, hermesHome: string): Start {
  const settings = { folder, tools: named } as unknown as Parameters<typeof claudeArgs>[0];
  const env = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" };
  const prompt = "say OK";
  if (surface === "claude-code") return { file, args: claudeArgs(settings), env: { ...env, ...claudeAdapter.fixedEnv!(settings), ANTHROPIC_BASE_URL: HERE, ANTHROPIC_API_KEY: "made-up" }, stdin: prompt };
  if (surface === "opencode") {
    const model = "opencode-go/made-up";
    const config = JSON.parse(opencodeConfig(settings as never)) as Record<string, unknown>;
    config["provider"] = { "opencode-go": { npm: "@ai-sdk/openai-compatible", name: "made up", options: { baseURL: `${HERE}/v1`, apiKey: "made-up" }, models: { "made-up": { name: "made up", tool_call: true, limit: { context: 100_000, output: 1000 } } } } };
    return { file, args: opencodeArgs({ ...settings, model } as never), env: { ...env, ...opencodeAdapter.fixedEnv?.(settings as never), OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_DISABLE_MODELS_FETCH: "1" }, stdin: prompt };
  }
  const args = hermesArgs({ ...settings, model: "made-up" } as never);
  args[args.indexOf("--provider") + 1] = "lmstudio";
  // A home of its own that borrows only the program's parts, never the real home's sign-in, notes or sessions.
  const own = join(home, ".hermes");
  mkdirSync(own, { recursive: true });
  for (const part of ["installs", "tools"]) if (existsSync(join(hermesHome, part))) symlinkSync(join(hermesHome, part), join(own, part));
  return { file, args, env: { ...env, HERMES_HOME: own, PYTHONDONTWRITEBYTECODE: "1", LM_BASE_URL: `${HERE}/v1`, LM_API_KEY: "made-up" }, stdin: prompt };
}

function run(what: Start, cwd: string): Promise<{ code: number | null; words: string }> {
  return new Promise((done) => {
    const child = spawn(what.file, what.args, { cwd, env: what.env, stdio: ["pipe", "pipe", "pipe"], timeout: TURN_MS, killSignal: "SIGKILL" });
    let words = "";
    const keep = (chunk: Buffer) => (words = (words + chunk.toString("utf8")).slice(-400));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => done({ code: null, words: error.message }));
    child.on("close", (code) => done({ code, words }));
    child.stdin.end(what.stdin);
  });
}

// ---------------------------------------------------------------- inside the box

async function inside(work: string, binaries: Partial<Record<Surface, string>>): Promise<Readings> {
  const must = (file: string, ...args: string[]) => {
    const r = spawnSync(file, args, { encoding: "utf8" });
    if (r.status !== 0) stop(`the box could not be made: ${file} ${args[0] ?? ""}: ${(r.stderr || r.error?.message || "").trim().slice(0, 200)}`);
  };
  must("ip", "link", "set", "lo", "up");
  must("mount", "-t", "proc", "proc", "/proc");
  const hermesHome = join(homedir(), ".hermes");
  if (binaries.hermes) {
    for (const d of ["upper", "work"]) mkdirSync(join(work, d));
    must("mount", "-t", "overlay", "overlay", "-o", `lowerdir=${hermesHome},upperdir=${join(work, "upper")},workdir=${join(work, "work")},userxattr`, hermesHome);
  }
  let offered = new Set<string>();
  let requests = 0;
  const server = createServer(answer((names) => {
    requests += 1;
    for (const name of names) offered.add(name);
  }));
  await new Promise<void>((ready) => server.listen(PORT, "127.0.0.1", ready));
  const readings: Readings = {};
  for (const surface of SURFACES) {
    const file = binaries[surface];
    if (!file) continue;
    const first = mkdtempSync(join(work, "home-"));
    const version = spawnSync(file, ["--version"], { cwd: first, encoding: "utf8", timeout: TURN_MS, env: start(surface, file, [], first, first, hermesHome).env });
    const reading: Reading = { version: /\d+\.\d+[\w.-]*/.exec(version.stdout ?? "")?.[0] ?? "unknown", tools: {} };
    say(`\n${surface} ${reading.version}`);
    for (const label of [null, ...LABELS[surface]]) {
      const home = mkdtempSync(join(work, "home-"));
      const folder = join(home, "work");
      mkdirSync(folder);
      offered = new Set();
      requests = 0;
      const ended = await run(start(surface, file, label === null ? [] : [label], home, folder, hermesHome), folder);
      // A program that never asked the model has offered nothing we could see: said as a failure, not as an empty list.
      if (requests === 0) stop(`${surface}, ${label ?? NO_TOOL_NAMED}: the program asked the model nothing (exit ${ended.code}): ${ended.words.replace(/\s+/g, " ").trim()}`);
      reading.tools[label ?? NO_TOOL_NAMED] = [...offered].sort();
      say(`  ${label ?? NO_TOOL_NAMED}: ${[...offered].sort().join(", ") || "none"}`);
    }
    readings[surface] = reading;
  }
  server.close();
  return readings;
}

// ---------------------------------------------------------------- outside it

/** What differs between two readings, a line each; a surface or a label only one of them has is said too. */
export function differences(before: Readings, now: Readings): string[] {
  const out: string[] = [];
  for (const [surface, reading] of Object.entries(now) as [Surface, Reading][]) {
    const old = before[surface];
    if (!old) {
      out.push(`${surface}: not in the earlier reading`);
      continue;
    }
    for (const label of new Set([...Object.keys(old.tools), ...Object.keys(reading.tools)])) {
      const [was, is] = [old.tools[label], reading.tools[label]];
      if (!was || !is) {
        out.push(`${surface} ${old.version} → ${reading.version}, ${label}: ${is ? "not in the earlier reading" : "no longer a label"}`);
        continue;
      }
      const more = is.filter((t) => !was.includes(t));
      const fewer = was.filter((t) => !is.includes(t));
      if (more.length || fewer.length) out.push(`${surface} ${old.version} → ${reading.version}, ${label}:${more.length ? ` now also ${more.join(", ")}` : ""}${more.length && fewer.length ? ";" : ""}${fewer.length ? ` no longer ${fewer.join(", ")}` : ""}`);
    }
  }
  return out;
}

/** Remove the run's own folder; an overlay leaves a folder in it that nobody may enter until its mode is changed. */
function clear(work: string): void {
  const inner = join(work, "work");
  if (existsSync(inner)) for (const name of readdirSync(inner)) chmodSync(join(inner, name), 0o700);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--inside") {
    const [work, binaries] = [args[1]!, JSON.parse(args[2]!) as Partial<Record<Surface, string>>];
    writeFileSync(join(work, "reading.json"), JSON.stringify(await inside(work, binaries)));
    return;
  }
  const wanted: Surface[] = [];
  const paths: Partial<Record<Surface, string>> = {};
  const files: { json?: string; against?: string } = {};
  const isSurface = (s: string | undefined): s is Surface => (SURFACES as readonly (string | undefined)[]).includes(s);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (isSurface(arg)) wanted.push(arg);
    else if ((arg === "--json" || arg === "--against") && args[i + 1]) files[arg.slice(2) as "json" | "against"] = args[++i]!;
    else if (arg === "--binary" && args[i + 1]?.includes("=")) {
      const [surface, ...path] = args[++i]!.split("=");
      if (!isSurface(surface)) stop(`${surface} is none of ${SURFACES.join(", ")}`);
      paths[surface] = path.join("=");
    } else stop(`"${arg}" is not known; see the top of scripts/tools-offered.ts`);
  }
  if (process.platform !== "linux") stop("this check needs Linux's namespaces (unshare); it does not run on this machine");
  const before = files.against ? (JSON.parse(readFileSync(files.against, "utf8")) as Readings) : null;
  const binaries: Partial<Record<Surface, string>> = {};
  for (const surface of wanted.length ? wanted : SURFACES) {
    const file = paths[surface] ?? onPath(BINARY[surface]);
    if (!file || !existsSync(file)) stop(`${surface}: no program found; say where with --binary ${surface}=<path>`);
    binaries[surface] = realpathSync(file);
  }
  const work = mkdtempSync(join(tmpdir(), "tools-offered-"));
  try {
    const box = spawnSync("unshare", ["-rnmpf", "--kill-child", process.execPath, fileURLToPath(import.meta.url), "--inside", work, JSON.stringify(binaries)], { stdio: "inherit" });
    if (box.error) stop(`unshare could not be started: ${box.error.message}`);
    if (box.status !== 0) {
      process.exitCode = box.status ?? 2;
      return;
    }
    const now = JSON.parse(readFileSync(join(work, "reading.json"), "utf8")) as Readings;
    if (files.json) writeFileSync(files.json, `${JSON.stringify(now, null, 1)}\n`);
    if (before) {
      const lines = differences(before, now);
      say(lines.length ? `\ndifferent from ${files.against}:\n${lines.map((l) => `  ${l}`).join("\n")}` : `\nthe same as ${files.against}`);
      if (lines.length) process.exitCode = 1;
    }
  } finally {
    clear(work);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
