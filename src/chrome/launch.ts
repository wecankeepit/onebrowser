/**
 * Starting Chrome without letting it take the owner's keyboard.
 *
 * M13's rule is that the daemon's Chrome never becomes the frontmost app
 * except during a hand-off the owner asked for, and the first thing that
 * breaks the rule is the launch itself. `spawn()` of the Chrome binary
 * activates the application: measured on 7 September 2026 on the mini, a
 * direct spawn was frontmost for 26 of the 30 samples taken in the 2.5 s after
 * launch. Three profiles start at login, so the owner's first keystroke
 * after a restart has nowhere good to go. That is how a password ended up in a
 * daemon window on 6 September.
 *
 * `open -g -n -a <bundle> --args …` was frontmost for 0 of 29 samples in the
 * same test, with the CDP port and the profile directory both working exactly
 * as before. `-g` is the whole point: launch without bringing the app forward.
 *
 * The cost is that `open` returns immediately and the browser is a grandchild,
 * so there is no ChildProcess to hold: no exit event and no `child.kill()`.
 * This module buys those back by finding the browser's own pid — the process
 * whose argv carries this profile's `--user-data-dir` and is not one of
 * Chrome's `--type=` helpers — and polling it. That is a worse way to learn a
 * process died than an exit event, which is why the direct spawn is kept for
 * every platform but macOS and for headless, where nothing is activated and
 * the honest child handle is free.
 */
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { promisify } from "node:util";
import { isAlive, psBinary } from "./stale.ts";

const run = promisify(execFile);

/** How Chrome is spawned. A child inherits this process's environment, and a
 * test asserts no recipe secret is in it, so the options live in one place. */
export const CHROME_SPAWN_OPTIONS: SpawnOptions = {
  stdio: ["ignore", "ignore", "pipe"],
  detached: false,
};

/** How long to look for the browser process `open` started before giving up. */
export const PID_SEARCH_MS = 10_000;
/** How often a detached launch is checked for having died. */
export const LIVENESS_POLL_MS = 1000;

export interface ChromeProcess {
  /** The browser process, once known. Null while `open` is still starting it. */
  readonly pid: number | null;
  /** Which way it was started, for the log line and for tests. */
  readonly mode: "direct" | "open";
  /** Chrome's stderr, when there is a child handle to read it from. */
  readonly stderr: NodeJS.ReadableStream | null;
  /**
   * How this Chrome's life ended, as far as anybody can tell.
   *
   * `how` is the part that was missing. A child the daemon spawned reports a
   * real code or signal; a Chrome launched through `open` is not our child at
   * all, so its death is **found by polling its pid** and there is nothing to
   * report but the absence. Saying "exited with code null" for that reads as a
   * measurement and is an absence — which sent the manager looking for a signal
   * that was never observed.
   */
  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null, how?: ExitHow) => void,
  ): void;
  onError(listener: (error: Error) => void): void;
  kill(signal: NodeJS.Signals): void;
  /**
   * Resolves once `pid` is known, or once the search gives up.
   *
   * The `open` path learns the pid by looking for it, and until it has one the
   * process is real but anonymous — `pid` is null, `kill` does nothing, and,
   * worst of all, the focus guard cannot recognise that Chrome as one of ours.
   * A profile that started but has not been identified is a profile the guard
   * is blind to, which is how a headed run found `supervisor.pid` null and the
   * keepalive test failed on 7 September 2026. So callers wait for it.
   */
  whenReady(): Promise<void>;
  /** Stop polling. Called when the supervisor lets the process go. */
  release(): void;
}

/**
 * `/Applications/Google Chrome.app` from
 * `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
 *
 * Derived from the binary the daemon already resolved rather than passing
 * `-a "Google Chrome"` and letting Launch Services choose: on a machine with
 * more than one Chrome, the name could open a different browser than the one
 * `findChrome` picked, and the profile directory would follow it there.
 */
export function bundleFor(binary: string): string | null {
  const marker = ".app/Contents/MacOS/";
  const at = binary.indexOf(marker);
  if (at < 0) return null;
  return binary.slice(0, at + ".app".length);
}

/**
 * The browser's pid in `ps ax -o pid=,command=` output, for this profile directory: the line that carries its `--user-data-dir` and is not
 * one of Chrome's `--type=` helpers. Split out (card L1) so the same reading is tried on macOS's and Linux's output.
 */
export function browserPidIn(stdout: string, userDataDir: string): number | null {
  for (const line of stdout.split("\n")) {
    if (!line.includes(`--user-data-dir=${userDataDir}`)) continue;
    // Chrome's renderers and helpers carry the same --user-data-dir; only the
    // browser process has no --type=.
    if (line.includes("--type=")) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isFinite(pid)) return pid;
  }
  return null;
}

