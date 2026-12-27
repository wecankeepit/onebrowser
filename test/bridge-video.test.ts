import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { DOWNLOADS_KEY, makeVideoRoute, SITE_STOP_KEY, VIDEO_DAILY_LIMIT, VIDEO_MIN_GAP_MS, type VideoEnvelope } from "../src/consumers/abcd/video.ts";
import { parseUploadUrl, putFile } from "../src/consumers/abcd/upload.ts";
import { usedElsewhere } from "../src/holds/gate.ts";
import { ABCD_VIDEO, RegistryHoldState } from "../src/holds/state.ts";
import { SeatRequests } from "../src/seats/bridge/requests.ts";
import { VideoRequests } from "../src/seats/bridge/video.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-16T15:00:00Z");
const WATCH = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
/** A resumable session URI on Google's storage host, as bloomwinnow opens it (video-onsub.md §11). */
const SESSION = "https://storage.googleapis.com/upload/storage/v1/b/bucket-sentinel/o?uploadType=resumable&upload_id=SESSION-SENTINEL";
const body = (over: Record<string, unknown> = {}) => ({ url: WATCH, uploadUrl: SESSION, maxHeight: 720, maxDurationSec: 3600, ...over });
const tidy: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of tidy.splice(0).reverse()) await fn();
});

/** The three calls a request poll makes, as programs-requests.test.ts fakes them. */
class FakeStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  writes: { path: string; data: Record<string, unknown>; options: Record<string, unknown> }[] = [];
  wheres: { field: string; value: unknown; limit: number }[] = [];
  refuse?: () => Error | undefined;
  open(id: string, data: Record<string, unknown>) {
    this.docs.set(`users/o/bridge/v1/requests/${id}`, { data: { status: "open", ...data }, updateTime: "t0" });
  }
  async where(_parent: string, _collection: string, field: string, value: unknown, limit: number) {
    this.wheres.push({ field, value, limit });
    return [...this.docs.entries()].filter(([, d]) => d.data[field] === value).map(([path, d]) => ({ path, data: d.data, updateTime: d.updateTime }));
  }
  async get(path: string) {
    const d = this.docs.get(path);
    return d ? { path, data: d.data, updateTime: d.updateTime } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: Record<string, unknown> = {}) {
    this.writes.push({ path, data, options });
    const refused = this.refuse?.();
    if (refused) throw refused;
    const d = this.docs.get(path);
    if (options["updateTime"] && d?.updateTime !== options["updateTime"]) return null;
    this.docs.set(path, { data: { ...(d?.data ?? {}), ...data }, updateTime: `u${this.writes.length}` });
    return { path, data, updateTime: `u${this.writes.length}` };
  }
  doc(id: string) {
    return this.docs.get(`users/o/bridge/v1/requests/${id}`)!.data;
  }
}

const OK: VideoEnvelope = {
  ok: true,
  route: "video",
  video: { bytes: 1234, sha256: "ab".repeat(32), container: "mp4", durationSec: 210.5, width: 1280, height: 720, fps: 30, videoCodec: "avc1", audioCodec: "mp4a", source: { site: "youtube", id: "dQw4w9WgXcQ", title: "t" }, startedAt: "2026-12-16T15:00:00.000Z", uploadedAt: "2026-12-16T15:01:00.000Z" },
};

function listening(handle: (document: { id: string; body: Record<string, unknown>; deadlineAt: string | null }, signal: AbortSignal) => Promise<VideoEnvelope>, over: { elsewhere?: () => boolean; taking?: boolean; session?: boolean } = {}) {
  const store = new FakeStore();
  const events: { level: string; type: string; msg: string }[] = [];
  const timers: (() => void)[] = [];
  const asked: { id: string; body: Record<string, unknown>; deadlineAt: string | null; signal: AbortSignal }[] = [];
  const requests = new VideoRequests({
    session: () => (over.session === false ? null : { store: store as never, owner: "o" }),
    taking: () => over.taking ?? true,
    ...(over.elsewhere ? { elsewhere: over.elsewhere } : {}),
    route: { handle: async (document, signal) => (asked.push({ id: document.id, body: document.body, deadlineAt: document.deadlineAt, signal }), handle(document, signal)) },
    record: (e) => events.push(e),
    now: () => NOW,
    setTimeout: (fn) => (timers.push(fn), {}),
    sleep: async () => undefined,
  });
  return { store, events, requests, asked, timers };
}

