import { randomBytes } from "node:crypto";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as nodeSpawn } from "../spawn-guard.ts";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isMap } from "yaml";
import { childEnv, FFMPEG, FFPROBE, runTool, type ToolOptions, type ToolResult } from "../media/tools.ts";
import type { EventLevel } from "../api/status.ts";
import { buildChildEnv } from "./env.ts";
import { AUTH_WORDS, CREDITS_WORDS, dropApiServerBlock, editHermesConfig, hermesAdapter, hermesUntil, HERMES_STT_PROVIDER, LIMIT_WORDS } from "./hermes.ts";
import { GATEWAY_STOP_MS, OWNS_HOST, settleGateway, type GatewayOps } from "./hermes-gateway.ts";
import { copyStays } from "./keep.ts";
import { brief, stderrTail } from "./redact.ts";
import { IMAGE_MIMES, isAudioFile, mediaFilesNote, TRACE_CAP, type AudioOutcome, type AudioRoute, type AudioRunContext, type TraceItem, type Usage } from "./types.ts";
import { host } from "../host/index.ts";

/** The model an audio request naming none runs on (the manager's ruling): the one the hand turn used through Nous. */
export const HERMES_AUDIO_DEFAULT_MODEL = "google/gemini-3.8-flash";
/** A segment is cut at most this long (the manager's ruling: 25 minutes), one request each. */
export const AUDIO_SEGMENT_S = 25 * 60;
/** mono 16 kHz 32 kbps mp3: 4 kB a second, so a 25-minute segment is about 6 MB, 8 MB as base64, under the server's 10,000,000-byte body. */
const AUDIO_MP3_ARGS = ["-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k"];
/** A segment over this many bytes is not sent: its base64 and the prompt would pass the server's body cap. */
export const AUDIO_SEGMENT_MAX_BYTES = 7_000_000;
/** How long a started gateway is given to answer /health. */
export const GATEWAY_START_MS = 90_000;

// ---------- the model: the catalog mirror's word ----------

/**
 * Whether the Nous catalog mirror hermes keeps in the daemon's home (`cache/reasoning_caps.json`, read by hermes's own
 * `nous_model_accepts`) says a model takes audio: true, false, or null where the mirror is absent, unreadable or silent on the model.
 * A model catalog only; no credential is in it.
 */
export function nousAudioVerdict(home: string, model: string): boolean | null {
  return nousCapVerdict(home, model, "supports_audio");
}

/** The same read for another capability of the mirror (`supports_vision`, card N1b). */
export function nousCapVerdict(home: string, model: string, cap: "supports_audio" | "supports_vision"): boolean | null {
  try {
    const doc = JSON.parse(readFileSync(join(home, "cache", "reasoning_caps.json"), "utf8")) as Record<string, unknown>;
    const key = Object.keys(doc).find((k) => /nousresearch\.com/i.test(k));
    const caps = key ? ((doc[key] as { caps?: Record<string, Record<string, unknown>> } | null)?.caps ?? null) : null;
    const verdict = caps?.[model]?.[cap];
    return typeof verdict === "boolean" ? verdict : null;
  } catch {
    return null;
  }
}

/** Why a model cannot be used for audio here, or null: only a model the mirror says takes audio. */
export function hermesAudioModelProblem(home: string, model: string): string | null {
  const verdict = nousAudioVerdict(home, model);
  if (verdict === true) return null;
  if (verdict === false) return `${model} does not take audio, by the Nous catalog the daemon's hermes keeps`;
  return `the Nous catalog the daemon's hermes keeps does not say whether ${model} takes audio`;
}

// ---------- the files beside the audio (card N1b) ----------

/** What the API server's body may hold (`MAX_REQUEST_BYTES`), and what one request here stays under, base64 and the prompt included. */
export const API_BODY_BUDGET = 9_800_000;
/** A text file goes into the prompt whole; over this it is refused, naming it. */
export const API_TEXT_MAX_BYTES = 300_000;
/** An image's base64 alone may take this much of a request, so that a short recording still fits beside it. */
const API_IMAGE_MAX_B64 = 8_000_000;
const b64 = (bytes: number) => Math.ceil(bytes / 3) * 4;
const TEXT_TYPE = /^(?:text\/|application\/(?:json|x-ndjson|xml|yaml|x-yaml|toml|javascript))/i;
const TEXT_NAME = /\.(?:txt|md|markdown|csv|tsv|json|ndjson|xml|ya?ml|toml|log|html?|css|js|mjs|ts|py|sh|srt|vtt)$/i;
const typeOf = (mime: string) => mime.toLowerCase().split(";")[0]!.trim();

