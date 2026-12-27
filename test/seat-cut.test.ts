// Card x6 (plan 07643f6; contract §5.8): onebrowser cuts a gemini chat video over 20 minutes into parts. The arithmetic, the
// added line's text, the retry and the refusals (a scripted ffmpeg and ffprobe), and one cut for real on a short clip made here
// by ffmpeg's lavfi sources (fixtures only: no site, no account, nothing of the owner's).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clock, clockHms, CUT_ABOVE_S, CUT_PARTS_MAX, cutLine, cutPlan, cutVideo, lengthWords, partName, PART_OVER_RATIO, videoLength, videoTotalRefusal, VIDEO_SECONDS_SLACK } from "../src/seats/cut.ts";
import { cutAboveSOf, SITE_RULES, takesOf, videoSecondsOf } from "../src/seats/catalog.ts";
import { FFMPEG, FFPROBE, type ToolResult } from "../src/media/tools.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-cut-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Card x8 (plan 9a4fe4c): gemini takes an hour of video in one message on the owner's plan (turn 340: 60 minutes in 3 parts read whole; 341: 90 minutes in 5 stopped).
describe("a request's video in one message (card x8)", () => {
  it("is a catalog figure of gemini's chat alone, published in takes only where set", () => {
    expect(SITE_RULES["gemini.google.com"].files.videoSeconds).toBe(3600);
    expect(videoSecondsOf("gemini.google.com", "chat")).toBe(3600);
    expect(videoSecondsOf("gemini.google.com", "task")).toBe(0);
    expect(videoSecondsOf("chatgpt.com", "chat")).toBe(0);
    expect(videoSecondsOf("claude.ai", "chat")).toBe(0);
    expect(takesOf("gemini.google.com", "chat")).toMatchObject({ videoSeconds: 3600 });
    expect(takesOf("chatgpt.com", "chat") ?? {}).not.toHaveProperty("videoSeconds");
    expect(VIDEO_SECONDS_SLACK).toBe(1);
  });

  it("says its refusal in the manager's words, a length as whole hours, minutes or seconds", () => {
    expect(videoTotalRefusal(5400, 3600)).toBe("the request's video runs 1:30:00, over gemini's 1 hour of video in one message");
    expect(videoTotalRefusal(3601.5, 3600)).toBe("the request's video runs 1:00:02, over gemini's 1 hour of video in one message");
    expect(lengthWords(7200)).toBe("2 hours");
    expect(lengthWords(5400)).toBe("90 minutes");
    expect(lengthWords(4)).toBe("4 seconds");
    expect(lengthWords(1)).toBe("1 second");
  });

  it("reads a file's length by ffprobe, null where it cannot be read", async () => {
    const file = join(dir, "1.mp4");
    writeFileSync(file, "x");
    const tools = scripted(3600.02, () => []);
    expect(await videoLength(file, new AbortController().signal, tools.deps)).toBe(3600);
    expect(await videoLength(join(dir, "9.mp4"), new AbortController().signal, tools.deps)).toBeNull();
  });
});

describe("the arithmetic of a cut", () => {
  it("is not a cut at or under the figure, and ceil(d / figure) parts of d / n above it", () => {
    expect(CUT_ABOVE_S).toBe(1200);
    expect(PART_OVER_RATIO * CUT_ABOVE_S).toBe(1260);
    expect(cutPlan(600, 1200)).toEqual({ parts: 1, eachS: 600 });
    expect(cutPlan(1200, 1200)).toEqual({ parts: 1, eachS: 1200 });
    expect(cutPlan(1200.1, 1200)).toMatchObject({ parts: 2 });
    expect(cutPlan(1800, 1200)).toEqual({ parts: 2, eachS: 900 });
    expect(cutPlan(2400, 1200)).toEqual({ parts: 2, eachS: 1200 });
    expect(cutPlan(3601, 1200)).toMatchObject({ parts: 4 });
    expect(cutPlan(12_000, 1200)).toMatchObject({ parts: 10 });
    expect(cutPlan(12_001, 1200)).toMatchObject({ parts: 11 });
    expect(CUT_PARTS_MAX).toBe(10);
  });

  it("reads seconds as m:ss and h:mm:ss", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(1201)).toBe("20:01");
    expect(clock(3900)).toBe("65:00");
    expect(clockHms(1800)).toBe("0:30:00");
    expect(clockHms(5403.4)).toBe("1:30:03");
  });

  it("names a part by the turn's own file name, and the line says what the parts are", () => {
    expect(partName("/t/turn-x/1.mp4", 2, 3)).toBe("1.part2of3.mp4");
    const names = ["1.part1of3.mp4", "1.part2of3.mp4", "1.part3of3.mp4"];
    expect(cutLine("1.mp4", names, [0, 1201, 2400], 3600)).toBe(
      "The attached files 1.part1of3.mp4 through 1.part3of3.mp4 are one video, 1.mp4, cut in order: part 1 starts at 0:00, part 2 at 20:01, part 3 at 40:00; it runs 1:00:00 in all. Treat them as one video and give times from its start.",
    );
    expect(cutLine("1.mp4", names.slice(0, 2), [0, 900], 1800)).toBe(
      "The attached files 1.part1of3.mp4 and 1.part2of3.mp4 are one video, 1.mp4, cut in order: part 1 starts at 0:00, part 2 at 15:00; it runs 0:30:00 in all. Treat them as one video and give times from its start.",
    );
  });

  it("is a catalog figure of gemini's chat video alone", () => {
    expect(SITE_RULES["gemini.google.com"].files.cutAboveS).toBe(1200);
    expect(cutAboveSOf("gemini.google.com", "chat", "video")).toBe(1200);
    expect(cutAboveSOf("gemini.google.com", "chat", "audio")).toBe(0);
    expect(cutAboveSOf("gemini.google.com", "chat", "image")).toBe(0);
    expect(cutAboveSOf("gemini.google.com", "task", "video")).toBe(0);
    expect(cutAboveSOf("chatgpt.com", "chat", "video")).toBe(0);
    expect(cutAboveSOf("claude.ai", "chat", "video")).toBe(0);
  });
});