describe("bloomwinnow's video request over the bridge (card V2)", () => {
  it("takes an open video request, runs abcd's route on its body, and answers done with response.video only", async () => {
    const h = listening(async () => OK);
    h.store.open("brq_video_j1_dl", { route: "video", body: body(), createdAt: "2026-12-16T14:59:00.000Z", deadlineAt: "2026-12-16T15:30:00.000Z" });
    await h.requests.poll();
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatchObject({ id: "brq_video_j1_dl", body: body(), deadlineAt: "2026-12-16T15:30:00.000Z" });
    // The claim, then the answer: only the fields a seat's request names.
    expect(h.store.writes[0]!.data).toEqual({ status: "working", startedAt: new Date(NOW), updatedAt: new Date(NOW) });
    expect(h.store.writes[0]!.options).toEqual({ mask: ["status", "startedAt", "updatedAt"], updateTime: "t0" });
    expect(h.store.writes[1]!.data).toEqual({ status: "done", response: { video: OK.video }, finishedAt: new Date(NOW), updatedAt: new Date(NOW) });
    expect(h.store.writes[1]!.options).toEqual({ mask: ["status", "response", "finishedAt", "updatedAt"] });
    expect(h.store.writes).toHaveLength(2);
    expect(h.events.map((e) => e.type)).toEqual(["bridge.request_taken", "bridge.request_done"]);
    // Nothing of the body in a record: neither the link nor the upload address.
    expect(JSON.stringify(h.events)).not.toMatch(/youtube|SESSION-SENTINEL|storage\.googleapis/);
  });

  it("answers an error as abcd's code, message, kind and retryAfterSec, the reason kept", async () => {
    const h = listening(async () => ({ ok: false, route: "video", error: { code: "rate_limited", message: "20 downloads have been made today", detail: { kind: "day" }, retryAfterSec: 3600 } }));
    h.store.open("brq_video_j2_dl", { route: "video", body: body() });
    await h.requests.poll();
    expect(h.store.writes[1]!.data).toMatchObject({ status: "error", error: { code: "rate_limited", message: "20 downloads have been made today", detail: { kind: "day" }, retryAfterSec: 3600 } });
    expect(h.store.writes[1]!.options).toEqual({ mask: ["status", "error", "finishedAt", "updatedAt"] });
    expect(h.events.map((e) => e.type)).toEqual(["bridge.request_taken", "bridge.request_failed"]);
    expect(h.events[1]!.msg).toBe("a video request ended rate_limited (day)");
  });

  it("uses the document's deadline where it has one, else 60 minutes from the claim", async () => {
    const h = listening(async () => OK);
    h.store.open("a", { route: "video", body: body() });
    await h.requests.poll();
    expect(h.asked[0]!.deadlineAt).toBe(new Date(NOW + 3_600_000).toISOString());
  });

  it("leaves seat and program requests alone, and is left alone by the seat poll", async () => {
    const h = listening(async () => OK);
    h.store.open("seat1", { route: "seat", body: { site: "chatgpt.com", mode: "chat", input: [] } });
    h.store.open("prog1", { route: "seat", body: { site: "claude-code", input: [] } });
    await h.requests.poll();
    expect(h.asked).toHaveLength(0);
    expect(h.store.writes).toHaveLength(0);
    // The seat poll, given a video request among its open ones, never takes it.
    const store = new FakeStore();
    store.open("brq_video_j3_dl", { route: "video", body: body() });
    const turns: unknown[] = [];
    const seats = new SeatRequests({ session: () => ({ store: store as never, owner: "o" }), taking: () => true, chromeRunning: async () => true, turn: async (r) => (turns.push(r), { ok: false, error: "unavailable", message: "x", detail: "x", trace: [], by: null } as never), record: () => undefined, now: () => NOW, setTimeout: () => ({}), sleep: async () => undefined });
    await seats.poll();
    expect(turns).toHaveLength(0);
    expect(store.writes).toHaveLength(0);
  });

  it("needs neither the owner's Chrome nor a seat's placement: a poll with `taking` on and no Chrome dependency at all runs it", async () => {
    // VideoRequestDeps has no Chrome check and no placement; the only gates are the session and the take_requests switch.
    const h = listening(async () => OK);
    h.store.open("x", { route: "video", body: body() });
    await h.requests.poll();
    expect(h.store.doc("x")["status"]).toBe("done");
  });

  it("makes no query at all while take_requests is off or the bridge is not paired", async () => {
    const off = listening(async () => OK, { taking: false });
    off.store.open("x", { route: "video", body: body() });
    await off.requests.poll();
    expect(off.store.wheres).toHaveLength(0);
    const unpaired = listening(async () => OK, { session: false });
    await unpaired.requests.poll();
    expect(unpaired.store.wheres).toHaveLength(0);
    expect(off.store.doc("x")["status"]).toBe("open");
  });

  it("takes a request once: one that changed before the claim is left", async () => {
    const h = listening(async () => OK);
    h.store.open("x", { route: "video", body: body() });
    h.store.docs.get("users/o/bridge/v1/requests/x")!.updateTime = "t1";
    const stale = h.store.where.bind(h.store);
    h.store.where = async (...args) => (await stale(...args)).map((d) => ({ ...d, updateTime: "t0" }));
    await h.requests.poll();
    expect(h.asked).toHaveLength(0);
    expect(h.events.map((e) => e.type)).toEqual(["bridge.request_skipped"]);
  });

  it("stops the job and writes nothing more when the request is cancelled or expired meanwhile", async () => {
    let release!: (e: VideoEnvelope) => void;
    const h = listening((_d, signal) => new Promise<VideoEnvelope>((resolve) => ((release = resolve), signal.addEventListener("abort", () => resolve({ ok: false, route: "video", error: { code: "timeout", message: "stopped" } })))));
    h.store.open("x", { route: "video", body: body() });
    const running = h.requests.poll();
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    expect(h.asked).toHaveLength(1);
    // bloomwinnow closes it; the next watch (the first timer scheduled) sees that.
    h.store.docs.get("users/o/bridge/v1/requests/x")!.data["status"] = "cancelled";
    h.timers[0]!();
    await running;
    expect(h.asked[0]!.signal.aborted).toBe(true);
    expect(h.store.writes).toHaveLength(1);
    expect(h.events.map((e) => e.type)).toEqual(["bridge.request_taken", "bridge.request_closed"]);
    void release;
  });

  it("card V3: queries and takes nothing while abcd-video is not this node's to use, and leaves the request open", async () => {
    const h = listening(async () => OK, { elsewhere: () => true });
    h.store.open("b", { route: "video", body: body() });
    await h.requests.poll();
    expect(h.store.wheres).toEqual([]);
    expect(h.store.writes).toEqual([]);
    expect(h.store.doc("b")["status"]).toBe("open");
    // Gone while the query was out: still nothing taken.
    let looks = 0;
    const late = listening(async () => OK, { elsewhere: () => ++looks > 1 });
    late.store.open("c", { route: "video", body: body() });
    await late.requests.poll();
    expect(late.store.wheres).toHaveLength(1);
    expect(late.store.writes).toEqual([]);
  });

  it("card V3: with no hold on it the mini goes on as before and any other node never does; with one, the hold says", () => {
    const holds = (governs: boolean, usable: boolean) => ({ governs: () => governs, useBlocked: () => governs && !usable });
    expect(usedElsewhere(null, ABCD_VIDEO, "mini")).toBe(false);
    expect(usedElsewhere(null, ABCD_VIDEO, "linuxbox")).toBe(true);
    expect(usedElsewhere(holds(false, false), ABCD_VIDEO, "mini")).toBe(false);
    expect(usedElsewhere(holds(false, false), ABCD_VIDEO, "linuxbox")).toBe(true);
    for (const node of ["mini", "linuxbox"]) {
      expect(usedElsewhere(holds(true, false), ABCD_VIDEO, node)).toBe(true);
      expect(usedElsewhere(holds(true, true), ABCD_VIDEO, node)).toBe(false);
    }
  });

  it("card V3: a hold lost while the download runs stops it and writes nothing more", async () => {
    let elsewhere = false;
    let aborted = false;
    const h = listening((_d, signal) => new Promise((resolve) => signal.addEventListener("abort", () => ((aborted = true), resolve({ ok: false, route: "video", error: { code: "timeout", message: "stopped" } })))), { elsewhere: () => elsewhere });
    h.store.open("d", { route: "video", body: body() });
    const done = h.requests.poll();
    await expect.poll(() => h.asked.length).toBe(1);
    elsewhere = true;
    h.timers[0]!();
    await done;
    expect(aborted).toBe(true);
    expect(h.store.writes.map((w) => w.data["status"])).toEqual(["working"]);
    expect(h.events.at(-1)!.type).toBe("bridge.request_left");
  });

  it("answers invalid for a body that is not an object, and never calls the route", async () => {
    const h = listening(async () => OK);
    h.store.open("x", { route: "video", body: "not a body" });
    await h.requests.poll();
    expect(h.asked).toHaveLength(0);
    expect(h.store.writes[1]!.data).toMatchObject({ status: "error", error: { code: "invalid" } });
  });
});

