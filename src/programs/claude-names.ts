/**
 * Card ML1 (contract program-seats §30, the manager's ruling of 24 December): the model names the installed Claude Code knows stand in its binary as plain text. Read once per installed version, in
 * the background, as a stream over the file (never the whole of it in memory, never run): only the pattern `claude-(opus|sonnet|haiku|fable)-<digit>[-<digit>]` (a number of two digits is no version of ours: 2.1.263 holds `claude-haiku-3-55`), so a dated name, a `-v1` form and a
 * name with a word after its number (`claude-fable-5-mythos`) are other lines and are left out. The program's texts lie side by side with nothing between them (2.1.355 holds `claude-sonnet-5-6original`
 * and `claude-haiku-5-5us.anthropic`): where another model's name follows straight away the end is certain and
 * the name counts; before any other letter it is not, and the name is left out (card ML1c). The binary also holds the names of models that have been retired (4.x and older); nothing here says
 * which of the older ones still run, and a level only ever moves to a version newer than its floor, with a refusal remembered.
 */
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { compareVersion, parseModel } from "./lines.ts";

const KEEP = 40;
const NAME = /claude-(?:opus|sonnet|haiku|fable)-\d(?:-\d)?(?=claude-|(?:us|eu|apac|global)\.anthropic|[^0-9A-Za-z-]|$)/g;

/**
 * Card ML1c: the program behind a path. A package may install a small shell script that ends in `exec /usr/lib/claude-code/claude "$@"` (linuxbox): the file it starts is the program. One step, an
 * absolute path only; anything else is the file itself.
 */
export function programFile(binary: string): string {
  const real = realpathSync(binary);
  if (statSync(real).size > 4_096) return real;
  const text = readFileSync(real, "utf8");
  const started = text.startsWith("#!") ? /^\s*exec\s+"?(\/[^\s"$]+)"?(?:\s|$)/m.exec(text)?.[1] : undefined;
  try {
    return started ? realpathSync(started) : real;
  } catch {
    return real;
  }
}

export async function scanClaudeNames(file: string, size = 4 << 20): Promise<string[]> {
  const seen = new Set<string>();
  let tail = "";
  const take = (text: string, whole: boolean) => {
    // A name that starts in the last KEEP characters may be cut by the chunk's end: it is read from the next chunk's start, with the tail before it.
    for (const m of text.matchAll(NAME)) if (whole || m.index < text.length - KEEP) seen.add(m[0]);
  };
  for await (const chunk of createReadStream(file, { highWaterMark: size })) {
    const text = tail + (chunk as Buffer).toString("latin1");
    take(text, false);
    tail = text.slice(-KEEP);
  }
  take(tail, true);
  return [...seen].sort();
}

/** The newest name of each family (`claude-opus`, `claude-sonnet`, ...) among the names; one whose version cannot be read is left out. */
export function newestPerFamily(names: readonly string[]): string[] {
  const best = new Map<string, { id: string; version: readonly number[] }>();
  for (const id of names) {
    const p = parseModel(id);
    if (!p) continue;
    const held = best.get(p.line);
    if (!held || compareVersion(p.version, held.version) > 0) best.set(p.line, { id, version: p.version });
  }
  return [...best.values()].map((b) => b.id).sort();
}
