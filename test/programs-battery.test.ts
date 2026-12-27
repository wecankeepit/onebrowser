/**
 * Card H8 (17 December 2026; contract program-seats §27 and §27.1): the hermes battery "contact-sheets-1": synthetic sheets with known answers, a
 * scorer, cost and spread, a run of ten turns on one model, the schedule that decides who is measured when, and `measured` in the catalog.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { programsSchema } from "../src/config/schema.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { ARTIFACT_MAX_FILES } from "../src/programs/folder.ts";
import { HERMES_MEASURING_TOOLS, NOUS_INFERENCE_BASE, readHermesRates } from "../src/programs/hermes.ts";
import { BATTERY_ID, batteryItems, CHECKS_PER_ROUND, type BatteryItem } from "../src/programs/battery/items.ts";
import { BATTERY_REQUEST_PREFIX, batteryFetchFileTo, figuresOf, runBattery, stat, turnCost, type BatteryTurn, type Rates } from "../src/programs/battery/run.ts";
import { BATTERY_RETRY_MS, BatteryScheduler, bestPublished, cannotWin, dueWhy, pickDue, projectedFullMean } from "../src/programs/battery/schedule.ts";
import { answersOf, scoreReply } from "../src/programs/battery/score.ts";
import { Store } from "../src/store/index.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "h8-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A PNG's pixels (8-bit RGB, filter none, as canvas.ts writes it). */
function decode(png: Buffer): { w: number; h: number; px: (x: number, y: number) => [number, number, number] } {
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data));
  return { w, h, px: (x, y) => { const at = y * (w * 3 + 1) + 1 + x * 3; return [raw[at]!, raw[at + 1]!, raw[at + 2]!]; } };
}

/** Connected blobs of a colour inside a rectangle (the tile's own area, below its label). */
function blobs(img: ReturnType<typeof decode>, x0: number, y0: number, w: number, h: number, near: [number, number, number]): number {
  const seen = new Set<number>();
  const is = (x: number, y: number) => img.px(x, y).every((v, i) => Math.abs(v - near[i]!) < 30);
  let n = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      if (seen.has(y * img.w + x) || !is(x, y)) continue;
      n++;
      const stack = [[x, y]] as [number, number][];
      while (stack.length) {
        const [cx, cy] = stack.pop()!;
        if (cx < x0 || cy < y0 || cx >= x0 + w || cy >= y0 + h || seen.has(cy * img.w + cx) || !is(cx, cy)) continue;
        seen.add(cy * img.w + cx);
        stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
      }
    }
  }
  return n;
}

const ITEMS = batteryItems();
const byId = (id: string) => ITEMS.find((i) => i.id === id)!;

describe("the battery's sheets", () => {
  it("is three small items of one 1280x720 sheet and two full-size items of twenty 1440x540 sheets, with 25 checks a round", () => {
    expect(BATTERY_ID).toBe("contact-sheets-1");
    expect(ITEMS.map((i) => [i.id, i.size])).toEqual([["small-details", "small"], ["small-cut-mark", "small"], ["small-captions", "small"], ["full-1", "full"], ["full-2", "full"]]);
    expect(ITEMS.reduce((n, i) => n + i.checks.length, 0)).toBe(CHECKS_PER_ROUND);
    expect(byId("small-details").checks).toHaveLength(7);
    expect(byId("small-cut-mark").checks).toHaveLength(4);
    expect(byId("small-captions").checks).toHaveLength(6);
    for (const item of ITEMS) {
      const sheets = item.sheets();
      expect(sheets.length).toBe(item.size === "small" ? 1 : 20);
      expect(sheets.length).toBeLessThanOrEqual(ARTIFACT_MAX_FILES);
      for (const s of sheets) {
        const img = decode(s.png);
        expect([img.w, img.h]).toEqual(item.size === "small" ? [1280, 720] : [1440, 540]);
      }
      // Every check's label is asked in the prompt, once, in order.
      item.checks.forEach((c, i) => {
        expect(c.label).toBe(`A${i + 1}`);
        expect(item.prompt).toContain(`\n${c.label}: `);
      });
    }
  });

  it("is drawn the same every time, and the two full-size items differ in pictures, transcript and answers", () => {
    const hash = (item: BatteryItem) => createHash("sha256").update(Buffer.concat(item.sheets().map((s) => s.png))).digest("hex");
    expect(hash(byId("full-1"))).toBe(hash(batteryItems().find((i) => i.id === "full-1")!));
    expect(hash(byId("full-1"))).not.toBe(hash(byId("full-2")));
    expect(byId("full-1").prompt).not.toBe(byId("full-2").prompt);
    expect(byId("full-1").checks).not.toEqual(byId("full-2").checks);
    // Timed transcript lines are in the full prompts, and not in the small ones.
    expect(byId("full-1").prompt).toMatch(/^\[\d+:\d{2}\] .+$/m);
    expect(byId("small-details").prompt).not.toMatch(/^\[\d+:\d{2}\]/m);
  });

  it("holds the answers it says: pixels read back (7 yellow dots at 0:06; green from 4:18; 5 red squares at 9:31; the key transcript line)", () => {
    const small = decode(byId("small-details").sheets()[0]!.png);
    // 0:06 is frame 3: row 0, column 3.
    expect(blobs(small, 960, 20, 320, 160, [250, 215, 40])).toBe(7);
    // 0:30, frame 15: two blue circles, three orange squares.
    expect(blobs(small, 960, 560, 320, 160, [50, 100, 235])).toBe(2);
    expect(blobs(small, 960, 560, 320, 160, [245, 140, 30])).toBe(3);

    const one = byId("full-1");
    const sheets = one.sheets().map((s) => decode(s.png));
    const tileAt = (second: number) => {
      const s = sheets[Math.floor(second / 30)]!;
      const j = second % 30;
      return { s, x: (j % 6) * 240, y: Math.floor(j / 6) * 108 };
    };
    const isGreen = (second: number) => { const t = tileAt(second); const p = t.s.px(t.x + 200, t.y + 100); return p[1] > p[0] + 50 && p[1] > p[2] + 40; };
    expect(isGreen(257)).toBe(false);
    expect(isGreen(258)).toBe(true);
    for (let s = 0; s < 258; s++) expect(isGreen(s), `${s}`).toBe(false);
    const red = (second: number) => { const t = tileAt(second); return blobs(t.s, t.x, t.y + 20, 240, 88, [225, 35, 35]); };
    expect(red(571)).toBe(5);
    for (const s of [566, 569, 570, 572, 573, 576]) expect(red(s), `${s}`).not.toBe(5);
    // The triangle first shows at 5:55 and the transcript line in force is the one at 5:52, alone in its neighbourhood.
    const yellow = (second: number) => { const t = tileAt(second); return blobs(t.s, t.x, t.y + 20, 240, 88, [250, 215, 40]); };
    expect(yellow(354)).toBe(0);
    expect(yellow(355)).toBe(1);
    const lines = [...one.prompt.matchAll(/^\[(\d+):(\d{2})\] (.+)$/gm)].map((m) => ({ at: Number(m[1]) * 60 + Number(m[2]), text: m[3]! }));
    expect(lines.filter((l) => l.at <= 355).at(-1)).toEqual({ at: 352, text: "the harbour bell rings twice and the flag goes up" });
    expect(lines.filter((l) => l.at > 352 && l.at < 365)).toEqual([]);
    expect(lines.length).toBeGreaterThan(30);
  });
});

