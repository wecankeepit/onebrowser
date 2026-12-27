/**
 * One line in the daemon's log before an error nobody caught ends the process. Node still prints and exits as it did: this only watches.
 * The line says the error's name, its code and its stack frames, never its message or the thrown value, which could hold an address or a key.
 */
import type { Logger } from "./logging.ts";

const WORD = /^[\w.-]{1,60}$/;
const FRAME = /^\s+at .*(:\d+:\d+\)?|\(<anonymous>\)|\(index \d+\)|\(native\))$/;

export function lastWords(thrown: unknown): { error: string; code: string | null; frames: string[] } {
  const error = thrown instanceof Error ? thrown : null;
  const word = (value: unknown): string | null => (typeof value === "string" && WORD.test(value) ? value : null);
  const stack = error?.stack ?? "";
  // The frames follow the message, which may itself have lines that look like one.
  const message = error?.message ?? "";
  const after = message && stack.includes(message) ? stack.slice(stack.indexOf(message) + message.length) : stack;
  return {
    error: word(error?.name) ?? (error ? "Error" : `thrown ${typeof thrown}`),
    code: word((error as NodeJS.ErrnoException | null)?.code),
    frames: after.split("\n").filter((line) => FRAME.test(line)).slice(0, 30).map((line) => line.trim()),
  };
}

/** The line is in the file before the process goes: the log's queued lines are written as the process exits (`rotatingLogFile`); a terminal's are written at once. */
export function sayLastWords(logger: Logger): void {
  process.on("uncaughtExceptionMonitor", (thrown, origin) => {
    try {
      logger.fatal({ ...lastWords(thrown), origin }, "an unhandled error is ending the process");
    } catch {
      // Node's own report of the error follows either way.
    }
  });
}
