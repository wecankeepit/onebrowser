/**
 * Card D2 widened, program readers: what a plan's own program says about its windows while it runs, kept in `plan_allowance` as
 * source `program`. The Claude Code lines are made from a real stream line (7 December 2026, a headless turn on the owner's
 * plan; the uuid and session id stripped, the numbers kept). Fixtures only: a fake program, an in-memory store, no account.
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeAdapter, claudeLimitWindows, claudeParser } from "../src/programs/claude-code.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { CODEX_METHODS, codexReportFrom, readCodexLimits } from "../src/payments/codex-limits.ts";
import { type LimitReader, ProgramLimits, recordProgramReport } from "../src/payments/program-limits.ts";
import type { ProgramRequest } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";
import { absent } from "./docs-here.ts";

/** The real line: a weekly window at 1% used, resetting at epoch 1797253200 (Monday 14 December 2026, 8:00 AM New York). */
const REAL_LINE = {
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", resetsAt: 1797253200, rateLimitType: "seven_day", overageStatus: "rejected", overageDisabledReason: "org_level_disabled", isUsingOverage: false, unifiedWindows: { seven_day: { utilization: 0.01, resetsAt: 1797253200, status: "allowed" } } },
  uuid: "X",
  session_id: "X",
};
const WEEKLY = { window: "Weekly limit", usedPercent: 1, resetsAt: "2026-12-14T13:00:00.000Z" };

const feed = (lines: object[]) => {
  const parser = claudeParser();
  for (const line of lines) parser.feed(JSON.stringify(line));
  return parser.state();
};

describe("the Claude Code reader", () => {
  it("takes the plan's windows from a real rate_limit_event line: fraction used to percent, epoch seconds to an instant", () => {
    expect(feed([REAL_LINE]).limits).toEqual([WEEKLY]);
    // An allowed event is no stop: the turn goes on.
    expect(feed([REAL_LINE]).allowance).toBeNull();
  });

  it("keeps every window an event states, the latest of each, and clamps a window run over its cap", () => {
    const info = (windows: object) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", unifiedWindows: windows } });
    const two = feed([info({ five_hour: { utilization: 0.424, resetsAt: 1797000000, status: "allowed_warning", surpassedThreshold: 0.25 }, seven_day: { utilization: 0.09, resetsAt: 1797253200, status: "allowed" }, seven_day_overage_included: { utilization: 0.05, resetsAt: 1797253200 } })]).limits!;
    expect(two.map((w) => [w.window, w.usedPercent])).toEqual([["5-hour limit", 42], ["Weekly limit", 9], ["Weekly limit (overage included)", 5]]);
    const later = feed([info({ five_hour: { utilization: 0.2, resetsAt: 1797000000 } }), info({ five_hour: { utilization: 1.4, resetsAt: 1797000000 } })]).limits!;
    expect(later).toEqual([{ window: "5-hour limit", usedPercent: 100, resetsAt: "2026-12-11T14:40:00.000Z" }]);
  });

  it("falls back to the top-level window where there is no unifiedWindows, and says nothing for what it cannot read", () => {
    expect(claudeLimitWindows({ rateLimitType: "five_hour", utilization: 0.3, resetsAt: 1797000000 })).toEqual([{ window: "5-hour limit", usedPercent: 30, resetsAt: "2026-12-11T14:40:00.000Z" }]);
    expect(claudeLimitWindows({ rateLimitType: "overage", utilization: 1 })).toEqual([]);
    expect(claudeLimitWindows({ unifiedWindows: { seven_day: { utilization: "lots" }, five_hour: null, other: { utilization: 0.5 } } })).toEqual([]);
    expect(feed([{ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }]).limits).toBeUndefined();
  });

  it("does not lose the stop: a rejected window still ends the turn as allowance, and its windows are kept", () => {
    const s = feed([{ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1797000000, unifiedWindows: { five_hour: { utilization: 1, resetsAt: 1797000000, status: "rejected" } } } }]);
    expect(s.allowance).toEqual({ until: "2026-12-11T14:40:00.000Z" });
    expect(s.limits).toEqual([{ window: "5-hour limit", usedPercent: 100, resetsAt: "2026-12-11T14:40:00.000Z" }]);
  });
});