/** What a non-audio file is to this route: an image of a type the API takes as a data URL, a text file, or neither. */
export function apiExtraKind(file: { mime: string; name: string }): "image" | "text" | null {
  const type = typeOf(file.mime);
  if ((IMAGE_MIMES as readonly string[]).includes(type)) return "image";
  if (TEXT_TYPE.test(type) || (type === "application/octet-stream" && TEXT_NAME.test(file.name))) return "text";
  return null;
}

/** Why a file that is not audio cannot go beside it, or null; a vision verdict of no is the model's, not the file's. */
export function apiFileProblem(home: string, file: { n: number; name: string; mime: string; bytes: number }, model: string): { kind: "file" | "model"; detail: string } | null {
  const what = `file ${file.n} (${basename(file.name)}, ${file.mime || "of no type"})`;
  const kind = apiExtraKind(file);
  if (kind === null) return { kind: "file", detail: `${what} is not one hermes's API route takes beside audio; it takes images (png, jpeg, webp, gif) and text files` };
  if (kind === "text") {
    if (file.bytes > API_TEXT_MAX_BYTES) return { kind: "file", detail: `${what} is ${file.bytes} bytes, over the ${API_TEXT_MAX_BYTES} a text file may be beside audio (it goes into the prompt whole)` };
    return null;
  }
  if (b64(file.bytes) > API_IMAGE_MAX_B64) return { kind: "file", detail: `${what} is ${file.bytes} bytes, too big to go beside audio in one request (the API server's body is capped at 10,000,000 bytes, base64 included)` };
  if (nousCapVerdict(home, model, "supports_vision") === false) return { kind: "model", detail: `${model} does not take images, by the Nous catalog the daemon's hermes keeps; ${what} cannot go beside the audio` };
  return null;
}

/** The parts the non-audio files make: a data URL part for each image, the prompt words for both, or an error naming the file. */
export function apiExtras(files: AudioRunContext["files"]): { parts: { type: "image_url"; image_url: { url: string } }[]; words: string; images: number; texts: number } | { error: string } {
  const parts: { type: "image_url"; image_url: { url: string } }[] = [];
  let words = "";
  let images = 0;
  let texts = 0;
  for (const file of files) {
    const name = basename(file.name);
    const kind = apiExtraKind(file);
    if (kind === null) return { error: `file ${file.n ?? "?"} (${name}, ${file.mime || "of no type"}) is not one hermes's API route takes beside audio` };
    let data: Buffer;
    try {
      data = readFileSync(file.full);
    } catch {
      return { error: `file ${file.n ?? "?"} (${name}) could not be read` };
    }
    if (kind === "image") {
      parts.push({ type: "image_url", image_url: { url: `data:${typeOf(file.mime)};base64,${data.toString("base64")}` } });
      words += `\n\nThe image file ${name} is attached to this message as an image.`;
      images++;
    } else {
      if (data.length > API_TEXT_MAX_BYTES) return { error: `file ${file.n ?? "?"} (${name}) is ${data.length} bytes, over the ${API_TEXT_MAX_BYTES} a text file may be beside audio` };
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        return { error: `file ${file.n ?? "?"} (${name}) is not valid UTF-8 text` };
      }
      words += `\n\nThe text file ${name} (${typeOf(file.mime)}, ${data.length} bytes), in full:\n<<<\n${text}\n>>>`;
      texts++;
    }
  }
  return { parts, words, images, texts };
}

// ---------- the config block ----------

/** Writes (or, with null, removes) the api_server block in the daemon's own hermes home; hermes's default toolset stays. 0600 while it holds the key. */
export function hermesApiConfig(dir: string, block: { host: string; port: number; key: string } | null): void {
  if (block === null) {
    editHermesConfig(dir, "the audio gateway's block cannot be removed from it", dropApiServerBlock);
    return;
  }
  editHermesConfig(
    dir,
    "the audio gateway's block cannot be merged into it",
    (doc) => {
      doc.setIn(["platforms", "api_server"], doc.createNode({ enabled: true, extra: { host: block.host, port: block.port, key: block.key } }));
      const model = doc.get("model");
      if (model !== undefined && !isMap(model)) doc.set("model", doc.createNode({}));
      if (!doc.hasIn(["model", "provider"])) doc.setIn(["model", "provider"], "nous");
      if (doc.getIn(["stt", "provider"]) !== HERMES_STT_PROVIDER) doc.setIn(["stt", "provider"], HERMES_STT_PROVIDER);
      return true;
    },
    0o600,
  );
}

