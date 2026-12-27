/**
 * Card D2 widened: a plan's allowance as its own program reports it (a headless Claude Code turn's `rate_limit_event`; Codex's
 * app-server read). The windows go to `plan_allowance` as source `program` for each subscription that lists the surface. Numbers
 * and our own window names only; nothing of what a program said.
 */
import type { PlanAllowanceRow, Store } from "../store/index.ts";
import type { PlanAllowances } from "./allowance.ts";

/** A reading identical to the plan's last program reading and this young is not written again. */
export const SAME_READING_MS = 10 * 60_000;

export interface ProgramWindow {
  window: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProgramReport {
  windows: readonly ProgramWindow[];
  /** Codex: resets banked, credits and whether credits are on. */
  extras?: PlanAllowanceRow["extras"];
}

/** Record one surface's report for every plan that lists the surface; the count of plans written. */
export function recordProgramReport(store: Pick<Store, "paygSubscriptions">, allowances: Pick<PlanAllowances, "latest" | "record">, surface: string, report: ProgramReport, at: Date): number {
  if (report.windows.length === 0) return 0;
  const latest = allowances.latest();
  let written = 0;
  for (const sub of store.paygSubscriptions()) {
    if (!sub.surfaces.includes(surface)) continue;
    const windows = report.windows.map((w) => ({ window: w.window, usedPercent: w.usedPercent, resetsAt: w.resetsAt }));
    const extras = report.extras ?? {};
    const last = latest[sub.id];
    if (last && last.ok && last.source === "program" && at.getTime() - Date.parse(last.at) < SAME_READING_MS && JSON.stringify(last.windows) === JSON.stringify(windows) && JSON.stringify(last.extras) === JSON.stringify(extras)) continue;
    allowances.record({ subscriptionId: sub.id, at: at.toISOString(), source: "program", windows, extras, ok: true, code: "ok" });
    written++;
  }
  return written;
}

/** Card D3c: a plan's windows from the daemon's own Claude Code streams are kept at most this often. */
export const STREAM_READING_EVERY_MS = 10 * 60_000;

/**
 * The sink for `rate_limit_event`s of every daemon Claude Code stream (browse, search, a page read, a seat's driver): the windows go to
 * `plan_allowance` as source `program` for each plan that lists the `claude-code` surface, one row at most every ten minutes.
 */
export function rateLimitFeed(deps: {
  store: Pick<Store, "paygSubscriptions">;
  allowances: Pick<PlanAllowances, "latest" | "record">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
}): (windows: readonly ProgramWindow[], at: Date) => void {
  let lastAt = 0;
  return (windows, at) => {
    if (windows.length === 0 || at.getTime() - lastAt < STREAM_READING_EVERY_MS) return;
    const n = recordProgramReport(deps.store, deps.allowances, "claude-code", { windows }, at);
    if (n === 0) return;
    lastAt = at.getTime();
    deps.record({ level: "info", type: "payments.program_limits", msg: `claude-code: ${windows.length} window${windows.length === 1 ? "" : "s"} read from a daemon turn, kept for ${n} plan${n === 1 ? "" : "s"}` });
  };
}

/** The hourly asker: each reader once an hour, never overlapping itself; a failure is a word, never text. */
export const PROGRAM_LIMITS_EVERY_MS = 3_600_000;

export interface LimitReader {
  surface: string;
  /** Whether it applies now (the surface is on and its program is there). */
  ready: () => boolean;
  read: () => Promise<{ ok: true; report: ProgramReport } | { ok: false; why: string }>;
}

export interface ProgramLimitsDeps {
  store: Pick<Store, "paygSubscriptions">;
  allowances: Pick<PlanAllowances, "latest" | "record">;
  readers: () => readonly LimitReader[];
  on: () => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => Date;
}

export class ProgramLimits {
  readonly #deps: ProgramLimitsDeps;
  readonly #last = new Map<string, number>();
  #running = false;

  constructor(deps: ProgramLimitsDeps) {
    this.#deps = deps;
  }

  /** The minute's tick: each ready reader not asked within the hour, one after another. */
  async tick(): Promise<void> {
    if (this.#running || !this.#deps.on()) return;
    const at = (this.#deps.now ?? (() => new Date()))();
    this.#running = true;
    try {
      for (const reader of this.#deps.readers()) {
        if (!reader.ready()) continue;
        const before = this.#last.get(reader.surface);
        if (before !== undefined && at.getTime() - before < PROGRAM_LIMITS_EVERY_MS) continue;
        this.#last.set(reader.surface, at.getTime());
        const got = await reader.read();
        if (!got.ok) {
          this.#deps.record({ level: "warn", type: "payments.program_limits", msg: `${reader.surface}: not read (${got.why})` });
          continue;
        }
        const n = recordProgramReport(this.#deps.store, this.#deps.allowances, reader.surface, got.report, at);
        this.#deps.record({ level: "info", type: "payments.program_limits", msg: `${reader.surface}: ${got.report.windows.length} window${got.report.windows.length === 1 ? "" : "s"} read from the program, kept for ${n} plan${n === 1 ? "" : "s"}` });
      }
    } finally {
      this.#running = false;
    }
  }
}
