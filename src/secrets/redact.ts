/**
 * A logger that cannot say a secret out loud, plan section 13.
 *
 * Redacting by key name is not enough: a card number ends up inside an error
 * message, a URL, a page title. So this scrubs by value, everywhere, on the way
 * to the underlying logger — message strings, nested objects, arrays, and the
 * message and stack of an Error.
 */
import type { Logger } from "../logging.ts";

export const REDACTED = "[redacted]";

/** Short values would match half the log, so they are not worth redacting. */
export const MIN_REDACTABLE = 4;

export interface RedactingLogger {
  debug(object: unknown, message?: string): void;
  info(object: unknown, message?: string): void;
  warn(object: unknown, message?: string): void;
  error(object: unknown, message?: string): void;
}

export function redactableValues(secrets: Readonly<Record<string, string>>): string[] {
  return [...new Set(Object.values(secrets))]
    .filter((value) => typeof value === "string" && value.length >= MIN_REDACTABLE)
    // Longest first, so a secret that contains another is replaced whole.
    .sort((a, b) => b.length - a.length);
}

export function scrubString(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of values) out = out.split(value).join(REDACTED);
  return out;
}

/** Deep copy with every secret value replaced, wherever it appears. */
export function scrub(input: unknown, values: readonly string[], depth = 0): unknown {
  if (values.length === 0 || depth > 8) return input;

  if (typeof input === "string") return scrubString(input, values);
  if (input === null || input === undefined) return input;
  if (typeof input !== "object") return input;

  if (input instanceof Error) {
    const copy = new Error(scrubString(input.message, values));
    copy.name = input.name;
    if (input.stack) copy.stack = scrubString(input.stack, values);
    return copy;
  }

  if (Array.isArray(input)) return input.map((item) => scrub(item, values, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    out[scrubString(key, values)] = scrub(value, values, depth + 1);
  }
  return out;
}

/**
 * Wrap a logger so that nothing it writes can contain one of these values.
 * `secrets` is read on every call, so a value resolved mid-run is covered too.
 */
/**
 * What a browser automation library says it was typing when it gave up.
 *
 * Playwright quotes the call it timed out on, argument and all, so a failure
 * message can carry a value nobody chose to log. The secret-value redaction
 * above catches the ones we know about; this catches the ones we do not — a
 * library's generated one-time code, say, that was never in .env.
 */
const TYPED_VALUE = /\b(fill|insertText|type)\("(?:[^"\\]|\\.)*"\)/g;

export function blankTypedValues(text: string): string {
  return text.replace(TYPED_VALUE, (_, call: string) => `${call}("...")`);
}

/** The same, through anything a result is shaped like. */
export function blankTypedValuesDeep(input: unknown, depth = 0): unknown {
  if (depth > 8) return input;
  if (typeof input === "string") return blankTypedValues(input);
  if (input === null || typeof input !== "object") return input;
  if (Array.isArray(input)) return input.map((item) => blankTypedValuesDeep(item, depth + 1));
  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>).map(([key, value]) => [
      key,
      blankTypedValuesDeep(value, depth + 1),
    ]),
  );
}

export function redactingLogger(
  base: Logger,
  secrets: () => Readonly<Record<string, string>>,
): RedactingLogger {
  const write = (level: "debug" | "info" | "warn" | "error") => (object: unknown, message?: string) => {
    const values = redactableValues(secrets());
    const scrubbed = scrub(object, values);
    if (message === undefined) {
      if (typeof scrubbed === "string") base[level](scrubbed);
      else base[level](scrubbed as object);
      return;
    }
    base[level](scrubbed as object, scrubString(message, values));
  };

  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}
