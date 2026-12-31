/**
 * Card N1 (contract program-seats §22, 16 December 2026): hermes's audio goes to its own API server. Fixtures only: a fake hermes API
 * server on a loopback port the test opens itself, a fake spawn that "starts" it, a fake ffmpeg and ffprobe. No hermes, no gateway of the
 * owner's, no portal, no live home, no model.
 */
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { parseConfig } from "../src/config/load.ts";
import { hermesPrepareHome } from "../src/programs/hermes.ts";
import {
  apiExtraKind,
  apiExtras,
  AUDIO_SEGMENT_S,
  HermesApiGateway,
  HERMES_AUDIO_DEFAULT_MODEL,
  hermesApiConfig,
  hermesApiTurn,
  hermesAudioModelProblem,
  loopbackHttp,
  nousAudioVerdict,
  prepareAudio,
  toolCallsOf,
  type AudioToolDeps,
  type GatewayDeps,
} from "../src/programs/hermes-api.ts";
import { Kept } from "../src/programs/keep.ts";
import { ProgramService } from "../src/programs/service.ts";
import { NO_STT_LINE, isAudioFile, type AudioRunContext, type ProgramRequest, type TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `n1-${name}-`));
const GEMINI = "google/gemini-3.8-flash";
const KIMI = "moonshotai/kimi-k3";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A home with the catalog mirror hermes keeps there (a model list with supports_audio verdicts; no credential). */
function homeWithMirror(verdicts: Record<string, boolean>): string {
  const home = tmp("home");
  mkdirSync(join(home, "cache"), { recursive: true });
  const caps: Record<string, unknown> = {};
  for (const [id, audio] of Object.entries(verdicts)) caps[id] = { supports_reasoning: true, supports_vision: true, supports_audio: audio };
  writeFileSync(join(home, "cache", "reasoning_caps.json"), JSON.stringify({ "https://inference-api.nousresearch.com/v1/models": { ts: 1, caps }, "https://openrouter.ai/api/v1/models": { ts: 1, caps: { [KIMI]: { supports_audio: true } } } }));
  return home;
}

interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
  body: string;
}
interface Chat {
  status?: number;
  json?: unknown;
  text?: string;
  session?: string;
}

/** A stand-in for hermes's API server: /health, /v1/chat/completions (a scripted reply per call), the session's messages and its removal. */
class FakeApi {
  readonly seen: Seen[] = [];
  readonly sessions = new Map<string, unknown>();
  chat: (n: number, body: Record<string, unknown>) => Chat = (n) => ({ text: `reply ${n}` });
  messages: (session: string) => { status: number; body: unknown } = () => ({ status: 200, body: { messages: [{ role: "user" }, { role: "assistant" }] } });
  /** While set, a chat reply waits for it (a turn in flight). */
  hold: Promise<void> | null = null;
  #server: Server | null = null;
  #chats = 0;
  open(port: number): Promise<void> {
    return new Promise((resolve) => {
      this.#server = createServer((req, res) => this.#handle(req, res));
      this.#server.listen(port, "127.0.0.1", () => resolve());
    });
  }
  close(): Promise<void> {
    return new Promise((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
  }
  #handle(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const path = req.url ?? "";
      this.seen.push({ method: req.method ?? "", path, auth: req.headers["authorization"], body });
      const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
      };
      if (path === "/health") return send(200, { status: "ok" });
      if (req.headers["authorization"] === undefined || !/^Bearer .{16,}$/.test(req.headers["authorization"])) return send(401, { error: { message: "Invalid API key" } });
      if (req.method === "POST" && path === "/v1/chat/completions") {
        const reply = this.chat(++this.#chats, JSON.parse(body) as Record<string, unknown>);
        const session = reply.session ?? `sess-${this.#chats}`;
        this.sessions.set(session, true);
        const answer = () => {
          if (reply.status && reply.status !== 200) return send(reply.status, reply.json ?? { error: { message: reply.text ?? "failed" } });
          return send(200, reply.json ?? { id: "c", object: "chat.completion", model: GEMINI, choices: [{ index: 0, message: { role: "assistant", content: reply.text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10 } }, { "x-hermes-session-id": session });
        };
        if (this.hold) void this.hold.then(answer);
        else answer();
        return;
      }
      const m = /^\/api\/sessions\/([^/]+)(\/messages)?$/.exec(path);
      if (m && req.method === "GET" && m[2]) {
        const got = this.messages(decodeURIComponent(m[1]!));
        return send(got.status, got.body);
      }
      if (m && req.method === "DELETE" && !m[2]) {
        this.sessions.delete(decodeURIComponent(m[1]!));
        return send(200, { deleted: true });
      }
      return send(404, { error: { message: "not found" } });
    });
  }
}

/** What the fake spawn saw, and the one thing it can be told to do. */
interface SpawnLog {
  calls: { command: string; args: string[]; env: Record<string, string>; cwd: string; at: number }[];
  signals: string[];
}

/** A spawn that "starts hermes": reads the port out of the home's config.yaml, opens the fake API there, and ends when signalled. */
function fakeGateway(api: FakeApi, home: string, how: { exit?: number; stderr?: string } = {}) {
  const log: SpawnLog = { calls: [], signals: [] };
  const spawn = ((command: string, args: string[], options: SpawnOptions) => {
    log.calls.push({ command, args, env: options.env as Record<string, string>, cwd: String(options.cwd), at: Date.now() });
    const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null as number | null, signalCode: null, stderr: new EventEmitter() }) as unknown as ChildProcess & { exitCode: number | null };
    if (how.exit !== undefined) {
      setTimeout(() => {
        if (how.stderr) (child.stderr as unknown as EventEmitter).emit("data", Buffer.from(how.stderr));
        child.exitCode = how.exit!;
        child.emit("close", how.exit);
      }, 20);
      return child;
    }
    const block = (parseYaml(readFileSync(join(home, "config.yaml"), "utf8")) as { platforms: { api_server: { extra: { port: number } } } }).platforms.api_server.extra;
    void api.open(block.port);
    return child;
  }) as unknown as GatewayDeps["spawn"];
  const signal: GatewayDeps["signal"] = (child, sig) => {
    log.signals.push(sig);
    void api.close().then(() => {
      (child as unknown as { exitCode: number | null }).exitCode = 0;
      child.emit("close", 0);
    });
  };
  return { spawn, signal, log };
}