describe("recording a program's report", () => {
  const rig = () => {
    const store = new Store(":memory:");
    const allowances = new PlanAllowances(store);
    const add = (id: string, surfaces: string[]) => store.insertPaygSubscription({ id, provider: "anthropic", plan: id, priceUsd: 100, interval: "month", renewDay: 20, surfaces, note: "" });
    add("claude", ["claude-code"]);
    add("chatgpt", ["codex"]);
    return { store, allowances };
  };
  const at = new Date("2026-12-08T22:00:00Z");

  it("writes a program reading for each plan that lists the surface, and only those", () => {
    const { store, allowances } = rig();
    expect(recordProgramReport(store, allowances, "claude-code", { windows: [WEEKLY] }, at)).toBe(1);
    expect(allowances.latest()["claude"]).toEqual({ subscriptionId: "claude", at: at.toISOString(), source: "program", windows: [WEEKLY], extras: {}, ok: true, code: "ok" });
    expect(allowances.latest()["chatgpt"]).toBeUndefined();
    expect(recordProgramReport(store, allowances, "claude-code", { windows: [] }, at)).toBe(0);
    expect(recordProgramReport(store, allowances, "gemini", { windows: [WEEKLY] }, at)).toBe(0);
  });

  it("does not write the same reading again within ten minutes, but does once it changed or aged", () => {
    const { store, allowances } = rig();
    const rows = () => allowances.latest()["claude"]!.at;
    recordProgramReport(store, allowances, "claude-code", { windows: [WEEKLY] }, at);
    expect(recordProgramReport(store, allowances, "claude-code", { windows: [WEEKLY] }, new Date(at.getTime() + 5 * 60_000))).toBe(0);
    expect(rows()).toBe(at.toISOString());
    expect(recordProgramReport(store, allowances, "claude-code", { windows: [{ ...WEEKLY, usedPercent: 2 }] }, new Date(at.getTime() + 5 * 60_000))).toBe(1);
    expect(recordProgramReport(store, allowances, "claude-code", { windows: [{ ...WEEKLY, usedPercent: 2 }] }, new Date(at.getTime() + 30 * 60_000))).toBe(1);
  });
});

describe("a turn through the runner", () => {
  it("hands the program's windows to the reader, and a reader that throws does not fail the turn", async () => {
    const store = new Store(":memory:");
    const fake = makeFake("fake-claude");
    const seen: { surface: string; windows: unknown; at: string }[] = [];
    const deps = (limits: TurnDeps["limits"]): TurnDeps => ({
      store,
      pool: new ProgramPool({ pressure: () => 1 }),
      root: mkdtempSync(join(tmpdir(), "prog-work-")),
      env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"] }),
      adapter: (surface) => (surface === "claude-code" ? claudeAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: "claude-opus-5-5" }], tools: [{ label: "none" }] }),
      record: () => undefined,
      ...(limits ? { limits } : {}),
    });
    const lines = [{ type: "system", subtype: "init", model: "claude-opus-5-5", permissionMode: "default", apiKeySource: "none", mcp_servers: [], tools: [] }, REAL_LINE, { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } }, { type: "result", subtype: "success", is_error: false, result: "ok", usage: {}, num_turns: 1 }];
    const request: ProgramRequest = { requestId: "r1", surface: "claude-code", tools: ["none"], input: [{ role: "user" as const, content: "hi" }], files: [] };
    fake.scenario({ lines, code: 0 });
    const done = await runProgramTurn(deps((surface, windows, at) => seen.push({ surface, windows, at: at.toISOString() })), request);
    expect(done.ok).toBe(true);
    expect(seen).toMatchObject([{ surface: "claude-code", windows: [WEEKLY] }]);
    fake.scenario({ lines, code: 0 });
    expect((await runProgramTurn(deps(() => { throw new Error("boom"); }), { ...request, requestId: "r2" })).ok).toBe(true);
  });
});

/** The numbers of a real Codex snapshot (a `token_count` event of the program's own session file, 8 December 2026: plus plan, 5-hour 2% used,
 * weekly 4% used, no credits), in the app-server's camelCase shape from its schema; `rateLimitResetCredits` is a made-up count. */