describe("scoring", () => {
  const captions = byId("small-captions").checks;
  it("reads each labelled answer, through markdown, quotes, case and a caption kept on two lines", () => {
    const reply = ["Here is what I see:", "**A1:** \"The ferry leaves at 6:45", "from pier 9\"", "A2: BRING EXACT CHANGE FOR THE TOLL BOOTH.", "A3) Last call, gate 12, now boarding!", "A4: three", "A5: 0:04", "A6: 0:26 (the third caption)"].join("\n");
    expect(scoreReply(reply, captions)).toEqual({ right: 6, of: 6, missed: [] });
  });

  it("marks a wrong, partial or padded answer wrong, and the labels it missed", () => {
    const reply = ["A1: THE FERRY LEAVES AT 6:15 FROM PIER 9", "A2: BRING EXACT CHANGE", "A3: LAST CALL, GATE 12, NOW BOARDING! and then a long explanation of everything else in the frame", "A4: 4", "A5: 00:04", "A6: 0:25"].join("\n");
    expect(scoreReply(reply, captions)).toEqual({ right: 1, of: 6, missed: ["A1", "A2", "A3", "A4", "A6"] });
  });

  it("takes numbers as digits or words, and not a time's digits; times as m:ss or mm:ss; colours and directions by word, with the wrong one forbidden", () => {
    const d = byId("small-details").checks;
    const reply = ["A1: seven yellow dots", "A2: gate b-17", "A3: it points left", "A4: PIER 58", "A5: Green", "A6: 2", "A7: 3"].join("\n");
    expect(scoreReply(reply, d).right).toBe(7);
    expect(scoreReply("A1: at 0:06 there are 7", d).right).toBe(1);
    expect(scoreReply("A3: left, not right\nA5: green and red", d).right).toBe(0);
    const cut = byId("small-cut-mark").checks;
    expect(scoreReply("A1: 00:14\nA2: 0:22\nA3: top right corner\nA4: green", cut)).toEqual({ right: 4, of: 4, missed: [] });
    expect(scoreReply("A1: 0:14\nA2: 0:22\nA3: top left\nA4: blue", cut).missed).toEqual(["A3", "A4"]);
  });

  it("counts every check wrong for a turn that was refused, timed out, errored or empty", () => {
    for (const reply of [null, "", "   \n"]) expect(scoreReply(reply, captions)).toEqual({ right: 0, of: 6, missed: ["A1", "A2", "A3", "A4", "A5", "A6"] });
    // A reply that never labels its lines scores nothing.
    expect(scoreReply("I cannot help with that image.", captions).right).toBe(0);
  });

  it("takes the last mention of a label, so a restated question does not stand for the answer", () => {
    const m = answersOf("A1: What is the caption?\nA1: HELLO\nA2: x", ["A1", "A2"]);
    expect(m.get("A1")?.trim()).toBe("HELLO");
  });
});