// ---------- http, on the loopback ----------

export interface HttpReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}
export interface HttpCall {
  method: "GET" | "POST" | "DELETE";
  port: number;
  path: string;
  key?: string;
  body?: string;
  signal: AbortSignal;
}
export type Http = (call: HttpCall) => Promise<HttpReply>;
const BODY_KEPT = 8_000_000;

/** One request to 127.0.0.1, without undici's five-minute wait for headers (a long audio turn answers late). */
export const loopbackHttp: Http = (call) =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (call.key) headers["authorization"] = `Bearer ${call.key}`;
    if (call.body !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(call.body));
    }
    const req = httpRequest({ host: "127.0.0.1", port: call.port, path: call.path, method: call.method, headers, signal: call.signal }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= BODY_KEPT) chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(call.body);
  });

/** A port nothing holds on 127.0.0.1 right now (never hermes's own 8642). */
export const freeLoopbackPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" && address.port !== 8642 ? resolve(address.port) : freeLoopbackPort().then(resolve, reject)));
    });
  });

// ---------- the gateway ----------

type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export interface GatewayDeps {
  /** The daemon's hermes home (config.yaml, cache, the Nous sign-in). */
  home: () => string;
  /** The gateway's own lock folder, under the data folder: never the owner's. */
  lockDir: () => string;
  binary: () => string;
  env: () => Readonly<Record<string, string | undefined>>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  spawn?: SpawnFn;
  http?: Http;
  freePort?: () => Promise<number>;
  /** Signals a spawned child's process group. */
  signal?: (child: ChildProcess, signal: "SIGTERM" | "SIGKILL") => void;
  ops?: GatewayOps;
  startMs?: number;
  stopMs?: number;
}

export type GatewayUp = { ok: true; port: number; key: string } | { ok: false; detail: string };

/** A command line a hermes gateway run has, for a stray of ours left by a stopped daemon: by arguments only, never the environment. */
const isOurGatewayCommand = (command: string): boolean => /hermes/.test(command) && /\bgateway\s+run\b/.test(command);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The daemon's own hermes gateway with the API server on, started for audio turns and stopped after the last one. */
export class HermesApiGateway {
  readonly #deps: GatewayDeps;
  #starting: Promise<GatewayUp> | null = null;
  #live: { child: ChildProcess; port: number; key: string; gone: Promise<number | null> } | null = null;

  constructor(deps: GatewayDeps) {
    this.#deps = deps;
  }

  /** The gateway is up, or being brought up. */
  get running(): boolean {
    return this.#live !== null || this.#starting !== null;
  }

