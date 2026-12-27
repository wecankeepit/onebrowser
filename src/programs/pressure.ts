/**
 * Card N3 (Linux, program-only nodes): the memory guard where `sysctl kern.memorystatus_vm_pressure_level` does not exist.
 *
 * The pool holds a waiting turn while the level is above 1 (normal). On Linux the level is read from the kernel's own files:
 * `/proc/pressure/memory` (PSI, the share of time some task stalled on memory, `some avg10`) and `MemAvailable` against `MemTotal`
 * in `/proc/meminfo`. Each maps to the pool's levels, 1 normal, 2 warning, 4 critical, and the worse one wins.
 *
 * A read that fails or does not parse is NEVER "normal" (macOS's sysctl failing is, and stays so: `service.ts`). One source failing
 * leaves the other to speak alone. Both failing is level 3, "unknown": the pool then admits one turn at a time, and the daemon says
 * so once when it begins and once when it ends (`program.pressure_unreadable`, `program.pressure_readable`).
 *
 * THE FIGURES BELOW ARE FIRST FIGURES, THE MANAGER'S TO MOVE (ruled 20 December 2026), not measurements on a Linux machine.
 */
import { notBesideStuck } from "../run-within.ts";
import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { PRESSURE_NORMAL, PRESSURE_UNKNOWN } from "./pool.ts";

/** PSI `some avg10`, in percent of the last ten seconds: at or above WARN is level 2, at or above CRITICAL level 4. The manager's to move. */
export const PSI_WARN = 10;
export const PSI_CRITICAL = 30;
/** `MemAvailable` as a share of `MemTotal`: below WARN is level 2, below CRITICAL level 4. The manager's to move. */
export const AVAILABLE_WARN = 0.15;
export const AVAILABLE_CRITICAL = 0.07;

const PSI_FILE = "/proc/pressure/memory";
const MEMINFO_FILE = "/proc/meminfo";

/** The `some avg10` figure of a `/proc/pressure/memory` text, or null where it is not there. */
export function parsePsiSome(text: string): number | null {
  const line = text.split("\n").find((l) => l.startsWith("some "));
  const match = line ? /(?:^|\s)avg10=(\d+(?:\.\d+)?)(?:\s|$)/.exec(line) : null;
  return match ? Number(match[1]) : null;
}

/** `MemAvailable` and `MemTotal` (kB) of a `/proc/meminfo` text; null where either is missing or not a positive number. */
export function parseMeminfo(text: string): { available: number; total: number } | null {
  const read = (name: string): number | null => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\s*kB\\s*$`, "m").exec(text);
    return match ? Number(match[1]) : null;
  };
  const available = read("MemAvailable");
  const total = read("MemTotal");
  return available !== null && total !== null && total > 0 ? { available, total } : null;
}

function psiLevel(some: number): number {
  return some >= PSI_CRITICAL ? 4 : some >= PSI_WARN ? 2 : PRESSURE_NORMAL;
}

function availableLevel(available: number, total: number): number {
  const share = available / total;
  return share < AVAILABLE_CRITICAL ? 4 : share < AVAILABLE_WARN ? 2 : PRESSURE_NORMAL;
}

/** The level from the two files' texts (null where a file could not be read): the worse of what can be read, 3 where neither can. */
export function classifyPressure(psiText: string | null, meminfoText: string | null): number {
  const some = psiText === null ? null : parsePsiSome(psiText);
  const mem = meminfoText === null ? null : parseMeminfo(meminfoText);
  if (some === null && mem === null) return PRESSURE_UNKNOWN;
  return Math.max(some === null ? PRESSURE_NORMAL : psiLevel(some), mem === null ? PRESSURE_NORMAL : availableLevel(mem.available, mem.total));
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/** The Linux level now, from `/proc` (the reads a test replaces). */
export async function linuxPressure(read: (file: string) => Promise<string | null> = readOrNull): Promise<number> {
  const [psi, meminfo] = await Promise.all([read(PSI_FILE), read(MEMINFO_FILE)]);
  return classifyPressure(psi, meminfo);
}

/** Card NU7: the Windows level now, from what the system says is free, held against the same shares as Linux's `MemAvailable`. */
export const windowsPressure = (free: number = freemem(), total: number = totalmem()): number => (total > 0 ? availableLevel(free, total) : PRESSURE_UNKNOWN);

const ask = notBesideStuck();

/** One `sysctl -n <name>`: its text, or null where it failed (no such name, no sysctl, no answer in time). */
export async function sysctlText(name: string, run = ask): Promise<string | null> {
  try {
    return (await run("/usr/sbin/sysctl", ["-n", name], { timeout: 2_000 })).stdout.trim();
  } catch {
    return null;
  }
}

/** macOS's `kern.memorystatus_vm_pressure_level` (1 normal, 2 warning, 4 critical), or null where it could not be read or is no number. */
export async function readSysctlPressure(sysctl: (name: string) => Promise<string | null> = sysctlText): Promise<number | null> {
  const n = Number.parseInt((await sysctl("kern.memorystatus_vm_pressure_level")) ?? "", 10);
  return Number.isFinite(n) ? n : null;
}

/** The swap in use, MB, from `vm.swapusage`'s text; null where it is not there. Absent is not 0. */
export function parseSwapUsage(text: string | null): number | null {
  const used = /used = ([\d.]+)M/.exec(text ?? "");
  return used ? Math.round(Number(used[1])) : null;
}

export interface MeasuredPressure {
  level: number;
  /** The swap in use, MB; absent where it cannot be read (never 0 for "unknown"). */
  swapUsedMb?: number;
}

/**
 * Card RP1: the machine's pressure for a MEASURING script, from the same readers the service's pool uses (`linuxPressure` on Linux, the
 * sysctl on the Mac). Unlike the daemon's own pool on the Mac, which has always taken an unreadable sysctl for normal (`service.ts`), a
 * measurement never does: an unreadable level is PRESSURE_UNKNOWN, so a ramp step cannot pass the memory test unmeasured. `readers` are the
 * reads a test replaces.
 */
export async function measuredPressure(
  platform: NodeJS.Platform = process.platform,
  readers: { read?: (file: string) => Promise<string | null>; sysctl?: (name: string) => Promise<string | null> } = {},
): Promise<MeasuredPressure> {
  if (platform === "linux") return { level: await linuxPressure(readers.read) };
  const sysctl = readers.sysctl ?? sysctlText;
  const [level, swap] = await Promise.all([readSysctlPressure(sysctl), sysctl("vm.swapusage")]);
  const used = parseSwapUsage(swap);
  return { level: level ?? PRESSURE_UNKNOWN, ...(used !== null ? { swapUsedMb: used } : {}) };
}

/**
 * Says the unknown level once when it begins and once when it ends, and passes every level through. `record` is the daemon's event
 * recorder; the first read is never an "ends".
 */
export function reportingPressure(read: () => Promise<number> | number, record: (event: { level: "info" | "warn"; type: string; msg: string }) => void): () => Promise<number> {
  let unknown = false;
  return async () => {
    const level = await read();
    if (level === PRESSURE_UNKNOWN && !unknown) {
      unknown = true;
      record({ level: "warn", type: "program.pressure_unreadable", msg: "neither /proc/pressure/memory nor /proc/meminfo could be read; the memory guard is treated as pressure, so one program turn runs at a time" });
    } else if (level !== PRESSURE_UNKNOWN && unknown) {
      unknown = false;
      record({ level: "info", type: "program.pressure_readable", msg: "the memory guard can read the kernel's memory figures again; turns run at the configured limits" });
    }
    return level;
  };
}
