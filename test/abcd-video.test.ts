import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { dayKey, Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { budgetForDocument, makeHandler, startConsumers, type StartedConsumers } from "../src/consumers/googlong/index.ts";
import type { GooglongSeats } from "../src/consumers/googlong/seat.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import {
  CHALLENGE_PROFILE,
  DOWNLOADS_KEY,
  inQuietWindow,
  jobFolderName,
  makeVideoRoute,
  parseVideoBody,
  secondsToMidnight,
  SITE_STOP_KEY,
  videoBudgetMs,
  videoIdFrom,
  VIDEO_DAILY_LIMIT,
  VIDEO_MIN_GAP_MS,
  type VideoEnvelope,
} from "../src/consumers/abcd/video.ts";
import { childEnv, ytDlpEnv, classifyFailure, downloadArgs, formatSelector, infoArgs, lastErrorLine, probeArgs, readProbe, redact, stderrTail } from "../src/consumers/abcd/ytdlp.ts";
import { parseUploadUrl } from "../src/consumers/abcd/upload.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();

/** The two secrets of an upload URL's shape: if either shows up anywhere but the PUT itself, it leaked. */
const URL_PATH = "/abcd-bucket/users/UID-SENTINEL/uploads/link_run1.mp4";
const URL_QUERY = "X-Goog-Signature=SIGNATURE-SENTINEL";

const WATCH = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const tidy: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of tidy.splice(0).reverse()) await fn();
});

const FAKE_YTDLP = `#!${process.execPath}
const fs = require("fs"), path = require("path");
const dir = __dirname;
const sc = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "argv.jsonl"), JSON.stringify({ bin: "yt-dlp", args, env: Object.keys(process.env).sort() }) + "\\n");
const log = (w) => fs.appendFileSync(path.join(dir, "events.log"), w + " " + Date.now() + "\\n");
if (args.includes("--dump-single-json")) {
  if (sc.infoFail) { process.stderr.write(sc.infoFail); process.exit(1); }
  process.stdout.write(JSON.stringify(sc.info));
  process.exit(0);
}
log("start");
if (sc.downloadFail) { process.stderr.write(sc.downloadFail); log("end"); process.exit(1); }
const out = args[args.indexOf("-o") + 1].replace("%(ext)s", "mp4");
setTimeout(() => {
  if (sc.noFile) { process.stderr.write(sc.noFile); log("end"); process.exit(0); }
  if (sc.sparse) { fs.closeSync(fs.openSync(out, "w")); fs.truncateSync(out, sc.sparse); }
  else fs.writeFileSync(out, Buffer.alloc(sc.bytes || 1000, 7));
  log("end");
  process.exit(0);
}, sc.delayMs || 0);
`;

const FAKE_FFPROBE = `#!${process.execPath}
const fs = require("fs"), path = require("path");
const dir = __dirname;
const sc = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
fs.appendFileSync(path.join(dir, "argv.jsonl"), JSON.stringify({ bin: "ffprobe", args: process.argv.slice(2) }) + "\\n");
if (sc.probeFail) process.exit(1);
process.stdout.write(JSON.stringify(sc.probe));
`;

const INFO = { id: "dQw4w9WgXcQ", title: "A short film", duration: 210.4, _type: "video", is_live: false };
const PROBE = {
  streams: [
    { codec_type: "video", codec_name: "h264", width: 1280, height: 720, avg_frame_rate: "30000/1001" },
    { codec_type: "audio", codec_name: "aac" },
  ],
  format: { duration: "210.5" },
};

interface Scenario {
  info?: Record<string, unknown>;
  infoFail?: string;
  downloadFail?: string;
  noFile?: string;
  sparse?: number;
  bytes?: number;
  delayMs?: number;
  probe?: unknown;
  probeFail?: boolean;
}

/** A recording upload server on 127.0.0.1: what it was sent, and what it answers. */
async function uploadServer() {
  const seen: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; bytes: number; sha256: string }> = [];
  const state = { status: 200 };
  const server = http.createServer((request, response) => {
    const hash = createHash("sha256");
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      hash.update(chunk);
    });
    request.on("end", () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, bytes, sha256: hash.digest("hex") });
      response.statusCode = state.status;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  tidy.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as AddressInfo).port;
  return { seen, state, port, url: `http://127.0.0.1:${port}${URL_PATH}?${URL_QUERY}` };
}

function registryFor(consumers?: Record<string, unknown>) {
  const doc = baseConfig() as Record<string, unknown>;
  if (consumers) doc["consumers"] = consumers;
  const config = parseConfig(yaml(doc));
  const registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  return { config, registry };
}

const doc = (body: Record<string, unknown>, id = "video_run1", over: Partial<RequestDocument> = {}): RequestDocument => ({
  id,
  route: "video",
  body,
  status: "working",
  createdAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...over,
});

async function rig(options: { start?: Date; scenario?: Scenario } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "abcd-video-"));
  tidy.push(() => rm(dir, { recursive: true, force: true }));
  const tools = join(dir, "tools");
  const workDir = join(dir, "work");
  await mkdir(tools);
  await mkdir(workDir);
  const ytDlp = join(tools, "yt-dlp");
  const ffprobe = join(tools, "ffprobe");
  await writeFile(ytDlp, FAKE_YTDLP, { mode: 0o755 });
  await writeFile(ffprobe, FAKE_FFPROBE, { mode: 0o755 });
  await chmod(ytDlp, 0o755);
  await chmod(ffprobe, 0o755);
  const scenario = async (more: Scenario) => writeFile(join(tools, "scenario.json"), JSON.stringify({ info: INFO, probe: PROBE, ...more }));
  await scenario(options.scenario ?? {});

  const server = await uploadServer();
  const { registry } = registryFor();
  const lines: string[] = [];
  const logger = pino({ level: "trace" }, { write: (line: string) => void lines.push(line) });
  const clock = { t: (options.start ?? new Date(2026, 11, 5, 10, 0, 0)).getTime(), sleeps: [] as number[] };
  const route = makeVideoRoute({
    registry,
    logger,
    workDir,
    ytDlp,
    ffprobe,
    home: dir,
    allowInsecureUpload: true,
    now: () => clock.t,
    sleep: async (ms) => {
      clock.sleeps.push(ms);
      clock.t += ms;
    },
  });
  const body = (more: Record<string, unknown> = {}) => ({ url: WATCH, uploadUrl: server.url, ...more });
  const calls = async () =>
    (await readFile(join(tools, "argv.jsonl"), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { bin: string; args: string[]; env?: string[] });
  /** Everything a log, an event, a challenge row or a call could have written, as one string. */
  const everything = async () =>
    [lines.join("\n"), JSON.stringify(registry.store.queryEvents({ limit: 500 })), JSON.stringify(registry.store.openChallenges(CHALLENGE_PROFILE)), JSON.stringify(await calls())].join("\n");
  const work = () => readdir(workDir);
  const run = (b: Record<string, unknown> = body(), id = "video_run1", signal: AbortSignal = new AbortController().signal) => route.handle(doc(b, id), signal);
  return { dir, tools, workDir, registry, route, server, clock, lines, scenario, body, calls, everything, work, run };
}

