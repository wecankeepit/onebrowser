/**
 * "Install Claude Code" and "Sign in" as buttons: the lines the page shows for a terminal (`nextStep`), run here on the owner's press, for somebody who has never opened one.
 *
 * Only the commands of Ask's own order are ever run (`ASK_ORDER`: the maker's own installer, the program's own sign-in), never one that a request names. The sign-in is the program's:
 * it opens its maker's page in the person's browser and takes the answer itself. What either prints can hold an address that signs somebody in, so it is thrown away unread, and only
 * how it ended is kept. Not on Windows, whose installer is another.
 */
import { mkdirSync } from "node:fs";
import { host } from "../host/index.ts";
import { buildChildEnv } from "../programs/env.ts";
import type { Surface } from "../programs/types.ts";
import { guardedSpawn } from "../spawn-guard.ts";
import type { AskRow } from "./order.ts";

export type SetUpKind = "install" | "sign_in";

export interface SetUpStep {
  program: Surface;
  kind: SetUpKind;
}

/** What the page is told: `failed` stays until another step is started. */
export interface SetUpState extends SetUpStep {
  state: "running" | "done" | "failed";
}

/** A download on a slow line; a person who looks for a password. */
export const INSTALL_TIMEOUT_MS = 15 * 60_000;
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** What a program needs to open a page in the browser of a Linux desktop. */
const DESKTOP = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP"];

export interface SetUpDeps {
  /** The program's file, or null where it isn't here. */
  binary: (surface: Surface) => string | null;
  /** Runs a command to its end: its exit code, or null where it didn't start or was ended. */
  run: (file: string, args: readonly string[], step: SetUpStep, timeoutMs: number) => { ended: Promise<number | null>; end: () => void };
  /** Once a step has ended, before it is said: what was found out about the program is old. */
  after: (surface: Surface) => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
}

export class ProgramSetUp {
  readonly #deps: SetUpDeps;
  #now: SetUpState | null = null;
  #end: (() => void) | null = null;

  constructor(deps: SetUpDeps) {
    this.#deps = deps;
  }

  state(): SetUpState | null {
    return this.#now;
  }

  /** Whether the step was started. A sign-in pressed again starts anew (its page was closed); an installation that runs is left to finish. */
  start(row: AskRow, kind: SetUpKind): boolean {
    if (this.#now?.state === "running") {
      if (this.#now.kind === "install") return this.#now.program === row.surface && kind === "install";
      this.#end?.();
    }
    const command = this.#command(row, kind);
    if (!command) return false;
    const step = { program: row.surface, kind };
    const mine: SetUpState = { ...step, state: "running" };
    this.#now = mine;
    const { ended, end } = this.#deps.run(command[0], command[1], step, kind === "install" ? INSTALL_TIMEOUT_MS : SIGN_IN_TIMEOUT_MS);
    this.#end = end;
    void ended.catch(() => null).then((code) => {
      if (this.#now !== mine) return;
      this.#deps.after(row.surface);
      this.#end = null;
      this.#now = { ...step, state: code === 0 ? "done" : "failed" };
      this.#deps.record({ level: code === 0 ? "info" : "warn", type: "ask.set_up", msg: `${row.name}: ${kind === "install" ? "its installer" : "its sign-in"} ${code === 0 ? "finished" : code === null ? "didn't finish" : `ended with code ${code}`}` });
    });
    return true;
  }

  /** With the daemon: a sign-in would answer nobody, and an installer is started again. */
  stop(): void {
    this.#end?.();
  }

  #command(row: AskRow, kind: SetUpKind): [string, string[]] | null {
    if (kind === "install") return row.install ? ["/bin/bash", ["-o", "pipefail", "-c", row.install.line]] : null;
    const binary = this.#deps.binary(row.surface);
    // The line's first word is the program's own name (test/ask-set-up.test.ts).
    return binary === null ? null : [binary, row.signIn.split(" ").slice(1)];
  }
}

/** Runs a step with nothing in and its output thrown away. */
export function runStep(file: string, args: readonly string[], timeoutMs: number, options: { source: NodeJS.ProcessEnv; configDirNames: readonly string[]; cwd: string }): { ended: Promise<number | null>; end: () => void } {
  let end = (): void => undefined;
  const ended = new Promise<number | null>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = (code: number | null) => (clearTimeout(timer), resolve(code));
    try {
      mkdirSync(options.cwd, { recursive: true, mode: 0o700 });
      const desktop = Object.fromEntries(DESKTOP.flatMap((name) => (options.source[name] ? [[name, options.source[name]]] : [])));
      const child = guardedSpawn(file, [...args], { cwd: options.cwd, env: { ...buildChildEnv(options.source, options.configDirNames).env, ...desktop }, stdio: "ignore", ...host.ownTree });
      end = () => {
        host.endTree(child.pid, "SIGKILL");
        done(null);
      };
      timer = setTimeout(end, timeoutMs);
      child.once("error", () => done(null));
      child.once("exit", (code) => done(code));
    } catch {
      done(null);
    }
  });
  return { ended, end: () => end() };
}