describe("abcd's route as bloomwinnow's request reaches it (card V2)", () => {
  async function rig(elsewhere?: () => boolean, onSleep?: (ms: number) => void) {
    const dir = await mkdtemp(join(tmpdir(), "bridge-video-"));
    tidy.push(() => rm(dir, { recursive: true, force: true }));
    const registry = new Registry({ config: parseConfig(yaml(baseConfig())), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const put: unknown[] = [];
    const route = makeVideoRoute({
      registry,
      logger: pino({ level: "silent" }),
      workDir: dir,
      // No yt-dlp, no ffprobe: a fake runner that answers the page read, writes the download where yt-dlp is told to, and answers the probe.
      run: async (bin, args) => {
        const a = [...args];
        if (a.includes("--dump-single-json")) return { code: 0, stdout: JSON.stringify({ id: "dQw4w9WgXcQ", title: "A short film", duration: 210.4, _type: "video", is_live: false }), stderr: "", stopped: null, truncated: false };
        if (a.includes("-o")) {
          await writeFile(a[a.indexOf("-o") + 1]!.replace("%(ext)s", "mp4"), Buffer.alloc(1000, 7));
          return { code: 0, stdout: "", stderr: "", stopped: null, truncated: false };
        }
        void bin;
        return { code: 0, stdout: JSON.stringify({ streams: [{ codec_type: "video", codec_name: "h264", width: 1280, height: 720, avg_frame_rate: "30/1" }, { codec_type: "audio", codec_name: "aac" }], format: { duration: "210.5" } }), stderr: "", stopped: null, truncated: false };
      },
      put: async (url, file, size) => void put.push({ host: url.hostname, size }),
      sleep: async (ms) => onSleep?.(ms),
      now: () => NOW,
      ...(elsewhere ? { elsewhere } : {}),
    });
    return { registry, route, put };
  }

  it("downloads and uploads once to a resumable session URI, counts one of abcd's twenty, and answers the four fields bloomwinnow reads", async () => {
    const { registry, route, put } = await rig();
    const h = listening(async (d, s) => route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
    h.store.open("brq_video_j4_dl", { route: "video", body: body() });
    await h.requests.poll();
    expect(put).toEqual([{ host: "storage.googleapis.com", size: 1000 }]);
    const written = h.store.doc("brq_video_j4_dl");
    expect(written["status"]).toBe("done");
    const video = (written["response"] as { video: Record<string, unknown> }).video;
    expect(video).toMatchObject({ bytes: 1000, sha256: createHash("sha256").update(Buffer.alloc(1000, 7)).digest("hex"), container: "mp4" });
    expect(typeof video["durationSec"]).toBe("number");
    expect(video["sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(registry.store.counters(DOWNLOADS_KEY, "2026-12-16").sessions_today).toBe(1);
    expect(JSON.stringify(h.events)).not.toContain("SESSION-SENTINEL");
  });

  it("refuses a channel, a playlist and a handle `invalid` before anything is fetched or counted", async () => {
    const { registry, route, put } = await rig();
    for (const url of ["https://www.youtube.com/@somehandle", "https://www.youtube.com/channel/UCxxxxxxxxxxxxxxxxxxxxxx", "https://www.youtube.com/playlist?list=PLabcdefghijk"]) {
      const h = listening(async (d, s) => route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
      h.store.open("brq_video_j5_dl", { route: "video", body: body({ url }) });
      await h.requests.poll();
      expect(h.store.doc("brq_video_j5_dl")).toMatchObject({ status: "error", error: { code: "invalid" } });
    }
    expect(put).toEqual([]);
    expect(registry.store.counters(DOWNLOADS_KEY, "2026-12-16").sessions_today).toBe(0);
  });

  it("card V3: starts nothing and counts nothing where the hold is another node's, and answers `unavailable` at once, or goes while the job waits for the gap", async () => {
    // Never held here.
    const away = await rig(() => true);
    const first = listening(async (d, s) => away.route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
    first.store.open("v1", { route: "video", body: body() });
    await first.requests.poll();
    expect(first.store.writes.map((w) => w.data["status"])).toEqual(["working", "error"]);
    expect(first.store.doc("v1")["error"]).toMatchObject({ code: "unavailable", retryAfterSec: 120 });
    expect(first.events.map((e) => e.type)).toEqual(["bridge.request_taken", "bridge.request_failed"]);
    // Lost during the 120 s wait: the check is made again directly before the start.
    let lost = false;
    const here = await rig(() => lost, () => void (lost = true));
    here.route.seedLastStart(NOW - 1_000);
    const second = listening(async (d, s) => here.route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
    second.store.open("v2", { route: "video", body: body() });
    await second.requests.poll();
    expect(second.store.writes.map((w) => w.data["status"])).toEqual(["working", "error"]);
    expect(second.store.doc("v2")["error"]).toMatchObject({ code: "unavailable", retryAfterSec: 120 });
    for (const { registry, put } of [away, here]) {
      expect(registry.store.counters(DOWNLOADS_KEY, "2026-12-16").sessions_today).toBe(0);
      expect(put).toEqual([]);
    }
  });

  it("card V3: a node that takes abcd-video over has the other's count, last start and stop before its first download", async () => {
    const waits: number[] = [];
    const other = await rig();
    const here = await rig(() => false, (ms) => waits.push(ms));
    const from = new RegistryHoldState({ registry: other.registry, now: () => NOW });
    const into = new RegistryHoldState({ registry: here.registry, video: () => here.route, now: () => NOW });
    other.registry.store.increment(DOWNLOADS_KEY, "sessions_today", VIDEO_DAILY_LIMIT - 1, "2026-12-16");
    const ask = async (id: string) => {
      const h = listening(async (d, s) => here.route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
      h.store.open(id, { route: "video", body: body() });
      await h.requests.poll();
      return h.store.doc(id);
    };
    const doc = from.snapshot(ABCD_VIDEO, NOW);
    doc.counts["route:abcd-video"]!.hour = [NOW - 30_000];
    into.seed(ABCD_VIDEO, doc, NOW);
    expect(here.route.health()).toMatchObject({ usedToday: VIDEO_DAILY_LIMIT - 1, youtubeStopped: false });
    other.registry.store.increment(DOWNLOADS_KEY, "sessions_today", 1, "2026-12-16");
    into.seed(ABCD_VIDEO, from.snapshot(ABCD_VIDEO, NOW), NOW);
    expect(await ask("day")).toMatchObject({ status: "error", error: { code: "rate_limited", detail: { kind: "day" } } });
    other.registry.store.increment(SITE_STOP_KEY, "interstitials_today", 1, "2026-12-16");
    into.seed(ABCD_VIDEO, from.snapshot(ABCD_VIDEO, NOW), NOW);
    expect(await ask("stop")).toMatchObject({ status: "error", error: { code: "rate_limited", detail: { kind: "site" } } });
    expect(waits).toEqual([]);

    // The last start alone: the next download waits out what is left of the 120 s.
    let stopWaiting = false;
    const gap = await rig(() => stopWaiting, (ms) => (waits.push(ms), (stopWaiting = true)));
    const gapState = new RegistryHoldState({ registry: gap.registry, video: () => gap.route, now: () => NOW });
    const starts = from.snapshot(ABCD_VIDEO, NOW);
    starts.pauses = {};
    starts.counts["route:abcd-video"] = { hour: [NOW - 30_000], day: 1, dayStart: starts.counts["route:abcd-video"]!.dayStart };
    gapState.seed(ABCD_VIDEO, starts, NOW);
    const h = listening(async (d, s) => gap.route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
    h.store.open("gap", { route: "video", body: body() });
    await h.requests.poll();
    expect(waits).toEqual([VIDEO_MIN_GAP_MS - 30_000]);
  });

  it("answers rate_limited kind day once abcd's twenty are used, whichever of the two asked", async () => {
    const { registry, route, put } = await rig();
    registry.store.increment(DOWNLOADS_KEY, "sessions_today", VIDEO_DAILY_LIMIT, "2026-12-16");
    const h = listening(async (d, s) => route.handle({ ...d, route: "video", status: "working", createdAt: "" }, s));
    h.store.open("brq_video_j6_dl", { route: "video", body: body() });
    await h.requests.poll();
    expect(h.store.doc("brq_video_j6_dl")).toMatchObject({ status: "error", error: { code: "rate_limited", detail: { kind: "day" } } });
    expect(put).toEqual([]);
  });
});

describe("the upload to a resumable session URI (card V2)", () => {
  it("takes the session URI as abcd's check takes a signed one, and a PUT is done on 200 or 201 alone", async () => {
    expect(parseUploadUrl(SESSION)).not.toBeNull();
    expect(parseUploadUrl("https://example.com/upload?upload_id=x")).toBeNull();
    const dir = await mkdtemp(join(tmpdir(), "bridge-put-"));
    tidy.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "v.mp4");
    await writeFile(file, Buffer.alloc(500, 1));
    for (const [status, done] of [[200, true], [201, true], [308, false], [403, false]] as const) {
      const seen: http.IncomingHttpHeaders[] = [];
      const server = http.createServer((request, response) => {
        seen.push(request.headers);
        request.resume();
        request.on("end", () => response.writeHead(status).end());
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      tidy.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/upload?upload_id=x`);
      const put = putFile(url, file, 500, { signal: new AbortController().signal, timeoutMs: 5000 });
      if (done) await expect(put).resolves.toBeUndefined();
      else await expect(put).rejects.toMatchObject({ status });
      expect(seen[0]).toMatchObject({ "content-type": "video/mp4", "content-length": "500" });
    }
  });
});