const SNAPSHOT = {
  rateLimits: { limitId: "codex", limitName: null, planType: "plus", primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: 1795713785 }, secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1796036276 }, credits: { hasCredits: false, unlimited: false, balance: "0" }, rateLimitReachedType: null },
  rateLimitResetCredits: { availableCount: 2, credits: null },
  ordinaryUsageAllowed: true,
};

describe("the Codex reader", () => {
  it("reads the app-server's snapshot as windows named by their length, with resets banked and credits", () => {
    expect(codexReportFrom(SNAPSHOT)).toEqual({
      windows: [
        { window: "5-hour limit", usedPercent: 2, resetsAt: new Date(1795713785 * 1000).toISOString() },
        { window: "Weekly limit", usedPercent: 4, resetsAt: new Date(1796036276 * 1000).toISOString() },
      ],
      extras: { resetsBanked: 2 },
    });
    const paid = codexReportFrom({ rateLimits: { primary: { usedPercent: 99.6, windowDurationMins: 1440, resetsAt: null }, credits: { hasCredits: true, unlimited: false, balance: "53" } } })!;
    expect(paid).toEqual({ windows: [{ window: "1-day limit", usedPercent: 100, resetsAt: null }], extras: { credits: 53, creditsUnit: "credits" } });
    expect(codexReportFrom({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 45 }, credits: { hasCredits: true, unlimited: true, balance: "9" } } })).toEqual({ windows: [{ window: "45-minute limit", usedPercent: 1, resetsAt: null }], extras: {} });
    for (const nothing of [null, {}, { rateLimits: null }, { rateLimits: { primary: { usedPercent: "x" } } }, { rateLimits: { primary: null, secondary: null } }]) expect(codexReportFrom(nothing)).toBeNull();
  });

  const fakeServer = (script: string): { bin: string; log: () => string[] } => {
    const dir = mkdtempSync(join(tmpdir(), "codex-fake-"));
    const bin = join(dir, "codex");
    writeFileSync(bin, `#!/usr/bin/env node\nconst fs=require("fs");const log=${JSON.stringify(join(dir, "log.txt"))};fs.writeFileSync(log,"argv "+process.argv.slice(2).join(" ")+"\\n");\nrequire("readline").createInterface({input:process.stdin}).on("line",(l)=>{const m=JSON.parse(l);fs.appendFileSync(log,(m.method||"?")+"\\n");${script}});\n`);
    chmodSync(bin, 0o755);
    return { bin, log: () => readFileSync(join(dir, "log.txt"), "utf8").trim().split("\n") };
  };
  const env = { HOME: "/home/x", PATH: process.env["PATH"], OPENAI_API_KEY: "xxxxr-passed" };

  it("sends only initialize, initialized and the one read, and ends the child", async () => {
    const server = fakeServer(`if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2)console.log(JSON.stringify({id:2,result:${JSON.stringify(SNAPSHOT)}}));`);
    const got = await readCodexLimits({ binary: server.bin, env, timeoutMs: 10_000 });
    expect(got).toMatchObject({ ok: true, report: { extras: { resetsBanked: 2 } } });
    expect(server.log()).toEqual(["argv --no-daemon app-server", "initialize", "initialized", "account/rateLimits/read"]);
    expect([...CODEX_METHODS]).toEqual(["initialize", "initialized", "account/rateLimits/read"]);
  });

  it("answers why where it could not read: an error, a snapshot with no window, a silent server, a program that is not there", async () => {
    const err = fakeServer(`if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2)console.log(JSON.stringify({id:2,error:{code:-1,message:"not signed in"}}));`);
    expect(await readCodexLimits({ binary: err.bin, env, timeoutMs: 10_000 })).toEqual({ ok: false, why: "error" });
    const empty = fakeServer(`if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2)console.log(JSON.stringify({id:2,result:{rateLimits:{}}}));`);
    expect(await readCodexLimits({ binary: empty.bin, env, timeoutMs: 10_000 })).toEqual({ ok: false, why: "no_windows" });
    const silent = fakeServer("");
    expect(await readCodexLimits({ binary: silent.bin, env, timeoutMs: 300 })).toEqual({ ok: false, why: "timeout" });
    expect(await readCodexLimits({ binary: "/nonexistent/codex", env, timeoutMs: 5_000 })).toMatchObject({ ok: false });
  });
});