/**
 * A scripted ffprobe and ffmpeg: ffprobe answers a file's length by its name; ffmpeg writes the segment files the script gives for
 * the part length it was asked for (so a retry with one part more can come out right).
 */
function scripted(total: number, segments: (eachS: number) => number[]) {
  const lengths = new Map<string, number>([["1.mp4", total]]);
  const asked: number[] = [];
  const run = async (bin: string, args: readonly string[]): Promise<ToolResult> => {
    const done = (stdout = "", code = 0): ToolResult => ({ code, stdout, stderr: "", stopped: null, truncated: false });
    if (bin === "ffprobe") {
      const name = String(args.at(-1)).split("/").at(-1)!;
      const at = lengths.get(name);
      return at === undefined ? done("", 1) : done(JSON.stringify({ streams: [{ codec_type: "video", codec_name: "h264", width: 16, height: 16, avg_frame_rate: "10/1" }], format: { duration: String(at) } }));
    }
    const each = Number(args[args.indexOf("-segment_time") + 1]);
    asked.push(each);
    const pattern = String(args.at(-1));
    segments(each).forEach((len, i) => {
      const file = pattern.replace("%d", String(i + 1));
      writeFileSync(file, `part ${i + 1}`);
      lengths.set(file.split("/").at(-1)!.replace(/\.cut(\d+)/, (_m, d) => `.part${d}of${segments(each).length}`), len);
      lengths.set(file.split("/").at(-1)!, len);
    });
    return done();
  };
  return { run: run as never, asked, deps: { run: run as never, ffmpeg: "ffmpeg", ffprobe: "ffprobe", home: dir } };
}

