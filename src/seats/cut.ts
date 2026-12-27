import { createHash } from "node:crypto";
import { createReadStream, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { FFMPEG, FFPROBE, childEnv, probeArgs, readProbe, runTool } from "../media/tools.ts";

/** Gemini's chat reads a video up to this long whole (the catalog's `cutAboveS`); longer is cut to parts of about this length or less. */
export const CUT_ABOVE_S = 1200;
/** A part longer than this many times the figure (1260 s at 1200), after the cut landed on keyframes, is cut again with one part more. */
export const PART_OVER_RATIO = 1.05;
/** Gemini's per-message file limit: more parts than this are refused. */
export const CUT_PARTS_MAX = 10;

/** How many parts a video of `totalS` seconds is cut into, and each part's planned length; one part where it is not over `aboveS`. */
export function cutPlan(totalS: number, aboveS: number): { parts: number; eachS: number } {
  if (!(totalS > aboveS)) return { parts: 1, eachS: totalS };
  const parts = Math.ceil(totalS / aboveS);
  return { parts, eachS: totalS / parts };
}

/** Seconds as m:ss (minutes past 59 stay minutes: 65:00). */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Seconds as h:mm:ss. */
export function clockHms(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The name a part has in the turn's folder: `<base>.part<i>of<k><ext>`, as the page shows it. */
export function partName(file: string, i: number, k: number): string {
  const ext = extname(file);
  return `${basename(file, ext)}.part${i}of${k}${ext}`;
}

/**
 * The one line that goes into the message before the caller's last user message: which files are one video, where each part
 * starts in it, and its whole length. `names` are the parts' names in order, `starts` their starts in seconds from the video's own.
 */
export function cutLine(video: string, names: readonly string[], starts: readonly number[], totalS: number): string {
  const first = names[0]!;
  const last = names[names.length - 1]!;
  const at = starts.map((s, i) => (i === 0 ? `part 1 starts at ${clock(s)}` : `part ${i + 1} at ${clock(s)}`)).join(", ");
  return `The attached files ${names.length === 2 ? `${first} and ${last}` : `${first} through ${last}`} are one video, ${video}, cut in order: ${at}; it runs ${clockHms(totalS)} in all. Treat them as one video and give times from its start.`;
}

/** A part as cut: its path, bytes and hash, where it starts in the whole video and how long it runs (both as ffprobe read them). */
export interface CutPart {
  file: string;
  bytes: number;
  sha256: string;
  startS: number;
  lengthS: number;
}

export type CutResult =
  /** The video was not cut: not over the figure (`totalS` its length), or its length could not be read (`totalS` null). */
  | { cut: false; totalS: number | null }
  | { cut: true; totalS: number; parts: CutPart[]; ms: number }
  /** The turn is refused before anything opens, in these words (they name "file <n>" the way the other refusals do). */
  | { refused: string };

/** Card x8: gemini takes this many seconds more than its figure of video in one message (a 3,600.02 s file passed its hour). */
export const VIDEO_SECONDS_SLACK = 1;

/** A length in the words the refusal uses: whole hours, whole minutes, else seconds ("1 hour", "90 minutes", "4 seconds"). */
export function lengthWords(seconds: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds >= 3600 && seconds % 3600 === 0) return unit(seconds / 3600, "hour");
  if (seconds >= 60 && seconds % 60 === 0) return unit(seconds / 60, "minute");
  return unit(seconds, "second");
}

/** Card x8: the refusal's sentence where a request's video runs over the site's figure for one message. */
export function videoTotalRefusal(totalS: number, limitS: number): string {
  return `the request's video runs ${clockHms(totalS)}, over gemini's ${lengthWords(limitS)} of video in one message`;
}

export interface CutDeps {
  ffmpeg?: string;
  ffprobe?: string;
  home?: string;
  run?: typeof runTool;
  now?: () => number;
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** ffprobe's length of a file in seconds, or null where it cannot be read (not a video, no length, the tool stopped). */
export async function videoLength(file: string, signal: AbortSignal, deps: CutDeps = {}): Promise<number | null> {
  const run = deps.run ?? runTool;
  const probed = await run(deps.ffprobe ?? FFPROBE, probeArgs(file), { signal, timeoutMs: 60_000, env: childEnv(deps.home ?? homedir()), cwd: dirname(file), maxStdout: 4_000_000 });
  if (probed.code !== 0 || probed.stopped) return null;
  const read = readProbe(probed.stdout);
  return read && read.durationSec > 0 ? read.durationSec : null;
}

/**
 * Cut `file` (the caller's file `n`, in the turn's folder) into parts where it is over `aboveS` seconds. The original stays
 * where it is (the caller removes it); the parts are written beside it. `known` is the file's length where the caller has read it.
 */
export async function cutVideo(input: { file: string; n: number; aboveS: number; signal: AbortSignal; known?: number | null }, deps: CutDeps = {}): Promise<CutResult> {
  const { file, n, aboveS, signal } = input;
  const run = deps.run ?? runTool;
  const now = deps.now ?? Date.now;
  const started = now();
  const env = childEnv(deps.home ?? homedir());
  const dir = dirname(file);
  const ext = extname(file);
  const stem = basename(file, ext);
  const length = (path: string): Promise<number | null> => videoLength(path, signal, deps);
  const totalS = input.known !== undefined ? input.known : await length(file);
  if (signal.aborted) return { refused: `file ${n} was being cut when the request was cancelled` };
  if (totalS === null || totalS <= aboveS) return { cut: false, totalS };
  const overS = aboveS * PART_OVER_RATIO;
  const refuseLong = (planned: number) => `file ${n} runs ${clockHms(totalS)}, over our cap of ${Math.round((CUT_PARTS_MAX * aboveS) / 60)} minutes of video (${CUT_PARTS_MAX} parts of ${Math.round(aboveS / 60)} minutes); it would need ${planned} parts`;
  const first = cutPlan(totalS, aboveS);
  if (first.parts > CUT_PARTS_MAX) return { refused: refuseLong(first.parts) };

  const stale = () => {
    for (const name of readdirSync(dir)) if (name.startsWith(`${stem}.cut`) || name.startsWith(`${stem}.part`)) rmSync(join(dir, name), { force: true });
  };
  let planned = first.parts;
  let widest = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    stale();
    const each = totalS / planned;
    const args = ["-nostdin", "-v", "error", "-y", "-i", file, "-map", "0", "-c", "copy", "-f", "segment", "-segment_time", String(each), "-segment_start_number", "1", "-reset_timestamps", "1", join(dir, `${stem}.cut%d${ext}`)];
    const ran = await run(deps.ffmpeg ?? FFMPEG, args, { signal, timeoutMs: 600_000, env, cwd: dir });
    if (ran.stopped === "aborted" || signal.aborted) {
      stale();
      return { refused: `file ${n} was being cut when the request was cancelled` };
    }
    if (ran.code !== 0) {
      stale();
      const said = ran.stderr.trim().split("\n").filter(Boolean).at(-1) ?? (ran.stopped ? "it did not finish in time" : "no reason");
      return { refused: `file ${n} could not be cut into parts (ffmpeg: ${said.slice(0, 200)})` };
    }
    const made = readdirSync(dir)
      .map((name) => ({ name, at: new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.cut(\\d+)${ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).exec(name) }))
      .filter((m): m is { name: string; at: RegExpExecArray } => m.at !== null)
      .sort((a, b) => Number(a.at[1]) - Number(b.at[1]));
    const k = made.length;
    const files: string[] = [];
    for (const [i, m] of made.entries()) {
      const to = join(dir, partName(file, i + 1, k));
      renameSync(join(dir, m.name), to);
      files.push(to);
    }
    const lengths: number[] = [];
    for (const part of files) {
      const len = await length(part);
      if (signal.aborted) {
        stale();
        return { refused: `file ${n} was being cut when the request was cancelled` };
      }
      if (len === null) {
        stale();
        return { refused: `file ${n} could not be cut into parts (a part could not be read back)` };
      }
      lengths.push(len);
    }
    widest = Math.max(...lengths);
    if (k > CUT_PARTS_MAX) {
      stale();
      return { refused: refuseLong(k) };
    }
    if (widest <= overS && k >= 2) {
      const parts: CutPart[] = [];
      let at = 0;
      for (const [i, part] of files.entries()) {
        parts.push({ file: part, bytes: statSync(part).size, sha256: await sha256Of(part), startS: at, lengthS: lengths[i]! });
        at += lengths[i]!;
      }
      return { cut: true, totalS, parts, ms: now() - started };
    }
    planned += 1;
    if (planned > CUT_PARTS_MAX) break;
  }
  stale();
  return { refused: `file ${n} could not be cut into parts of at most ${clock(overS)}: its keyframes leave a part of ${clock(widest)} (it runs ${clockHms(totalS)}; ${CUT_PARTS_MAX} parts at most)` };
}