describe("the hourly asker", () => {
  const setup = (on = true) => {
    const store = new Store(":memory:");
    const allowances = new PlanAllowances(store);
    store.insertPaygSubscription({ id: "chatgpt", provider: "openai", plan: "ChatGPT Plus", priceUsd: 20, interval: "month", renewDay: 5, surfaces: ["codex"], note: "" });
    const events: { level: string; type: string; msg: string }[] = [];
    let clock = new Date("2026-12-08T22:00:00Z");
    let asked = 0;
    let ready = true;
    let answer: Awaited<ReturnType<LimitReader["read"]>> = { ok: true, report: { windows: [{ window: "5-hour limit", usedPercent: 2, resetsAt: null }], extras: { resetsBanked: 1 } } };
    const asker = new ProgramLimits({
      store,
      allowances,
      on: () => on,
      record: (e) => events.push(e),
      now: () => clock,
      readers: () => [{ surface: "codex", ready: () => ready, read: async () => (asked++, answer) }],
    });
    return { asker, allowances, events, asked: () => asked, advance: (ms: number) => (clock = new Date(clock.getTime() + ms)), setReady: (v: boolean) => (ready = v), setAnswer: (a: typeof answer) => (answer = a) };
  };

  it("asks once an hour, writes the plan's reading with its extras, and says counts only", async () => {
    const h = setup();
    await h.asker.tick();
    await h.asker.tick();
    expect(h.asked()).toBe(1);
    expect(h.allowances.latest()["chatgpt"]).toMatchObject({ source: "program", windows: [{ window: "5-hour limit", usedPercent: 2 }], extras: { resetsBanked: 1 }, ok: true });
    expect(h.events).toEqual([{ level: "info", type: "payments.program_limits", msg: "codex: 1 window read from the program, kept for 1 plan" }]);
    h.advance(3_600_000 + 1);
    await h.asker.tick();
    expect(h.asked()).toBe(2);
  });

  it("asks nothing while the switch is off or the program is not there, and says why it could not read in a word", async () => {
    const off = setup(false);
    await off.asker.tick();
    expect(off.asked()).toBe(0);
    const h = setup();
    h.setReady(false);
    await h.asker.tick();
    expect(h.asked()).toBe(0);
    h.setReady(true);
    h.setAnswer({ ok: false, why: "timeout" });
    await h.asker.tick();
    expect(h.events).toEqual([{ level: "warn", type: "payments.program_limits", msg: "codex: not read (timeout)" }]);
    expect(h.allowances.latest()["chatgpt"]).toBeUndefined();
  });
});

describe("the docs", () => {
  it.skipIf(absent("docs/api.md"))("name the evidence and the switch", () => {
    const docs = readFileSync(join(import.meta.dirname, "..", "docs", "api.md"), "utf8");
    for (const word of ["Program readers: what a plan's own program says", "unifiedWindows", "account/rateLimits/read", "payments.program_limits", "payments.program_limits` is a config switch", "`agy usage --json`", "Extras and the allowance table", "planAllowanceAll"]) expect(docs, word).toContain(word);
  });
});

describe("the newest reading of each source", () => {
  it("keeps one row per plan and source, so a page's extras are not lost behind a program's newer row", () => {
    const store = new Store(":memory:");
    const allowances = new PlanAllowances(store);
    const row = (source: "page" | "program", at: string, extras: object) => ({ subscriptionId: "p", at, source, windows: [{ window: "Weekly limit", usedPercent: 1, resetsAt: null }], extras, ok: true, code: "ok" });
    allowances.record(row("page", "2026-12-08T10:00:00.000Z", { resetsBanked: 3 }));
    allowances.record(row("program", "2026-12-08T11:00:00.000Z", {}));
    allowances.record(row("program", "2026-12-08T12:00:00.000Z", {}));
    expect(allowances.latest()["p"]!.source).toBe("program");
    expect(allowances.bySource()["p"]!.map((r) => [r.source, r.at])).toEqual([["page", "2026-12-08T10:00:00.000Z"], ["program", "2026-12-08T12:00:00.000Z"]]);
  });
});
