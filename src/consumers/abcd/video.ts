import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Logger } from "../../logging.ts";
import type { Registry } from "../../registry/index.ts";
import { dayKey } from "../../store/index.ts";
import type { RequestDocument } from "../googlong/requests.ts";
import { classifyFailure, childEnv, ytDlpEnv, downloadArgs, FFPROBE, infoArgs, lastErrorLine, MAX_BYTES, probeArgs, readProbe, runTool, stderrTail, YT_DLP, type ToolResult } from "./ytdlp.ts";
import { parseUploadUrl, putFile, UploadError } from "./upload.ts";

/** The owner's figure. Raised only by the owner's words, recorded in the contract. */
export const VIDEO_DAILY_LIMIT = 20;
/** One download at a time (the queue in `handle` is built for it); the heartbeat's `limits.downloadTotal` reads this, basis "rule" (card K1). */
export const VIDEO_CONCURRENT = 1;
/** Starts at least this far apart. */
export const VIDEO_MIN_GAP_MS = 120_000;
/** Local time, [from, to): no download starts, and none waits into it. */
export const VIDEO_QUIET = { from: { h: 4, m: 15 }, to: { h: 5, m: 30 } } as const;
export const DEFAULT_MAX_DURATION_SEC = 3600;
export const MAX_DURATION_SEC = 10_800;
export const VIDEO_DEFAULT_DEADLINE_MS = 60 * 60_000;
const BUDGET_SLACK_MS = 5_000;

/** Counter rows in `daily_counters` (no new table): this route's downloads today, and YouTube's stop today. */
export const DOWNLOADS_KEY = "video:abcd";
export const SITE_STOP_KEY = "video:youtube";
/** The challenge row's profile: there is no browser profile, so a plain name for where it came from. */
export const CHALLENGE_PROFILE = "abcd-video";

export type VideoErrorCode = "invalid" | "not_found" | "too_long" | "too_large" | "challenge" | "rate_limited" | "upload_failed" | "unavailable" | "timeout";

export interface VideoSuccessEnvelope {
  ok: true;
  route: "video";
  video: {
    bytes: number;
    sha256: string;
    container: "mp4";
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    videoCodec: string;
    audioCodec: string;
    source: { site: "youtube"; id: string; title: string };
    startedAt: string;
    uploadedAt: string;
  };
}

export interface VideoErrorEnvelope {
  ok: false;
  route: "video";
  error: {
    code: VideoErrorCode;
    message: string;
    /**
     * `kind` names the cause where a code has several (`rate_limited`: `day` or `site`). `reason` is yt-dlp's own last
     * `ERROR:` line, with every URL and path taken out, on an answer that follows a failed yt-dlp run.
     */
    detail?: { kind?: string; reason?: string };
    retryAfterSec?: number;
  };
}

export type VideoEnvelope = VideoSuccessEnvelope | VideoErrorEnvelope;

function fail(code: VideoErrorCode, message: string, extra: { kind?: string; reason?: string | null; retryAfterSec?: number } = {}): VideoErrorEnvelope {
  return {
    ok: false,
    route: "video",
    error: {
      code,
      message,
      ...(extra.kind || extra.reason ? { detail: { ...(extra.kind ? { kind: extra.kind } : {}), ...(extra.reason ? { reason: extra.reason } : {}) } } : {}),
      ...(extra.retryAfterSec !== undefined ? { retryAfterSec: Math.max(1, Math.round(extra.retryAfterSec)) } : {}),
    },
  };
}

const NOT_HELD = new WeakSet<object>();
export const refusedForHold = (envelope: VideoEnvelope): boolean => NOT_HELD.has(envelope);
function notHeld(): VideoErrorEnvelope {
  const envelope = fail("unavailable", "another node downloads videos now; ask again shortly", { retryAfterSec: 120 });
  NOT_HELD.add(envelope);
  return envelope;
}

