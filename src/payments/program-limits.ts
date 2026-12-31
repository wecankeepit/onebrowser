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
  /** See `AllowanceWindow.group`. */
  group?: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProgramReport {
  windows: readonly ProgramWindow[];
  /** Codex: resets banked, credits and whether credits are on. */
  extras?: PlanAllowanceRow["extras"];
}

/** Record one surface's report for every plan that lists the surface; the count of plans written. `always`: the same figures again are a row too (the owner asked, and the row says "read just now"). */
export function recordProgramReport(store: Pick<Store, "paygSubscriptions">, allowances: Pick<PlanAllowances, "latest" | "record">, surface: string, report: ProgramReport, at: Date, always = false): number {
  if (report.windows.length === 0) return 0;
  const latest = allowances.latest();
  let written = 0;
  for (const sub of store.paygSubscriptions()) {
    if (!sub.surfaces.includes(surface)) continue;
    const windows = report.windows.map((w) => ({ window: w.window, ...(w.group ? { group: w.group } : {}), usedPercent: w.usedPercent, resetsAt: w.resetsAt }));
    const extras = report.extras ?? {};
    const last = latest[sub.id];
    if (!always && last && last.ok && last.source === "program" && at.getTime() - Date.parse(last.at) < SAME_READING_MS && JSON.stringify(last.windows) === JSON.stringify(windows) && JSON.stringify(last.extras) === JSON.stringify(extras)) continue;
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
  // When the first of the kept windows starts again: what was kept is no longer true from then on, so the next turn's figures are taken at once.
  let resets = Infinity;
  return (windows, at) => {
    if (windows.length === 0 || (at.getTime() - lastAt < STREAM_READING_EVERY_MS && at.getTime() < resets)) return;
    const n = recordProgramReport(deps.store, deps.allowances, "claude-code", { windows }, at);
    if (n === 0) return;
    lastAt = at.getTime();
    resets = Math.min(...windows.map((w) => Date.parse(w.resetsAt ?? "")).filter((t) => t > lastAt), Infinity);
    deps.record({ level: "info", type: "payments.program_limits", msg: `claude-code: ${windows.length} window${windows.length === 1 ? "" : "s"} read from a daemon turn, kept for ${n} plan${n === 1 ? "" : "s"}` });
  };
}

/** A program too old to say its limits: said once and not every hour, since only an update changes it. */
export const NO_COMMAND = "no_command";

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

type LimitRead = Awaited<ReturnType<LimitReader["read"]>>;

export class ProgramLimits {
  readonly #deps: ProgramLimitsDeps;
  readonly #last = new Map<string, number>();
  /** The read going on, by surface: the hour's and a press's are one where they meet. */
  readonly #reading = new Map<string, Promise<LimitRead>>();
  /** Surfaces whose program was said to have no such command. */
  readonly #without = new Set<string>();
  #running = false;

  constructor(deps: ProgramLimitsDeps) {
    this.#deps = deps;
  }

  #ready(surface: string): LimitReader | undefined {
    return this.#deps.readers().find((r) => r.surface === surface && r.ready());
  }

  /** Whether a surface's program can be asked on this computer. */
  has(surface: string): boolean {
    return this.#ready(surface) !== undefined;
  }

  /** The owner's press: one surface now, without waiting for its hour, and also where the hourly read is switched off. Null where its program is not here. */
  readNow(surface: string): Promise<LimitRead> | null {
    const reader = this.#ready(surface);
    return reader ? this.#read(reader, true) : null;
  }

  /** The minute's tick: each ready reader not asked within the hour, one after another. */
  async tick(): Promise<void> {
    if (this.#running || !this.#deps.on()) return;
    const at = this.#now();
    this.#running = true;
    try {
      for (const reader of this.#deps.readers()) {
        if (!reader.ready()) continue;
        const before = this.#last.get(reader.surface);
        if (before !== undefined && at.getTime() - before < PROGRAM_LIMITS_EVERY_MS) continue;
        await this.#read(reader, false);
      }
    } finally {
      this.#running = false;
    }
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  #read(reader: LimitReader, pressed: boolean): Promise<LimitRead> {
    const going = this.#reading.get(reader.surface);
    if (going) return going;
    const read = this.#ask(reader, pressed).finally(() => this.#reading.delete(reader.surface));
    this.#reading.set(reader.surface, read);
    return read;
  }

  async #ask(reader: LimitReader, pressed: boolean): Promise<LimitRead> {
    const at = this.#now();
    this.#last.set(reader.surface, at.getTime());
    const got = await reader.read().catch((): LimitRead => ({ ok: false, why: "error" }));
    if (!got.ok && got.why === NO_COMMAND) {
      if (!this.#without.has(reader.surface)) this.#deps.record({ level: "info", type: "payments.program_limits", msg: `${reader.surface}: this version cannot say its limits` });
      this.#without.add(reader.surface);
      return got;
    }
    this.#without.delete(reader.surface);
    if (!got.ok) {
      this.#deps.record({ level: "warn", type: "payments.program_limits", msg: `${reader.surface}: not read (${got.why})` });
      return got;
    }
    const n = recordProgramReport(this.#deps.store, this.#deps.allowances, reader.surface, got.report, at, pressed);
    this.#deps.record({ level: "info", type: "payments.program_limits", msg: `${reader.surface}: ${got.report.windows.length} window${got.report.windows.length === 1 ? "" : "s"} read from the program, kept for ${n} plan${n === 1 ? "" : "s"}` });
    return got;
  }
}
