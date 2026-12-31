/**
 * Program seats, commit 1 (plan 09565ab): the child's environment, the turn's folder, the pool and the record. Fake
 * everything: no program runs here.
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { buildChildEnv } from "../src/programs/env.ts";
import { ARTIFACT_MAX_BYTES, ARTIFACT_MAX_FILES, INBOX, listArtifacts, makeTurnFolder, removeTurnFolder, safeName, sweepTurnFolders, writeInboxFile } from "../src/programs/folder.ts";
import { PoolBusy, ProgramPool, RECHECK_MS } from "../src/programs/pool.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const SENTINEL = "sentinel-value-not-a-real-credential";

describe("the child's environment", () => {
  const source = {
    PATH: "/usr/bin", HOME: "/Users/x", USER: "x", LANG: "en_US.UTF-8", TMPDIR: "/tmp/x", TERM: "xterm",
    ANTHROPIC_API_KEY: SENTINEL, OPENAI_API_KEY: SENTINEL, CODEX_API_KEY: SENTINEL, CLAUDE_CODE_OAUTH_TOKEN: SENTINEL, GEMINI_API_KEY: SENTINEL,
    SOME_SESSION_ID: "1", CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex", PLAIN: "v",
  };

  it("passes the allowlist and no credential, and no value of a dropped name is anywhere in the result", () => {
    const out = buildChildEnv(source);
    expect(Object.keys(out.env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM", "TMPDIR", "USER"]);
    expect(JSON.stringify(out)).not.toContain(SENTINEL);
    expect(out.dropped).toBe(9);
    expect(out.droppedSecretShaped).toBe(6);
  });

  it("passes a program's config-dir name only when the daemon has it", () => {
    expect(buildChildEnv(source, ["CLAUDE_CONFIG_DIR"]).env["CLAUDE_CONFIG_DIR"]).toBe("/cfg/claude");
    expect(Object.keys(buildChildEnv(source, ["CLAUDE_CONFIG_DIR"]).env)).not.toContain("CODEX_HOME");
    expect(Object.keys(buildChildEnv({ PATH: "/bin", HOME: "/h" }, ["CODEX_HOME"]).env)).not.toContain("CODEX_HOME");
  });

  it("gives LANG and TERM plain defaults and invents nothing else", () => {
    const out = buildChildEnv({ PATH: "/bin" });
    expect(out.env).toEqual({ PATH: "/bin", LANG: "en_US.UTF-8", TERM: "dumb" });
  });
});

describe("the turn's folder", () => {
  const root = () => mkdtempSync(join(tmpdir(), "prog-folder-"));

  it("is new for each turn, 0700, with an aside beside it, and is removed with it", () => {
    const base = root();
    const a = makeTurnFolder(base, "req-1");
    const b = makeTurnFolder(base, "req-1");
    expect(a.dir).not.toBe(b.dir);
    expect(readdirSync(a.dir)).toEqual([]);
    expect(existsSync(a.aside)).toBe(true);
    removeTurnFolder(a);
    expect(existsSync(a.dir)).toBe(false);
    expect(existsSync(a.aside)).toBe(false);
    expect(existsSync(b.dir)).toBe(true);
  });

  it("never lets a request id name a path outside the root", () => {
    const base = root();
    for (const id of ["..", ".", "../outside", "", "a/b", "x".repeat(300)]) {
      const folder = makeTurnFolder(base, id);
      expect(folder.dir.startsWith(`${base}/turn_`)).toBe(true);
      expect(folder.dir.slice(base.length + 1)).not.toContain("/");
      expect(folder.dir.length - base.length).toBeLessThan(90);
    }
  });

  it("names the type of a video or a sound a program left", () => {
    const folder = makeTurnFolder(root(), "media-types");
    for (const name of ["a.mp4", "b.webm", "c.mov", "d.mp3", "e.m4a", "f.wav", "g.ogg"]) writeFileSync(join(folder.dir, name), "x");
    expect(listArtifacts(folder).artifacts.map((a) => a.mime).sort()).toEqual(["audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "video/mp4", "video/quicktime", "video/webm"]);
  });

  it("writes inbox files under safe names and lists artifacts outside the inbox only", () => {
    const folder = makeTurnFolder(root(), "r");
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("..hidden name.txt")).toBe("hidden_name.txt");
    writeInboxFile(folder, 1, "in.txt", Buffer.from("input"));
    expect(existsSync(join(folder.dir, INBOX, "1-in.txt"))).toBe(true);
    mkdirSync(join(folder.dir, "sub"));
    writeFileSync(join(folder.dir, "out.md"), "# hi");
    writeFileSync(join(folder.dir, "sub", "data.json"), "{}");
    writeFileSync(join(folder.aside, "mcp.json"), "{}");
    symlinkSync("/etc/hosts", join(folder.dir, "link"));
    const { artifacts, skipped } = listArtifacts(folder);
    expect(artifacts.map((a) => a.name)).toEqual(["out.md", "sub/data.json"]);
    expect(artifacts[0]!.mime).toBe("text/markdown");
    expect(artifacts[0]!.bytes).toBe(4);
    expect(artifacts[0]!.sha256).toHaveLength(64);
    expect(skipped.count).toBe(0);
  });

  it("holds the caps: at most ten files, none over the size", () => {
    const folder = makeTurnFolder(root(), "r");
    for (let i = 0; i < ARTIFACT_MAX_FILES + 3; i++) writeFileSync(join(folder.dir, `f${String(i).padStart(2, "0")}.txt`), "x");
    writeFileSync(join(folder.dir, "big.bin"), Buffer.alloc(ARTIFACT_MAX_BYTES + 1));
    const { artifacts, skipped } = listArtifacts(folder);
    expect(artifacts).toHaveLength(ARTIFACT_MAX_FILES);
    expect(skipped).toEqual({ count: 4, oversize: 1 });
  });

  it("sweeps the folders a dead turn left, and only those", () => {
    const base = root();
    makeTurnFolder(base, "a");
    makeTurnFolder(base, "b");
    writeFileSync(join(base, "keep.txt"), "k");
    expect(sweepTurnFolders(base)).toBe(4);
    expect(readdirSync(base)).toEqual(["keep.txt"]);
    expect(sweepTurnFolders(join(base, "nope"))).toBe(0);
  });
});

describe("the pool", () => {
  function rig(pressure: { level: number } = { level: 1 }, options: { perSurface?: number; total?: number } = {}) {
    const clock = { now: 1_000_000 };
    const timers: { fn: () => void; at: number }[] = [];
    const pool = new ProgramPool({
      ...options,
      pressure: () => pressure.level,
      now: () => clock.now,
      setTimer: (fn, ms) => {
        timers.push({ fn, at: clock.now + ms });
        return {};
      },
    });
    const advance = async (ms: number) => {
      clock.now += ms;
      for (const t of timers.splice(0).filter((x) => x.at <= clock.now)) t.fn();
      await Promise.resolve();
      await new Promise((r) => setImmediate(r));
    };
    return { pool, clock, advance, timers };
  }
  const settle = () => new Promise((r) => setImmediate(r));

  it("lets two a surface and three across surfaces run, and the rest wait their turn", async () => {
    const { pool } = rig();
    const dl = 9_999_999;
    const a1 = await pool.acquire("claude-code", { deadlineAt: dl });
    const a2 = await pool.acquire("claude-code", { deadlineAt: dl });
    let third = false;
    const a3 = pool.acquire("claude-code", { deadlineAt: dl }).then((s) => ((third = true), s));
    const c1 = await pool.acquire("codex", { deadlineAt: dl });
    await settle();
    expect(third).toBe(false);
    expect(pool.counts()).toEqual({ running: 3, waiting: 1, bySurface: { "claude-code": 2, codex: 1 } });
    let fourth = false;
    const c2 = pool.acquire("codex", { deadlineAt: dl }).then((s) => ((fourth = true), s));
    await settle();
    expect(fourth).toBe(false);
    a1.release();
    await settle();
    expect(third).toBe(true);
    expect(fourth).toBe(false);
    a1.release(); // twice is once
    (await a3).release();
    await settle();
    expect(fourth).toBe(true);
    a2.release();
    c1.release();
    (await c2).release();
    expect(pool.counts().running).toBe(0);
  });

  it("holds a turn while memory pressure is above normal, and starts it when it clears", async () => {
    const pressure = { level: 2 };
    const { pool, advance } = rig(pressure);
    let got = false;
    const waiting = pool.acquire("codex", { deadlineAt: 1_000_000 + 600_000 }).then((s) => ((got = true), s));
    await settle();
    expect(got).toBe(false);
    await advance(RECHECK_MS);
    expect(got).toBe(false);
    pressure.level = 1;
    await advance(RECHECK_MS);
    const slot = await waiting;
    expect(got).toBe(true);
    expect(slot.waitedMs).toBe(2 * RECHECK_MS);
  });

  it("refuses a turn still waiting at its deadline, saying why", async () => {
    const pressure = { level: 4 };
    const { pool, advance } = rig(pressure);
    const waiting = pool.acquire("codex", { deadlineAt: 1_000_000 + 12_000 });
    const caught = waiting.catch((e: unknown) => e);
    await settle();
    await advance(RECHECK_MS);
    await advance(RECHECK_MS);
    await advance(RECHECK_MS);
    const error = await caught;
    expect(error).toBeInstanceOf(PoolBusy);
    expect((error as PoolBusy).why).toBe("memory");
  });

  it("reads a failed pressure check as normal", async () => {
    const pool = new ProgramPool({ pressure: () => { throw new Error("no sysctl"); } });
    const slot = await pool.acquire("codex", { deadlineAt: Date.now() + 10_000 });
    expect(pool.counts().running).toBe(1);
    slot.release();
  });
});

describe("the record", () => {
  it("keeps a turn by settings and sizes, and a restart fails what was running", () => {
    const store = new Store(":memory:");
    const id = store.startProgramTurn({ requestId: "r1", surface: "codex", model: "gpt-6-luna", effort: "high", tools: ["web search"], permission: "read-only", inputChars: 120, filesIn: 0 });
    expect(store.programTurns()[0]).toMatchObject({ id, outcome: "running", surface: "codex", tools: ["web search"] });
    store.finishProgramTurn(id, { outcome: "ok", finish: "stop", error: null, kind: null, exitCode: 0, waitedMs: 5, model: "gpt-6-luna", effort: "high", replyChars: 40, artifacts: 1, usage: { in: 1 }, trace: [{ n: 1, kind: "message", bytes: 40 }], env: { kept: 6, dropped: 9 } });
    const row = store.programTurns()[0]!;
    expect(row).toMatchObject({ outcome: "ok", finish: "stop", exitCode: 0, replyChars: 40, usage: { in: 1 }, env: { kept: 6, dropped: 9 } });
    const id2 = store.startProgramTurn({ requestId: null, surface: "claude-code", model: null, effort: null, tools: [], permission: null, inputChars: 1, filesIn: 0 });
    expect(store.failRunningProgramTurns()).toBe(1);
    expect(store.programTurns(5).find((t) => t.id === id2)).toMatchObject({ outcome: "failed", kind: "crash" });
  });

  it("keeps a surface's last allowance and sign-in state across reads", () => {
    const store = new Store(":memory:");
    expect(store.programSurface("codex")).toBeNull();
    store.setProgramSurface({ surface: "codex", allowanceOut: true, allowanceUntil: "2026-12-07T01:00:00.000Z", signedOut: false });
    expect(store.programSurface("codex")).toMatchObject({ allowanceOut: true, allowanceUntil: "2026-12-07T01:00:00.000Z", signedOut: false });
    store.setProgramSurface({ surface: "codex", allowanceOut: false, allowanceUntil: null, signedOut: true });
    expect(store.programSurface("codex")).toMatchObject({ allowanceOut: false, allowanceUntil: null, signedOut: true });
  });
});

describe("the programs config", () => {
  it("is off by default, holds the manager's figures 2 and 3 as the defaults, and (card K1) the ramp's highest steps 4 and 6 as ceilings", () => {
    const base = parseConfig(configYaml());
    expect(base.programs).toBeNull();
    const on = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`);
    expect(on.programs).toMatchObject({ enabled: true, parallel: 2, parallel_total: 3 });
    expect(parseConfig(`${configYaml()}\nprograms:\n  parallel: 4\n  parallel_total: 6\n`).programs).toMatchObject({ parallel: 4, parallel_total: 6 });
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  parallel: 5\n`)).toThrow();
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  parallel_total: 7\n`)).toThrow();
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  surfaces:\n    nonesuch: {}\n`)).toThrow();
  });
});
