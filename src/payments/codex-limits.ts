/**
 * Card D2 widened: the Codex plan's allowance, from Codex's own app-server (`codex app-server`, stdio), which answers
 * `account/rateLimits/read` without spending any allowance. The method and its fields are from the program's own schema
 * (`codex app-server generate-json-schema`, 0.171.0-alpha.13.2, 8 December 2026: GetAccountRateLimitsResponse, RateLimitSnapshot,
 * RateLimitWindow, CreditsSnapshot, RateLimitResetCreditsSummary); the same snapshot, in snake_case, stands on the `token_count` events of
 * the program's own session files, where it was seen with real numbers.
 *
 * What may be sent is fixed here, not asked for: `initialize`, `initialized` and `account/rateLimits/read`. The protocol has a
 * method that consumes a banked reset (`account/rateLimits/consumeResetCredit` and its kin); nothing in this file can send it:
 * `send` refuses any method not on the list. The program signs itself in from its own files; this file reads no credential and
 * passes the child only HOME and PATH. Nothing of the response is kept but the numbers below.
 */
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as nodeSpawn } from "../spawn-guard.ts";
import { createInterface } from "node:readline";
import type { AllowanceExtras } from "../store/index.ts";
import type { ProgramReport } from "./program-limits.ts";

/** The only methods this reader ever sends. */
export const CODEX_METHODS = ["initialize", "initialized", "account/rateLimits/read"] as const;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const iso = (secs: unknown): string | null => (typeof secs === "number" && Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000).toISOString() : null);

/** A window's own name from its length: 300 minutes is the 5-hour limit, 10080 the weekly one. */
export function codexWindowName(minutes: unknown): string {
  if (minutes === 300) return "5-hour limit";
  if (minutes === 10080) return "Weekly limit";
  if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) return minutes % 1440 === 0 ? `${minutes / 1440}-day limit` : minutes % 60 === 0 ? `${minutes / 60}-hour limit` : `${minutes}-minute limit`;
  return "Usage limit";
}

/** The response of `account/rateLimits/read` (its `result`) as a report, or null where it holds no window. */
export function codexReportFrom(result: unknown): ProgramReport | null {
  const r = obj(result);
  const limits = obj(r?.["rateLimits"]);
  if (!limits) return null;
  const windows: ProgramReport["windows"][number][] = [];
  for (const key of ["primary", "secondary"]) {
    const w = obj(limits[key]);
    const used = w?.["usedPercent"];
    if (!w || typeof used !== "number" || !Number.isFinite(used) || used < 0) continue;
    windows.push({ window: codexWindowName(w["windowDurationMins"]), usedPercent: Math.min(100, Math.round(used)), resetsAt: iso(w["resetsAt"]) });
  }
  if (windows.length === 0) return null;
  const extras: AllowanceExtras = {};
  const banked = obj(r?.["rateLimitResetCredits"])?.["availableCount"];
  if (typeof banked === "number" && Number.isInteger(banked) && banked >= 0) extras.resetsBanked = banked;
  const credits = obj(limits["credits"]);
  const balance = credits && credits["unlimited"] !== true && credits["hasCredits"] === true && typeof credits["balance"] === "string" ? Number(credits["balance"]) : null;
  if (balance !== null && Number.isFinite(balance) && balance >= 0) {
    extras.credits = balance;
    extras.creditsUnit = "credits";
  }
  return { windows, extras };
}

export interface CodexLimitsDeps {
  binary: string;
  env: Readonly<Record<string, string | undefined>>;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  timeoutMs?: number;
}

export type CodexLimitsResult = { ok: true; report: ProgramReport } | { ok: false; why: "spawn" | "timeout" | "error" | "no_windows" | "closed" };

/** One read: start the app-server, say hello, ask for the rate limits, end it. Resolves, never throws. */
export function readCodexLimits(deps: CodexLimitsDeps): Promise<CodexLimitsResult> {
  const run = deps.spawn ?? nodeSpawn;
  return new Promise((resolve) => {
    let done = false;
    let child: ChildProcess | null = null;
    const finish = (result: CodexLimitsResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child?.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, why: "timeout" }), deps.timeoutMs ?? 30_000);
    timer.unref?.();
    try {
      child = run(deps.binary, ["--no-daemon", "app-server"], { stdio: ["pipe", "pipe", "ignore"], env: { HOME: deps.env["HOME"], PATH: deps.env["PATH"] } });
    } catch {
      finish({ ok: false, why: "spawn" });
      return;
    }
    const send = (message: { id?: number; method: string; params?: unknown }) => {
      if (!(CODEX_METHODS as readonly string[]).includes(message.method)) throw new Error(`method not allowed: ${message.method}`);
      child!.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    child.once("error", () => finish({ ok: false, why: "spawn" }));
    child.once("close", () => finish({ ok: false, why: "closed" }));
    child.stdin?.on("error", () => finish({ ok: false, why: "closed" }));
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      let message: Record<string, unknown> | null;
      try {
        message = obj(JSON.parse(line));
      } catch {
        return;
      }
      if (!message) return;
      if (message["id"] === 1) {
        if (message["error"] !== undefined) return finish({ ok: false, why: "error" });
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
      } else if (message["id"] === 2) {
        if (message["error"] !== undefined) return finish({ ok: false, why: "error" });
        const report = codexReportFrom(message["result"]);
        finish(report ? { ok: true, report } : { ok: false, why: "no_windows" });
      }
    });
    try {
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "onebrowser", version: "1" } } });
    } catch {
      finish({ ok: false, why: "spawn" });
    }
  });
}