const ok = (e: VideoEnvelope) => (e.ok ? e.video : (() => { throw new Error(`expected ok, got ${JSON.stringify(e)}`); })());
const err = (e: VideoEnvelope) => (!e.ok ? e.error : (() => { throw new Error("expected an error"); })());

describe("what a request may ask", () => {
  it("takes only a YouTube watch, youtu.be or shorts link, and says which video it is", () => {
    expect(videoIdFrom("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(videoIdFrom("https://youtube.com/watch?v=dQw4w9WgXcQ&t=30s&list=PLxyz")).toBe("dQw4w9WgXcQ");
    expect(videoIdFrom("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(videoIdFrom("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe("dQw4w9WgXcQ");
    expect(videoIdFrom("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    for (const bad of [
      "https://www.youtube.com/playlist?list=PLxyz",
      "https://www.youtube.com/@somechannel",
      "https://www.youtube.com/channel/UC1234567890123456789012",
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?list=PLxyz",
      "https://www.youtube.com/watch?v=short",
      "https://vimeo.com/12345678",
      "https://evil.example/watch?v=dQw4w9WgXcQ",
      "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://user:pw@www.youtube.com/watch?v=dQw4w9WgXcQ",
      "not a url",
      "",
      42,
      null,
    ]) {
      expect(videoIdFrom(bad), String(bad)).toBeNull();
    }
  });

  it("hands yt-dlp one canonical watch URL, whatever else the link carried", () => {
    const parsed = parseVideoBody({ url: "https://youtu.be/dQw4w9WgXcQ?si=abc&t=9", uploadUrl: "http://127.0.0.1:1/x?y=z" }, true);
    expect("ok" in parsed).toBe(false);
    expect((parsed as { watchUrl: string }).watchUrl).toBe(WATCH);
  });

  it("refuses a body that breaks §2 as invalid, naming no part of the upload URL", () => {
    const good = { url: WATCH, uploadUrl: "https://storage.googleapis.com/b/o.mp4?X-Goog-Signature=SIGNATURE-SENTINEL" };
    expect("ok" in parseVideoBody(good)).toBe(false);
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...good, url: "https://www.youtube.com/playlist?list=PLx" }, /YouTube video link/],
      [{ ...good, uploadUrl: undefined }, /uploadUrl/],
      [{ ...good, uploadUrl: "https://evil.example/b/o.mp4?X-Goog-Signature=SIGNATURE-SENTINEL" }, /uploadUrl/],
      [{ ...good, uploadUrl: "http://storage.googleapis.com/b/o.mp4?X-Goog-Signature=SIGNATURE-SENTINEL" }, /uploadUrl/],
      [{ ...good, uploadUrl: "https://u:p@storage.googleapis.com/b/o.mp4?X-Goog-Signature=SIGNATURE-SENTINEL" }, /uploadUrl/],
      [{ ...good, maxHeight: 240 }, /maxHeight/],
      [{ ...good, maxHeight: 2160 }, /maxHeight/],
      [{ ...good, maxHeight: 720.5 }, /maxHeight/],
      [{ ...good, maxHeight: "720" }, /maxHeight/],
      [{ ...good, maxDurationSec: 0 }, /maxDurationSec/],
      [{ ...good, maxDurationSec: 10_801 }, /maxDurationSec/],
      [{ ...good, maxDurationSec: "3600" }, /maxDurationSec/],
    ];
    for (const [body, words] of cases) {
      const result = parseVideoBody(body);
      expect("ok" in result && result.ok === false, JSON.stringify(body)).toBe(true);
      const e = (result as VideoEnvelope & { ok: false }).error;
      expect(e.code).toBe("invalid");
      expect(e.message).toMatch(words);
      expect(JSON.stringify(result)).not.toContain("SIGNATURE-SENTINEL");
    }
    // The limits themselves are inside the rule.
    for (const edge of [{ maxHeight: 360 }, { maxHeight: 1080 }, { maxDurationSec: 10_800 }, { maxDurationSec: 1 }]) {
      expect("ok" in parseVideoBody({ ...good, ...edge })).toBe(false);
    }
  });

  it("takes an upload URL on Google's storage hosts and nowhere else", () => {
    expect(parseUploadUrl("https://storage.googleapis.com/b/o?X=1")).not.toBeNull();
    expect(parseUploadUrl("https://abcd-me.firebasestorage.app.storage.googleapis.com/o?X=1")).not.toBeNull();
    expect(parseUploadUrl("https://firebasestorage.googleapis.com/v0/b/x/o/y?X=1")).not.toBeNull();
    for (const bad of ["https://googleapis.com.evil.example/o", "https://evil.example/o", "http://storage.googleapis.com/o", "ftp://storage.googleapis.com/o", "", `https://storage.googleapis.com/${"a".repeat(5000)}`]) {
      expect(parseUploadUrl(bad), bad.slice(0, 40)).toBeNull();
    }
  });
});

describe("what yt-dlp is asked, and never asked", () => {
  const lists = () => [
    infoArgs(WATCH),
    downloadArgs({ url: WATCH, maxHeight: 720, outputTemplate: "/w/video.%(ext)s" }),
    probeArgs("/w/video.mp4"),
  ];

  it("starts from --ignore-config, and carries no cookie, header, agent, impersonation, plugin or re-encode", () => {
    for (const args of lists().slice(0, 2)) {
      expect(args[0]).toBe("--ignore-config");
      const joined = args.join(" ");
      for (const forbidden of [
        "--impersonate",
        "--user-agent",
        "--add-header",
        "--referer",
        "--cookies",
        "--cookies-from-browser",
        "--username",
        "--password",
        "--netrc",
        "--video-password",
        "--extractor-args",
        "--po-token",
        "--proxy",
        "--plugin",
        "--recode-video",
        "--postprocessor-args",
        "--exec",
        "--no-check-certificate",
      ]) {
        expect(joined, forbidden).not.toContain(forbidden);
      }
      // The URL comes after `--`, so nothing in it can be read as an option.
      expect(args[args.length - 2]).toBe("--");
      expect(args[args.length - 1]).toBe(WATCH);
    }
  });

  it("asks for avc1 and mp4a at or under the height, then the best at or under it, merged or remuxed into mp4 by copy", () => {
    expect(formatSelector(720)).toBe("bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/bv*[height<=720]+ba/b[height<=720]");
    const args = downloadArgs({ url: WATCH, maxHeight: 720, outputTemplate: "/w/video.%(ext)s" });
    expect(args[args.indexOf("-f") + 1]).toBe(formatSelector(720));
    expect(args[args.indexOf("--merge-output-format") + 1]).toBe("mp4");
    expect(args[args.indexOf("--remux-video") + 1]).toBe("mp4");
    expect(args[args.indexOf("--max-filesize") + 1]).toBe(String(4 * 1024 ** 3));
  });

  it("gives a child an environment of four plain variables, none of the daemon's", () => {
    expect(Object.keys(childEnv("/home/x")).sort()).toEqual(["HOME", "LANG", "LC_ALL", "PATH"]);
  });

  it("card A2: yt-dlp's environment is childEnv byte for byte on the Mac, and on Linux the same four keys with ~/.local/bin after the system folders, never before, and no mise shims folder", () => {
    const base = childEnv("/home/x");
    expect(ytDlpEnv("/Users/x", "darwin")).toEqual(childEnv("/Users/x"));
    expect(JSON.stringify(ytDlpEnv("/Users/x", "darwin"))).toBe(JSON.stringify(childEnv("/Users/x")));
    const linux = ytDlpEnv("/home/x", "linux");
    expect(Object.keys(linux).sort()).toEqual(["HOME", "LANG", "LC_ALL", "PATH"]);
    expect(Object.keys(ytDlpEnv("/Users/x", "darwin")).sort()).toEqual(["HOME", "LANG", "LC_ALL", "PATH"]);
    expect({ ...linux, PATH: "" }).toEqual({ ...base, PATH: "" });
    expect(linux["PATH"]).toBe(`${base["PATH"]}:/home/x/.local/bin`);
    expect(linux["PATH"]).not.toContain("mise");
    expect(linux["PATH"]!.startsWith(`${base["PATH"]}:`)).toBe(true);
    expect(childEnv("/home/x")["PATH"]).toBe("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"); // the shared one is not lengthened
  });

  it("card A2: only yt-dlp's two calls get the longer environment; ffprobe and every other caller of childEnv keep the plain one", async () => {
    const video = await readFile(new URL("../src/consumers/abcd/video.ts", import.meta.url), "utf8");
    expect(video.match(/env: ytEnv/g)?.length).toBe(2);
    expect(video).toMatch(/run\(ytDlp, infoArgs\(request\.watchUrl\), \{[^}]*env: ytEnv/);
    expect(video).toMatch(/run\(ytDlp, downloadArgs\([\s\S]*?env: ytEnv/);
    expect(video).toMatch(/run\(ffprobe, probeArgs\(file\), \{[^}]*\benv,/);
    for (const f of ["../src/seats/cut.ts", "../src/programs/hermes-api.ts", "../src/programs/codex-cloud.ts"]) {
      expect(await readFile(new URL(f, import.meta.url), "utf8")).not.toContain("ytDlpEnv");
    }
  });

  it("sorts yt-dlp's own words: a bot check is a challenge, an age gate or a private video is not_found, the rest is other", () => {
    expect(classifyFailure("ERROR: [youtube] x: Sign in to confirm you’re not a bot")).toBe("challenge");
    expect(classifyFailure("ERROR: Sign in to confirm you're not a bot. Use --cookies-from-browser")).toBe("challenge");
    expect(classifyFailure("ERROR: HTTP Error 429: Too Many Requests")).toBe("challenge");
    expect(classifyFailure("ERROR: Please sign in")).toBe("challenge");
    expect(classifyFailure("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.")).toBe("not_found");
    expect(classifyFailure("ERROR: [youtube] x: Private video. Sign in if you've been granted access to this video")).toBe("not_found");
    expect(classifyFailure("ERROR: [youtube] x: Video unavailable")).toBe("not_found");
    expect(classifyFailure("ERROR: [youtube] x: This video has been removed by the uploader")).toBe("not_found");
    expect(classifyFailure("ERROR: Join this channel to get access to members-only content")).toBe("not_found");
    expect(classifyFailure("ERROR: unable to download video data: <urlopen error timed out>")).toBe("other");
    expect(classifyFailure("")).toBe("other");
  });

  it("reads ffprobe's JSON into the answer's words, and refuses a file with no video in it", () => {
    expect(readProbe(JSON.stringify(PROBE))).toEqual({ durationSec: 210.5, width: 1280, height: 720, fps: 29.97, videoCodec: "avc1", audioCodec: "mp4a" });
    const vp9 = readProbe(JSON.stringify({ streams: [{ codec_type: "video", codec_name: "vp9", width: 1920, height: 1080, avg_frame_rate: "25/1" }, { codec_type: "audio", codec_name: "opus" }], format: { duration: "3" } }));
    expect(vp9).toMatchObject({ videoCodec: "vp9", audioCodec: "opus", fps: 25 });
    expect(readProbe(JSON.stringify({ streams: [{ codec_type: "audio", codec_name: "aac" }], format: {} }))).toBeNull();
    expect(readProbe("not json")).toBeNull();
  });
});

describe("a download that works", () => {
  it("uploads the file once with content-type video/mp4 and answers §2's fields", async () => {
    const r = await rig({ scenario: { bytes: 4321 } });
    const video = ok(await r.run());
    expect(r.server.seen).toHaveLength(1);
    const put = r.server.seen[0]!;
    expect(put.method).toBe("PUT");
    expect(put.url).toBe(`${URL_PATH}?${URL_QUERY}`);
    expect(put.headers["content-type"]).toBe("video/mp4");
    // Beside its own host, connection and length, the request carries nothing: no auth, cookie, agent or accept.
    expect(Object.keys(put.headers).sort()).toEqual(["connection", "content-length", "content-type", "host"]);
    expect(put.bytes).toBe(4321);
    const expected = createHash("sha256").update(Buffer.alloc(4321, 7)).digest("hex");
    expect(put.sha256).toBe(expected);
    expect(video).toMatchObject({
      bytes: 4321,
      sha256: expected,
      container: "mp4",
      durationSec: 210.5,
      width: 1280,
      height: 720,
      fps: 29.97,
      videoCodec: "avc1",
      audioCodec: "mp4a",
      source: { site: "youtube", id: "dQw4w9WgXcQ", title: "A short film" },
    });
    expect(Date.parse(video.startedAt)).toBeLessThanOrEqual(Date.parse(video.uploadedAt));
    // No field is undefined, so Firestore can write the answer as it is.
    expect(JSON.parse(JSON.stringify(video))).toEqual(video);
  });

  it("asks yt-dlp twice (the page, then the file), passing the height the request named, and ffprobe once", async () => {
    const r = await rig();
    ok(await r.run(r.body({ maxHeight: 480 })));
    const calls = await r.calls();
    expect(calls.map((c) => c.bin)).toEqual(["yt-dlp", "yt-dlp", "ffprobe"]);
    expect(calls[0]!.args).toContain("--dump-single-json");
    expect(calls[1]!.args[calls[1]!.args.indexOf("-f") + 1]).toContain("[height<=480]");
    // The child saw an environment of its own making.
    // (macOS adds its own __CF_USER_TEXT_ENCODING to every process; nothing of the daemon's comes through.)
    expect(calls[0]!.env!.filter((k) => k !== "__CF_USER_TEXT_ENCODING")).toEqual(["HOME", "LANG", "LC_ALL", "PATH"]);
  });

  it("says vp9 and opus where YouTube offered no avc1, the file still mp4", async () => {
    const r = await rig({
      scenario: { probe: { streams: [{ codec_type: "video", codec_name: "vp9", width: 1920, height: 1080, avg_frame_rate: "30/1" }, { codec_type: "audio", codec_name: "opus" }], format: { duration: "99.2" } } },
    });
    expect(ok(await r.run())).toMatchObject({ container: "mp4", videoCodec: "vp9", audioCodec: "opus", width: 1920, height: 1080 });
  });

  it("removes the working file after the upload answered 200", async () => {
    const r = await rig();
    ok(await r.run());
    expect(await r.work()).toEqual([]);
  });
});

describe("every error, in §2's words", () => {
  it("invalid: a body that breaks the rule is refused before anything is fetched or counted", async () => {
    const r = await rig();
    for (const body of [r.body({ url: "https://www.youtube.com/playlist?list=PLx" }), r.body({ maxHeight: 100 }), { url: WATCH }]) {
      const e = err(await r.run(body));
      expect(e.code).toBe("invalid");
    }
    expect(await r.calls()).toEqual([]);
    expect(r.registry.store.counters(DOWNLOADS_KEY, dayKey(r.clock.t)).sessions_today).toBe(0);
    expect(r.route.health().usedToday).toBe(0);
  });

  it("invalid: a playlist page or a live stream behind a link that looked like one video", async () => {
    for (const info of [{ ...INFO, _type: "playlist" }, { ...INFO, is_live: true }, { ...INFO, live_status: "is_upcoming" }, { id: INFO.id, title: "t" }]) {
      const r = await rig({ scenario: { info } });
      expect(err(await r.run()).code).toBe("invalid");
      expect((await r.calls()).filter((c) => c.args.includes("-f"))).toEqual([]);
    }
  });

  it("not_found: removed, private, members-only or age-restricted, and no sign-in is used", async () => {
    for (const stderr of ["ERROR: [youtube] x: Video unavailable", "ERROR: Private video. Sign in if you've been granted access", "ERROR: Sign in to confirm your age", "ERROR: Join this channel to get access to members-only content"]) {
      const r = await rig({ scenario: { infoFail: stderr } });
      const e = err(await r.run());
      expect(e.code, stderr).toBe("not_found");
      expect(r.route.health().youtubeStopped, "none of these is a check").toBe(false);
    }
    // And one met only at the download, after the page read passed.
    const r = await rig({ scenario: { downloadFail: "ERROR: [youtube] x: Video unavailable" } });
    expect(err(await r.run()).code).toBe("not_found");
    expect(await r.work()).toEqual([]);
  });

  it("too_long: over the length the request allows, said before any download", async () => {
    const r = await rig({ scenario: { info: { ...INFO, duration: 3601 } } });
    const e = err(await r.run(r.body({ maxDurationSec: 3600 })));
    expect(e.code).toBe("too_long");
    expect(e.message).toContain("3600");
    expect((await r.calls()).filter((c) => c.args.includes("-f"))).toEqual([]);
    expect(r.server.seen).toHaveLength(0);
    expect(await r.work()).toEqual([]);
    // The default is 3600 and the longest is 10800.
    const r2 = await rig({ scenario: { info: { ...INFO, duration: 3601 } } });
    expect(err(await r2.run()).code).toBe("too_long");
    const r3 = await rig({ scenario: { info: { ...INFO, duration: 10_800 } } });
    ok(await r3.run(r3.body({ maxDurationSec: 10_800 })));
  });

  it("too_large: past 4 GiB, whether yt-dlp refused it or the file is there, and nothing is uploaded", async () => {
    const refused = await rig({ scenario: { noFile: "File is larger than max-filesize (5000000000 bytes > 4294967296 bytes). Aborting." } });
    expect(err(await refused.run()).code).toBe("too_large");
    expect(refused.server.seen).toHaveLength(0);
    const sparse = await rig({ scenario: { sparse: 4 * 1024 ** 3 + 1 } });
    expect(err(await sparse.run()).code).toBe("too_large");
    expect(sparse.server.seen).toHaveLength(0);
    expect(await sparse.work()).toEqual([]);
  });

  it("challenge: a bot check is answered, recorded for the owner, never retried and never acknowledged", async () => {
    const r = await rig({ scenario: { infoFail: "ERROR: [youtube] x: Sign in to confirm you’re not a bot" } });
    const e = err(await r.run());
    expect(e.code).toBe("challenge");
    expect(e.retryAfterSec).toBe(secondsToMidnight(new Date(r.clock.t)));
    // One call to yt-dlp and no second: nothing retried.
    expect((await r.calls()).filter((c) => c.bin === "yt-dlp")).toHaveLength(1);
    const open = r.registry.store.openChallenges(CHALLENGE_PROFILE);
    expect(open).toHaveLength(1);
    expect(open[0]!.kind).toBe("captcha");
    expect(open[0]!.url).toBe("https://www.youtube.com/");
    expect(open[0]!.acknowledged_at, "the acknowledge route is the owner's own look").toBeNull();
    expect(r.registry.store.queryEvents({ type: "video.challenge" })).toHaveLength(1);
    // The challenge went through the ordinary path for a wall: detected, handed to the notify handler, not failed.
    const types = r.registry.store.queryEvents({ limit: 100 }).map((e) => e.type);
    expect(types).toContain("challenge.detected");
    expect(types).not.toContain("challenge.handler_failed");
    expect(types).not.toContain("challenge.no_handler");
    expect(r.route.health().youtubeStopped).toBe(true);
    expect(await r.work()).toEqual([]);
  });

  it("challenge: met at the download, after the page read passed, stops YouTube the same way", async () => {
    const r = await rig({ scenario: { downloadFail: "ERROR: HTTP Error 429: Too Many Requests" } });
    expect(err(await r.run()).code).toBe("challenge");
    expect(r.route.health().youtubeStopped).toBe(true);
  });

  it("upload_failed: the PUT refused, expired or cut off, with the working file removed and the URL out of the message", async () => {
    // Card V2: a 201 is done too (a resumable upload session completes with it, video-onsub.md §12), so it is no longer here; 308 is a session's "resume incomplete".
    for (const status of [403, 400, 500, 308]) {
      const r = await rig();
      r.server.state.status = status;
      const e = err(await r.run());
      expect(e.code, String(status)).toBe("upload_failed");
      expect(e.message).toContain(String(status));
      expect(JSON.stringify(e)).not.toContain("SENTINEL");
      expect(await r.work()).toEqual([]);
    }
    // Nothing listening at all.
    const dead = await rig();
    const body = dead.body({ uploadUrl: "http://127.0.0.1:1/x/SENTINEL-PATH?X-Goog-Signature=SIGNATURE-SENTINEL" });
    const e = err(await dead.run(body));
    expect(e.code).toBe("upload_failed");
    expect(e.message).toContain("ECONNREFUSED");
    expect(JSON.stringify(e)).not.toContain("SENTINEL");
    expect(await dead.everything()).not.toContain("SENTINEL");
    expect(await dead.work()).toEqual([]);
  });

  it("unavailable: the quiet window, or a download that failed for no reason a person could fix", async () => {
    const quiet = await rig({ start: new Date(2026, 11, 5, 4, 20, 0) });
    const q = err(await quiet.run());
    expect(q.code).toBe("unavailable");
    expect(q.detail).toEqual({ kind: "quiet" });
    expect(q.retryAfterSec).toBe(70 * 60);
    expect(await quiet.calls()).toEqual([]);
    for (const failing of [{ infoFail: "ERROR: unable to download webpage: <urlopen error timed out>" }, { downloadFail: "ERROR: unable to download video data" }, { probeFail: true }, { noFile: "nothing was written" }]) {
      const r = await rig({ scenario: failing });
      const e = err(await r.run());
      expect(e.code, JSON.stringify(failing)).toBe("unavailable");
      expect(e.detail).toMatchObject({ kind: "download_failed" });
      expect(r.route.health().youtubeStopped, "an ordinary failure is no reason to stop YouTube").toBe(false);
      expect(await r.work()).toEqual([]);
    }
  });

  it("timeout: the request's deadline passing stops yt-dlp and removes the file", async () => {
    const r = await rig({ scenario: { delayMs: 30_000 } });
    const controller = new AbortController();
    const pending = r.run(r.body(), "video_run1", controller.signal);
    // Let it reach the download, then the deadline comes.
    for (let i = 0; i < 100 && !(await r.calls()).some((c) => c.args.includes("-f")); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await r.calls()).some((c) => c.args.includes("-f"))).toBe(true);
    controller.abort();
    const e = err(await pending);
    expect(e.code).toBe("timeout");
    expect(await r.work()).toEqual([]);
    expect(r.server.seen).toHaveLength(0);
  }, 20_000);
});

describe("the limits", () => {
  it("counts a download when it starts, and a failed one counts too", async () => {
    const r = await rig({ scenario: { downloadFail: "ERROR: unable to download video data" } });
    err(await r.run());
    expect(r.route.health().usedToday).toBe(1);
    await r.scenario({ bytes: 100 });
    ok(await r.run(r.body(), "video_run2"));
    expect(r.route.health().usedToday).toBe(2);
  });

  it("answers the 21st of the day rate_limited kind day, with nothing fetched, and starts a new count at local midnight", async () => {
    const r = await rig();
    r.registry.store.increment(DOWNLOADS_KEY, "sessions_today", VIDEO_DAILY_LIMIT, dayKey(r.clock.t));
    const e = err(await r.run());
    expect(e.code).toBe("rate_limited");
    expect(e.detail).toEqual({ kind: "day" });
    expect(e.retryAfterSec).toBe(secondsToMidnight(new Date(r.clock.t)));
    expect(await r.calls()).toEqual([]);
    expect(r.route.health()).toMatchObject({ usedToday: 20, limitPerDay: 20 });
    // The next local day.
    r.clock.t = new Date(2026, 11, 6, 0, 0, 5).getTime();
    expect(r.route.health().usedToday).toBe(0);
    ok(await r.run());
  });

  it("the twentieth is allowed and the count after it is twenty", async () => {
    const r = await rig();
    r.registry.store.increment(DOWNLOADS_KEY, "sessions_today", VIDEO_DAILY_LIMIT - 1, dayKey(r.clock.t));
    ok(await r.run());
    expect(r.route.health().usedToday).toBe(20);
    expect(err(await r.run(r.body(), "video_run2")).detail).toEqual({ kind: "day" });
  });

  it("starts at least 120 s after the last start, and waits the difference", async () => {
    const r = await rig();
    ok(await r.run());
    expect(r.clock.sleeps).toEqual([]);
    r.clock.t += 45_000;
    ok(await r.run(r.body(), "video_run2"));
    expect(r.clock.sleeps).toEqual([VIDEO_MIN_GAP_MS - 45_000]);
    r.clock.t += VIDEO_MIN_GAP_MS + 1;
    ok(await r.run(r.body(), "video_run3"));
    expect(r.clock.sleeps, "a gap already kept waits for nothing").toHaveLength(1);
  });

  it("runs one at a time, in the order claimed, though both are claimed together", async () => {
    const r = await rig({ scenario: { delayMs: 150 } });
    const both = await Promise.all([r.run(r.body(), "video_a"), r.run(r.body(), "video_b")]);
    ok(both[0]!);
    ok(both[1]!);
    const log = (await readFile(join(r.tools, "events.log"), "utf8")).trim().split("\n").map((l) => l.split(" ")[0]);
    expect(log).toEqual(["start", "end", "start", "end"]);
    // The second waited out the gap, on the clock the route was given.
    expect(r.clock.sleeps).toHaveLength(1);
    expect(r.server.seen).toHaveLength(2);
  });

  it("does not start in the quiet window, and does not wait into it", async () => {
    expect(inQuietWindow(new Date(2026, 11, 5, 4, 14, 59))).toBe(false);
    expect(inQuietWindow(new Date(2026, 11, 5, 4, 15, 0))).toBe(true);
    expect(inQuietWindow(new Date(2026, 11, 5, 5, 29, 59))).toBe(true);
    expect(inQuietWindow(new Date(2026, 11, 5, 5, 30, 0))).toBe(false);
    const r = await rig({ start: new Date(2026, 11, 5, 4, 13, 30) });
    ok(await r.run());
    // The second, due 120 s later, would start at 04:15:30: inside the window, so it is refused rather than waited into.
    const e = err(await r.run(r.body(), "video_run2"));
    expect(e.code).toBe("unavailable");
    expect(e.detail).toEqual({ kind: "quiet" });
    expect((await r.calls()).filter((c) => c.args.includes("-f"))).toHaveLength(1);
    expect(r.route.health().usedToday, "a refusal that fetched nothing is not counted").toBe(1);
  });

  it("starts again at 05:30", async () => {
    const r = await rig({ start: new Date(2026, 11, 5, 5, 30, 0) });
    ok(await r.run());
  });
});

describe("a check from YouTube stops YouTube until local midnight", () => {
  it("answers the next requests rate_limited kind site with nothing fetched, and ends at midnight", async () => {
    const r = await rig({ scenario: { infoFail: "ERROR: Sign in to confirm you're not a bot" } });
    expect(err(await r.run()).code).toBe("challenge");
    const callsAfterCheck = (await r.calls()).length;
    for (const id of ["video_b", "video_c"]) {
      const e = err(await r.run(r.body(), id));
      expect(e.code).toBe("rate_limited");
      expect(e.detail).toEqual({ kind: "site" });
      expect(e.retryAfterSec).toBe(secondsToMidnight(new Date(r.clock.t)));
    }
    expect((await r.calls()).length, "not one more call to yt-dlp").toBe(callsAfterCheck);
    expect(r.registry.store.openChallenges(CHALLENGE_PROFILE)).toHaveLength(1);
    // Local midnight passes; the stop is the day's, and the day's count is a new one.
    await r.scenario({});
    r.clock.t = new Date(2026, 11, 6, 0, 0, 1).getTime();
    expect(r.route.health().youtubeStopped).toBe(false);
    ok(await r.run(r.body(), "video_d"));
  });

  it("is not lifted by a request already waiting behind the one that met the check", async () => {
    const r = await rig({ scenario: { infoFail: "ERROR: Sign in to confirm you're not a bot", delayMs: 0 } });
    const [first, second] = await Promise.all([r.run(r.body(), "video_a"), r.run(r.body(), "video_b")]);
    expect(err(first).code).toBe("challenge");
    expect(err(second).detail).toEqual({ kind: "site" });
    expect((await r.calls()).filter((c) => c.bin === "yt-dlp")).toHaveLength(1);
    expect(r.registry.store.counters(SITE_STOP_KEY, dayKey(r.clock.t)).interstitials_today).toBe(1);
    expect(r.route.health().usedToday, "the second was refused before it fetched, so it did not count").toBe(1);
  });
});

describe("the upload URL stays out of every record", () => {
  it("is in no log line, event, challenge row, argument list or answer, through success and every failure", async () => {
    const answers: string[] = [];
    const seen: string[] = [];
    const flows: Array<[Scenario, number?]> = [
      [{}],
      [{}, 403],
      [{ infoFail: "ERROR: Sign in to confirm you're not a bot" }],
      [{ infoFail: "ERROR: Video unavailable" }],
      [{ downloadFail: "ERROR: unable to download video data" }],
      [{ info: { ...INFO, duration: 99_999 } }],
      [{ sparse: 4 * 1024 ** 3 + 1 }],
      [{ probeFail: true }],
    ];
    for (const [scenario, status] of flows) {
      const r = await rig({ scenario });
      if (status) r.server.state.status = status;
      answers.push(JSON.stringify(await r.run()));
      // A request that never reaches the route's own checks: a body the parser refuses, uploadUrl included.
      answers.push(JSON.stringify(await r.run(r.body({ maxHeight: 5 }), "video_bad")));
      seen.push(await r.everything());
    }
    for (const text of [...answers, ...seen]) {
      expect(text).not.toContain("SIGNATURE-SENTINEL");
      expect(text).not.toContain("UID-SENTINEL");
      expect(text).not.toContain("X-Goog-Signature");
      expect(text).not.toContain("link_run1");
    }
  }, 60_000);

  it("is written <upload url> nowhere because it is written nowhere", async () => {
    const r = await rig();
    ok(await r.run());
    expect(await r.everything()).not.toContain("127.0.0.1");
  });
});

describe("what a failed yt-dlp run says, with no address in it", () => {
  const GV = "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1&ip=203.0.113.9&sig=GVSIG-SENTINEL";
  const stderrFor = (uploadUrl: string) =>
    [
      "[youtube] dQw4w9WgXcQ: Downloading webpage",
      "[download] Destination: /Volumes/APFS1TB/mini/appdata/onebrowser/video-work/job_video_run1/video.f137.mp4",
      `WARNING: unable to download fragment ${GV}`,
      `ERROR: unable to download video data: HTTP Error 403: Forbidden (${GV}) put to ${uploadUrl}`,
    ].join("\n");
  const failures = (r: Awaited<ReturnType<typeof rig>>) =>
    r.lines.map((l) => JSON.parse(l) as { msg: string; what?: string; exit?: number; stderr?: string; request?: string }).filter((l) => l.msg.includes("exited non-zero"));

  it("logs the last lines of stderr, redacted, for a failed download and for a failed page read", async () => {
    for (const which of ["downloadFail", "infoFail"] as const) {
      const r = await rig();
      await r.scenario({ [which]: stderrFor(r.server.url) });
      const e = err(await r.run());
      expect(e.code).toBe("unavailable");
      const logged = failures(r);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ what: which === "infoFail" ? "page read" : "download", exit: 1, request: "video_run1" });
      const tail = logged[0]!.stderr!;
      expect(tail).toContain("ERROR: unable to download video data: HTTP Error 403: Forbidden");
      expect(tail).toContain("<url>");
      expect(tail).toContain("<path>");
      expect(tail.length).toBeLessThanOrEqual(600);
      for (const text of [tail, JSON.stringify(e), await r.everything()]) {
        for (const secret of ["GVSIG-SENTINEL", "googlevideo", "/Volumes", "SIGNATURE-SENTINEL", "UID-SENTINEL", "203.0.113.9", "link_run1"]) {
          expect(text, `${which}: ${secret}`).not.toContain(secret);
        }
      }
    }
  });

  it("puts yt-dlp's last ERROR line in the answer as detail.reason, redacted, beside the kind", async () => {
    const r = await rig();
    await r.scenario({ downloadFail: stderrFor(r.server.url) });
    const e = err(await r.run());
    expect(e.detail?.kind).toBe("download_failed");
    expect(e.detail?.reason).toMatch(/^ERROR: unable to download video data: HTTP Error 403: Forbidden \(<url> put to <url>$/);
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
  });

  it("carries the reason on a not_found and a challenge too, and logs them", async () => {
    const gone = await rig({ scenario: { infoFail: "ERROR: [youtube] dQw4w9WgXcQ: Video unavailable. This video is private" } });
    const a = err(await gone.run());
    expect(a.code).toBe("not_found");
    expect(a.detail?.reason).toBe("ERROR: [youtube] dQw4w9WgXcQ: Video unavailable. This video is private");
    expect(failures(gone)).toHaveLength(1);
    const check = await rig({ scenario: { infoFail: `WARNING: x ${GV}\nERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot` } });
    const b = err(await check.run());
    expect(b.code).toBe("challenge");
    expect(b.detail?.reason).toBe("ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot");
    expect(await check.everything()).not.toContain("GVSIG-SENTINEL");
  });

  it("says nothing of a run that exited 0, and no reason where yt-dlp printed no ERROR line", async () => {
    const ok1 = await rig();
    ok(await ok1.run());
    expect(failures(ok1)).toEqual([]);
    const quiet = await rig({ scenario: { downloadFail: "[download] 12% of 5MiB\nsomething went wrong" } });
    const e = err(await quiet.run());
    expect(e.detail).toEqual({ kind: "download_failed" });
    expect(failures(quiet)).toHaveLength(1);
  });

  it("keeps only the last six lines and at most 600 characters, and 300 for the reason", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(stderrTail(twelve)).toBe("line 7\nline 8\nline 9\nline 10\nline 11\nline 12");
    expect(stderrTail(`${"x".repeat(2000)}\nERROR: the end`).length).toBe(600);
    expect(stderrTail(`${"x".repeat(2000)}\nERROR: the end`).endsWith("ERROR: the end")).toBe(true);
    expect(stderrTail("")).toBe("");
    expect(lastErrorLine(`ERROR: first\nnoise\nERROR: ${"y".repeat(900)}`)!.length).toBe(300);
    expect(lastErrorLine("WARNING: only a warning")).toBeNull();
    expect(lastErrorLine("ERROR: first\nERROR: second")).toBe("ERROR: second");
  });

  it("redacts every URL and every absolute path, whatever surrounds them", () => {
    expect(redact(`got ${GV} then`)).toBe("got <url> then");
    expect(redact("(https://www.youtube.com/watch?v=dQw4w9WgXcQ)")).toBe("(<url>");
    expect(redact("[download] Destination: /Volumes/APFS1TB/x/y.mp4")).toBe("[download] Destination: <path>");
    expect(redact("cwd='/private/tmp/a b' and path=/Users/x/.cache/yt-dlp")).toBe("cwd='<path> b' and path=<path>");
    expect(redact("put to http://127.0.0.1:9/o?X-Goog-Signature=SIGNATURE-SENTINEL ok")).toBe("put to <url> ok");
    expect(redact("wss://host/a ftp://h/b file:///etc/passwd")).toBe("<url> <url> <url>");
    // A word with a slash in it is not a path.
    expect(redact("and/or 1/2 a/b")).toBe("and/or 1/2 a/b");
    // The upload URL's own pieces are gone from every one of these.
    for (const text of [redact(`x ${URL_PATH}?${URL_QUERY}`), redact(`PUT http://127.0.0.1:1${URL_PATH}?${URL_QUERY} failed`)]) {
      expect(text).not.toContain("SENTINEL");
      expect(text).not.toContain("UID");
    }
  });
});

describe("the working folder", () => {
  it("is empty after a success, an upload failure, a refused download, a check and a deadline", async () => {
    for (const [scenario, status] of [[{}, 200], [{}, 403], [{ downloadFail: "x" }, 200], [{ downloadFail: "Sign in to confirm you're not a bot" }, 200]] as Array<[Scenario, number]>) {
      const r = await rig({ scenario });
      r.server.state.status = status;
      await r.run();
      expect(await r.work(), JSON.stringify(scenario)).toEqual([]);
    }
  });

  it("never names a folder outside itself, whatever the request id is", async () => {
    const r = await rig({ scenario: { bytes: 10 } });
    await mkdir(join(r.workDir, "keep"));
    await writeFile(join(r.workDir, "keep", "mine.txt"), "x");
    await writeFile(join(r.dir, "outside.txt"), "x");
    for (const id of ["..", ".", "../outside", "a/../../b", "", "x".repeat(300)]) {
      await r.run(r.body(), id);
    }
    expect(await readdir(r.workDir)).toEqual(["keep"]);
    expect(await readFile(join(r.dir, "outside.txt"), "utf8")).toBe("x");
    expect(jobFolderName("..")).toBe("job___");
    expect(jobFolderName("video_run1")).toBe("job_video_run1");
  }, 30_000);

  it("sweeps job folders a stopped daemon left, and only those, when it starts", async () => {
    const r = await rig();
    await mkdir(join(r.workDir, "job_video_cut_off"));
    await writeFile(join(r.workDir, "job_video_cut_off", "video.mp4.part"), "partial");
    await mkdir(join(r.workDir, "something_else"));
    expect(await r.route.sweep()).toBe(1);
    expect((await readdir(r.workDir)).sort()).toEqual(["something_else"]);
    expect(r.registry.store.queryEvents({ type: "video.swept" })).toHaveLength(1);
    expect(await r.route.sweep(), "nothing left to sweep says nothing").toBe(0);
    expect(r.registry.store.queryEvents({ type: "video.swept" })).toHaveLength(1);
  });

  it("holds a job's file only while the job runs", async () => {
    const r = await rig({ scenario: { delayMs: 1500 } });
    const pending = r.run();
    let during: string[] = [];
    for (let i = 0; i < 60 && during.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      during = await r.work();
    }
    expect(during).toEqual(["job_video_run1"]);
    await pending;
    expect(await r.work()).toEqual([]);
  }, 20_000);
});

describe("the worker's budget", () => {
  it("runs a video until abcd's deadline, and a document without one for sixty minutes", () => {
    const at = Date.parse("2026-12-05T10:00:00Z");
    expect(videoBudgetMs({ deadlineAt: "2026-12-05T11:00:00Z" }, at)).toBe(3_600_000 + 5_000);
    expect(videoBudgetMs({ deadlineAt: null }, at)).toBe(3_600_000 + 5_000);
    expect(videoBudgetMs({ deadlineAt: "2026-12-05T09:00:00Z" }, at)).toBe(5_000);
    const video = { ...doc({}), deadlineAt: "2026-12-05T10:30:00Z" };
    expect(budgetForDocument(video, false, at, true)).toBe(1_800_000 + 5_000);
    // Not for a queue without the route, and no other route's budget moves.
    expect(budgetForDocument(video, false, at, false)).toBeUndefined();
    expect(budgetForDocument({ ...video, route: "health" }, false, at, true)).toBeUndefined();
  });
});

describe("what a hand-back of the video budget waits for (card R1j)", () => {
  it("the route is busy from the moment a request is taken until its answer, a queued one included, and not for one refused at once", async () => {
    const r = await rig({ scenario: { delayMs: 120 } });
    expect(r.route.busy()).toBe(false);
    const first = r.run(r.body(), "video_busy1");
    const second = r.run(r.body(), "video_busy2");
    expect(r.route.busy()).toBe(true);
    await first;
    expect(r.route.busy()).toBe(true);
    await second;
    expect(r.route.busy()).toBe(false);
    ok(await r.run(r.body(), "video_busy3"));
    expect(r.route.busy()).toBe(false);
    await r.run({ url: "not a link" }, "video_busy4");
    expect(r.route.busy()).toBe(false);
  });
});

describe("the abcd queue", () => {
  const block = (more: Record<string, unknown> = {}) => ({ enabled: true, project_id: "abcd-me", credentials: "file:/nowhere/abcd.json", ...more });
  const running: StartedConsumers[] = [];
  afterEach(() => {
    for (const one of running.splice(0)) one.stop();
  });

  function seatPort() {
    const reached: string[] = [];
    const port: GooglongSeats = {
      turn: async () => (reached.push("turn"), { ok: false, turnId: null, error: "failed", detail: "x", message: "x", trace: [] }) as never,
      catalog: async () => (reached.push("catalog"), []),
      state: async () => ({ ready: true, busy: false, driver: null, budget: null }),
      googlongToday: () => 0,
      taking: () => true,
      ceiling: () => 30,
    };
    return { port, reached };
  }

  async function queues(abcd: Record<string, unknown> = { routes: ["video", "health"] }, over: { rig?: Awaited<ReturnType<typeof rig>> } = {}) {
    const { config, registry } = registryFor({ googlong: block({ project_id: "googlong" }), vtour: block({ project_id: "vtour" }), abcd: block(abcd) });
    const stores = { googlong: new FakeRequestStore(), vtour: new FakeRequestStore(), abcd: new FakeRequestStore() };
    const seats = seatPort();
    const consumers = await startConsumers({
      registry,
      config,
      logger: pino({ level: "silent" }),
      version: "1.1.0",
      seats: seats.port,
      storeFor: (name) => stores[name as keyof typeof stores],
      ...(over.rig ? { videoFor: () => over.rig!.route } : {}),
    });
    running.push(consumers);
    return { registry, stores, seats, consumers };
  }

  async function answered(store: FakeRequestStore, id: string) {
    for (let i = 0; i < 600; i++) {
      const done = store.finished.find((f) => f.id === id);
      if (done) return done.envelope as unknown as { ok: boolean; video?: Record<string, unknown>; error?: { code: string; message: string; detail?: { kind: string } }; video_health?: unknown };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no answer to ${id}`);
  }

  it("answers only `video` and `health`: googlong's routes, the seats and every engine are refused not_found, nothing fetched", async () => {
    for (const abcd of [{ routes: ["video", "health"] }, {}, { routes: ["video"] }]) {
      const { stores, seats, registry } = await queues(abcd);
      const routes: Array<[string, Record<string, unknown>]> = [
        ["search", { q: "x" }],
        ["videos", { q: "x" }],
        ["engine", { engine: "tapesearch", q: "x" }],
        ["tapesearch/episode", { id: "1" }],
        ["fetch", { url: "https://example.com/" }],
        ["resolve", { tokens: ["a"] }],
        ["seat", { site: "chatgpt.com", model: "x", input: "hello" }],
        ["seat_catalog", {}],
        ["captions", {}],
        ["nonsense", {}],
      ];
      for (const [route, body] of routes) {
        stores.abcd.add({ id: `r_${route.replace("/", "_")}`, route, body });
      }
      for (const [route] of routes) {
        const a = await answered(stores.abcd, `r_${route.replace("/", "_")}`);
        expect(a.ok, route).toBe(false);
        expect(a.error?.code, route).toBe("not_found");
      }
      expect(seats.reached, "no seat turn and no catalog read").toEqual([]);
      expect(registry.store.queryEvents({ type: "consumer.answered", limit: 100 }).length).toBe(routes.length);
    }
  });

  it("is not told of a profile or an engine of googlong's in its health, and carries its own figures", async () => {
    const r = await rig();
    const { stores } = await queues({ routes: ["video", "health"] }, { rig: r });
    stores.abcd.add({ id: "h1", route: "health", body: {} });
    const health = (await answered(stores.abcd, "h1")) as unknown as { ok: boolean; profiles: Record<string, unknown>; engines: Record<string, unknown>; video: Record<string, unknown> };
    expect(health.ok).toBe(true);
    expect(health.profiles).toEqual({});
    expect(health.engines).toEqual({});
    expect(health.video).toEqual({ limitPerDay: 20, usedToday: 0, minGapSec: 120, youtubeStopped: false, quietNow: expect.any(Boolean) });
  });

  it("is the only queue that answers `video`: googlong's and a no-list queue's are refused not_found", async () => {
    const r = await rig();
    const { stores } = await queues({ routes: ["video", "health"] }, { rig: r });
    const body = { url: WATCH, uploadUrl: r.server.url };
    stores.googlong.add({ id: "g1", route: "video", body });
    stores.vtour.add({ id: "v1", route: "video", body });
    for (const [store, id] of [[stores.googlong, "g1"], [stores.vtour, "v1"]] as const) {
      const a = await answered(store, id);
      expect(a.ok).toBe(false);
      expect(a.error?.code).toBe("not_found");
    }
    expect(await r.calls(), "nothing was fetched for either").toEqual([]);
  });

  it("runs a claimed `video` document end to end: working at claim, done after the upload, the answer written to it", async () => {
    const r = await rig({ scenario: { bytes: 777 } });
    const { stores } = await queues({ routes: ["video", "health"] }, { rig: r });
    stores.abcd.add({ id: "video_end", route: "video", body: { url: WATCH, uploadUrl: r.server.url, maxHeight: 720 }, deadlineAt: new Date(Date.now() + 3_600_000).toISOString() });
    const a = await answered(stores.abcd, "video_end");
    expect(a.ok).toBe(true);
    expect(a.video).toMatchObject({ bytes: 777, container: "mp4", source: { site: "youtube", id: "dQw4w9WgXcQ" } });
    // Claimed (working, with its claim time and worker) before the job, and done once the upload answered.
    const written = stores.abcd.documents.get("video_end")!;
    expect(written.claimedAt).toBeDefined();
    expect(written.worker).toBeDefined();
    expect(written.status).toBe("done");
    expect(r.server.seen).toHaveLength(1);
    expect(await r.work()).toEqual([]);
  });

  it("answers a document past its deadline timeout without starting anything", async () => {
    const r = await rig();
    const { stores } = await queues({ routes: ["video", "health"] }, { rig: r });
    stores.abcd.add({ id: "video_late", route: "video", body: { url: WATCH, uploadUrl: r.server.url }, deadlineAt: new Date(Date.now() - 1000).toISOString() });
    const a = await answered(stores.abcd, "video_late");
    expect(a.error?.code).toBe("timeout");
    expect(await r.calls()).toEqual([]);
  });

  it("builds its own route when none is supplied, and a body the parser refuses never reaches a tool", async () => {
    const { stores } = await queues({ routes: ["video", "health"] });
    // The real route is constructed with the real tools; a refused body never reaches them.
    stores.abcd.add({ id: "video_bad", route: "video", body: { url: "https://vimeo.com/1", uploadUrl: "https://storage.googleapis.com/b/o" } });
    const a = await answered(stores.abcd, "video_bad");
    expect(a.error?.code).toBe("invalid");
  });
});

describe("the handler's own guards, whatever it is handed", () => {
  it("never gives the video route to a queue not named abcd, though a caller passes one", async () => {
    const r = await rig();
    const { config, registry } = registryFor();
    const handle = makeHandler({ name: "googlong", registry, config, logger: pino({ level: "silent" }), version: "1", video: r.route });
    const answer = (await handle(doc({ url: WATCH, uploadUrl: r.server.url }))) as { ok: boolean; error?: { code: string } };
    expect(answer.ok).toBe(false);
    expect(answer.error?.code).toBe("not_found");
    expect(await r.calls()).toEqual([]);
  });

  it("lets abcd's handler answer nothing but video and health, though it is handed no route list at all", async () => {
    const r = await rig();
    const { config, registry } = registryFor();
    const handle = makeHandler({ name: "abcd", registry, config, logger: pino({ level: "silent" }), version: "1", video: r.route });
    for (const route of ["search", "videos", "engine", "fetch", "resolve", "seat", "seat_catalog", "tapesearch/episode"]) {
      const answer = (await handle({ ...doc({}), route })) as { ok: boolean; error?: { code: string } };
      expect(answer.error?.code, route).toBe("not_found");
    }
    expect(((await handle({ ...doc({}), route: "health" })) as { ok: boolean }).ok).toBe(true);
  });
});

describe("the config's rule for abcd", () => {
  const consumers = (abcd: Record<string, unknown>, others: Record<string, unknown> = {}) => {
    const doc = baseConfig() as Record<string, unknown>;
    doc["consumers"] = { abcd: { enabled: true, project_id: "abcd-me", credentials: "file:/nowhere/key.json", ...abcd }, ...others };
    return () => parseConfig(yaml(doc));
  };

  it("accepts the block the live config will carry: video and health, the default database and collection", () => {
    const config = consumers({ routes: ["video", "health"] })();
    expect(config.consumers["abcd"]).toMatchObject({ project_id: "abcd-me", routes: ["video", "health"], collection: "onebrowser/v1/requests" });
    expect(config.consumers["abcd"]!.database).toBeUndefined();
  });

  it("refuses a route list for abcd that names anything else, and an engines or profiles list", () => {
    expect(consumers({ routes: ["video", "search"] })).toThrow(/the video consumer answers "video" and "health" only/);
    expect(consumers({ routes: ["seat"] })).toThrow(/the video consumer answers/);
    expect(consumers({ routes: ["video"], engines: ["google"] })).toThrow(/no engines list/);
    expect(consumers({ routes: ["video"], profiles: ["anon"] })).toThrow(/no profiles list/);
    expect(consumers({ routes: ["video"], seats: { take: true } })).toThrow(/seat route belongs to the search consumer alone/);
  });

  it("refuses `video` in any other consumer's route list", () => {
    expect(consumers({ routes: ["video"] }, { vtour: { enabled: true, project_id: "v", credentials: "file:/nowhere/v.json", routes: ["health", "video"] } })).toThrow(/belongs to the video consumer alone/);
  });
});