/** A fake ffmpeg that writes `parts[name]` segments for the input's name, and a fake ffprobe that reads the length written beside each. */
function fakeTools(parts: Record<string, number[]>, options: { bytes?: number; fail?: string; none?: boolean; slow?: number } = {}): AudioToolDeps & { calls: { bin: string; args: readonly string[] }[] } {
  const calls: { bin: string; args: readonly string[] }[] = [];
  const lengths = new Map<string, number>();
  return {
    calls,
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
    home: "/home/x",
    run: async (bin, args) => {
      calls.push({ bin, args });
      if (bin === "ffmpeg") {
        if (options.slow) await sleep(options.slow);
        if (options.fail) return { code: 1, stdout: "", stderr: options.fail, stopped: null, truncated: false };
        const input = args[args.indexOf("-i") + 1]!;
        const pattern = String(args.at(-1));
        const lens = parts[input.split("/").at(-1)!.replace(/^\d+-/, "")] ?? [60];
        if (!options.none)
          lens.forEach((len, i) => {
            const path = pattern.replace("%03d", String(i + 1).padStart(3, "0"));
            writeFileSync(path, Buffer.alloc(options.bytes ?? 1_000, i + 1));
            lengths.set(path, len);
          });
        return { code: 0, stdout: "", stderr: "", stopped: null, truncated: false };
      }
      const path = String(args.at(-1));
      return { code: 0, stdout: JSON.stringify({ format: { duration: String(lengths.get(path) ?? 60) } }), stderr: "", stopped: null, truncated: false };
    },
  };
}

const ctx = (over: Partial<AudioRunContext> = {}, names: string[] = ["talk.m4a"]): AudioRunContext => {
  const dir = tmp("work");
  return { requestId: "r1", input: "user: what is said?", files: names.map((name) => ({ full: join(dir, name), name, mime: "audio/mp4", bytes: 10 })), model: GEMINI, workDir: dir, deadlineAt: Date.now() + 60_000, ...over };
};

describe("the model: only what the Nous catalog mirror says takes audio (card N1)", () => {
  it("reads the Nous entry's supports_audio and not another catalog's", () => {
    const home = homeWithMirror({ [GEMINI]: true, [KIMI]: false });
    expect(nousAudioVerdict(home, GEMINI)).toBe(true);
    expect(nousAudioVerdict(home, KIMI)).toBe(false);
    expect(nousAudioVerdict(home, "x/unlisted")).toBeNull();
    expect(nousAudioVerdict(tmp("empty"), GEMINI)).toBeNull();
  });

  it("names why a model is not used: a no, a silence, and a missing mirror", () => {
    const home = homeWithMirror({ [GEMINI]: true, [KIMI]: false });
    expect(hermesAudioModelProblem(home, GEMINI)).toBeNull();
    expect(hermesAudioModelProblem(home, KIMI)).toContain("does not take audio");
    expect(hermesAudioModelProblem(home, "x/unlisted")).toContain("does not say whether x/unlisted takes audio");
    expect(hermesAudioModelProblem(tmp("none"), GEMINI)).toContain("does not say");
    expect(HERMES_AUDIO_DEFAULT_MODEL).toBe(GEMINI);
  });

  it("knows an audio file by its type, and by its name where the type says nothing", () => {
    expect(isAudioFile({ mime: "audio/mp4" })).toBe(true);
    expect(isAudioFile({ mime: "application/octet-stream", name: "a.M4A" })).toBe(true);
    expect(isAudioFile({ mime: "application/octet-stream", name: "a.bin" })).toBe(false);
    expect(isAudioFile({ mime: "video/mp4", name: "a.mp4" })).toBe(false);
    expect(isAudioFile({ mime: "image/png", name: "a.png" })).toBe(false);
  });
});