  /** The running gateway's port and key, started if none is. Overlapping callers share one start. */
  ensure(): Promise<GatewayUp> {
    if (this.#live && this.#live.child.exitCode === null && this.#live.child.signalCode === null) return Promise.resolve({ ok: true, port: this.#live.port, key: this.#live.key });
    this.#starting ??= this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #start(): Promise<GatewayUp> {
    const d = this.#deps;
    const http = d.http ?? loopbackHttp;
    const home = d.home();
    const lockDir = d.lockDir();
    if (this.#live) await this.#end();
    try {
      mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    } catch {
      return { ok: false, detail: "the audio gateway's lock folder could not be made" };
    }
    // A gateway of ours a stopped daemon left, found by the record in our own lock folder: stopped before a new one starts.
    const stray = await settleGateway({ lockDir, ownHome: home, matches: isOurGatewayCommand, ...(d.ops ? { ops: d.ops } : {}) }).catch(() => null);
    if (stray?.state === "foreign") return { ok: false, detail: `another hermes gateway (pid ${stray.pid}) holds the audio gateway's own lock folder, so it was not started` };
    if (stray?.state === "stuck") return { ok: false, detail: `the audio gateway an earlier run left (pid ${stray.pid}) did not end within ${GATEWAY_STOP_MS / 1000} s of the stop` };
    if (stray?.state === "stopped") d.record({ level: "info", type: "program.gateway", msg: `hermes: stopped an audio gateway (pid ${stray.pid}) an earlier run left` });

    const port = await (d.freePort ?? freeLoopbackPort)();
    const key = randomBytes(24).toString("hex");
    try {
      hermesApiConfig(home, { host: "127.0.0.1", port, key });
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : "the audio gateway's block could not be written into hermes-home/config.yaml" };
    }
    const built = buildChildEnv(d.env());
    const env = { ...built.env, HERMES_HOME: home, HERMES_GATEWAY_LOCK_DIR: lockDir };
    let stderr = "";
    let child: ChildProcess;
    try {
      child = (d.spawn ?? nodeSpawn)(d.binary(), ["gateway", "run", "--quiet"], { cwd: home, env, stdio: ["ignore", "ignore", "pipe"], ...host.ownTree });
    } catch (error) {
      this.#unwrite();
      return { ok: false, detail: `the audio gateway could not be started (${(error as NodeJS.ErrnoException).code ?? "spawn failed"})` };
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-16_000);
    });
    const gone = new Promise<number | null>((resolve) => {
      child.once("error", (error) => {
        stderr += `\n${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`;
        resolve(null);
      });
      child.once("close", (code) => resolve(code));
    });
    this.#live = { child, port, key, gone };
    const give = d.startMs ?? GATEWAY_START_MS;
    const until = Date.now() + give;
    const state: { exited: { code: number | null } | null } = { exited: null };
    void gone.then((code) => {
      state.exited = { code };
    });
    while (Date.now() < until) {
      if (state.exited) break;
      try {
        const ask = new AbortController();
        const timer = setTimeout(() => ask.abort(), 2_000);
        const reply = await http({ method: "GET", port, path: "/health", signal: ask.signal }).finally(() => clearTimeout(timer));
        if (reply.status === 200) {
          d.record({ level: "info", type: "program.gateway", msg: `hermes: started its audio gateway (pid ${child.pid ?? "?"}) on 127.0.0.1:${port}` });
          return { ok: true, port, key };
        }
      } catch {
        /* not listening yet */
      }
      await sleep(250);
    }
    const exited = state.exited;
    const code = exited?.code;
    await this.#end();
    if (exited && (code === 75 || OWNS_HOST.test(stderr))) return { ok: false, detail: "another hermes gateway already owns this host, so the daemon's audio gateway could not start; stop that one (hermes gateway stop) and the next audio turn will" };
    if (exited) return { ok: false, detail: `the audio gateway exited ${code ?? "without a code"} before it answered${stderrTail(stderr) ? `: ${brief(stderrTail(stderr), 300)}` : ""}` };
    return { ok: false, detail: `the audio gateway did not answer within ${Math.round(give / 1000)} s` };
  }

  /** Removes the block (and with it the key) from the home's config; never throws. */
  #unwrite(): void {
    try {
      hermesApiConfig(this.#deps.home(), null);
    } catch {
      /* the next hermesPrepareHome removes it */
    }
  }

  async #end(): Promise<void> {
    const live = this.#live;
    this.#live = null;
    if (live) {
      const send = (signal: "SIGTERM" | "SIGKILL") => {
        try {
          if (this.#deps.signal) this.#deps.signal(live.child, signal);
          else host.endTree(live.child.pid, signal);
        } catch {
          /* already gone */
        }
      };
      send("SIGTERM");
      const stopped = await Promise.race([live.gone.then(() => true), sleep(this.#deps.stopMs ?? GATEWAY_STOP_MS).then(() => false)]);
      if (!stopped) {
        send("SIGKILL");
        await Promise.race([live.gone, sleep(3_000)]);
      }
    }
    this.#unwrite();
  }

  /** Stops the gateway, if one is running, and removes the key from the home's config; says so; never throws. */
  async stop(): Promise<void> {
    if (this.#starting) await this.#starting.catch(() => undefined);
    if (!this.#live) {
      this.#unwrite();
      return;
    }
    const pid = this.#live.child.pid;
    await this.#end();
    this.#deps.record({ level: "info", type: "program.gateway", msg: `hermes: stopped its audio gateway (pid ${pid ?? "?"}) after the last audio turn` });
  }
}

// ---------- the audio ----------

export interface Segment {
  /** The file's number in the request (`n`), its name, and which cut of how many. */
  file: number;
  name: string;
  index: number;
  of: number;
  /** Where the cut starts in the whole recording, and ends, in seconds; the end is null where ffprobe could not read it. */
  startS: number;
  endS: number | null;
  path: string;
  bytes: number;
}

export interface AudioToolDeps {
  run?: (bin: string, args: readonly string[], options: ToolOptions) => Promise<ToolResult>;
  ffmpeg?: string;
  ffprobe?: string;
  home?: string;
}

/** ffprobe's length of an audio file in seconds, or null where it cannot be read (the tool failed or stopped, or it gave no length). */
export async function audioLength(file: string, signal: AbortSignal, tools: AudioToolDeps = {}): Promise<number | null> {
  const run = tools.run ?? runTool;
  const probed = await run(tools.ffprobe ?? FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "json", file], { signal, timeoutMs: 60_000, env: childEnv(tools.home ?? homedir()), cwd: dirname(file), maxStdout: 100_000 });
  if (probed.code !== 0 || probed.stopped) return null;
  try {
    const seconds = Number((JSON.parse(probed.stdout) as { format?: { duration?: unknown } }).format?.duration);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

/**
 * Each audio file as mono 16 kHz mp3 (hermes's API takes wav or mp3 only), cut into segments of at most `AUDIO_SEGMENT_S`, written into
 * `workDir`. ffmpeg here converts and cuts and does nothing else. A file that cannot be converted, or a segment too big for one request,
 * is an error naming it.
 */
export async function prepareAudio(files: AudioRunContext["files"], workDir: string, signal: AbortSignal, tools: AudioToolDeps = {}): Promise<{ segments: Segment[] } | { error: string }> {
  const run = tools.run ?? runTool;
  const env = childEnv(tools.home ?? homedir());
  const segments: Segment[] = [];
  let n = 0;
  for (const file of files) {
    n++;
    const stem = `a${n}`;
    const args = ["-nostdin", "-v", "error", "-y", "-i", file.full, ...AUDIO_MP3_ARGS, "-f", "segment", "-segment_time", String(AUDIO_SEGMENT_S), "-segment_start_number", "1", "-reset_timestamps", "1", join(workDir, `${stem}-%03d.mp3`)];
    const ran = await run(tools.ffmpeg ?? FFMPEG, args, { signal, timeoutMs: 600_000, env, cwd: workDir });
    if (ran.stopped === "aborted" || signal.aborted) return { error: "the request was cancelled" };
    if (ran.code !== 0) {
      const said = ran.stderr.trim().split("\n").filter(Boolean).at(-1) ?? (ran.stopped ? "it did not finish in time" : "no reason");
      return { error: `audio file ${n} (${basename(file.name)}) could not be converted to mp3 (ffmpeg: ${brief(said, 200)})` };
    }
    const made = readdirSync(workDir)
      .filter((name) => new RegExp(`^${stem}-\\d{3}\\.mp3$`).test(name))
      .sort();
    if (!made.length) return { error: `audio file ${n} (${basename(file.name)}) gave no audio when converted (ffmpeg wrote nothing)` };
    let index = 0;
    for (const name of made) {
      const path = join(workDir, name);
      const bytes = statSync(path).size;
      if (bytes > AUDIO_SEGMENT_MAX_BYTES) return { error: `audio file ${n} (${basename(file.name)}) part ${index + 1} is ${bytes} bytes as mp3, over the ${AUDIO_SEGMENT_MAX_BYTES} one request may hold` };
      const length = await audioLength(path, signal, tools);
      const startS = index * AUDIO_SEGMENT_S;
      segments.push({ file: n, name: basename(file.name), index, of: made.length, startS, endS: length === null ? null : Math.round((startS + length) * 10) / 10, path, bytes });
      index++;
    }
  }
  return { segments };
}

// ---------- one turn ----------

export interface ApiTurnDeps {
  gateway: Pick<HermesApiGateway, "ensure">;
  http?: Http;
  tools?: AudioToolDeps;
  now?: () => number;
}

const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const header = (reply: HttpReply, name: string): string => {
  const value = reply.headers[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
};

const parse = (body: string): Record<string, unknown> | null => {
  try {
    return obj(JSON.parse(body));
  } catch {
    return null;
  }
};

/** A session's id as the gateway names it in a reply. */
const SESSION_ID = /^[\w.:-]{1,200}$/;

/** The words of an error reply: the OpenAI envelope's `error.message`, else the body's own start. */
const errorWords = (reply: HttpReply): string => {
  const said = str(obj(parse(reply.body)?.["error"])?.["message"]) || str(parse(reply.body)?.["message"]) || reply.body;
  return brief(said, 300);
};

/** A reply's text: a string, or the text parts of a content list. */
const contentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => str(obj(part)?.["text"])).join("");
};

const addUsage = (total: Usage, usage: Record<string, unknown> | null): Usage => {
  if (!usage) return total;
  const input = num(usage["prompt_tokens"]);
  const output = num(usage["completion_tokens"]);
  const cached = num(obj(usage["prompt_tokens_details"])?.["cached_tokens"]);
  const reasoning = num(obj(usage["completion_tokens_details"])?.["reasoning_tokens"]);
  const plus = (a: number | undefined, b: number | undefined) => (b === undefined ? a : (a ?? 0) + b);
  return {
    ...(plus(total.inputTokens, input) !== undefined ? { inputTokens: plus(total.inputTokens, input)! } : {}),
    ...(plus(total.outputTokens, output) !== undefined ? { outputTokens: plus(total.outputTokens, output)! } : {}),
    ...(plus(total.cachedInputTokens, cached) !== undefined ? { cachedInputTokens: plus(total.cachedInputTokens, cached)! } : {}),
    ...(plus(total.reasoningTokens, reasoning) !== undefined ? { reasoningTokens: plus(total.reasoningTokens, reasoning)! } : {}),
  };
};

/**
 * What a tool call's name or arguments name when it ran a speech-to-text program on this machine (whisper and its ports, vosk, sphinx,
 * wav2vec, sherpa, parakeet, a speech-recognition library, the words speech-to-text, stt, transcribe). Deliberately wide: a flag only
 * keeps a turn from counting toward `hears`, and the reply is returned either way.
 */
export const STT_PROGRAM = /whisper|speech[-_ ]?to[-_ ]?text|speech[-_ ]?recognition|\bstt\b|vosk|sphinx|wav2vec|sherpa|parakeet|\btranscri(?:be|bing|ption)\b/i;

/** The tool calls a session's stored messages hold (names only), those among them that ran a speech-to-text program, or null where the read did not give a list. */
export function toolCallsOf(body: string): { calls: string[]; results: number; stt: string[] } | null {
  const doc = parse(body);
  let list: unknown = doc?.["messages"] ?? doc?.["items"] ?? doc?.["data"];
  if (!Array.isArray(list)) {
    try {
      const raw = JSON.parse(body) as unknown;
      list = Array.isArray(raw) ? raw : null;
    } catch {
      list = null;
    }
  }
  if (!Array.isArray(list)) return null;
  const calls: string[] = [];
  const stt: string[] = [];
  let results = 0;
  for (const message of list) {
    const m = obj(message);
    if (!m) continue;
    if (Array.isArray(m["tool_calls"])) {
      for (const call of m["tool_calls"]) {
        const c = obj(call);
        const name = str(obj(c?.["function"])?.["name"]) || str(c?.["name"]) || "tool";
        calls.push(name);
        const args = obj(c?.["function"])?.["arguments"] ?? c?.["arguments"] ?? c?.["input"];
        if (STT_PROGRAM.test(`${name} ${typeof args === "string" ? args : JSON.stringify(args ?? "")}`)) stt.push(name);
      }
    }
    if (m["role"] === "tool") results++;
  }
  return { calls, results, stt };
}

const clock = (s: number): string => `${Math.round(s * 10) / 10} s`;

/** How a non-200 reply to a chat request ends the turn. */
function failureOf(reply: HttpReply, model: string, now: number): AudioOutcome & { ok: false } {
  const words = errorWords(reply);
  const trace: TraceItem[] = [];
  if (reply.status === 401 || reply.status === 403) return { ok: false, kind: "crash", detail: "the audio gateway refused the daemon's own key", trace };
  if (reply.status === 400 && /audio/i.test(words)) {
    if (/wav or mp3/i.test(words)) return { ok: false, kind: "crash", detail: `hermes would not take the converted audio: ${words}`, trace };
    return { ok: false, kind: "model", detail: `hermes refused the audio for ${model}: ${words}`, trace };
  }
  if (CREDITS_WORDS.test(words)) return { ok: false, kind: "allowance", detail: words || "the plan's usage limit is reached", trace };
  if (reply.status === 402 || reply.status === 429 || LIMIT_WORDS.test(words)) {
    const until = hermesUntil(words, now);
    return { ok: false, kind: "allowance", detail: words || "the plan's usage limit is reached", ...(until ? { until } : {}), trace };
  }
  if (AUTH_WORDS.test(words)) return { ok: false, kind: "auth_required", detail: words || "hermes is not signed in to Nous", trace };
  return { ok: false, kind: "crash", detail: `hermes answered ${reply.status}${words ? `: ${words}` : ""}`, trace };
}

/**
 * One audio turn: each audio file converted and cut, then one request to the gateway per segment, in order, and the replies joined into
 * one text. The trace names each segment with where it starts and ends in the recording, and what tool calls the session stored.
 */
export async function hermesApiTurn(deps: ApiTurnDeps, asked: AudioRunContext): Promise<AudioOutcome> {
  const context = { ...asked, model: asked.model ?? HERMES_AUDIO_DEFAULT_MODEL };
  const http = deps.http ?? loopbackHttp;
  const now = deps.now ?? Date.now;
  const trace: TraceItem[] = [];
  let n = 0;
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (trace.length < TRACE_CAP) trace.push({ n, ...item });
  };
  const cancelled = new AbortController();
  let why: "deadline" | "cancelled" | null = null;
  const stop = (reason: NonNullable<typeof why>) => {
    if (why) return;
    why = reason;
    cancelled.abort();
  };
  const deadlineTimer = setTimeout(() => stop("deadline"), Math.max(0, context.deadlineAt - now()));
  deadlineTimer.unref();
  const cancelTimer = setInterval(() => {
    if (context.cancelled?.()) stop("cancelled");
  }, 1_000);
  cancelTimer.unref();
  /** The session a reply named, removed; with `keep: false` it is said where it wasn't. */
  const forget = async (up: { port: number; key: string }, session: string): Promise<void> => {
    const { keep } = context;
    const name = hermesAdapter.leaves!.name;
    if (!SESSION_ID.test(session)) return keep?.kept.add(session ? copyStays(name, "unclear") : hermesAdapter.leaves!.unsaid!);
    const remove = () => http({ method: "DELETE", port: up.port, path: `/api/sessions/${encodeURIComponent(session)}`, key: up.key, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    if (!keep) return void (await remove());
    const done = await keep.kept.within(remove);
    // Not tried again at a start: this gateway and its key are gone by then.
    if (done === "slow" || !done || done.status < 200 || done.status > 299) keep.kept.add({ ...copyStays(name, "refused"), why: "it couldn't be removed" });
  };
  try {
    const audioFiles = context.files.filter((f) => isAudioFile({ mime: f.mime, name: f.name }));
    const extras = apiExtras(context.files.filter((f) => !isAudioFile({ mime: f.mime, name: f.name })));
    if ("error" in extras) return { ok: false, kind: "invalid", detail: extras.error, trace };
    const prepared = await prepareAudio(audioFiles, context.workDir, cancelled.signal, deps.tools);
    if ("error" in prepared) return { ok: false, kind: "crash", detail: why === "deadline" ? "the turn's time ran out while the audio was being converted" : prepared.error, trace };
    const up = await deps.gateway.ensure();
    if (!up.ok) return { ok: false, kind: "crash", detail: up.detail, trace };
    add({ kind: "status", name: "route", summary: `hermes API server on 127.0.0.1:${up.port}, ${prepared.segments.length} audio part${prepared.segments.length === 1 ? "" : "s"}, model ${context.model}, hermes's default tools` });
    if (extras.images + extras.texts > 0) add({ kind: "status", name: "files", summary: `${extras.images} image${extras.images === 1 ? "" : "s"} and ${extras.texts} text file${extras.texts === 1 ? "" : "s"} carried beside the audio in each request` });

    const texts: string[] = [];
    let usage: Usage = {};
    let model: string | null = null;
    for (const [at, segment] of prepared.segments.entries()) {
      if (why) break;
      const ends = segment.endS === null ? "" : ` to ${clock(segment.endS)}`;
      add({ kind: "status", name: "segment", summary: `file ${segment.file} (${segment.name}) part ${segment.index + 1} of ${segment.of}: ${clock(segment.startS)}${ends}` });
      const where = segment.of > 1 ? `\n\nThis is part ${segment.index + 1} of ${segment.of} of the recording ${segment.name}, from ${clock(segment.startS)}${ends}. Answer for this part.` : "";
      const text = `${context.input}\n\nThe audio file ${segment.name} is attached to this message as audio input.${where}${extras.words}${mediaFilesNote([{ mime: "audio/mpeg", path: segment.name }])}`;
      const data = readFileSync(segment.path).toString("base64");
      const body = JSON.stringify({
        model: context.model,
        provider: "nous",
        stream: false,
        messages: [{ role: "user", content: [{ type: "text", text }, ...extras.parts, { type: "input_audio", input_audio: { data, format: "mp3" } }] }],
      });
      if (Buffer.byteLength(body) > API_BODY_BUDGET) return { ok: false, kind: "invalid", detail: `part ${at + 1} of the audio with the other files is ${Buffer.byteLength(body)} bytes as one request, over the ${API_BODY_BUDGET} the hermes API server takes; send fewer or smaller files beside the audio`, trace };
      let reply: HttpReply;
      try {
        reply = await http({ method: "POST", port: up.port, path: "/v1/chat/completions", key: up.key, body, signal: cancelled.signal });
      } catch (error) {
        // The id comes with the reply alone, so what this request left can't be named to the gateway.
        if (context.keep && hermesAdapter.leaves?.unsaid) context.keep.kept.add(hermesAdapter.leaves.unsaid);
        if (why === "deadline" && texts.length) break;
        if (why) return { ok: false, kind: "crash", detail: why === "cancelled" ? "the request was cancelled" : "the turn's time ran out before hermes answered", trace };
        return { ok: false, kind: "crash", detail: `the audio gateway did not answer (${(error as NodeJS.ErrnoException).code ?? "request failed"})`, trace };
      }
      if (reply.status !== 200) {
        const failed = failureOf(reply, context.model, now());
        if (context.keep) await forget(up, header(reply, "x-hermes-session-id"));
        return { ...failed, trace };
      }
      const doc = parse(reply.body);
      const choice = obj(Array.isArray(doc?.["choices"]) ? (doc!["choices"] as unknown[])[0] : null);
      const words = contentText(obj(choice?.["message"])?.["content"]);
      model = str(doc?.["model"]) || model;
      usage = addUsage(usage, obj(doc?.["usage"]));
      if (!words.trim()) return { ok: false, kind: "crash", detail: `hermes answered part ${at + 1} of ${prepared.segments.length} with no text`, trace };
      texts.push(words);
      add({ kind: "message", name: "reply", bytes: Buffer.byteLength(words) });
      // The session the gateway stored: what tool calls ran in it, and whether one ran a speech-to-text program on the mini, then removed, audio and all.
      const session = header(reply, "x-hermes-session-id");
      if (SESSION_ID.test(session)) {
        const path = `/api/sessions/${encodeURIComponent(session)}`;
        try {
          const stored = await http({ method: "GET", port: up.port, path: `${path}/messages`, key: up.key, signal: AbortSignal.timeout(10_000) });
          const found = stored.status === 200 ? toolCallsOf(stored.body) : null;
          if (found) {
            for (const name of found.calls) add({ kind: "tool_use", name });
            add({ kind: "status", name: "tool_calls", summary: `${found.calls.length} tool call${found.calls.length === 1 ? "" : "s"} in the session's stored messages` });
            // A tool call that ran a speech-to-text program on the mini: the reply stands, but this turn is not evidence that the model heard.
            for (const name of found.stt) add({ kind: "status", name: "stt_flag", ok: false, summary: `the ${name} tool call ran a speech-to-text program on the mini; this turn does not count toward hears` });
          } else add({ kind: "status", name: "tool_calls", summary: `the session's stored messages could not be read (${stored.status})` });
        } catch {
          add({ kind: "status", name: "tool_calls", summary: "the session's stored messages could not be read" });
        }
        await forget(up, session);
      } else {
        add({ kind: "status", name: "tool_calls", summary: "the reply named no session, so its tool calls were not read" });
        if (context.keep) await forget(up, session);
      }
    }
    if (!texts.length) return { ok: false, kind: "crash", detail: why === "cancelled" ? "the request was cancelled" : "the turn's time ran out before hermes answered", trace };
    return { ok: true, text: texts.join("\n\n"), usage, trace, model: model ?? context.model, finish: why === "deadline" ? "deadline" : "stop" };
  } finally {
    clearTimeout(deadlineTimer);
    clearInterval(cancelTimer);
    try {
      for (const name of readdirSync(context.workDir)) if (/^a\d+-\d{3}\.mp3$/.test(name)) rmSync(join(context.workDir, name), { force: true });
    } catch {
      /* the turn's folder is removed whole */
    }
  }
}

/** The route a service gives `runProgramTurn` for hermes. */
export function hermesAudioRoute(deps: ApiTurnDeps & { home: () => string }): AudioRoute {
  return {
    surface: "hermes",
    defaultModel: HERMES_AUDIO_DEFAULT_MODEL,
    modelProblem: (model) => hermesAudioModelProblem(deps.home(), model ?? HERMES_AUDIO_DEFAULT_MODEL),
    fileProblem: (file, model) => apiFileProblem(deps.home(), file, model ?? HERMES_AUDIO_DEFAULT_MODEL),
    run: (context) => hermesApiTurn(deps, context),
  };
}
