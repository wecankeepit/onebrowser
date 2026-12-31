/**
 * The programs that say what is left of their plan when asked, without an AI turn: Codex (its app-server, codex-limits.ts) and Antigravity (`agy usage --json`, 27 December 2026).
 * Of Antigravity's answer only names, percents and times are kept: a bucket with a missing or odd field is left out, never guessed.
 */
import { existsSync } from "node:fs";
import type { ProgramService } from "../programs/service.ts";
import { readCodexLimits } from "./codex-limits.ts";
import { type LimitReader, NO_COMMAND, type ProgramReport } from "./program-limits.ts";

export const AGY_USAGE = ["usage", "--json"] as const;
export const AGY_USAGE_MS = 20_000;

/** Antigravity's windows by its own words, in the names the other programs' windows have. */
const AGY_WINDOWS: Readonly<Record<string, string>> = { "5h": "5-hour limit", weekly: "Weekly limit" };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** `agy usage --json` as a report, or null where it holds no usable window. */
export function agyReportFrom(answer: unknown): ProgramReport | null {
  const a = obj(answer);
  if (a?.["status"] !== "SUCCESS") return null;
  const windows: ProgramReport["windows"][number][] = [];
  for (const g of list(obj(obj(a["command"])?.["data"])?.["groups"])) {
    const name = obj(g)?.["name"];
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9 .+-]{0,39}$/.test(name)) continue;
    // "Gemini Models" beside "Claude and GPT models": one spelling for both.
    const mine: typeof windows = [];
    const group = name.trim().replace(/ Models$/, " models");
    for (const b of list(obj(g)?.["buckets"])) {
      const bucket = obj(b);
      const window = typeof bucket?.["window"] === "string" && Object.hasOwn(AGY_WINDOWS, bucket["window"]) ? AGY_WINDOWS[bucket["window"]]! : null;
      const left = bucket?.["remaining_fraction"];
      const reset = bucket?.["reset_time"];
      if (window === null || typeof left !== "number" || !(left >= 0 && left <= 1)) continue;
      if (typeof reset !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(reset) || !Number.isFinite(Date.parse(reset))) continue;
      if (mine.some((w) => w.window === window)) continue;
      mine.push({ window, group, usedPercent: Math.round(100 * (1 - left)), resetsAt: new Date(reset).toISOString() });
    }
    // The shorter window first ("5-hour", "Weekly"), as the other programs' are shown.
    windows.push(...mine.sort((x, y) => x.window.localeCompare(y.window)));
  }
  return windows.length ? { windows } : null;
}

type Read = Awaited<ReturnType<LimitReader["read"]>>;

/** One look at what is left of Antigravity's plan; a failure is a word, never the program's text. */
export async function readAgyLimits(command: ProgramService["command"]): Promise<Read> {
  const said = await command("antigravity", AGY_USAGE, AGY_USAGE_MS);
  if (said === null) return { ok: false, why: "updating" };
  let answer: unknown;
  try {
    answer = JSON.parse(said.stdout);
  } catch {
    // An agy from before the command names what it does not know; one stopped at the time limit has no exit code.
    if (/unknown (?:sub)?command|unrecognized|no such command|unknown (?:flag|option|argument)|unexpected argument|invalid (?:command|choice)/i.test(`${said.stderr}\n${said.stdout}`)) return { ok: false, why: NO_COMMAND };
    return { ok: false, why: said.code === null ? "timeout" : "error" };
  }
  const report = agyReportFrom(answer);
  if (report) return { ok: true, report };
  return { ok: false, why: obj(answer)?.["status"] === "SUCCESS" ? "no_windows" : "error" };
}

/** Both, each only where its surface is on and its program is there. */
export function limitReaders(programs: Pick<ProgramService, "surfaces" | "binary" | "lookAtSignIn" | "updating" | "command">): LimitReader[] {
  const here = (surface: "codex" | "antigravity") => programs.surfaces().includes(surface) && existsSync(programs.binary(surface));
  return [
    { surface: "codex", ready: () => here("codex"), read: () => programs.lookAtSignIn("codex").then(() => readCodexLimits({ binary: programs.binary("codex"), env: process.env })) },
    // Not beside an update of it: the next minute's look comes after.
    { surface: "antigravity", ready: () => here("antigravity") && !programs.updating("antigravity"), read: () => readAgyLimits((...args) => programs.command(...args)) },
  ];
}