/** The browser process for this profile directory, or null if it is not up yet. */
export async function findBrowserPid(userDataDir: string): Promise<number | null> {
  const { stdout } = await run(psBinary(), ["ax", "-o", "pid=,command="], {
    maxBuffer: 8 * 1024 * 1024,
  });
  return browserPidIn(stdout, userDataDir);
}

class DirectProcess implements ChromeProcess {
  readonly mode = "direct" as const;
  readonly child: ChildProcess;
  constructor(child: ChildProcess) {
    this.child = child;
  }
  get pid(): number | null {
    return this.child.pid ?? null;
  }
  get stderr(): NodeJS.ReadableStream | null {
    return this.child.stderr ?? null;
  }
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.child.once("exit", listener);
  }
  onError(listener: (error: Error) => void): void {
    this.child.once("error", listener);
  }
  kill(signal: NodeJS.Signals): void {
    this.child.kill(signal);
  }
  async whenReady(): Promise<void> {
    // spawn() hands back a pid immediately; there is nothing to wait for.
  }
  release(): void {}
}

class AdoptedProcess implements ChromeProcess {
  readonly mode = "open" as const;
  readonly stderr = null;
  #pid: number | null = null;
  #timer: NodeJS.Timeout | null = null;
  #exit: ((code: number | null, signal: NodeJS.Signals | null, how?: ExitHow) => void) | null = null;
  #error: ((error: Error) => void) | null = null;
  #done = false;
  #ready: Promise<void> = Promise.resolve();

  get pid(): number | null {
    return this.#pid;
  }

  whenReady(): Promise<void> {
    return this.#ready;
  }

  /** Held by launchChrome so callers can await the search. */
  track(search: Promise<unknown>): void {
    this.#ready = search.then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * Look for the browser `open` started. Until it is found there is nothing to
   * kill and nothing to watch, so a caller that stops the profile in this
   * window is racing — which is why `stop()` also sweeps by profile directory.
   */
  async adopt(userDataDir: string, now = Date.now): Promise<number | null> {
    const until = now() + PID_SEARCH_MS;
    while (now() < until && !this.#done) {
      const pid = await findBrowserPid(userDataDir).catch(() => null);
      if (pid !== null) {
        this.#pid = pid;
        this.#watch();
        return pid;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!this.#done) this.#error?.(new Error("chrome was started but its process was never found"));
    return null;
  }

  #watch(): void {
    this.#timer = setInterval(() => {
      if (this.#pid === null || isAlive(this.#pid)) return;
      this.release();
      /**
       * A polled death cannot report a code or a signal — and now it says so
       * rather than passing two nulls that read as an exit status.
       *
       * The daemon launches Chrome through `open` so the window is not
       * activated, which means Chrome is not this process's child: its death is
       * noticed by polling `isAlive(pid)` a second at a time. All that is known
       * is that it was there and then it was not. Whether it crashed, was
       * killed by the owner, or was taken by the OS under memory pressure is
       * not observable from here, and the message must not imply otherwise.
       */
      this.#exit?.(null, null, "vanished");
    }, LIVENESS_POLL_MS);
    this.#timer.unref?.();
  }

  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null, how?: ExitHow) => void,
  ): void {
    this.#exit = listener;
  }
  onError(listener: (error: Error) => void): void {
    this.#error = listener;
  }
  kill(signal: NodeJS.Signals): void {
    if (this.#pid === null) return;
    try {
      process.kill(this.#pid, signal);
    } catch {
      // Already gone, which is what kill was for.
    }
  }
  release(): void {
    this.#done = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

/**
 * How a Chrome's ending became known: reported by the process itself, or merely
 * noticed. They are different amounts of knowledge and the log should say
 * which.
 */
export type ExitHow = "reported" | "vanished";

export interface LaunchOptions {
  binary: string;
  args: readonly string[];
  userDataDir: string;
  /** Headless has no window to activate, so it keeps the honest child handle. */
  headless?: boolean;
  platform?: NodeJS.Platform;
}

/**
 * Start Chrome, preferring the way that does not steal the keyboard.
 *
 * Returns as soon as the launch is under way. For the `open` path the pid
 * arrives shortly afterwards; callers wait on the CDP port either way, which
 * is the real readiness signal and always was.
 */
export function launchChrome(options: LaunchOptions): ChromeProcess {
  const platform = options.platform ?? process.platform;
  const bundle = platform === "darwin" && !options.headless ? bundleFor(options.binary) : null;

  if (!bundle) {
    return new DirectProcess(spawn(options.binary, [...options.args], CHROME_SPAWN_OPTIONS));
  }

  const adopted = new AdoptedProcess();
  // `open` itself is short-lived; its failure to start is reported through the
  // adoption timeout, because a nonzero exit here says nothing about Chrome.
  spawn("/usr/bin/open", ["-g", "-n", "-a", bundle, "--args", ...options.args], {
    stdio: "ignore",
  }).on("error", () => undefined);
  adopted.track(adopted.adopt(options.userDataDir));
  return adopted;
}