describe("cutting a video, with scripted tools", () => {
  const input = (aboveS = 1200) => {
    const file = join(dir, "1.mp4");
    writeFileSync(file, "the whole video");
    return { file, n: 1, aboveS, signal: new AbortController().signal };
  };

  it("leaves a video at or under the figure, or whose length cannot be read, as it is", async () => {
    expect(await cutVideo(input(), scripted(1200, () => []).deps)).toEqual({ cut: false, totalS: 1200 });
    expect(await cutVideo({ ...input(), file: join(dir, "2.mp4") }, scripted(1200, () => []).deps)).toEqual({ cut: false, totalS: null });
    expect(readdirSync(dir)).toEqual(["1.mp4"]);
  });

  it("cuts a long video into parts by stream copy, reads each part's length, and starts each where the last ended", async () => {
    const tools = scripted(2400, (each) => [each + 3, each - 3]);
    const done = await cutVideo(input(), tools.deps);
    expect(done).toMatchObject({ cut: true, totalS: 2400 });
    if (!("cut" in done) || !done.cut) throw new Error("not cut");
    expect(done.parts.map((p) => p.file.split("/").at(-1))).toEqual(["1.part1of2.mp4", "1.part2of2.mp4"]);
    expect(done.parts.map((p) => p.lengthS)).toEqual([1203, 1197]);
    expect(done.parts.map((p) => p.startS)).toEqual([0, 1203]);
    expect(done.parts[0]!.sha256).toBe(createHash("sha256").update("part 1").digest("hex"));
    expect(tools.asked).toEqual([1200]);
    expect(readdirSync(dir).sort()).toEqual(["1.mp4", "1.part1of2.mp4", "1.part2of2.mp4"]);
  });

  it("cuts once more with one part more where a part runs over 1260 s, and refuses where it is still over", async () => {
    // 2400 s in 2: the keyframes leave 1300 s; in 3 they leave 800 each.
    const again = scripted(2400, (each) => (each > 1000 ? [1300, 1100] : [800, 800, 800]));
    const done = await cutVideo(input(), again.deps);
    expect(done).toMatchObject({ cut: true });
    if (!("cut" in done) || !done.cut) throw new Error("not cut");
    expect(done.parts).toHaveLength(3);
    expect(again.asked).toEqual([1200, 800]);
    expect(readdirSync(dir).sort()).toEqual(["1.mp4", "1.part1of3.mp4", "1.part2of3.mp4", "1.part3of3.mp4"]);

    const stuck = scripted(2400, () => [1300, 1100]);
    const refused = await cutVideo(input(), stuck.deps);
    expect(refused).toMatchObject({ refused: expect.stringMatching(/^file 1 could not be cut into parts of at most 21:00: its keyframes leave a part of 21:40/) });
    expect(stuck.asked).toHaveLength(2);
    expect(readdirSync(dir)).toEqual(["1.mp4"]);
  });

  it("refuses a video that would need more than 10 parts, before cutting, naming its length", async () => {
    const tools = scripted(12_001, () => []);
    const refused = await cutVideo(input(), tools.deps);
    expect(refused).toEqual({ refused: "file 1 runs 3:20:01, over our cap of 200 minutes of video (10 parts of 20 minutes); it would need 11 parts" });
    expect(tools.asked).toEqual([]);
    // And one that needs 10 and comes out 11 on the keyframes is refused after.
    const eleven = scripted(11_000, () => Array.from({ length: 11 }, () => 1000));
    expect(await cutVideo(input(), eleven.deps)).toMatchObject({ refused: expect.stringMatching(/would need 11 parts$/) });
    expect(readdirSync(dir)).toEqual(["1.mp4"]);
  });

  it("refuses with ffmpeg's last words where it fails, and stops where the request is cancelled", async () => {
    const failing = scripted(2500, () => []);
    const bad = { ...failing.deps, run: (async (bin: string, args: readonly string[]) => (bin === "ffmpeg" ? { code: 1, stdout: "", stderr: "x\nMuxer does not support this stream", stopped: null, truncated: false } : (failing.run as (b: string, a: readonly string[]) => Promise<ToolResult>)(bin, args))) as never };
    expect(await cutVideo(input(), bad)).toEqual({ refused: "file 1 could not be cut into parts (ffmpeg: Muxer does not support this stream)" });
    const stop = new AbortController();
    const quiet = scripted(2500, (each) => [each, each]);
    const cancelling = { ...quiet.deps, run: (async (bin: string, args: readonly string[]) => {
      const result = await (quiet.run as (b: string, a: readonly string[]) => Promise<ToolResult>)(bin, args);
      if (bin === "ffmpeg") stop.abort();
      return result;
    }) as never };
    expect(await cutVideo({ ...input(), signal: stop.signal }, cancelling)).toEqual({ refused: "file 1 was being cut when the request was cancelled" });
    expect(readdirSync(dir)).toEqual(["1.mp4"]);
  });
});

const haveTools = existsSync(FFMPEG) && existsSync(FFPROBE);

describe.skipIf(!haveTools)("cutting a short clip for real (ffmpeg's lavfi sources; the figure passed low)", () => {
  it("cuts a 6 s clip at 3 s into two parts that add up, and a clip under the figure not at all", () => {
    // A keyframe every second, so the cut lands at 3 s.
    const clip = join(dir, "1.mp4");
    execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=160x120:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip]);
    const read = (file: string) => Number((JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", file]).toString()) as { format: { duration: string } }).format.duration);
    expect(read(clip)).toBeGreaterThan(5.5);
    return (async () => {
      const done = await cutVideo({ file: clip, n: 1, aboveS: 3.2, signal: new AbortController().signal });
      expect(done).toMatchObject({ cut: true });
      if (!("cut" in done) || !done.cut) throw new Error("not cut");
      expect(done.parts).toHaveLength(2);
      expect(done.parts.map((p) => p.file.split("/").at(-1))).toEqual(["1.part1of2.mp4", "1.part2of2.mp4"]);
      expect(done.parts[0]!.startS).toBe(0);
      expect(done.parts[1]!.startS).toBeCloseTo(done.parts[0]!.lengthS, 5);
      expect(done.parts[0]!.lengthS + done.parts[1]!.lengthS).toBeCloseTo(done.totalS, 0);
      for (const part of done.parts) {
        expect(read(part.file)).toBeCloseTo(part.lengthS, 1);
        expect(part.sha256).toBe(createHash("sha256").update(readFileSync(part.file)).digest("hex"));
      }
      // The caller removes the original; here it is still beside its parts.
      expect(readdirSync(dir).sort()).toEqual(["1.mp4", "1.part1of2.mp4", "1.part2of2.mp4"]);
      for (const part of done.parts) rmSync(part.file);
      expect(await cutVideo({ file: clip, n: 1, aboveS: 60, signal: new AbortController().signal })).toMatchObject({ cut: false });
      expect(readdirSync(dir)).toEqual(["1.mp4"]);
    })();
  });
});