/** Local-clock minutes into the day. */
function minutesOf(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

export function inQuietWindow(at: Date): boolean {
  const m = minutesOf(at);
  return m >= VIDEO_QUIET.from.h * 60 + VIDEO_QUIET.from.m && m < VIDEO_QUIET.to.h * 60 + VIDEO_QUIET.to.m;
}

/** Seconds to the next local midnight, which is when a stop or a day's count ends. */
export function secondsToMidnight(at: Date): number {
  const next = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
  return Math.max(1, Math.ceil((next.getTime() - at.getTime()) / 1000));
}

export interface ParsedVideoRequest {
  /** The one watch URL yt-dlp is given: the canonical form, with every other parameter dropped. */
  watchUrl: string;
  videoId: string;
  uploadUrl: URL;
  maxHeight: number;
  maxDurationSec: number;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** §2: `youtube.com/watch?v=`, `youtu.be/` and `youtube.com/shorts/`; anything else (a playlist, a channel) is not a video link. */
export function videoIdFrom(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  let id: string | null = null;
  if (host === "youtu.be") id = segments.length === 1 ? (segments[0] ?? null) : null;
  else if (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") {
    if (segments.length === 1 && segments[0] === "watch") id = url.searchParams.get("v");
    else if (segments.length === 2 && segments[0] === "shorts") id = segments[1] ?? null;
  }
  return id !== null && VIDEO_ID.test(id) ? id : null;
}

export function parseVideoBody(body: Record<string, unknown>, allowInsecureUpload = false): ParsedVideoRequest | VideoErrorEnvelope {
  const videoId = videoIdFrom(body["url"]);
  if (videoId === null) return fail("invalid", "url must be one YouTube video link: youtube.com/watch?v=…, youtu.be/… or youtube.com/shorts/…");
  const uploadUrl = parseUploadUrl(body["uploadUrl"], allowInsecureUpload);
  if (uploadUrl === null) return fail("invalid", "uploadUrl must be a signed https URL on Google's storage host");
  const height = body["maxHeight"] ?? 1080;
  if (typeof height !== "number" || !Number.isInteger(height) || height < 360 || height > 1080) return fail("invalid", "maxHeight must be a whole number from 360 to 1080");
  const duration = body["maxDurationSec"] ?? DEFAULT_MAX_DURATION_SEC;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SEC) {
    return fail("invalid", `maxDurationSec must be a number above 0 and at most ${MAX_DURATION_SEC}`);
  }
  return { watchUrl: `https://www.youtube.com/watch?v=${videoId}`, videoId, uploadUrl, maxHeight: height, maxDurationSec: duration };
}

export interface VideoHealth {
  limitPerDay: number;
  usedToday: number;
  minGapSec: number;
  /** YouTube is stopped until local midnight (a check was met today). */
  youtubeStopped: boolean;
  quietNow: boolean;
}

export interface VideoRoute {
  handle(document: RequestDocument, signal: AbortSignal): Promise<VideoEnvelope>;
  health(): VideoHealth;
  /**
   * Remove job folders left by a daemon that stopped mid-job. Called once, when the daemon starts, before any job can
   * be running: nothing on the mini outlives a job, and a restart is the one way a job's own cleanup does not run.
   */
  sweep(): Promise<number>;
  /** Card R1 (contract multi-node §11.5): the last start another node recorded, taken at a hold's takeover so the 120 s gap holds across nodes. Never moves it back. */
  seedLastStart(at: number): void;
  busy(): boolean;
}

/** Every job folder is named so, and only such folders are ever removed: an id can never name the folder above it. */
const JOB_PREFIX = "job_";
export function jobFolderName(id: string): string {
  return `${JOB_PREFIX}${id.replace(/[^\w-]/g, "_").slice(0, 80)}`;
}

export interface VideoDeps {
  registry: Pick<Registry, "store" | "record" | "raiseChallenge">;
  logger: Logger;
  elsewhere?: () => boolean;
  /** The folder working files go in, one subfolder a job. */
  workDir: string;
  ytDlp?: string;
  ffprobe?: string;
  home?: string;
  /** A test's own server on 127.0.0.1 is not a Google host. */
  allowInsecureUpload?: boolean;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  run?: typeof runTool;
  put?: typeof putFile;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function videoBudgetMs(document: Pick<RequestDocument, "deadlineAt">, now = Date.now()): number {
  const deadline = document.deadlineAt ? Date.parse(document.deadlineAt) : NaN;
  const until = Number.isFinite(deadline) ? deadline : now + VIDEO_DEFAULT_DEADLINE_MS;
  return Math.max(until - now, 0) + BUDGET_SLACK_MS;
}

export function makeVideoRoute(deps: VideoDeps): VideoRoute {
  const { registry, logger } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? wait;
  const run = deps.run ?? runTool;
  const put = deps.put ?? putFile;
  const ytDlp = deps.ytDlp ?? YT_DLP;
  const ffprobe = deps.ffprobe ?? FFPROBE;
  const home = deps.home ?? homedir();
  const env = childEnv(home);
  // yt-dlp alone gets the longer PATH on Linux (card A2: a deno installed by mise); ffprobe keeps `env`.
  const ytEnv = ytDlpEnv(home);

  /** One at a time, in the order they were claimed. The tail is the last waiter's gate. */
  let tail: Promise<void> = Promise.resolve();
  let lastStart: number | null | undefined;

  const today = () => dayKey(now());
  const used = () => registry.store.counters(DOWNLOADS_KEY, today()).sessions_today;
  const stopped = () => registry.store.counters(SITE_STOP_KEY, today()).interstitials_today > 0;

  /** The three refusals that fetch nothing and count nothing, in the order they are read. */
  function gates(): VideoErrorEnvelope | null {
    const at = new Date(now());
    if (inQuietWindow(at)) {
      return fail("unavailable", "the mini does not start a download between 04:15 and 05:30; ask again after 05:30", {
        kind: "quiet",
        retryAfterSec: Math.max(1, (VIDEO_QUIET.to.h * 60 + VIDEO_QUIET.to.m - minutesOf(at)) * 60),
      });
    }
    if (stopped()) {
      return fail("rate_limited", "YouTube is stopped for today after a check; the mini tries again after local midnight", {
        kind: "site",
        retryAfterSec: secondsToMidnight(at),
      });
    }
    if (used() >= VIDEO_DAILY_LIMIT) {
      return fail("rate_limited", `${VIDEO_DAILY_LIMIT} downloads have been made today; the count restarts at local midnight`, {
        kind: "day",
        retryAfterSec: secondsToMidnight(at),
      });
    }
    return null;
  }

  function startFromEvents(): number | null {
    const row = registry.store.queryEvents({ type: "video.started", limit: 1 })[0];
    const at = row ? Date.parse(row.at) : null;
    return at !== null && Number.isFinite(at) ? at : null;
  }

  async function lastStartAt(): Promise<number | null> {
    if (lastStart === undefined) lastStart = startFromEvents();
    return lastStart;
  }

  const say = (document: RequestDocument, msg: string, level: "info" | "warn" = "info") =>
    logger[level]({ consumer: "abcd", route: "video", request: document.id }, msg);

  /** A check from YouTube: the day's stop is written before anything else, and the owner is told where the owner looks. */
  function stopForToday(document: RequestDocument, reason: string | null = null): VideoErrorEnvelope {
    registry.store.increment(SITE_STOP_KEY, "interstitials_today", 1, today());
    try {
      registry.raiseChallenge({
        profile: CHALLENGE_PROFILE,
        kind: "captcha",
        url: "https://www.youtube.com/",
        reason: "YouTube asked the download client to confirm it is not a bot; downloads from YouTube are stopped until local midnight",
        during: "session",
      });
    } catch (error) {
      logger.error({ consumer: "abcd", request: document.id, err: (error as Error).message }, "the video challenge could not be recorded");
    }
    registry.record({ level: "warn", type: "video.challenge", msg: `video request ${document.id}: YouTube put a check in front of the video; YouTube is stopped until local midnight, and nothing retries` });
    return fail("challenge", "YouTube asked the client to confirm it is not a bot; nothing passes it, and YouTube is stopped until local midnight", {
      reason,
      retryAfterSec: secondsToMidnight(new Date(now())),
    });
  }

  function failedTool(document: RequestDocument, what: string, result: ToolResult): VideoErrorEnvelope {
    if (result.stopped) return fail("timeout", `the ${what} did not finish inside the request's deadline`);
    const kind = classifyFailure(result.stderr);
    const reason = lastErrorLine(result.stderr);
    if (kind === "challenge") return stopForToday(document, reason);
    if (kind === "not_found") return fail("not_found", "the video is removed, private, members-only, age-restricted or not available here; no sign-in is used to reach it", { reason });
    return fail("unavailable", `the ${what} failed and nothing was uploaded`, { kind: "download_failed", reason });
  }

  /**
   * A non-zero exit from yt-dlp says why in its own last lines, and the exit code alone said nothing (the first live
   * request, 5 December 2026). The last six lines go in the log, with every URL and path taken out and the whole cut to
   * 600 characters; the answer carries the last `ERROR:` line the same way.
   */
  function noteExit(document: RequestDocument, what: string, result: ToolResult): void {
    if (result.code === 0 || result.stopped) return;
    logger.warn({ consumer: "abcd", route: "video", request: document.id, what, exit: result.code, stderr: stderrTail(result.stderr) }, `yt-dlp ${what} exited non-zero`);
  }

  async function job(document: RequestDocument, request: ParsedVideoRequest, signal: AbortSignal): Promise<VideoEnvelope> {
    const dir = join(deps.workDir, jobFolderName(document.id));
    const startedAt = new Date(now()).toISOString();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      // 1. What the page says, before any byte of the video: a long video is refused here (§2 `too_long`).
      const info = await run(ytDlp, infoArgs(request.watchUrl), { signal, timeoutMs: 180_000, env: ytEnv, cwd: dir });
      noteExit(document, "page read", info);
      if (info.code !== 0 || info.stopped) return failedTool(document, "page read", info);
      let page: Record<string, unknown>;
      try {
        page = JSON.parse(info.stdout) as Record<string, unknown>;
      } catch {
        return fail("unavailable", "the page read did not come back as a video's description", { kind: "download_failed" });
      }
      if (page["_type"] === "playlist" || page["is_live"] === true || page["live_status"] === "is_live" || page["live_status"] === "is_upcoming") {
        return fail("invalid", "the link is a playlist or a live stream, not one finished video");
      }
      const reported = typeof page["duration"] === "number" ? page["duration"] : NaN;
      if (!Number.isFinite(reported)) return fail("invalid", "the page gave no length for the video, so it is not one finished video");
      if (reported > request.maxDurationSec) return fail("too_long", `the video is ${Math.round(reported)} s long and the request allows ${request.maxDurationSec} s`);
      const title = typeof page["title"] === "string" ? page["title"].slice(0, 300) : "";
      const videoId = typeof page["id"] === "string" && VIDEO_ID.test(page["id"]) ? page["id"] : request.videoId;

      // 2. The download: best avc1 and mp4a at or under the height, else the best at or under it, always into mp4.
      const got = await run(ytDlp, downloadArgs({ url: request.watchUrl, maxHeight: request.maxHeight, outputTemplate: join(dir, "video.%(ext)s") }), {
        signal,
        timeoutMs: 3 * 3_600_000,
        env: ytEnv,
        cwd: dir,
        maxStdout: 1_000_000,
      });
      noteExit(document, "download", got);
      const names = (await readdir(dir)).filter((n) => n.startsWith("video."));
      if (got.stopped) return fail("timeout", "the download did not finish inside the request's deadline");
      if (got.code !== 0 && !names.includes("video.mp4")) return failedTool(document, "download", got);
      if (!names.includes("video.mp4")) {
        if (/larger than|max-filesize/i.test(`${got.stderr}\n${got.stdout}`)) return fail("too_large", "the video is larger than 4 GiB and was not kept");
        return fail("unavailable", "the download left no mp4 and nothing was uploaded", { kind: "download_failed" });
      }
      const file = join(dir, "video.mp4");
      const bytes = (await stat(file)).size;
      if (bytes > MAX_BYTES) return fail("too_large", "the video is larger than 4 GiB and was not uploaded");
      if (bytes === 0) return fail("unavailable", "the download was empty and nothing was uploaded", { kind: "download_failed" });

      // 3. What the file is, from the file: ffprobe's reading, and its hash.
      const probed = await run(ffprobe, probeArgs(file), { signal, timeoutMs: 120_000, env, cwd: dir, maxStdout: 4_000_000 });
      if (probed.stopped) return fail("timeout", "the file could not be read inside the request's deadline");
      const facts = probed.code === 0 ? readProbe(probed.stdout) : null;
      if (!facts) return fail("unavailable", "the downloaded file could not be read as a video and nothing was uploaded", { kind: "download_failed" });
      const sha256 = await new Promise<string>((resolve, reject) => {
        const hash = createHash("sha256");
        createReadStream(file)
          .on("data", (chunk) => hash.update(chunk))
          .once("end", () => resolve(hash.digest("hex")))
          .once("error", reject);
      });

      // 4. One PUT, content-type video/mp4, the file streamed. The URL goes no further than this call.
      try {
        await put(request.uploadUrl, file, bytes, { signal, timeoutMs: 3 * 3_600_000 });
      } catch (error) {
        if (signal.aborted) return fail("timeout", "the upload did not finish inside the request's deadline");
        const why = error instanceof UploadError ? error.message : "the upload failed";
        return fail("upload_failed", `${why}; the working file was removed`);
      }
      const uploadedAt = new Date(now()).toISOString();
      registry.record({ level: "info", type: "video.uploaded", msg: `video request ${document.id}: ${bytes} bytes uploaded` });
      return {
        ok: true,
        route: "video",
        video: {
          bytes,
          sha256,
          container: "mp4",
          durationSec: facts.durationSec || Math.round(reported * 10) / 10,
          width: facts.width,
          height: facts.height,
          fps: facts.fps,
          videoCodec: facts.videoCodec,
          audioCodec: facts.audioCodec,
          source: { site: "youtube", id: videoId, title },
          startedAt,
          uploadedAt,
        },
      };
    } finally {
      // Whichever way the job ended: nothing on the mini outlives it (§3).
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const route: Omit<VideoRoute, "busy"> = {
    seedLastStart(at: number): void {
      if (lastStart === undefined) lastStart = startFromEvents();
      if (Number.isFinite(at) && (lastStart === null || at > lastStart)) lastStart = at;
    },

    async sweep(): Promise<number> {
      const names = (await readdir(deps.workDir).catch(() => [])).filter((n) => n.startsWith(JOB_PREFIX));
      for (const name of names) await rm(join(deps.workDir, name), { recursive: true, force: true }).catch(() => undefined);
      if (names.length > 0) registry.record({ level: "warn", type: "video.swept", msg: `video requests: removed ${names.length} job folder(s) left by a daemon that stopped mid-job` });
      return names.length;
    },

    health(): VideoHealth {
      return { limitPerDay: VIDEO_DAILY_LIMIT, usedToday: used(), minGapSec: VIDEO_MIN_GAP_MS / 1000, youtubeStopped: stopped(), quietNow: inQuietWindow(new Date(now())) };
    },

    async handle(document, signal): Promise<VideoEnvelope> {
      const request = parseVideoBody(document.body, deps.allowInsecureUpload ?? false);
      if ("ok" in request) return request;
      if (deps.elsewhere?.()) return notHeld();
      const early = gates();
      if (early) return early;

      // The queue: one job at a time, in claim order. Giving up a place still waits for the one ahead to finish.
      const before = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => (release = resolve));
      let held = false;
      try {
        try {
          await Promise.race([before, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }))]);
        } catch {
          // Not holding the place: the next waiter still has to wait for the one that is running.
          void before.then(release);
          return fail("timeout", "the video was still waiting for the one before it when the request's deadline came");
        }
        held = true;

        // The gap, and the gates again each time round: a stop, a full day or the quiet window can arrive while it waits.
        for (;;) {
          // Card V3: read last before the start; from here to the count below nothing waits but the last start's own reading.
          if (deps.elsewhere?.()) return notHeld();
          const refused = gates();
          if (refused) return refused;
          const last = await lastStartAt();
          const sinceLast = last === null ? Infinity : now() - last;
          if (sinceLast >= VIDEO_MIN_GAP_MS) break;
          try {
            await sleep(VIDEO_MIN_GAP_MS - sinceLast, signal);
          } catch {
            return fail("timeout", "the video was still waiting for its turn when the request's deadline came");
          }
        }

        // Counted now, before anything is fetched, and a failed download stays counted.
        registry.store.increment(DOWNLOADS_KEY, "sessions_today", 1, today());
        lastStart = now();
        registry.record({ level: "info", type: "video.started", msg: `video request ${document.id}: started (youtube ${request.videoId}), ${used()} of ${VIDEO_DAILY_LIMIT} today` });
        say(document, "video started");
        try {
          return await job(document, request, signal);
        } catch (error) {
          if (signal.aborted) return fail("timeout", "the video did not finish inside the request's deadline");
          say(document, `video job failed unexpectedly: ${(error as Error).name}`, "warn");
          return fail("unavailable", "the download failed and nothing was uploaded", { kind: "download_failed" });
        }
      } finally {
        if (held) release();
      }
    },
  };
  let handling = 0;
  return {
    ...route,
    busy: () => handling > 0,
    async handle(document, signal) {
      handling += 1;
      try {
        return await route.handle(document, signal);
      } finally {
        handling -= 1;
      }
    },
  };
}
