/**
 * Durations in profiles.yaml are written the way a human writes them: `7d`,
 * `4h`, `30m`. They are kept as the original string in the status document and
 * parsed to milliseconds for scheduling.
 */

const PATTERN = /^(\d+)(ms|s|m|h|d)$/;

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export class DurationParseError extends Error {
  readonly input: string;

  constructor(input: string) {
    super(
      `"${input}" is not a duration. Use a whole number followed by ms, s, m, h, or d, for example "7d" or "90m".`,
    );
    this.name = "DurationParseError";
    this.input = input;
  }
}

export function parseDuration(input: string): number {
  const match = PATTERN.exec(input.trim());
  if (!match) throw new DurationParseError(input);
  const amount = Number(match[1]);
  const unit = UNIT_MS[match[2]!]!;
  if (amount === 0) throw new DurationParseError(input);
  return amount * unit;
}

export function isDuration(input: string): boolean {
  try {
    parseDuration(input);
    return true;
  } catch {
    return false;
  }
}
