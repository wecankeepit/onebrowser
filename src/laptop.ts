/**
 * Whether this is a laptop, for the first settings of a new computer (scripts/first-config.mjs): it has a battery of its own. Asked once, with a time limit. No
 * answer, or one that can't be read, counts as no: a computer wrongly taken for a laptop would let the others go first for good.
 */
import { runWithin } from "./run-within.ts";

const LIMIT_MS = 3_000;

/** One line for each supply the kernel lists: its type and, where it has one, its scope. */
const SUPPLIES = 'for s in "$1"/*; do echo "$(cat "$s/type" 2>/dev/null) $(cat "$s/scope" 2>/dev/null)"; done';

export interface LaptopAsk {
  platform?: NodeJS.Platform;
  /** Where Linux lists its power supplies. */
  supplies?: string;
  run?: (file: string, args: readonly string[], options: { timeout: number }) => Promise<{ stdout: string }>;
}

export async function isLaptop({ platform = process.platform, supplies = "/sys/class/power_supply", run = runWithin }: LaptopAsk = {}): Promise<boolean> {
  try {
    // A desktop's external supply (a UPS) stands in the same list, under its own name.
    if (platform === "darwin") return /^\s*-InternalBattery-/m.test((await run("/usr/bin/pmset", ["-g", "batt"], { timeout: LIMIT_MS })).stdout);
    // "Device" is the battery of a mouse, a keyboard or a headset; an external supply has the type UPS.
    if (platform === "linux") return /^Battery (?!Device$)/m.test((await run("/bin/sh", ["-c", SUPPLIES, "sh", supplies], { timeout: LIMIT_MS })).stdout);
  } catch {
    // It isn't known.
  }
  // Windows lists a desktop's external supply as a battery too, so there it isn't asked.
  return false;
}
