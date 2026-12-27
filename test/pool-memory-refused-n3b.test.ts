/**
 * Card N3b: a turn refused `busy` at its deadline while held for memory leaves one rate-limited `program.memory_refused` event, and the
 * refusal's words name no particular machine. Nothing else about the pool changes: a refusal for a full pool, a cancelled wait, and a
 * turn that runs record nothing new, and the refusal's kind, retry figure and why are as they were.
 */
import { describe, expect, it } from "vitest";
import { MEMORY_REFUSED_EVENT_EVERY_MS, PoolBusy, PRESSURE_NORMAL, ProgramPool, memoryRefusalRecorder } from "../src/programs/pool.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quick = (fn: () => void, ms: number) => setTimeout(fn, Math.min(ms, 5));

describe("the refusal's words (card N3b)", () => {
  it("says this machine's memory, not the mini's; the `why` and the retry figures are unchanged", () => {
    const memory = new PoolBusy("memory", 60);
    expect(memory.message).toBe("this machine's memory is under pressure");
    expect(memory).toMatchObject({ why: "memory", retryAfterSec: 60, name: "PoolBusy" });
    const full = new PoolBusy("full", 120);
    expect(full.message).toBe("every program slot is taken");
    expect(full).toMatchObject({ why: "full", retryAfterSec: 120 });
  });
});

describe("the memory refusal event (card N3b)", () => {
  it("is told once for a turn held for memory until its deadline: the surface, the level read and the ms waited", async () => {
    const told: { surface: string; level: number; waitedMs: number }[] = [];
    const pool = new ProgramPool({ pressure: () => 4, setTimer: quick, onMemoryRefusal: (r) => told.push(r) });
    const caught = await pool.acquire("codex", { deadlineAt: Date.now() + 60 }).catch((e: unknown) => e);
    expect(caught).toMatchObject({ name: "PoolBusy", why: "memory", retryAfterSec: 60 });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ surface: "codex", level: 4 });
    expect(told[0]!.waitedMs).toBeGreaterThanOrEqual(55);
  });

  it("is not told for a pool that is full, a wait that was cancelled, or a turn that ran", async () => {
    const told: unknown[] = [];
    const pool = new ProgramPool({ perSurface: () => 1, total: () => 3, pressure: () => PRESSURE_NORMAL, setTimer: quick, onMemoryRefusal: (r) => told.push(r) });
    const held = await pool.acquire("codex", { deadlineAt: Date.now() + 60_000 });
    const full = await pool.acquire("codex", { deadlineAt: Date.now() + 40 }).catch((e: unknown) => e);
    expect(full).toMatchObject({ name: "PoolBusy", why: "full", retryAfterSec: 120 });
    held.release();
    (await pool.acquire("codex", { deadlineAt: Date.now() + 1_000 })).release();

    let level = 2;
    const memPool = new ProgramPool({ pressure: () => level, setTimer: quick, onMemoryRefusal: (r) => told.push(r) });
    const controller = new AbortController();
    const cancelled = memPool.acquire("codex", { deadlineAt: Date.now() + 60_000, signal: controller.signal }).catch((e: unknown) => e);
    await sleep(30);
    controller.abort();
    await memPool.acquire("claude-code", { deadlineAt: Date.now() + 10 }).catch(() => undefined);
    await cancelled;
    level = 1;
    (await memPool.acquire("codex", { deadlineAt: Date.now() + 1_000 })).release();
    // Only the claude-code wait above (held at level 2 to its deadline) was a memory refusal; the cancelled one and the rest are not.
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ surface: "claude-code", level: 2 });
  });

  it("a throwing observer does not stop the pool or change the refusal", async () => {
    const pool = new ProgramPool({ pressure: () => 2, setTimer: quick, onMemoryRefusal: () => { throw new Error("observer"); } });
    expect(await pool.acquire("codex", { deadlineAt: Date.now() + 30 }).catch((e: unknown) => e)).toMatchObject({ name: "PoolBusy", why: "memory" });
  });
});

describe("the recorder: at most one event a minute (card N3b)", () => {
  it("says the first, holds the rest back for a minute, then says the next with the count since", () => {
    let at = 1_000_000;
    const events: { level: string; type: string; msg: string }[] = [];
    const tell = memoryRefusalRecorder((e) => events.push(e), () => at);
    tell({ surface: "codex", level: 2, waitedMs: 180_000 });
    expect(events).toEqual([{ level: "warn", type: "program.memory_refused", msg: "codex: turn refused busy at its deadline after 180 s held for memory pressure level 2" }]);
    at += 10_000;
    tell({ surface: "codex", level: 2, waitedMs: 180_000 });
    at += 49_999;
    tell({ surface: "claude-code", level: 4, waitedMs: 90_000 });
    expect(events).toHaveLength(1);
    at += 1;
    expect(at - 1_000_000).toBe(MEMORY_REFUSED_EVENT_EVERY_MS);
    tell({ surface: "hermes", level: 3, waitedMs: 30_000 });
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({ level: "warn", type: "program.memory_refused", msg: "hermes: turn refused busy at its deadline after 30 s held for memory pressure level 3; 3 turns refused for memory since the last of these" });
  });

  it("carries only ids and numbers: no address, path or request text", () => {
    const events: { msg: string }[] = [];
    memoryRefusalRecorder((e) => events.push(e), () => 0)({ surface: "codex", level: 2, waitedMs: 1500 });
    expect(events[0]!.msg).toMatch(/^[a-z-]+: turn refused busy at its deadline after \d+ s held for memory pressure level \d$/);
  });
});
