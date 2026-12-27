/**
 * Card N3 (Linux program-only nodes, commit 1): the memory guard, the directories, ffmpeg and git. Everything here runs on fixtures of
 * /proc text and injected platforms; no Linux machine is needed, and none of it proves a real /proc, which is the Linux worker's first run.
 */
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitBinary } from "../src/git-binary.ts";
import { toolPath } from "../src/media/tools.ts";
import { defaultDirs } from "../src/paths.ts";
import { PRESSURE_UNKNOWN, ProgramPool } from "../src/programs/pool.ts";
import { AVAILABLE_CRITICAL, AVAILABLE_WARN, PSI_CRITICAL, PSI_WARN, classifyPressure, linuxPressure, parseMeminfo, parsePsiSome, reportingPressure } from "../src/programs/pressure.ts";
import { assertEnvFileSafe } from "../src/secrets/index.ts";

const psi = (avg10: number) => `some avg10=${avg10.toFixed(2)} avg60=1.00 avg300=0.50 total=123456\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
const meminfo = (availablePct: number) => `MemTotal:       16000000 kB\nMemFree:         100000 kB\nMemAvailable:   ${Math.round(16000000 * availablePct)} kB\nBuffers:          1000 kB\n`;

describe("the Linux memory level (card N3; first figures, the manager's to move)", () => {
  it("states its figures as the ruling had them", () => {
    expect([PSI_WARN, PSI_CRITICAL, AVAILABLE_WARN, AVAILABLE_CRITICAL]).toEqual([10, 30, 0.15, 0.07]);
  });

  it("parses PSI's `some avg10` and meminfo's two figures, and nothing else", () => {
    expect(parsePsiSome(psi(12.34))).toBe(12.34);
    expect(parsePsiSome("full avg10=5.00 avg60=0 avg300=0 total=0\n")).toBeNull();
    expect(parsePsiSome("some avg10=abc\n")).toBeNull();
    expect(parsePsiSome("")).toBeNull();
    expect(parseMeminfo(meminfo(0.5))).toEqual({ available: 8000000, total: 16000000 });
    expect(parseMeminfo("MemTotal: 0 kB\nMemAvailable: 0 kB\n")).toBeNull();
    expect(parseMeminfo("MemTotal: 16000000 kB\n")).toBeNull();
    expect(parseMeminfo("MemTotal: lots\nMemAvailable: 5 kB\n")).toBeNull();
  });

  it("maps PSI at its thresholds: below 10 normal, 10 and above 2, 30 and above 4", () => {
    expect([9.99, 10, 29.99, 30, 80].map((v) => classifyPressure(psi(v), meminfo(0.5)))).toEqual([1, 2, 2, 4, 4]);
  });

  it("maps MemAvailable at its thresholds: 15% and above normal, below 15% 2, below 7% 4", () => {
    expect([0.5, 0.15, 0.1499, 0.07, 0.0699, 0.01].map((v) => classifyPressure(psi(0), meminfo(v)))).toEqual([1, 1, 2, 2, 4, 4]);
  });

  it("takes the worse of the two", () => {
    expect(classifyPressure(psi(12), meminfo(0.5))).toBe(2);
    expect(classifyPressure(psi(1), meminfo(0.05))).toBe(4);
    expect(classifyPressure(psi(35), meminfo(0.1))).toBe(4);
  });

  it("with one file unreadable or unparsable the other speaks alone, and never reads as normal when it says otherwise", () => {
    expect(classifyPressure(null, meminfo(0.1))).toBe(2);
    expect(classifyPressure(psi(40), null)).toBe(4);
    expect(classifyPressure("garbage", meminfo(0.5))).toBe(1);
    expect(classifyPressure(psi(0), "garbage")).toBe(1);
  });

  it("with both unreadable or unparsable the level is 3, unknown, never 1", () => {
    expect(classifyPressure(null, null)).toBe(PRESSURE_UNKNOWN);
    expect(classifyPressure("", "")).toBe(PRESSURE_UNKNOWN);
    expect(classifyPressure("x", "y")).toBe(3);
  });

  it("reads the two /proc files by name", async () => {
    const files: Record<string, string> = { "/proc/pressure/memory": psi(50), "/proc/meminfo": meminfo(0.5) };
    expect(await linuxPressure(async (f) => files[f] ?? null)).toBe(4);
    expect(await linuxPressure(async () => null)).toBe(3);
  });

  it("says the unknown level once each way, and passes every level through", async () => {
    const events: { type: string; level: string }[] = [];
    const levels = [1, 3, 3, 3, 2, 3, 1, 1];
    let i = 0;
    const read = reportingPressure(() => levels[i++]!, (e) => events.push({ type: e.type, level: e.level }));
    const seen: number[] = [];
    for (let n = 0; n < levels.length; n++) seen.push(await read());
    expect(seen).toEqual(levels);
    expect(events).toEqual([
      { type: "program.pressure_unreadable", level: "warn" },
      { type: "program.pressure_readable", level: "info" },
      { type: "program.pressure_unreadable", level: "warn" },
      { type: "program.pressure_readable", level: "info" },
    ]);
  });
});

describe("the pool at level 3, unknown (card N3)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it("runs one turn at a time, holds the rest as memory, and refuses at the deadline as busy", async () => {
    const pool = new ProgramPool({ perSurface: () => 2, total: () => 3, pressure: () => PRESSURE_UNKNOWN, setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 5)) });
    const first = await pool.acquire("codex", { deadlineAt: Date.now() + 60_000 });
    expect(pool.counts().running).toBe(1);
    const second = pool.acquire("claude-code", { deadlineAt: Date.now() + 120 });
    const caught = second.catch((e: unknown) => e);
    await sleep(40);
    expect(pool.counts()).toMatchObject({ running: 1, waiting: 1 });
    const error = (await caught) as { name: string; why: string };
    expect(error).toMatchObject({ name: "PoolBusy", why: "memory" });
    first.release();
    const third = await pool.acquire("codex", { deadlineAt: Date.now() + 5_000 });
    expect(pool.counts().running).toBe(1);
    third.release();
  });

  it("a waiter goes in the moment the level leaves 3 for 1, and level 2 still holds everything even with nothing running", async () => {
    let level = 2;
    const pool = new ProgramPool({ perSurface: () => 2, total: () => 3, pressure: () => level, setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 5)) });
    let got = false;
    const waiting = pool.acquire("codex", { deadlineAt: Date.now() + 60_000 }).then((s) => ((got = true), s));
    await sleep(40);
    expect(got).toBe(false);
    level = 1;
    (await waiting).release();
    expect(got).toBe(true);
  });
});

describe("the directories by platform (card N3)", () => {
  it("macOS's three are the literals they always were", () => {
    expect(defaultDirs("darwin", { XDG_DATA_HOME: "/ignored" }, "/Users/op")).toEqual({
      data: "/Users/op/Library/Application Support/onebrowser",
      cache: "/Users/op/Library/Caches/onebrowser",
      log: "/Users/op/Library/Logs/onebrowser",
    });
  });
  it("Linux follows XDG, an XDG variable counting only when absolute", () => {
    expect(defaultDirs("linux", {}, "/home/op")).toEqual({ data: "/home/op/.local/share/onebrowser", cache: "/home/op/.cache/onebrowser", log: "/home/op/.local/state/onebrowser/logs" });
    expect(defaultDirs("linux", { XDG_DATA_HOME: "/srv/d", XDG_CACHE_HOME: "/srv/c", XDG_STATE_HOME: "/srv/s" }, "/home/op")).toEqual({ data: "/srv/d/onebrowser", cache: "/srv/c/onebrowser", log: "/srv/s/onebrowser/logs" });
    expect(defaultDirs("linux", { XDG_DATA_HOME: "relative", XDG_STATE_HOME: " " }, "/home/op").data).toBe("/home/op/.local/share/onebrowser");
  });
});

describe("ffmpeg, ffprobe and git by platform (card N3)", () => {
  it("the Mac's literals are pinned; elsewhere the name on PATH", () => {
    expect(toolPath("darwin", "ffmpeg")).toBe("/opt/homebrew/bin/ffmpeg");
    expect(toolPath("darwin", "ffprobe")).toBe("/opt/homebrew/bin/ffprobe");
    expect(toolPath("linux", "ffmpeg")).toBe("ffmpeg");
    expect(toolPath("linux", "ffprobe")).toBe("ffprobe");
  });
  it("yt-dlp is Homebrew's on the Mac and /usr/bin's on Linux (card A1)", () => {
    expect(toolPath("darwin", "yt-dlp")).toBe("/opt/homebrew/bin/yt-dlp");
    expect(toolPath("linux", "yt-dlp")).toBe("/usr/bin/yt-dlp");
  });
  it("git is /usr/bin/git on the Mac whatever is there, and elsewhere only where it exists", () => {
    expect(gitBinary("darwin", () => false)).toBe("/usr/bin/git");
    expect(gitBinary("linux", () => true)).toBe("/usr/bin/git");
    expect(gitBinary("linux", () => false)).toBe("git");
  });
});

describe(".env's tracked-by-git check where git cannot be run (card N3)", () => {
  it("on Linux says it was not checked, in the start log's words, and still starts; on macOS's rule nothing is said", async () => {
    const dir = mkdtempSync(join(tmpdir(), "n3-env-"));
    const env = join(dir, ".env");
    writeFileSync(env, "X=1\n");
    chmodSync(env, 0o600);
    // A repository root with no git history: the check cannot answer "not tracked" (exit 1); git answers 128.
    const said: string[] = [];
    const state = await assertEnvFileSafe(env, { platform: "linux", say: (m) => said.push(m) });
    expect(state).toBe("ok");
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("was not checked against the repository");
    expect(said[0]).not.toContain("X=1");
    const mac: string[] = [];
    expect(await assertEnvFileSafe(env, { platform: "darwin", say: (m) => mac.push(m) })).toBe("ok");
    expect(mac).toEqual([]);
  });
});