describe("the api_server block in the daemon's own home (card N1)", () => {
  const block = { host: "127.0.0.1", port: 51234, key: "k".repeat(48) };

  it("writes the block with the key, owner-only, leaves hermes's default toolset alone, and keeps everything else", () => {
    const dir = tmp("cfg");
    const file = join(dir, "config.yaml");
    writeFileSync(file, "# note\nmodel:\n  default: x/y\ndisplay:\n  compact: true\n", { mode: 0o644 });
    hermesApiConfig(dir, block);
    const doc = parseYaml(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(doc).toMatchObject({ platforms: { api_server: { enabled: true, extra: { host: "127.0.0.1", port: 51234, key: block.key } } }, model: { default: "x/y", provider: "nous" }, stt: { provider: "nous" }, display: { compact: true } });
    expect(readFileSync(file, "utf8")).toContain("# note");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(doc).not.toHaveProperty("platform_toolsets");
  });

  it("removes it again, leaving the rest, and a chat turn's prepare removes a stopped daemon's leftover", () => {
    const dir = tmp("cfg2");
    const file = join(dir, "config.yaml");
    writeFileSync(file, "display:\n  compact: true\nplatforms:\n  slack:\n    enabled: false\n");
    hermesApiConfig(dir, block);
    hermesApiConfig(dir, null);
    const after = parseYaml(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(after).toMatchObject({ display: { compact: true }, platforms: { slack: { enabled: false } }, stt: { provider: "nous" } });
    expect(JSON.stringify(after)).not.toContain(block.key);
    expect(after).not.toHaveProperty("platform_toolsets");
    hermesApiConfig(dir, block);
    hermesPrepareHome(dir);
    const swept = readFileSync(file, "utf8");
    expect(swept).not.toContain(block.key);
    expect(swept).not.toContain("api_server");
    expect(swept).toContain("slack");
  });

  it("refuses a config it cannot merge into, without quoting it", () => {
    const dir = tmp("cfg3");
    writeFileSync(join(dir, "config.yaml"), "key: [unclosed SENTINEL-N1\n");
    expect(() => hermesApiConfig(dir, block)).toThrow(/audio gateway's block cannot be merged/);
    try {
      hermesApiConfig(dir, block);
    } catch (error) {
      expect((error as Error).message).not.toContain("SENTINEL-N1");
    }
    expect(readFileSync(join(dir, "config.yaml"), "utf8")).toBe("key: [unclosed SENTINEL-N1\n");
  });
});

describe("audio converted for hermes's API server (card N1)", () => {
  it("converts to mono 16 kHz 32 kbps mp3, cuts at 25 minutes, and names each part's start and end in seconds", async () => {
    const tools = fakeTools({ "talk.m4a": [1500, 1500, 420.4] });
    const c = ctx();
    const got = await prepareAudio(c.files, c.workDir, new AbortController().signal, tools);
    expect(got).not.toHaveProperty("error");
    const segments = (got as { segments: { startS: number; endS: number | null; index: number; of: number; file: number }[] }).segments;
    expect(segments.map((s) => [s.file, s.index, s.of, s.startS, s.endS])).toEqual([[1, 0, 3, 0, 1500], [1, 1, 3, 1500, 3000], [1, 2, 3, 3000, 3420.4]]);
    const ffmpeg = tools.calls.find((x) => x.bin === "ffmpeg")!.args;
    expect(ffmpeg).toEqual(expect.arrayContaining(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", "-f", "segment", "-segment_time", String(AUDIO_SEGMENT_S)]));
    expect(AUDIO_SEGMENT_S).toBe(1500);
    // ffmpeg is only a converter and a cutter here: nothing in its arguments listens, transcribes or filters.
    expect(ffmpeg.join(" ")).not.toMatch(/whisper|-af|-filter|silenceremove|speech/i);
  });

  it("numbers the parts of each file on its own, in the order the files were given", async () => {
    const tools = fakeTools({ "a.wav": [10], "b.mp3": [20, 5] });
    const c = ctx({}, ["a.wav", "b.mp3"]);
    const got = (await prepareAudio(c.files, c.workDir, new AbortController().signal, tools)) as { segments: { file: number; name: string; index: number; of: number }[] };
    expect(got.segments.map((s) => [s.file, s.name, s.index, s.of])).toEqual([[1, "a.wav", 0, 1], [2, "b.mp3", 0, 2], [2, "b.mp3", 1, 2]]);
  });

  it("names a file ffmpeg could not convert, one that gave nothing, and a part too big for one request", async () => {
    const c = ctx();
    const signal = new AbortController().signal;
    expect(await prepareAudio(c.files, c.workDir, signal, fakeTools({}, { fail: "Invalid data found when processing input" }))).toEqual({ error: expect.stringContaining("audio file 1 (talk.m4a) could not be converted to mp3 (ffmpeg: Invalid data") });
    expect(await prepareAudio(c.files, c.workDir, signal, fakeTools({}, { none: true }))).toEqual({ error: expect.stringContaining("gave no audio when converted") });
    expect(await prepareAudio(c.files, c.workDir, signal, fakeTools({}, { bytes: 7_000_001 }))).toEqual({ error: expect.stringContaining("over the 7000000 one request may hold") });
  });

  it("reads the tool calls a session stored: names, and a body that is not a message list is no answer", () => {
    expect(toolCallsOf(JSON.stringify({ messages: [{ role: "user" }, { role: "assistant", tool_calls: [{ function: { name: "terminal" } }, { name: "file" }] }, { role: "tool" }] }))).toEqual({ calls: ["terminal", "file"], results: 1, stt: [] });
    expect(toolCallsOf(JSON.stringify([{ role: "assistant" }]))).toEqual({ calls: [], results: 0, stt: [] });
    // A call whose name or arguments name a speech-to-text program is the flagged one; an ordinary command is not.
    const calls = [{ function: { name: "terminal", arguments: JSON.stringify({ command: "/opt/homebrew/bin/whisper /tmp/talk.mp3 --model small" }) } }, { function: { name: "terminal", arguments: JSON.stringify({ command: "ls -la" }) } }, { function: { name: "file", arguments: "{}" } }];
    expect(toolCallsOf(JSON.stringify({ messages: [{ role: "assistant", tool_calls: calls }] }))).toEqual({ calls: ["terminal", "terminal", "file"], results: 0, stt: ["terminal"] });
    expect(toolCallsOf("not json")).toBeNull();
    expect(toolCallsOf(JSON.stringify({ error: "x" }))).toBeNull();
  });
});

/** A gateway over the fake API: the deps a service or a test hands `HermesApiGateway`. */
function rig(how: { exit?: number; stderr?: string } = {}) {
  const api = new FakeApi();
  const home = homeWithMirror({ [GEMINI]: true, [KIMI]: false });
  const lockDir = join(tmp("locks"), "hermes-gateway-locks");
  const g = fakeGateway(api, home, how);
  const events: string[] = [];
  const deps: GatewayDeps = {
    home: () => home,
    lockDir: () => lockDir,
    binary: () => "/fake/hermes",
    env: () => ({ PATH: "/usr/bin", HOME: "/home/x", GEMINI_API_KEY: "xxxx-not-pass-through-0123456789" }),
    record: (e) => events.push(`${e.type}: ${e.msg}`),
    spawn: g.spawn,
    signal: g.signal,
    startMs: 5_000,
    stopMs: 2_000,
  };
  return { api, home, lockDir, g, deps, events, gateway: new HermesApiGateway(deps) };
}

describe("the daemon's own hermes gateway for audio (card N1)", () => {
  it("starts `gateway run --quiet` in the daemon's home with a lock folder of its own, on a loopback port that is not 8642, and the key in the config alone", async () => {
    const r = rig();
    const up = await r.gateway.ensure();
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.port).not.toBe(8642);
    expect(up.key).toHaveLength(48);
    const call = r.g.log.calls[0]!;
    expect(call.command).toBe("/fake/hermes");
    expect(call.args).toEqual(["gateway", "run", "--quiet"]);
    expect(call.env["HERMES_HOME"]).toBe(r.home);
    expect(call.env["HERMES_GATEWAY_LOCK_DIR"]).toBe(r.lockDir);
    expect(statSync(r.lockDir).mode & 0o777).toBe(0o700);
    // The key is in the home's 0600 config and nowhere a process listing, an environment or an event could show it.
    expect(JSON.stringify(call.args) + JSON.stringify(call.env) + r.events.join("\n")).not.toContain(up.key);
    expect(call.env).not.toHaveProperty("GEMINI_API_KEY");
    expect(call.env).not.toHaveProperty("API_SERVER_KEY");
    const config = parseYaml(readFileSync(join(r.home, "config.yaml"), "utf8")) as { platforms: { api_server: { extra: { host: string; port: number; key: string } } }; };
    expect(config.platforms.api_server.extra).toEqual({ host: "127.0.0.1", port: up.port, key: up.key });
    expect(config).not.toHaveProperty("platform_toolsets");
    expect(statSync(join(r.home, "config.yaml")).mode & 0o777).toBe(0o600);
    await r.gateway.stop();
  });

  it("is started once for overlapping audio turns, and stopped after the last: the signal sent, the block and the key gone from the config", async () => {
    const r = rig();
    const [a, b] = await Promise.all([r.gateway.ensure(), r.gateway.ensure()]);
    expect(a).toEqual(b);
    expect(r.g.log.calls).toHaveLength(1);
    expect(await r.gateway.ensure()).toEqual(a);
    expect(r.g.log.calls).toHaveLength(1);
    await r.gateway.stop();
    expect(r.g.log.signals).toEqual(["SIGTERM"]);
    expect(readFileSync(join(r.home, "config.yaml"), "utf8")).not.toContain("api_server");
    expect(r.gateway.running).toBe(false);
    // Another turn after that starts a new one, with a key of its own.
    const again = await r.gateway.ensure();
    expect(again.ok && a.ok && again.key !== a.key).toBe(true);
    expect(r.g.log.calls).toHaveLength(2);
    await r.gateway.stop();
  });

  it("answers by name where another gateway owns the host (exit 75), and leaves no block, no child and no key behind", async () => {
    const r = rig({ exit: 75, stderr: "A gateway already owns this host (pid 90210)" });
    const up = await r.gateway.ensure();
    expect(up).toEqual({ ok: false, detail: expect.stringContaining("another hermes gateway already owns this host") });
    expect(readFileSync(join(r.home, "config.yaml"), "utf8")).not.toContain("api_server");
    expect(r.gateway.running).toBe(false);
    const other = rig({ exit: 3, stderr: "boom: the model path /Users/x/secret-folder is missing" });
    const failed = await other.gateway.ensure();
    expect(failed).toEqual({ ok: false, detail: expect.stringMatching(/exited 3 before it answered/) });
  });

  it("refuses to start where the home's config cannot be merged into, before any process", async () => {
    const r = rig();
    writeFileSync(join(r.home, "config.yaml"), "a: [broken\n");
    const up = await r.gateway.ensure();
    expect(up).toEqual({ ok: false, detail: expect.stringContaining("cannot be merged") });
    expect(r.g.log.calls).toHaveLength(0);
  });

  it("stops a gateway of its own that a stopped daemon left (found by the record in its lock folder) before it starts a new one", async () => {
    const r = rig();
    mkdirSync(r.lockDir, { recursive: true });
    writeFileSync(join(r.lockDir, "host-gateway.json"), JSON.stringify({ pid: 7001, home: r.home }));
    const procs = new Map<number, string>([[7001, "/usr/bin/python3 /x/hermes gateway run --quiet"]]);
    const sent: [number, string][] = [];
    const ops = { alive: (pid: number) => procs.has(pid), command: async (pid: number) => procs.get(pid) ?? null, signal: (pid: number, s: "SIGTERM" | "SIGKILL") => (sent.push([pid, s]), procs.delete(pid)), sleep: async () => undefined };
    const gateway = new HermesApiGateway({ ...r.deps, ops });
    expect((await gateway.ensure()).ok).toBe(true);
    expect(sent).toEqual([[7001, "SIGTERM"]]);
    expect(r.events.join("\n")).toContain("an earlier run left");
    await gateway.stop();
  });
});

describe("one audio turn through the API server (card N1)", () => {
  async function run(over: { chat?: FakeApi["chat"]; messages?: FakeApi["messages"]; parts?: number[]; context?: Partial<AudioRunContext>; tools?: AudioToolDeps } = {}) {
    const r = rig();
    if (over.chat) r.api.chat = over.chat;
    if (over.messages) r.api.messages = over.messages;
    const c = ctx(over.context);
    writeFileSync(c.files[0]!.full, "source");
    const tools = over.tools ?? fakeTools({ "talk.m4a": over.parts ?? [90] });
    const out = await hermesApiTurn({ gateway: r.gateway, tools }, c);
    await r.gateway.stop();
    return { out, r, c };
  }

  it("sends one request with the audio as an input_audio mp3 part, the model with provider nous, the key as a Bearer, and the no-speech-to-text line", async () => {
    const { out, r } = await run();
    expect(out).toMatchObject({ ok: true, text: "reply 1", finish: "stop", model: GEMINI, usage: { inputTokens: 100, outputTokens: 10 } });
    const post = r.api.seen.find((s) => s.method === "POST")!;
    const config = parseYaml(readFileSync(join(r.home, "config.yaml"), "utf8")) as Record<string, unknown>;
    expect(JSON.stringify(config)).not.toContain("api_server");
    expect(post.path).toBe("/v1/chat/completions");
    expect(post.auth).toMatch(/^Bearer [0-9a-f]{48}$/);
    const body = JSON.parse(post.body) as { model: string; provider: string; stream: boolean; messages: { role: string; content: { type: string; text?: string; input_audio?: { data: string; format: string } }[] }[] };
    expect(body).toMatchObject({ model: GEMINI, provider: "nous", stream: false });
    expect(body.messages).toHaveLength(1);
    const [text, audio] = body.messages[0]!.content;
    expect(text!.type).toBe("text");
    expect(text!.text).toContain("user: what is said?");
    expect(text!.text).toContain("talk.m4a");
    expect(text!.text!.endsWith(NO_STT_LINE)).toBe(true);
    expect(audio).toMatchObject({ type: "input_audio", input_audio: { format: "mp3" } });
    expect(Buffer.from(audio!.input_audio!.data, "base64")).toEqual(Buffer.alloc(1_000, 1));
    expect(post.body.length).toBeLessThan(10_000_000);
  });

  it("cuts a long recording into parts, one request each, in order, and joins the replies; the trace names each part's seconds", async () => {
    const { out, r } = await run({ parts: [1500, 1500, 120], chat: (n) => ({ text: `part ${n} words` }) });
    expect(out).toMatchObject({ ok: true, text: "part 1 words\n\npart 2 words\n\npart 3 words", usage: { inputTokens: 300, outputTokens: 30 } });
    const posts = r.api.seen.filter((s) => s.method === "POST");
    expect(posts).toHaveLength(3);
    const texts = posts.map((p) => (JSON.parse(p.body) as { messages: { content: { text?: string }[] }[] }).messages[0]!.content[0]!.text!);
    expect(texts[1]).toContain("part 2 of 3 of the recording talk.m4a, from 1500 s to 3000 s");
    expect(texts[0]).toContain("part 1 of 3");
    const trace = (out as { trace: { name?: string; summary?: string; kind: string }[] }).trace;
    expect(trace.filter((t) => t.name === "segment").map((t) => t.summary)).toEqual([
      "file 1 (talk.m4a) part 1 of 3: 0 s to 1500 s",
      "file 1 (talk.m4a) part 2 of 3: 1500 s to 3000 s",
      "file 1 (talk.m4a) part 3 of 3: 3000 s to 3120 s",
    ]);
    expect(trace[0]).toMatchObject({ name: "route", summary: expect.stringMatching(/hermes API server on 127\.0\.0\.1:\d+, 3 audio parts, model google\/gemini-3\.8-flash, hermes's default tools/) });
  });

  it("reads the stored session for tool calls and says how many ran: none, or each by name; and removes the session after", async () => {
    const none = await run();
    expect((none.out as { trace: { name?: string; summary?: string }[] }).trace.find((t) => t.name === "tool_calls")!.summary).toBe("0 tool calls in the session's stored messages");
    expect(none.r.api.seen.some((s) => s.method === "GET" && s.path === "/api/sessions/sess-1/messages")).toBe(true);
    expect(none.r.api.seen.some((s) => s.method === "DELETE" && s.path === "/api/sessions/sess-1")).toBe(true);
    expect(none.r.api.sessions.size).toBe(0);
    const some = await run({ messages: () => ({ status: 200, body: { messages: [{ role: "assistant", tool_calls: [{ function: { name: "terminal" } }] }, { role: "tool" }] } }) });
    const trace = (some.out as { trace: { kind: string; name?: string; summary?: string }[] }).trace;
    expect(trace.find((t) => t.kind === "tool_use")).toMatchObject({ name: "terminal" });
    expect(trace.find((t) => t.name === "tool_calls")!.summary).toBe("1 tool call in the session's stored messages");
    const flagged = await run({ messages: () => ({ status: 200, body: { messages: [{ role: "assistant", tool_calls: [{ function: { name: "terminal", arguments: JSON.stringify({ command: "whisper talk.mp3" }) } }] }] } }) });
    expect(flagged.out).toMatchObject({ ok: true, text: "reply 1" });
    const flag = (flagged.out as { trace: { name?: string; summary?: string; ok?: boolean }[] }).trace.filter((t) => t.name === "stt_flag");
    expect(flag).toEqual([{ n: expect.any(Number), kind: "status", name: "stt_flag", ok: false, summary: "the terminal tool call ran a speech-to-text program on the mini; this turn does not count toward hears" }]);
    expect((none.out as { trace: { name?: string }[] }).trace.some((t) => t.name === "stt_flag")).toBe(false);
    expect(trace.some((t) => t.name === "stt_flag")).toBe(false);
    const unread = await run({ messages: () => ({ status: 500, body: {} }) });
    expect((unread.out as { trace: { name?: string; summary?: string }[] }).trace.find((t) => t.name === "tool_calls")!.summary).toContain("could not be read (500)");
    expect(unread.out.ok).toBe(true);
  });

  it("turns hermes's own refusals into the turn's words: no audio for this model, a bad format, the plan's limit, a sign-in, the daemon's key", async () => {
    const said = async (status: number, message: string) => (await run({ chat: () => ({ status, json: { error: { message } } }) })).out;
    expect(await said(400, "This model does not support audio input")).toMatchObject({ ok: false, kind: "model", detail: expect.stringContaining(`hermes refused the audio for ${GEMINI}`) });
    expect(await said(400, "unsupported_content_type: Audio must be wav or mp3.")).toMatchObject({ ok: false, kind: "crash" });
    expect(await said(429, "You've hit your daily limit · resets in 3h 20m")).toMatchObject({ ok: false, kind: "allowance", until: expect.any(String) });
    expect(await said(402, "Nous Portal credits are exhausted")).toMatchObject({ ok: false, kind: "allowance" });
    expect(await said(502, "Not logged in to Nous Portal")).toMatchObject({ ok: false, kind: "auth_required" });
    expect(await said(502, "the run did not produce a response")).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("hermes answered 502") });
    expect(await said(401, "Invalid API key")).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("refused the daemon's own key") });
    const empty = (await run({ chat: () => ({ text: "  " }) })).out;
    expect(empty).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("with no text") });
  });

  it("answers a failed conversion by name without starting a gateway, and a gateway that will not start without sending a request", async () => {
    const r = rig();
    const c = ctx();
    const out = await hermesApiTurn({ gateway: r.gateway, tools: fakeTools({}, { fail: "moov atom not found" }) }, c);
    expect(out).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("could not be converted to mp3") });
    expect(r.g.log.calls).toHaveLength(0);
    const owned = rig({ exit: 75, stderr: "already owns this host" });
    const none = await hermesApiTurn({ gateway: owned.gateway, tools: fakeTools({ "talk.m4a": [30] }) }, ctx());
    expect(none).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("already owns this host") });
    expect(owned.api.seen).toHaveLength(0);
  });

  it("says so where the turn's time ran out before the audio was converted", async () => {
    const r = rig();
    const out = await hermesApiTurn({ gateway: r.gateway, tools: fakeTools({ "talk.m4a": [30] }, { slow: 60 }) }, ctx({ deadlineAt: Date.now() - 1 }));
    expect(out).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("time ran out") });
    expect(r.g.log.calls).toHaveLength(0);
  });

  it("removes its converted audio from the turn's work folder when it ends", async () => {
    const { c } = await run({ parts: [10, 10] });
    expect(readdirSync(c.workDir).filter((n) => n.endsWith(".mp3"))).toEqual([]);
  });
});

