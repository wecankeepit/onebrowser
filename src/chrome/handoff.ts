/**
 * Handing a profile's browser to the owner, so they can sign in to a site
 * the daemon cannot sign in to itself.
 *
 * Tapesearch's sign-in sits behind a Cloudflare check that this daemon will not
 * answer — not because it could not be made to, but because it will not be. The
 * honest answer to a site like that is not a cleverer recipe: it is to hand the
 * owner the browser, let them sign in, and take it back with the session in
 * it. The daemon never types that password, and there is no `.env` entry for it
 * because there is no secret to hold.
 *
 * The Chrome launched here has **no debugging port**. That is the whole point —
 * it is the browser the owner drives, not one the daemon drives — and it has
 * a consequence worth stating plainly: there is no live view of it. The
 * sign-in happens at the mini's own screen, or over Screen Sharing.
 *
 * The daemon launches it rather than whoever is driving the daemon, because
 * macOS attributes a passkey prompt to the launching process's owner. On
 * 6 September 2026 the owner's prompt said "claude", because that hand-off
 * was spawned from an assistant's shell. A prompt that names a different
 * application each time is a prompt people learn to distrust.
 */
import type { ChildProcess } from "node:child_process";
import { guardedSpawn as spawn, isTestStandIn, underTest } from "../spawn-guard.ts";
import { defaultChromeBinary } from "./binary.ts";
import { cacheArgs, CHROME_BINARY } from "./flags.ts";

export interface HandoffOptions {
  userDataDir: string;
  /** The profile's disk cache, as its supervised Chrome has it. */
  cacheDir?: string;
  url: string;
  /** Overridable so a test never opens a browser. */
  spawnChrome?: (binary: string, args: string[]) => ChildProcess;
  binary?: string;
}

export interface RunningHandoff {
  pid: number | null;
  startedAt: string;
  url: string;
  /** Ask it to close the way a person would, then insist. */
  quit(timeoutMs?: number): Promise<"quit" | "killed" | "gone">;
  running(): boolean;
  /** False when the browser did not start at all. */
  launched?: Promise<boolean>;
}

/**
 * The daemon's own flags minus the debugging port, so the only difference from
 * a supervised profile is the thing being tested.
 */
export function handoffArgs(userDataDir: string, url: string, cacheDir?: string): string[] {
  return [
    `--user-data-dir=${userDataDir}`,
    ...cacheArgs(cacheDir),
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-sync",
    "--window-size=1280,900",
    "--window-position=40,40",
    url,
  ];
}

export function startHandoff(options: HandoffOptions): RunningHandoff {
  const spawnChrome =
    options.spawnChrome ??
    ((binary, args) => spawn(binary, args, { stdio: "ignore", detached: false }));

  const binary = options.binary ?? defaultChromeBinary() ?? CHROME_BINARY;
  // No test opens a real Chrome here, whatever else lets one through: without an opener of its own, only a stand-in file is started.
  if (!options.spawnChrome && underTest() && !isTestStandIn(binary)) throw new Error(`a test handed the sign-in window no stand-in: ${binary} was not started`);
  const child = spawnChrome(binary, handoffArgs(options.userDataDir, options.url, options.cacheDir));
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  // A browser that can't be started says so by "error" and never "exit"; unheard, it would end the daemon.
  const launched = new Promise<boolean>((done) => {
    child.on("error", () => {
      exited = true;
      done(false);
    });
    setImmediate(() => done(true));
  });

  return {
    pid: child.pid ?? null,
    startedAt: new Date().toISOString(),
    url: options.url,
    running: () => !exited,
    launched,

    async quit(timeoutMs = 8_000) {
      if (exited) return "gone";

      // SIGTERM is Chrome's "close cleanly", which flushes cookies. A session
      // the owner just created and a SIGKILL are a bad combination.
      child.kill("SIGTERM");
      const deadline = Date.now() + timeoutMs;
      while (!exited && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (exited) return "quit";

      child.kill("SIGKILL");
      return "killed";
    },
  };
}