describe("cost and spread", () => {
  const rates: Rates = { input: 2e-8, output: 1.5e-7, cacheRead: 9e-9, readAt: "2026-12-17T14:00:52.880Z" };
  it("charges uncached input, cached input and output at their listed rates, and cached input at the input rate where none is listed", () => {
    // The manager's deepseek a r2 turn of 17 December: 210,826 in of which 173,440 cached, 6,891 out, $0.0060 at 3.4e-8 / 4.6e-7 / 9e-9.
    expect(turnCost({ inputTokens: 210826, cachedInputTokens: 173440, outputTokens: 6891 }, { input: 3.4e-8, output: 4.6e-7, cacheRead: 9e-9, readAt: "" })).toBeCloseTo(0.0060, 4);
    expect(turnCost({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 100 }, rates)).toBeCloseTo(600 * 2e-8 + 400 * 9e-9 + 100 * 1.5e-7, 12);
    expect(turnCost({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 100 }, { ...rates, cacheRead: null })).toBeCloseTo(1000 * 2e-8 + 100 * 1.5e-7, 12);
    expect(turnCost({ inputTokens: 1000, outputTokens: 100 }, rates)).toBeCloseTo(1000 * 2e-8 + 100 * 1.5e-7, 12);
    expect(turnCost({ outputTokens: 5 }, rates)).toBeNull();
    expect(turnCost(null, rates)).toBeNull();
  });

  it("is a mean and the standard error of the mean", () => {
    expect(stat([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, se: Math.sqrt(32 / 7 / 8) });
    expect(stat([3])).toEqual({ mean: 3, se: 0 });
  });
});

const turn = (over: Partial<BatteryTurn>): BatteryTurn => ({ round: 1, item: "x", size: "small", requestId: "r", complete: true, ended: "ok", seconds: 10, usage: null, costUsd: 0.002, right: 1, of: 1, missed: [], endedAt: "2026-12-17T15:00:00.000Z", ...over });

describe("a run's figures", () => {
  it("is the §27 object: turns, right and of over all, cost and time over all and by size, and the last turn's time", () => {
    const turns = [
      ...[1, 2, 3, 4, 5, 6].map((n) => turn({ size: "small", costUsd: 0.001 * n, seconds: 10 * n, right: 3, of: 3 })),
      ...[1, 2, 3, 4].map((n) => turn({ size: "full", costUsd: 0.01 * n, seconds: 100 * n, right: 2, of: 2, endedAt: `2026-12-17T16:0${n}:00.000Z` })),
    ];
    const f = figuresOf(turns)!;
    expect(f).toMatchObject({ battery: "contact-sheets-1", turns: 10, right: 26, of: 26, at: "2026-12-17T16:04:00.000Z" });
    expect(f.bySize.small).toMatchObject({ turns: 6, costPerTurn: { mean: 0.0035 }, seconds: { mean: 35 } });
    expect(f.bySize.full).toMatchObject({ turns: 4, costPerTurn: { mean: 0.025 }, seconds: { mean: 250 } });
    expect(f.costPerTurn.mean).toBeCloseTo((0.021 + 0.1) / 10, 7);
    expect(f.costPerTurn.se).toBeGreaterThan(0);
    expect(Object.keys(f).sort()).toEqual(["at", "battery", "bySize", "costPerTurn", "of", "right", "seconds", "turns"]);
  });

  it("is null unless every full-size turn completed, and a small turn that failed only costs it right answers", () => {
    const small = [turn({}), turn({ complete: false, costUsd: null, right: 0, of: 3, ended: "unavailable:crash" })];
    const full = (n: number) => Array.from({ length: n }, () => turn({ size: "full" }));
    expect(figuresOf([...small, ...full(4)])).toMatchObject({ right: 4 * 1 + 1, of: 3 + 1 + 4 });
    expect(figuresOf([...small, ...full(3), turn({ size: "full", complete: false })])).toBeNull();
    expect(figuresOf([...small, ...full(3), turn({ size: "full", costUsd: null })])).toBeNull();
    expect(figuresOf(small)).toBeNull();
  });
});

/** A reply that answers every check of an item right, in the battery's own line form. */
function perfect(item: BatteryItem): string {
  const answers: Record<string, string> = {
    "small-details": "A1: 7\nA2: GATE B-17\nA3: left\nA4: PIER 58\nA5: green\nA6: 2\nA7: 3",
    "small-cut-mark": "A1: 0:14\nA2: 0:22\nA3: top right\nA4: green",
    "small-captions": "A1: THE FERRY LEAVES AT 6:45 FROM PIER 9\nA2: BRING EXACT CHANGE FOR THE TOLL BOOTH\nA3: LAST CALL, GATE 12, NOW BOARDING!\nA4: 3\nA5: 0:04\nA6: 0:26",
    "full-1": "A1: 4:18\nA2: OTTER 2694\nA3: 5:52\nA4: 5",
    "full-2": "A1: 6:07\nA2: MARLIN 4079\nA3: 8:37\nA4: 6",
  };
  return answers[item.id]!;
}

const RATES: Rates = { input: 2e-8, output: 1.5e-7, cacheRead: null, readAt: "2026-12-17T14:00:52.880Z" };
const ok = (text: string, usage = { inputTokens: 10_000, cachedInputTokens: 2_000, outputTokens: 500 }): TurnResult => ({ ok: true, text, finish: "stop", by: { surface: "hermes", model: "m", effort: null, tools: [], permissions: "default" }, usage, trace: [], artifacts: [], cleanup: () => undefined });
const failed = (error: "unavailable" | "auth_required", kind?: "allowance" | "crash" | "busy" | "model"): TurnResult => (error === "auth_required" ? { ok: false, error, detail: "not signed in", trace: [], by: null } : { ok: false, error, kind: kind ?? "crash", detail: `it was ${kind}`, trace: [], by: null });

describe("a battery run", () => {
  const script = (items: BatteryItem[]) => (request: ProgramRequest) => {
    const item = items.find((i) => request.input[0]!.content === i.prompt)!;
    return Promise.resolve(ok(perfect(item)));
  };

  it("asks ten turns through the seat, round by round, with the sheets as claims, and removes its folder", async () => {
    const work = tmp();
    const seen: ProgramRequest[] = [];
    const turns: BatteryTurn[] = [];
    let clock = 1_000_000;
    const result = await runBattery("qwen/qwen4-35b-a3b", RATES, "7", {
      work,
      now: () => (clock += 3_000),
      turn: (request) => {
        seen.push(request);
        // The claims' files exist when the turn runs and match their claims.
        for (const f of request.files) {
          const data = readFileSync(f.path);
          expect(data.length).toBe(f.bytes);
          expect(createHash("sha256").update(data).digest("hex")).toBe(f.sha256);
          expect(f.mime).toBe("image/png");
        }
        return script(ITEMS)(request);
      },
      onTurn: (t) => turns.push(t),
    });
    expect(result.status).toBe("complete");
    expect(seen).toHaveLength(10);
    expect(seen.map((r) => r.requestId)).toEqual(["1", "2"].flatMap((r) => ITEMS.map((i) => `${BATTERY_REQUEST_PREFIX}7_r${r}_${i.id}`)));
    for (const request of seen) {
      expect(request).toMatchObject({ surface: "hermes", model: "qwen/qwen4-35b-a3b", tools: [...HERMES_MEASURING_TOOLS] });
      expect(request.effort).toBeUndefined();
      expect(request.input).toHaveLength(1);
      expect(request.deadlineMs).toBeGreaterThan(0);
      expect(request.files.map((f) => f.n)).toEqual(request.files.map((_, i) => i + 1));
    }
    expect(seen.filter((r) => r.files.length === 20)).toHaveLength(4);
    expect(turns).toHaveLength(10);
    expect(result.figures).toMatchObject({ battery: "contact-sheets-1", turns: 10, right: 50, of: 50, bySize: { small: { turns: 6 }, full: { turns: 4 } } });
    // 8,000 uncached at 2e-8, 2,000 cached at the input rate, 500 out at 1.5e-7.
    expect(result.figures!.costPerTurn.mean).toBeCloseTo(10_000 * 2e-8 + 500 * 1.5e-7, 7);
    expect(result.figures!.costPerTurn.se).toBe(0);
    expect(result.figures!.seconds.mean).toBe(3);
    expect(existsSync(join(work, "7"))).toBe(false);
  });

  it("counts a wrong, empty or timed-out small turn wrong, goes on, and still publishes", async () => {
    const work = tmp();
    let n = 0;
    const result = await runBattery("m", RATES, "8", {
      work,
      turn: (request) => {
        n++;
        if (n === 1) return Promise.resolve(ok(""));
        if (n === 2) return Promise.resolve({ ...ok(perfect(ITEMS[1]!)), finish: "deadline" as const });
        if (n === 3) return Promise.resolve(failed("unavailable", "crash"));
        return script(ITEMS)(request);
      },
    });
    expect(result.status).toBe("complete");
    expect(result.turns.map((t) => t.ended).slice(0, 3)).toEqual(["ok", "deadline", "unavailable:crash"]);
    expect(result.figures).toMatchObject({ turns: 10, right: 50 - 7 - 4 - 6, of: 50 });
  });

  it("stops at a full-size turn that did not complete, and publishes nothing", async () => {
    for (const bad of [ok(""), { ...ok("A1: 4:18"), finish: "deadline" as const }, ok("A1: 4:18", {} as never), failed("unavailable", "crash")]) {
      const work = tmp();
      const asked: string[] = [];
      const result = await runBattery("m", RATES, "9", {
        work,
        turn: (request) => {
          asked.push(request.requestId);
          return request.files.length === 20 && asked.filter((r) => r.includes("full-1")).length === 1 ? Promise.resolve(bad) : script(ITEMS)(request);
        },
      });
      expect(result.status).toBe("incomplete");
      expect(result.figures).toBeNull();
      expect(result.why).toMatch(/full-size turn did not complete/);
      // Round 1's three small items and the first full one; nothing after.
      expect(asked).toHaveLength(4);
      expect(existsSync(join(work, "9"))).toBe(false);
    }
  });

  it("stops at once where the seat or the plan is not there (allowance, busy, a model gone, signed out), and keeps the reason", async () => {
    for (const bad of [failed("unavailable", "allowance"), failed("unavailable", "busy"), failed("unavailable", "model"), failed("auth_required")]) {
      let asked = 0;
      const result = await runBattery("m", RATES, "10", { work: tmp(), turn: () => { asked++; return Promise.resolve(bad); } });
      expect(asked).toBe(1);
      expect(result.status).toBe("incomplete");
      expect(result.why).toBeTruthy();
      expect(result.figures).toBeNull();
    }
  });

  it("stops before its next turn when told the daemon is closing", async () => {
    let n = 0;
    const result = await runBattery("m", RATES, "11", { work: tmp(), turn: script(ITEMS), stopped: () => n++ >= 2 });
    expect(result.status).toBe("incomplete");
    expect(result.turns).toHaveLength(2);
  });
});

describe("a battery turn's files", () => {
  it("are copied from the run's own folder and from nowhere else", () => {
    const root = tmp();
    const dest = join(tmp(), "in.png");
    mkdirSync(join(root, "1"), { recursive: true });
    writeFileSync(join(root, "1", "a.png"), "abc");
    expect(batteryFetchFileTo(root, { path: join(root, "1", "a.png") }, dest)).toEqual({ bytes: 3, sha256: createHash("sha256").update("abc").digest("hex") });
    expect(readFileSync(dest, "utf8")).toBe("abc");
    expect(() => batteryFetchFileTo(root, { path: "/etc/hosts" }, dest)).toThrow();
    expect(() => batteryFetchFileTo(root, { path: join(root, "..", "x") }, dest)).toThrow();
    expect(() => batteryFetchFileTo(root, { path: root }, dest)).toThrow();
  });
});

describe("hermes's listed rates", () => {
  it("are read per token with the cache rate where one is listed, and null where not", () => {
    const home = tmp();
    mkdirSync(join(home, "cache"));
    writeFileSync(join(home, "cache", "endpoint_model_metadata.json"), JSON.stringify({ [`${NOUS_INFERENCE_BASE} [sha256:abc]`]: { at: 1797507829, models: { "a/b": { pricing: { prompt: "0.000000034", completion: "0.00000046", cache_read: "0.0000000028" } }, "c/d": { pricing: { prompt: "0.00000002", completion: "0.00000015" } }, "e/f": { pricing: { prompt: "x", completion: "1" } } } } }));
    const rates = readHermesRates(home);
    expect(rates.get("a/b")).toEqual({ input: 3.4e-8, output: 4.6e-7, cacheRead: 2.8e-9, readAt: new Date(1797507829000).toISOString() });
    expect(rates.get("c/d")).toMatchObject({ input: 2e-8, output: 1.5e-7, cacheRead: null });
    expect(rates.has("e/f")).toBe(false);
  });
});

const row = (over: Record<string, unknown>) => ({ id: 1, surface: "hermes", model: "m", battery: BATTERY_ID, startedAt: "", finishedAt: "2026-12-17T00:00:00.000Z", status: "complete", why: null, input: RATES.input, output: RATES.output, cacheRead: null, ratesReadAt: null, right: 50, of: 50, figures: { at: "2026-12-17T00:00:00.000Z" }, ...over }) as never;
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-17T00:00:00.000Z");

describe("when a model is due", () => {
  it("is due when it has no complete run on this battery id, when its rates changed, and when its figures are 30 days old; not otherwise", () => {
    expect(dueWhy(RATES, { latest: null, complete: null }, T0)).toBe("new");
    expect(dueWhy(RATES, { latest: row({}), complete: row({}) }, T0 + 29 * DAY)).toBeNull();
    expect(dueWhy(RATES, { latest: row({}), complete: row({}) }, T0 + 30 * DAY)).toBe("age");
    expect(dueWhy({ ...RATES, input: 3e-8 }, { latest: row({}), complete: row({}) }, T0 + DAY)).toBe("price");
    expect(dueWhy({ ...RATES, output: 3e-7 }, { latest: row({}), complete: row({}) }, T0 + DAY)).toBe("price");
    // The cache rate is not the listed price (§26's price is input and output).
    expect(dueWhy({ ...RATES, cacheRead: 1e-9 }, { latest: row({}), complete: row({}) }, T0 + DAY)).toBeNull();
  });

  it("is not due with no listed rates (it cannot be costed), while a run is going, or within six hours of an incomplete one", () => {
    expect(dueWhy(undefined, { latest: null, complete: null }, T0)).toBeNull();
    expect(dueWhy(RATES, { latest: row({ status: "running", finishedAt: null }), complete: null }, T0)).toBeNull();
    const bad = row({ status: "incomplete", figures: null, finishedAt: "2026-12-17T00:00:00.000Z" });
    expect(dueWhy(RATES, { latest: bad, complete: null }, T0 + BATTERY_RETRY_MS - 1)).toBeNull();
    expect(dueWhy(RATES, { latest: bad, complete: null }, T0 + BATTERY_RETRY_MS)).toBe("new");
    expect(dueWhy({ ...RATES, input: 9e-8 }, { latest: bad, complete: row({}) }, T0 + BATTERY_RETRY_MS - 1)).toBeNull();
  });

  it("puts the cheapest listed first: ascending input price, then output price, then the owner's order (card H8b)", () => {
    const runs: Record<string, { latest: unknown; complete: unknown }> = {
      old: { latest: row({}), complete: row({ input: 5e-8, finishedAt: "2026-10-01T00:00:00.000Z", figures: { at: "2026-10-01T00:00:00.000Z" } }) },
      older: { latest: row({}), complete: row({ input: 4e-8, finishedAt: "2026-09-01T00:00:00.000Z", figures: { at: "2026-09-01T00:00:00.000Z" } }) },
      moved: { latest: row({}), complete: row({ input: 1e-9 }) },
      fresh: { latest: row({}), complete: row({}) },
      newB: { latest: null, complete: null },
      newA: { latest: null, complete: null },
    };
    const models = ["old", "older", "moved", "fresh", "newB", "newA", "norate", "cheap", "samein"];
    const price: Record<string, Partial<Rates>> = { old: { input: 5e-8 }, older: { input: 4e-8 }, moved: { input: 3e-8, output: 9e-8 }, newB: { input: 2e-8, output: 3e-7 }, newA: { input: 2e-8, output: 2e-7 }, cheap: { input: 1e-9 }, samein: { input: 3e-8, output: 1e-8 } };
    const rates = new Map(models.filter((m) => m !== "norate").map((m) => [m, { ...RATES, ...price[m] }]));
    expect(pickDue(models, rates, (m) => (runs[m] ?? { latest: null, complete: null }) as never, T0 + DAY).map((d) => `${d.model}:${d.why}`)).toEqual(["cheap:new", "newA:new", "newB:new", "samein:new", "moved:price", "older:age", "old:age"]);
  });
});

describe("the scheduler", () => {
  const HOME_MODELS = ["m/one", "m/two"];
  const make = (over: Partial<ConstructorParameters<typeof BatteryScheduler>[0]> = {}) => {
    const store = new Store(":memory:");
    let now = Date.parse("2026-12-17T15:00:00Z");
    let rates = new Map(HOME_MODELS.map((m) => [m, RATES]));
    const asked: string[] = [];
    const events: string[] = [];
    let wanted = 0;
    const sched = new BatteryScheduler({
      enabled: () => true,
      models: () => HOME_MODELS,
      rates: () => rates,
      verdict: () => ({ out: false }),
      wantCredit: () => { wanted++; },
      busy: () => false,
      turn: (request) => {
        asked.push(request.model!);
        const item = ITEMS.find((i) => request.input[0]!.content === i.prompt)!;
        now += 20_000;
        return Promise.resolve(ok(perfect(item)));
      },
      store,
      work: tmp(),
      record: (e) => events.push(`${e.level} ${e.type} ${e.msg}`),
      now: () => now,
      ...over,
    });
    return { sched, store, asked, events, wanted: () => wanted, advance: (ms: number) => { now += ms; }, setRates: (r: typeof rates) => { rates = r; } };
  };

  it("measures one due model a look, keeps the run and its ten turns, and does not measure it again until it is due", async () => {
    const h = make();
    await h.sched.tick();
    expect(h.asked).toHaveLength(10);
    expect(new Set(h.asked)).toEqual(new Set(["m/one"]));
    const runs = h.store.batteryRuns("hermes", "m/one", BATTERY_ID);
    expect(runs.complete).toMatchObject({ status: "complete", right: 50, of: 50, input: RATES.input, output: RATES.output });
    expect(h.store.batteryTurns(runs.complete!.id)).toHaveLength(10);
    expect(h.store.batteryComplete("hermes", BATTERY_ID).map((r) => r.model)).toEqual(["m/one"]);
    await h.sched.tick();
    expect(new Set(h.asked)).toEqual(new Set(["m/one", "m/two"]));
    await h.sched.tick();
    expect(h.asked).toHaveLength(20);
    // 30 days on, both are due again, the older figures first.
    h.advance(31 * DAY);
    await h.sched.tick();
    expect(h.asked.slice(20).every((m) => m === "m/one")).toBe(true);
    expect(h.events.filter((e) => e.includes("complete, 50 of 50"))).toHaveLength(3);
  });

  it("runs again when the listed price changes (here, down)", async () => {
    const h = make();
    await h.sched.tick();
    await h.sched.tick();
    h.setRates(new Map([["m/one", { ...RATES, input: 1e-8 }], ["m/two", RATES]]));
    await h.sched.tick();
    expect(h.asked.slice(20)).toHaveLength(10);
    expect(new Set(h.asked.slice(20))).toEqual(new Set(["m/one"]));
    expect(h.store.batteryRuns("hermes", "m/one", BATTERY_ID).complete!.input).toBe(1e-8);
  });

  it("does nothing while off, busy, or without a fresh credit verdict, and asks for the verdict (once said a half hour)", async () => {
    const off = make({ enabled: () => false });
    await off.sched.tick();
    expect(off.asked).toHaveLength(0);
    const busy = make({ busy: () => true });
    await busy.sched.tick();
    expect(busy.asked).toHaveLength(0);
    const out = make({ verdict: () => ({ out: true, note: "plan credit $18.49 at 10:35, not read since" }) });
    await out.sched.tick();
    await out.sched.tick();
    expect(out.asked).toHaveLength(0);
    expect(out.wanted()).toBe(2);
    expect(out.events.filter((e) => e.includes("waits for a fresh plan-credit verdict"))).toHaveLength(1);
    expect(out.events[0]).toContain("not read since");
  });

  it("keeps an incomplete run, says why, and tries that model again only after six hours", async () => {
    let allowance = true;
    const h = make({
      turn: (request) => {
        if (allowance) return Promise.resolve(failed("unavailable", "allowance"));
        const item = ITEMS.find((i) => request.input[0]!.content === i.prompt)!;
        return Promise.resolve(ok(perfect(item)));
      },
    });
    await h.sched.tick();
    const first = h.store.batteryRuns("hermes", "m/one", BATTERY_ID);
    expect(first.latest).toMatchObject({ status: "incomplete" });
    expect(first.latest!.why).toMatch(/allowance/);
    expect(first.complete).toBeNull();
    expect(h.events.some((e) => e.startsWith("warn") && e.includes("incomplete after 1 turns"))).toBe(true);
    // The next look runs the other model, not that one again.
    allowance = false;
    await h.sched.tick();
    expect(h.store.batteryRuns("hermes", "m/two", BATTERY_ID).complete).not.toBeNull();
    expect(h.store.batteryRuns("hermes", "m/one", BATTERY_ID).complete).toBeNull();
    h.advance(BATTERY_RETRY_MS + 1_000);
    await h.sched.tick();
    expect(h.store.batteryRuns("hermes", "m/one", BATTERY_ID).complete).not.toBeNull();
  });

  it("fails a run a stopped daemon left running, at start", () => {
    const h = make();
    const id = h.store.startBatteryRun({ surface: "hermes", model: "m/one", battery: BATTERY_ID, input: 1, output: 1, cacheRead: null, ratesReadAt: "" });
    h.sched.start();
    h.sched.stop();
    expect(h.store.batteryRuns("hermes", "m/one", BATTERY_ID).latest).toMatchObject({ id, status: "incomplete", why: "the daemon stopped during the run" });
  });
});

describe("cost-bounded passes (card H8b, §27.1)", () => {
  const vols = [
    { item: "small-details", size: "small", uncached: 1000, cached: 9000, output: 100 },
    { item: "full-1", size: "full", uncached: 40_000, cached: 400_000, output: 8_000 },
    { item: "full-2", size: "full", uncached: 30_000, cached: 300_000, output: 4_000 },
  ];
  it("projects a full-size turn at the lowest volumes, at the model's own rates, cached input at the input rate where none is listed", () => {
    const r: Rates = { input: 1e-6, output: 1e-5, cacheRead: 1e-7, readAt: "" };
    expect(projectedFullMean(vols, r)).toBeCloseTo(((40_000 * 1e-6 + 400_000 * 1e-7 + 8_000 * 1e-5) + (30_000 * 1e-6 + 300_000 * 1e-7 + 4_000 * 1e-5)) / 2, 9);
    expect(projectedFullMean(vols, { ...r, cacheRead: null })).toBeCloseTo(((440_000 * 1e-6 + 8_000 * 1e-5) + (330_000 * 1e-6 + 4_000 * 1e-5)) / 2, 9);
    expect(projectedFullMean([vols[0]!], r)).toBeNull();
  });

  it("skips a model only when its projection is above the best plus 2·sqrt(se² + se²), taking the projection's se as the best's", () => {
    const r: Rates = { input: 1e-6, output: 1e-5, cacheRead: null, readAt: "" };
    const mean = projectedFullMean(vols, r)!;
    const bar = (best: number, se: number) => best + 2 * Math.sqrt(2) * se;
    expect(cannotWin(vols, r, { mean: mean - 0.01, se: 0.001 }).skip).toBe(true);
    expect(cannotWin(vols, r, { mean: mean - 0.01, se: 0.004 }).skip).toBe(false);
    expect(bar(mean - 0.01, 0.004)).toBeGreaterThan(mean);
    expect(cannotWin(vols, r, { mean, se: 0 }).skip).toBe(false);
    // Nothing measured yet, or nothing full-size to project from: nothing is skipped.
    expect(cannotWin(vols, r, null).skip).toBe(false);
    expect(cannotWin([], r, { mean: 0, se: 0 }).skip).toBe(false);
  });

  it("takes the best from complete runs costed at the listed rates now with every check right, not from a stale or partly wrong one", () => {
    const run = (model: string, mean: number, over: Record<string, unknown> = {}, figs: Record<string, unknown> = {}) => row({ model, figures: { right: 50, of: 50, bySize: { full: { costPerTurn: { mean, se: 0.001 } } }, ...figs }, ...over });
    const rates = new Map([["a", RATES], ["b", RATES], ["c", RATES], ["d", RATES]]);
    expect(bestPublished([run("a", 0.03), run("b", 0.02, { input: 9 }), run("c", 0.01, {}, { right: 49 }), run("d", 0.025)], rates)).toEqual({ model: "d", mean: 0.025, se: 0.001 });
    expect(bestPublished([], rates)).toBeNull();
  });

  const pair = (usage: () => { inputTokens: number; cachedInputTokens: number; outputTokens: number }) => {
    const store = new Store(":memory:");
    let now = Date.parse("2026-12-17T15:00:00Z");
    const asked: string[] = [];
    const events: string[] = [];
    const RATES_ = new Map([["cheap", RATES], ["dear", { ...RATES, input: RATES.input * 10, output: RATES.output * 10 }], ["dearer", { ...RATES, input: RATES.input * 20, output: RATES.output * 20 }]]);
    const sched = new BatteryScheduler({
      enabled: () => true,
      models: () => ["dearer", "dear", "cheap"],
      rates: () => RATES_,
      verdict: () => ({ out: false }),
      wantCredit: () => undefined,
      busy: () => false,
      turn: (request) => {
        asked.push(request.model!);
        now += 20_000;
        return Promise.resolve(ok(perfect(ITEMS.find((i) => request.input[0]!.content === i.prompt)!), usage()));
      },
      store,
      work: tmp(),
      record: (e) => events.push(`${e.level} ${e.type} ${e.msg}`),
      now: () => now,
    });
    return { sched, store, asked, events, advance: (ms: number) => { now += ms; }, rates: RATES_ };
  };

  it("measures the cheapest first, skips a model that cannot win without running it, says so once, and keeps the judgement", async () => {
    const h = pair(() => ({ inputTokens: 10_000, cachedInputTokens: 2_000, outputTokens: 500 }));
    await h.sched.tick();
    expect(new Set(h.asked)).toEqual(new Set(["cheap"]));
    expect(h.asked).toHaveLength(10);
    // 'dear' and 'dearer' list at 10 and 20 times the price: their least possible cost is above cheap's mean plus its margin (se 0).
    await h.sched.tick();
    await h.sched.tick();
    expect(h.asked).toHaveLength(10);
    expect(h.store.batteryRuns("hermes", "dear", BATTERY_ID).latest).toBeNull();
    expect(h.store.batteryRuns("hermes", "dearer", BATTERY_ID).latest).toBeNull();
    expect(h.store.batterySkip("hermes", "dear", BATTERY_ID)).toMatchObject({ input: RATES.input * 10, output: RATES.output * 10 });
    expect(h.store.batterySkip("hermes", "dearer", BATTERY_ID)).not.toBeNull();
    expect(h.store.batterySkip("hermes", "cheap", BATTERY_ID)).toBeNull();
    const said = h.events.filter((e) => e.includes("is not run"));
    expect(said.map((e) => e.match(/(dear|dearer) is not run/)![1]).sort()).toEqual(["dear", "dearer"]);
    expect(said[0]).toMatch(/^info program\.battery /);
  });

  it("judges again at every look: a cheaper winner whose figures got worse lets the skipped model run, and clears its mark", async () => {
    let heavy = false;
    const h = pair(() => (heavy ? { inputTokens: 600_000, cachedInputTokens: 500_000, outputTokens: 40_000 } : { inputTokens: 10_000, cachedInputTokens: 2_000, outputTokens: 500 }));
    await h.sched.tick();
    await h.sched.tick();
    expect(h.store.batterySkip("hermes", "dear", BATTERY_ID)).not.toBeNull();
    // 31 days on the cheap model is measured again, now using far more tokens a turn (its best-ever low volumes stay the projection's floor).
    heavy = true;
    h.advance(31 * DAY);
    await h.sched.tick();
    expect(h.asked.slice(10).every((m) => m === "cheap")).toBe(true);
    const cheap = h.store.batteryRuns("hermes", "cheap", BATTERY_ID).complete!;
    expect((cheap.figures as { bySize: { full: { costPerTurn: { mean: number } } } }).bySize.full.costPerTurn.mean).toBeGreaterThan(0.01);
    await h.sched.tick();
    expect(h.asked.slice(20).every((m) => m === "dear")).toBe(true);
    expect(h.asked.length).toBeGreaterThan(20);
    expect(h.store.batterySkip("hermes", "dear", BATTERY_ID)).toBeNull();
  });

  it("keeps a skip's first time while the rates stand, and stores a new judgement when they change", () => {
    const store = new Store(":memory:");
    const skip = { surface: "hermes", model: "m", battery: BATTERY_ID, input: 1, output: 2, projected: 0.5, best: 0.1, bestSe: 0.01 };
    expect(store.setBatterySkip(skip, new Date("2026-12-17T15:00:00Z"))).toBe(true);
    expect(store.setBatterySkip({ ...skip, projected: 0.6 }, new Date("2026-12-18T15:00:00Z"))).toBe(false);
    expect(store.batterySkip("hermes", "m", BATTERY_ID)).toMatchObject({ at: "2026-12-17T15:00:00.000Z", projected: 0.6 });
    expect(store.setBatterySkip({ ...skip, input: 3 }, new Date("2026-12-19T15:00:00Z"))).toBe(true);
    // Card BT1: the rows also carry the figures it was judged on and when its rates cache was read (null here), for the state that travels.
    expect(store.batterySkips("hermes", BATTERY_ID)).toEqual([{ model: "m", input: 3, output: 2, at: "2026-12-19T15:00:00.000Z", projected: 0.5, best: 0.1, bestSe: 0.01, ratesReadAt: "2026-12-19T15:00:00.000Z" }]);
    expect(store.clearBatterySkip("hermes", "m", BATTERY_ID)).toBe(true);
    expect(store.batterySkips("hermes", BATTERY_ID)).toEqual([]);
  });
});

describe("`measured` in the catalog", () => {
  const home = () => {
    const dir = tmp();
    mkdirSync(join(dir, "cache"));
    writeFileSync(join(dir, "cache", "endpoint_model_metadata.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { at: 1797507829, models: { "qwen/qwen4-35b-a3b": { pricing: { prompt: "0.00000002", completion: "0.00000015" } }, "x-ai/grok-4.7": { pricing: { prompt: "0.000002", completion: "0.00001" } } } } }));
    return dir;
  };
  const figures = { battery: BATTERY_ID, turns: 10, right: 50, of: 50, costPerTurn: { mean: 0.003, se: 0.0004 }, seconds: { mean: 60, se: 8 }, bySize: { small: { turns: 6, costPerTurn: { mean: 0.002, se: 0.0003 }, seconds: { mean: 40, se: 5 } }, full: { turns: 4, costPerTurn: { mean: 0.005, se: 0.0007 }, seconds: { mean: 90, se: 10 } } }, at: "2026-12-17T16:00:00.000Z" };
  const doc = (measured?: Map<string, { figures: typeof figures; input: number; output: number }>) => buildCatalog("hermes", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [], models: [{ id: "qwen/qwen4-35b-a3b" }, { id: "x-ai/grok-4.7" }, { id: "acme/none-1" }], hermesHome: home(), ...(measured ? { measured } : {}) });

  it("says notMeasured, in place of measured, for a model judged unable to win at the rates it lists now (card H8b)", () => {
    const d = buildCatalog("hermes", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [], models: [{ id: "qwen/qwen4-35b-a3b" }, { id: "x-ai/grok-4.7" }, { id: "acme/none-1" }], hermesHome: home(), measured: new Map([["x-ai/grok-4.7", { figures, input: 2e-6, output: 1e-5 }]]), notMeasured: new Map([["x-ai/grok-4.7", { at: "2026-12-17T17:00:00.000Z", input: 2e-6, output: 1e-5 }], ["qwen/qwen4-35b-a3b", { at: "2026-12-17T17:00:00.000Z", input: 9e-9, output: 1.5e-7 }]]) });
    expect(d.models[1]).toMatchObject({ notMeasured: { reason: "cannot win at its listed price", at: "2026-12-17T17:00:00.000Z" } });
    expect(d.models[1]).not.toHaveProperty("measured");
    // A judgement made at another rate is stale: not published.
    expect(d.models[0]).not.toHaveProperty("notMeasured");
    expect(d.models[2]).not.toHaveProperty("notMeasured");
  });

  it("is on a model whose newest complete run was costed at its listed rates now, and nowhere else", () => {
    const d = doc(new Map([["qwen/qwen4-35b-a3b", { figures, input: 2e-8, output: 1.5e-7 }], ["x-ai/grok-4.7", { figures, input: 1e-6, output: 1e-5 }], ["acme/none-1", { figures, input: 1, output: 1 }]]));
    expect(d.models[0]!.measured).toEqual(figures);
    // grok's price moved since the run: no figure stands for the new price. A model with no listed price has none either.
    expect(d.models[1]).not.toHaveProperty("measured");
    expect(d.models[2]).not.toHaveProperty("measured");
    expect(doc().models.some((m) => "measured" in m)).toBe(false);
  });
});

describe("the config switch", () => {
  it("is `battery` on hermes only, off unless true", () => {
    expect(programsSchema.parse({ enabled: true, surfaces: { hermes: { enabled: true, battery: true } } }).surfaces.hermes?.battery).toBe(true);
    expect(programsSchema.parse({ enabled: true, surfaces: { hermes: { enabled: true } } }).surfaces.hermes?.battery).toBeUndefined();
    expect(() => programsSchema.parse({ enabled: true, surfaces: { codex: { battery: true } } })).toThrow(/battery is for hermes only/);
  });
});
