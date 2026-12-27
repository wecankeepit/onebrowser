/**
 * Card H1 (contract proposals/home-fetch.md §4 and §9.5): the memory floor a child is spawned under: macOS's memory pressure level is normal
 * and the available memory is at least 25%. Read before each spawn; a read that fails is never "fine".
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { readFile } from "node:fs/promises";
import { parseMeminfo } from "../programs/pressure.ts";

export const FLOOR_AVAILABLE_PERCENT = 25;

export interface MemoryReading {
  /** macOS's `kern.memorystatus_vm_pressure_level` (1 normal, 2 warning, 4 critical), or null where it could not be read. */
  pressure: number | null;
  /** The share of memory available, in percent, or null where it could not be read. */
  availablePercent: number | null;
}

/** `System-wide memory free percentage: 62%` of `memory_pressure`'s report. */
export function parseFreePercentage(text: string): number | null {
  const match = /System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%/.exec(text);
  return match ? Number(match[1]) : null;
}

/** Whether a spawn is allowed, and if not, in words why. */
export function memoryFloor(reading: MemoryReading): { ok: true } | { ok: false; why: string } {
  if (reading.pressure === null) return { ok: false, why: "the memory pressure level could not be read" };
  if (reading.pressure !== 1) return { ok: false, why: `memory pressure is level ${reading.pressure}, not normal` };
  if (reading.availablePercent === null) return { ok: false, why: "the available memory could not be read" };
  if (reading.availablePercent < FLOOR_AVAILABLE_PERCENT) return { ok: false, why: `${Math.round(reading.availablePercent)}% of memory is available, under ${FLOOR_AVAILABLE_PERCENT}%` };
  return { ok: true };
}

function run(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5_000, maxBuffer: 1_000_000 }, (error, stdout) => resolve(error ? null : String(stdout)));
  });
}

/** The machine's memory now: macOS's `sysctl` level and `memory_pressure`'s free percentage; on Linux, `/proc/meminfo`'s share (its level is 1 when readable). */
export async function readMemory(): Promise<MemoryReading> {
  if (process.platform === "darwin") {
    const [level, report] = await Promise.all([run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]), run("/usr/bin/memory_pressure", [])]);
    const pressure = level === null ? null : Number.parseInt(level.trim(), 10);
    return { pressure: pressure !== null && Number.isFinite(pressure) ? pressure : null, availablePercent: report === null ? null : parseFreePercentage(report) };
  }
  const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => null);
  const parsed = meminfo === null ? null : parseMeminfo(meminfo);
  return { pressure: parsed ? 1 : null, availablePercent: parsed ? (parsed.available / parsed.total) * 100 : null };
}
