/**
 * Card A1 (contract program-seats §25): an allowance mark with no reset time from the program is retried after 60 minutes, says so in the
 * heartbeat (`untilSaid: false`), is cleared early by a windows read under 100% after the failure, and refuses no named request. Fixtures only.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { CODEX_TOOLS, codexAdapter } from "../src/programs/codex.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { ProgramService } from "../src/programs/service.ts";
import { ALLOWANCE_RETRY_MS, allowanceEnd, runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest } from "../src/programs/types.ts";
import { surfaceWindows } from "../src/programs/windows.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const T0 = Date.now();
const ISO = (ms: number) => new Date(ms).toISOString();
const LATER = ISO(T0 + 3 * 86_400_000);

function rig() {
  const home = mkdtempSync(join(tmpdir(), "a1-home-"));
  const store = new Store(":memory:");
  const allowances = new PlanAllowances(store);
  let now = T0;
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`).programs;
  const svc = new ProgramService({
    config: () => config,
    store,
    root: join(home, "program-work"),
    env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }),
    home,
    record: () => undefined,
    executable: () => true,
    windows: (surface, at) => surfaceWindows({ store, allowances }, surface, at),
    now: () => now,
  });
  store.insertPaygSubscription({ id: "chatgpt-plus", provider: "openai", plan: "plus", priceUsd: 20, interval: "month", renewDay: null, surfaces: ["codex"], note: "" }, new Date(T0));
  const read = (windows: { window: string; usedPercent: number; resetsAt: string | null }[], at: number) => allowances.record({ subscriptionId: "chatgpt-plus", at: ISO(at), source: "program", windows, extras: {}, ok: true, code: "ok" });
  return { svc, store, read, setNow: (t: number) => (now = t), mark: (over: { until?: string | null; at?: number }) => store.setProgramSurface({ surface: "codex", allowanceOut: true, allowanceUntil: over.until ?? null, allowanceAt: ISO(over.at ?? T0), signedOut: false }, new Date(over.at ?? T0)) };
}

describe("how long an allowance mark stands", () => {
  it("is the program's own time where it named one, and 60 minutes after the failure where it did not", () => {
    expect(allowanceEnd({ allowanceOut: true, allowanceUntil: LATER, allowanceAt: ISO(T0), updatedAt: ISO(T0) })).toEqual({ until: LATER, said: true });
    expect(allowanceEnd({ allowanceOut: true, allowanceUntil: null, allowanceAt: ISO(T0), updatedAt: ISO(T0 + 5000) })).toEqual({ until: ISO(T0 + ALLOWANCE_RETRY_MS), said: false });
    expect(allowanceEnd({ allowanceOut: false, allowanceUntil: null, allowanceAt: null, updatedAt: ISO(T0) })).toBeNull();
    expect(allowanceEnd(null)).toBeNull();
  });
});

describe("the heartbeat", () => {
  it("says until and untilSaid false for an out mark with no time, then not out after the 60 minutes", () => {
    const r = rig();
    r.mark({});
    expect(r.svc.heartbeat()["codex"]!.allowance).toEqual({ out: true, until: ISO(T0 + ALLOWANCE_RETRY_MS), untilSaid: false });
    r.setNow(T0 + ALLOWANCE_RETRY_MS - 1);
    expect(r.svc.heartbeat()["codex"]!.allowance.out).toBe(true);
    r.setNow(T0 + ALLOWANCE_RETRY_MS + 1);
    expect(r.svc.heartbeat()["codex"]!.allowance).toEqual({ out: false });
  });

  it("says untilSaid true for a time the program named, and keeps it out until then", () => {
    const r = rig();
    r.mark({ until: LATER });
    r.setNow(T0 + 3 * ALLOWANCE_RETRY_MS);
    expect(r.svc.heartbeat()["codex"]!.allowance).toEqual({ out: true, until: LATER, untilSaid: true });
  });

  it("reads a row from before the column as set at its update time, so an old out mark with no time is expired", () => {
    const r = rig();
    // A row as migration 055 left it: no allowance_at.
    r.store.setProgramSurface({ surface: "codex", allowanceOut: true, allowanceUntil: null, signedOut: false }, new Date(T0 - 2 * ALLOWANCE_RETRY_MS));
    expect(r.svc.heartbeat()["codex"]!.allowance).toEqual({ out: false });
  });

  it("is cleared at once by a windows read after the failure with every window under 100%, and not by one before it or one at 100%", () => {
    const r = rig();
    const resets = ISO(T0 + 86_400_000);
    r.mark({ at: T0 });
    r.setNow(T0 + 600_000);
    r.read([{ window: "5-hour limit", usedPercent: 40, resetsAt: resets }, { window: "Weekly limit", usedPercent: 22, resetsAt: resets }], T0 - 60_000);
    expect(r.svc.heartbeat()["codex"]!.allowance.out).toBe(true);
    r.read([{ window: "5-hour limit", usedPercent: 100, resetsAt: resets }, { window: "Weekly limit", usedPercent: 22, resetsAt: resets }], T0 + 300_000);
    expect(r.svc.heartbeat()["codex"]!.allowance.out).toBe(true);
    r.read([{ window: "5-hour limit", usedPercent: 40, resetsAt: resets }, { window: "Weekly limit", usedPercent: 22, resetsAt: resets }], T0 + 400_000);
    expect(r.svc.heartbeat()["codex"]!.allowance).toMatchObject({ out: false });
  });

  it("is not cleared by windows when the program named the time", () => {
    const r = rig();
    r.mark({ until: LATER, at: T0 });
    r.read([{ window: "5-hour limit", usedPercent: 10, resetsAt: ISO(T0 + 86_400_000) }], T0 + 60_000);
    r.setNow(T0 + 120_000);
    expect(r.svc.heartbeat()["codex"]!.allowance).toMatchObject({ out: true, untilSaid: true });
  });

  it("keeps the failure's time through a sign-in change", () => {
    const r = rig();
    r.mark({});
    r.store.setProgramSurface({ surface: "codex", allowanceOut: true, allowanceUntil: null, allowanceAt: r.store.programSurface("codex")!.allowanceAt, signedOut: true }, new Date(T0 + 1_800_000));
    expect(allowanceEnd(r.store.programSurface("codex"))).toEqual({ until: ISO(T0 + ALLOWANCE_RETRY_MS), said: false });
  });
});

describe("a turn", () => {
  function turnRig() {
    const store = new Store(":memory:");
    const fake = makeFake("fake-codex");
    const events: { level: string; type: string; msg: string }[] = [];
    let now = T0;
    const deps: TurnDeps = {
      store,
      pool: new ProgramPool({ pressure: () => 1 }),
      root: mkdtempSync(join(tmpdir(), "a1-work-")),
      env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"] }),
      adapter: (s) => (s === "codex" ? codexAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: "gpt-6-luna", efforts: ["low", "medium", "high"] }], tools: [...CODEX_TOOLS.map((t) => ({ label: t.label })), { label: "none" }] }),
      record: (e) => events.push(e),
      now: () => now,
    };
    const request = (extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "a1-1", surface: "codex", tools: [], input: [{ role: "user", content: "hello" }], files: [], ...extra });
    return { store, fake, deps, request, setNow: (t: number) => (now = t) };
  }

  it("marks an allowance with no reset time set at its failure, which refuses nothing the next time", async () => {
    const r = turnRig();
    r.fake.scenario({ lines: [{ type: "error", message: "You've hit your usage limit. Visit settings to purchase more credits" }], code: 1 });
    expect(await runProgramTurn(r.deps, r.request())).toMatchObject({ ok: false, kind: "allowance" });
    expect(r.store.programSurface("codex")).toMatchObject({ allowanceOut: true, allowanceUntil: null, allowanceAt: ISO(T0) });
    expect(allowanceEnd(r.store.programSurface("codex"))).toEqual({ until: ISO(T0 + ALLOWANCE_RETRY_MS), said: false });
    await runProgramTurn(r.deps, r.request({ requestId: "a1-2" }));
    expect(r.fake.runs()).toBe(2);
  });

  it("still refuses without a turn on a time the program named, while it is ahead, and not after", async () => {
    const r = turnRig();
    r.store.setProgramSurface({ surface: "codex", allowanceOut: true, allowanceUntil: ISO(T0 + 7_200_000), allowanceAt: ISO(T0), signedOut: false }, new Date(T0));
    expect(await runProgramTurn(r.deps, r.request())).toMatchObject({ ok: false, kind: "allowance", until: ISO(T0 + 7_200_000) });
    expect(r.fake.runs()).toBe(0);
    r.setNow(T0 + 7_300_000);
    r.fake.scenario({ lines: [{ type: "thread.started", thread_id: "t1" }, { type: "item.completed", item: { id: "i1", type: "agent_message", text: "hi" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }] });
    expect(await runProgramTurn(r.deps, r.request({ requestId: "a1-3" }))).toMatchObject({ ok: true });
    expect(r.store.programSurface("codex")).toMatchObject({ allowanceOut: false, allowanceUntil: null, allowanceAt: null });
  });
});
