/**
 * Whether somebody is signed in to a program, before a question goes to it (for Ask alone; the marks other clients see stay as they are). The program's own command says it by its exit
 * code; what it prints can hold an account's details, so it is never taken in. The command needs no connection, and is given none (measured 26 December 2026).
 */
import { mkdirSync } from "node:fs";
import { host } from "../host/index.ts";
import { buildChildEnv } from "../programs/env.ts";
import type { Surface } from "../programs/types.ts";
import { guardedSpawn } from "../spawn-guard.ts";

/** While nobody is signed in the page shows what to type, and turns by itself soon after it was done. */
export const OUT_AGAIN_MS = 3_000;
export const IN_AGAIN_MS = 5 * 60_000;
/** After a look that said neither. */
export const UNKNOWN_AGAIN_MS = 60_000;
export const LOOK_TIMEOUT_MS = 10_000;

export interface SignInDeps {
  /** The program's file, or null where it isn't here. */
  binary: (surface: Surface) => string | null;
  /** Its exit code, or null where it didn't end in time or didn't start. */
  run: (binary: string, args: readonly string[], surface: Surface) => Promise<number | null>;
  now?: () => number;
}

interface Held {
  /** Null where the look said neither: the program is then asked as if there were no look. */
  in: boolean | null;
  at: number;
  /** When a look first found somebody signed in after one had found nobody. */
  cameIn?: number;
}

export class SignInLook {
  readonly #deps: SignInDeps;
  readonly #held = new Map<Surface, Held>();
  #running: Promise<void> | null = null;

  constructor(deps: SignInDeps) {
    this.#deps = deps;
  }

  state(surface: Surface): Held | undefined {
    return this.#held.get(surface);
  }

  /** After something that may have changed it: the next look looks, however soon. */
  forget(surface: Surface): void {
    const held = this.#held.get(surface);
    if (held) this.#held.set(surface, { ...held, at: 0 });
  }

  /** Looks at those whose last look is old enough, one program at a time; a second caller waits for the same looks. */
  now(rows: readonly { surface: Surface; signInLook?: readonly string[] }[]): Promise<void> {
    this.#running ??= this.#all(rows).finally(() => (this.#running = null));
    return this.#running;
  }

  async #all(rows: Parameters<SignInLook["now"]>[0]): Promise<void> {
    for (const { surface, signInLook } of rows) {
      const binary = signInLook ? this.#deps.binary(surface) : null;
      if (!signInLook || binary === null) {
        this.#held.delete(surface);
        continue;
      }
      const clock = this.#deps.now ?? Date.now;
      const before = this.#held.get(surface);
      if (before && clock() - before.at < (before.in === null ? UNKNOWN_AGAIN_MS : before.in ? IN_AGAIN_MS : OUT_AGAIN_MS)) continue;
      const code = await this.#deps.run(binary, signInLook, surface).catch(() => null);
      const found = code === 0 ? true : code === 1 ? false : null;
      const cameIn = found === true && before?.in === false ? clock() : before?.cameIn;
      this.#held.set(surface, { in: found, at: clock(), ...(cameIn === undefined ? {} : { cameIn }) });
    }
  }
}

/** A dead address in place of a proxy: whatever the command would want from outside, it isn't let. */
const NO_LINE = "http://127.0.0.1:9";

/** Runs the command to its end with nothing in and nothing of its output taken. */
export function exitCode(binary: string, args: readonly string[], options: { source: NodeJS.ProcessEnv; configDirNames: readonly string[]; cwd: string; timeoutMs?: number }): Promise<number | null> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = (code: number | null) => (clearTimeout(timer), resolve(code));
    try {
      mkdirSync(options.cwd, { recursive: true, mode: 0o700 });
      const env = { ...buildChildEnv(options.source, options.configDirNames).env, HTTP_PROXY: NO_LINE, HTTPS_PROXY: NO_LINE, ALL_PROXY: NO_LINE };
      const child = guardedSpawn(binary, [...args], { cwd: options.cwd, env, stdio: "ignore", ...host.ownTree });
      timer = setTimeout(() => {
        host.endTree(child.pid, "SIGKILL");
        done(null);
      }, options.timeoutMs ?? LOOK_TIMEOUT_MS);
      child.once("error", () => done(null));
      child.once("exit", (code) => done(code));
    } catch {
      done(null);
    }
  });
}