/** A service whose hermes has the chat fake as its program and the fake API as its audio route. */
async function service(how: { exit?: number; stderr?: string; mirror?: Record<string, boolean>; vision?: Record<string, boolean>; chat?: FakeApi["chat"]; tools?: AudioToolDeps } = {}) {
  const base = tmp("svc");
  const root = join(base, "program-work");
  const home = join(base, "hermes-home");
  mkdirSync(join(home, "cache"), { recursive: true });
  const caps: Record<string, unknown> = {};
  for (const [id, audio] of Object.entries(how.mirror ?? { [GEMINI]: true, [KIMI]: false })) caps[id] = { supports_audio: audio, ...(how.vision?.[id] !== undefined ? { supports_vision: how.vision[id] } : {}) };
  writeFileSync(join(home, "cache", "reasoning_caps.json"), JSON.stringify({ "https://inference-api.nousresearch.com/v1/models": { ts: 1, caps } }));
  const api = new FakeApi();
  if (how.chat) api.chat = how.chat;
  const g = fakeGateway(api, home, how);
  const fake = makeFake("fake-hermes-n1");
  const done = { type: "result", session_id: "s1", exit_code: 0, text: "CHAT-PATH-ANSWER", tokens: { input: 1, output: 1 } };
  fake.scenario({ lines: [{ type: "system", subtype: "init", model: GEMINI, session_id: "s1" }, done] });
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: ${fake.bin}\n      models:\n        - { id: ${GEMINI} }\n        - { id: ${KIMI} }\n`).programs;
  const data = new Map<number, Buffer>();
  const events: string[] = [];
  const store = new Store(":memory:");
  const tools = how.tools ?? fakeTools({ "talk.m4a": [90], "long.mp3": [1500, 600] });
  const svc = new ProgramService({
    config: () => config,
    store,
    root,
    hermesHome: home,
    env: () => ({ PATH: process.env["PATH"], HOME: base }),
    home: base,
    record: (e) => events.push(`${e.type}: ${e.msg}`),
    gateway: { alive: () => false, command: async () => null, signal: () => undefined, sleep: async () => undefined },
    pressure: () => 1,
    fetchFile: async (_id, c) => data.get(c.n)!,
    audio: { gateway: { spawn: g.spawn, signal: g.signal, startMs: 5_000, stopMs: 2_000 }, turn: { tools } },
  });
  const claim = (n: number, name: string, mime: string, body: string) => {
    const buf = Buffer.from(body);
    data.set(n, buf);
    return { n, name, mime, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), path: `outbox/${name}` };
  };
  const req = (over: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: `r-${Math.random().toString(36).slice(2, 8)}`, surface: "hermes", tools: [], input: [{ role: "user", content: "what is said in the recording?" }], files: [], ...over });
  const settled = async () => {
    for (let i = 0; i < 100 && (existsSync(join(home, "config.yaml")) ? readFileSync(join(home, "config.yaml"), "utf8").includes("api_server") : false); i++) await sleep(20);
  };
  return { svc, api, g, fake, home, events, store, claim, req, settled, base };
}

describe("hermes turns with audio, in the service (card N1)", () => {
  it("runs a turn with audio and no model on the default model, in the API gateway, and never starts the program's own chat", async () => {
    const t = await service();
    const out: TurnResult = await t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    expect(out).toMatchObject({ ok: true, text: "reply 1", by: { surface: "hermes", model: GEMINI, default: true } });
    expect(t.fake.runs()).toBe(0);
    const post = t.api.seen.find((s) => s.method === "POST")!;
    expect((JSON.parse(post.body) as { model: string }).model).toBe(GEMINI);
    if (out.ok) out.cleanup();
    await t.settled();
    expect(readFileSync(join(t.home, "config.yaml"), "utf8")).not.toContain("api_server");
    expect(t.g.log.signals).toEqual(["SIGTERM"]);
    expect(t.events.join("\n")).toContain("stopped its audio gateway");
    expect(t.events.join("\n")).not.toMatch(/[0-9a-f]{48}/);
  });

  it("records the turn in the store like any other, with its trace and usage", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "long.mp3", "audio/mpeg", "AUDIO")] }));
    expect(out.ok).toBe(true);
    const rows = t.store.programTurns(5);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ surface: "hermes", outcome: "ok", model: GEMINI, filesIn: 1 });
    expect(t.api.seen.filter((s) => s.method === "POST")).toHaveLength(2);
    if (out.ok) {
      expect(out.text).toBe("reply 1\n\nreply 2");
      expect(out.trace.filter((x) => x.name === "segment")).toHaveLength(2);
      out.cleanup();
    }
    await t.settled();
  });

  it("answers `unavailable`, kind `model`, for a model the catalog says takes no audio or does not list, and starts nothing", async () => {
    const t = await service();
    const files = [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")];
    expect(await t.svc.turn(t.req({ model: KIMI, files }))).toMatchObject({ ok: false, error: "unavailable", kind: "model", detail: expect.stringContaining(`${KIMI} does not take audio`) });
    const gone = await service({ mirror: {} });
    expect(await gone.svc.turn(gone.req({ model: GEMINI, files: [gone.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }))).toMatchObject({ ok: false, kind: "model", detail: expect.stringContaining("does not say") });
    expect(t.g.log.calls).toHaveLength(0);
    expect(t.fake.runs()).toBe(0);
  });

  it("turns hermes's own audio refusal into `unavailable`, kind `model`", async () => {
    const t = await service({ chat: () => ({ status: 400, json: { error: { message: "This model does not take audio input." } } }) });
    const out = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    expect(out).toMatchObject({ ok: false, error: "unavailable", kind: "model" });
    await t.settled();
    expect(readFileSync(join(t.home, "config.yaml"), "utf8")).not.toContain("api_server");
  });

  it("answers `unavailable` by name where another gateway owns the host, so the client goes on to the next seat", async () => {
    const t = await service({ exit: 75, stderr: "A gateway already owns this host" });
    const out = await t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    expect(out).toMatchObject({ ok: false, error: "unavailable", kind: "crash", detail: expect.stringContaining("already owns this host") });
    expect(t.fake.runs()).toBe(0);
  });

  it("refuses a file the API route cannot take beside audio, naming it, before anything starts (card N1b)", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "paper.pdf", "application/pdf", "PDF")] }));
    expect(out).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining("file 2 (paper.pdf, application/pdf) is not one hermes's API route takes beside audio") });
    const video = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "clip.mp4", "video/mp4", "MP4")] }));
    expect(video).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining("file 2 (clip.mp4") });
    expect(t.g.log.calls).toHaveLength(0);
    expect(t.api.seen).toHaveLength(0);
  });

  it("carries an image and a text file beside the audio, in the one request, as parts of their own (card N1b)", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ model: GEMINI, input: [{ role: "user", content: "who is speaking, and what does the note say?" }], files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "pic.png", "image/png", "PNGDATA"), t.claim(3, "note.txt", "text/plain", "remember the milk")] }));
    expect(out.ok).toBe(true);
    const posts = t.api.seen.filter((s) => s.method === "POST");
    expect(posts).toHaveLength(1);
    const body = JSON.parse(posts[0]!.body) as { messages: { content: { type: string; text?: string; image_url?: { url: string } }[] }[] };
    const types = body.messages[0]!.content.map((p) => p.type);
    expect(types).toEqual(["text", "image_url", "input_audio"]);
    const [text, image] = body.messages[0]!.content;
    expect(image!.image_url!.url).toBe(`data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}`);
    expect(text!.text).toContain("The image file pic.png is attached to this message as an image.");
    expect(text!.text).toContain("The text file note.txt (text/plain, 17 bytes), in full:\n<<<\nremember the milk\n>>>");
    expect(text!.text).toContain("The audio file talk.m4a");
    expect(t.fake.runs()).toBe(0);
    if (out.ok) {
      expect(out.trace.find((x) => x.name === "files")).toMatchObject({ summary: "1 image and 1 text file carried beside the audio in each request" });
      out.cleanup();
    }
    await t.settled();
  });

  it("sends the image and the text with every part of a long recording", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "long.mp3", "audio/mpeg", "AUDIO"), t.claim(2, "pic.jpg", "image/jpeg", "JPG")] }));
    expect(out.ok).toBe(true);
    const posts = t.api.seen.filter((s) => s.method === "POST");
    expect(posts).toHaveLength(2);
    for (const post of posts) expect(post.body).toContain(`data:image/jpeg;base64,${Buffer.from("JPG").toString("base64")}`);
    if (out.ok) out.cleanup();
    await t.settled();
  });

  it("answers `unavailable`, kind `model`, for an image to a model the catalog says takes none, and an audio-only turn on it still runs (card N1b)", async () => {
    const t = await service({ vision: { [GEMINI]: false } });
    const out = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "pic.png", "image/png", "PNG")] }));
    expect(out).toMatchObject({ ok: false, error: "unavailable", kind: "model", detail: expect.stringContaining(`${GEMINI} does not take images`) });
    expect(t.g.log.calls).toHaveLength(0);
    // A text file needs no vision.
    const text = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "n.md", "text/markdown", "# hi")] }));
    expect(text.ok).toBe(true);
    if (text.ok) text.cleanup();
    await t.settled();
  });

  it("refuses an image too big for one request beside the audio, a text file over its cap, and text that is not UTF-8, each naming the file", async () => {
    const t = await service({ tools: fakeTools({ "talk.m4a": [90], "long.mp3": [1500, 600] }, { bytes: 6_000_000 }) });
    // 5 MB of image is 6.7 MB as base64: it passes the file check but not the request once a 6 MB (8 MB base64) audio part is beside it.
    const big = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "big.png", "image/png", "x".repeat(5_000_000))] }));
    expect(big).toMatchObject({ ok: false, error: "invalid", detail: expect.stringContaining("over the 9800000 the hermes API server takes") });
    const huge = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "huge.png", "image/png", "x".repeat(7_000_000))] }));
    expect(huge).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining("file 2 (huge.png, image/png) is 7000000 bytes, too big to go beside audio") });
    const text = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "log.txt", "text/plain", "y".repeat(300_001))] }));
    expect(text).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining("file 2 (log.txt, text/plain) is 300001 bytes, over the 300000") });
    await t.settled();
  });

  it("reads a text file whole or says by name that it is not UTF-8, and takes a text file by its name where the type says nothing", () => {
    const dir = tmp("extras");
    writeFileSync(join(dir, "ok.csv"), "a,b\n1,2\n");
    writeFileSync(join(dir, "raw.txt"), Buffer.from([0x68, 0xff, 0xfe, 0x69]));
    const file = (n: number, name: string, mime: string) => ({ n, full: join(dir, name), name, mime, bytes: 9 });
    expect(apiExtras([file(2, "ok.csv", "application/octet-stream")])).toMatchObject({ texts: 1, images: 0, words: expect.stringContaining("a,b\n1,2") });
    expect(apiExtras([file(3, "raw.txt", "text/plain")])).toEqual({ error: "file 3 (raw.txt) is not valid UTF-8 text" });
    expect(apiExtras([file(4, "x.bin", "application/octet-stream")])).toEqual({ error: expect.stringContaining("file 4 (x.bin, application/octet-stream) is not one") });
    expect(apiExtraKind({ mime: "image/webp; q=1", name: "p" })).toBe("image");
    expect(apiExtraKind({ mime: "application/pdf", name: "p.pdf" })).toBeNull();
  });

  it("keeps every turn with no audio on the program's own chat path, with no gateway of ours", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ model: GEMINI }));
    expect(out).toMatchObject({ ok: true, text: "CHAT-PATH-ANSWER" });
    expect(t.fake.runs()).toBe(1);
    expect(t.g.log.calls).toHaveLength(0);
    const png = await t.svc.turn(t.req({ model: GEMINI, files: [t.claim(1, "pic.png", "image/png", "PNG")] }));
    expect(png.ok).toBe(true);
    expect(t.fake.runs()).toBe(2);
    expect(t.g.log.calls).toHaveLength(0);
    expect(t.api.seen).toHaveLength(0);
  });

  it("does not overlap an audio turn with a chat turn: the audio gateway starts only once the chat turn has ended", async () => {
    const t = await service();
    t.fake.scenario({ delay: 400, lines: [{ type: "system", subtype: "init", model: GEMINI, session_id: "s1" }, { type: "result", session_id: "s1", exit_code: 0, text: "SLOW-CHAT", tokens: { input: 1, output: 1 } }] });
    const chat = t.svc.turn(t.req({ model: GEMINI })).then((r) => ({ r, at: Date.now() }));
    await sleep(150);
    const audio = t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    const [c, a] = await Promise.all([chat, audio]);
    expect(c.r).toMatchObject({ ok: true, text: "SLOW-CHAT" });
    expect(a.ok).toBe(true);
    expect(t.g.log.calls).toHaveLength(1);
    expect(t.g.log.calls[0]!.at).toBeGreaterThanOrEqual(c.at - 5);
    if (a.ok) a.cleanup();
    await t.settled();
  });
});

describe("what a hermes turn leaves behind (card N3)", () => {
  it("close() stops the audio gateway and removes its block and key at once, though the turn's own stop has not run (the script's exit)", async () => {
    const t = await service();
    const out = await t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    expect(out.ok).toBe(true);
    // No settle wait: this is the instant a script that exits on the answer would be gone.
    await t.svc.close();
    expect(readFileSync(join(t.home, "config.yaml"), "utf8")).not.toContain("api_server");
    expect(t.g.log.signals).toEqual(["SIGTERM"]);
    if (out.ok) out.cleanup();
  });

  it("close() ends a gateway that is running mid-turn too (the daemon's shutdown), and says so", async () => {
    const t = await service();
    let release!: () => void;
    t.api.hold = new Promise<void>((resolve) => (release = resolve));
    const pending = t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    for (let i = 0; i < 200 && !t.api.seen.some((s) => s.method === "POST"); i++) await sleep(10);
    expect(t.api.seen.some((s) => s.method === "POST")).toBe(true);
    // The request is in flight; the fake server lets go of it a little after the daemon's close has signalled the gateway.
    setTimeout(release, 300);
    await t.svc.close();
    expect(readFileSync(join(t.home, "config.yaml"), "utf8")).not.toContain("api_server");
    await pending.catch(() => undefined);
    expect(t.g.log.signals).toContain("SIGTERM");
    expect(t.events.join("\n")).toContain("stopped its audio gateway");
    expect(t.events.join("\n")).not.toMatch(/[0-9a-f]{48}/);
  });

  it("turns a hermes request away after close(), rather than start a gateway nobody will stop", async () => {
    const t = await service();
    await t.svc.close();
    const out = await t.svc.turn(t.req({ files: [t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")] }));
    expect(out).toMatchObject({ ok: false, error: "unavailable", detail: "the daemon is shutting down" });
    expect(t.g.log.calls).toHaveLength(0);
  });

  it("close() touches nothing where no hermes turn ran: no config edit, no signal, no lock read", async () => {
    const t = await service();
    const before = readFileSync(join(t.home, "cache", "reasoning_caps.json"), "utf8");
    await t.svc.close();
    expect(t.g.log.calls).toHaveLength(0);
    expect(t.g.log.signals).toEqual([]);
    expect(existsSync(join(t.home, "config.yaml"))).toBe(false);
    expect(readFileSync(join(t.home, "cache", "reasoning_caps.json"), "utf8")).toBe(before);
    expect(t.events).toEqual([]);
  });

  it("the script awaits the service's close before it exits, and the daemon's shutdown calls it before the store closes", () => {
    const script = readFileSync(join(__dirname, "..", "scripts", "program-turn.mjs"), "utf8");
    expect(script.indexOf("await service.close()")).toBeGreaterThan(script.indexOf("await service.turn("));
    expect(script.indexOf("await service.close()")).toBeLessThan(script.indexOf("store.close();\nprocess.exit"));
    const main = readFileSync(join(__dirname, "..", "src", "main.ts"), "utf8");
    expect(main.indexOf("await programs.close()")).toBeGreaterThan(main.indexOf("async stopServices()"));
    expect(main.indexOf("await programs.close()")).toBeLessThan(main.indexOf("stopChromes: async"));
  });
});

describe("an audio turn that is to leave nothing (contract program-seats §37)", () => {
  async function run(chat: FakeApi["chat"] | null, over: { refuse?: boolean; context?: Partial<AudioRunContext>; hold?: boolean } = {}) {
    const r = rig();
    if (chat) r.api.chat = chat;
    if (over.hold) r.api.hold = new Promise(() => undefined);
    const kept = new Kept();
    const c = ctx({ keep: { kept, again: () => undefined }, ...over.context });
    writeFileSync(c.files[0]!.full, "source");
    const http = over.refuse ? { http: async (o: Parameters<typeof loopbackHttp>[0]) => (o.method === "DELETE" ? { status: 409, headers: {}, body: "" } : loopbackHttp(o)) } : {};
    const out = await hermesApiTurn({ gateway: r.gateway, tools: fakeTools({ "talk.m4a": [90] }), ...http }, c);
    await r.gateway.stop();
    return { out, sessions: r.api.sessions.size, deleted: r.api.seen.filter((s) => s.method === "DELETE").map((s) => s.path), whats: kept.list().map((k) => k.what) };
  }

  it("removes the conversation a reply names and says nothing of it, or names it where the gateway refuses", async () => {
    expect(await run(null)).toMatchObject({ out: { ok: true }, sessions: 0, deleted: ["/api/sessions/sess-1"], whats: [] });
    expect(await run(null, { refuse: true })).toMatchObject({ out: { ok: true }, whats: ["Hermes's own copy of the conversation"] });
  });

  it("says so where no reply named one: a refusal, and a turn whose time ran out", async () => {
    const unsaid = ["Hermes's own copy of the conversation, if it made one"];
    expect(await run(() => ({ status: 400, json: { error: { message: "no" } } }))).toMatchObject({ out: { ok: false }, whats: unsaid });
    expect(await run(null, { hold: true, context: { deadlineAt: Date.now() + 800 } })).toMatchObject({ out: { ok: false }, whats: unsaid });
  });
});
