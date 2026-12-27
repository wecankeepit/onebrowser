import { host } from "../host/index.ts";
import { guardedSpawn as spawn } from "../spawn-guard.ts";

export function toolPath(platform: NodeJS.Platform, name: "ffmpeg" | "ffprobe" | "yt-dlp"): string {
  if (name === "yt-dlp") return platform === "darwin" ? "/opt/homebrew/bin/yt-dlp" : "/usr/bin/yt-dlp";
  return platform === "darwin" ? `/opt/homebrew/bin/${name}` : name;
}
export const YT_DLP = toolPath(process.platform, "yt-dlp");
export const FFPROBE = toolPath(process.platform, "ffprobe");
export const FFMPEG = toolPath(process.platform, "ffmpeg");

/**
 * The environment a child gets, written out rather than inherited: the daemon's own holds keys exported in the
 * owner's shell, and a download needs none of them.
 */
export function childEnv(home: string): Record<string, string> {
  return { PATH: SYSTEM_PATH, HOME: home, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" };
}

const SYSTEM_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

/**
 * yt-dlp's environment (card A2): `childEnv`, and on Linux only the user's own `~/.local/bin` after the system folders, so that a JavaScript
 * runtime linked there for the daemon's user (deno, which yt-dlp looks up by name on PATH) is found, and nothing there can shadow a system
 * tool. (mise's shims folder is not used: mise calls deno "installed but not activated", so its shim cannot be relied on; deno is a plain
 * link in `~/.local/bin` to the full path of the installed version.) On the Mac it is `childEnv` byte for byte. The same four keys either way: nothing else of the daemon's
 * environment. Only yt-dlp is given it (ffprobe, ffmpeg, the seats' cuts and the other programs keep `childEnv`): they need no such runtime.
 */
export function ytDlpEnv(home: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env = childEnv(home);
  if (platform === "darwin") return env;
  env["PATH"] = `${SYSTEM_PATH}:${home}/.local/bin`;
  return env;
}

export function probeArgs(file: string): string[] {
  return ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file];
}

export interface ToolResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The call was stopped because the signal fired or its own time ran out. */
  stopped: "aborted" | "timeout" | null;
  /** More output than `maxStdout` came; the rest was dropped, so what is here is not whole. */
  truncated: boolean;
}

export interface ToolOptions {
  signal: AbortSignal;
  timeoutMs: number;
  /** The most standard output kept; yt-dlp's page JSON is some hundreds of kilobytes. */
  maxStdout?: number;
  env: Record<string, string>;
  cwd: string;
}

const STDERR_KEPT = 16_000;

/**
 * Run one tool to its end, or stop it. The child leads its own process group, so stopping it stops ffmpeg under yt-dlp
 * too, and nothing is left running against a file that is about to be removed.
 */
export function runTool(bin: string, args: readonly string[], options: ToolOptions): Promise<ToolResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], ...host.ownTree });
    const out: Buffer[] = [];
    let outSize = 0;
    let truncated = false;
    let stderr = "";
    let stopped: ToolResult["stopped"] = null;
    const cap = options.maxStdout ?? 16_000_000;

    const stop = (why: NonNullable<ToolResult["stopped"]>) => {
      if (stopped) return;
      stopped = why;
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        const send = () => {
          host.endTree(child.pid, signal);
        };
        if (signal === "SIGTERM") send();
        else setTimeout(send, 3_000).unref();
      }
    };
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    timer.unref();
    const onAbort = () => stop("aborted");
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (outSize + chunk.length > cap) {
        truncated = true;
        return;
      }
      outSize += chunk.length;
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEPT);
    });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr, stopped, truncated });
    };
    child.once("error", (error) => {
      stderr += `\n${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`;
      finish(null);
    });
    child.once("close", (code) => finish(code));
  });
}

/** ffprobe's codec names, in the words §2's answer uses. */
export function codecWord(name: string | undefined, kind: "video" | "audio"): string {
  if (!name) return "";
  const map: Record<string, string> =
    kind === "video" ? { h264: "avc1", av1: "av01", vp9: "vp9", hevc: "hvc1" } : { aac: "mp4a", opus: "opus", vorbis: "vorbis", mp3: "mp3" };
  return map[name] ?? name;
}

export interface Probed {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string;
}

/** ffprobe's JSON for one file, read into the answer's fields; null where the file has no video stream. */
export function readProbe(json: string): Probed | null {
  let parsed: { streams?: Array<Record<string, unknown>>; format?: Record<string, unknown> };
  try {
    parsed = JSON.parse(json) as typeof parsed;
  } catch {
    return null;
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s["codec_type"] === "video");
  if (!video) return null;
  const audio = streams.find((s) => s["codec_type"] === "audio");
  const num = (value: unknown): number => (typeof value === "string" || typeof value === "number" ? Number(value) : NaN);
  const [n, d] = String(video["avg_frame_rate"] ?? video["r_frame_rate"] ?? "0/1").split("/").map(Number);
  const fps = d ? Math.round(((n ?? 0) / d) * 100) / 100 : 0;
  const duration = num(parsed.format?.["duration"]);
  return {
    durationSec: Number.isFinite(duration) ? Math.round(duration * 10) / 10 : 0,
    width: num(video["width"]) || 0,
    height: num(video["height"]) || 0,
    fps,
    videoCodec: codecWord(video["codec_name"] as string | undefined, "video"),
    audioCodec: codecWord(audio?.["codec_name"] as string | undefined, "audio"),
  };
}
