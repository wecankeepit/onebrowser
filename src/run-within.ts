/**
 * A program's time limit that ends the wait. `execFile`'s own `timeout` sends a signal and then waits until the program is gone and its pipes are closed:
 * a program stuck on a slow drive takes no signal (lsof, 26 December 2026), and one that started others can leave a pipe open. Here a program still
 * running at its limit is told to end, and GRACE_MS later it is killed, its pipes are closed and it is waited for no longer.
 *
 * A run cut off at its limit is never a success and has no exit code, so what it printed is never taken for its whole answer.
 *
 * **One that ended in time is not cut off, though this process hears of it late.** Held up past the limit (a long piece of work, a computer that slept),
 * this process finds its own timer due before the news that the program has ended, and that news comes in right after. So a limit is looked at twice.
 */
import type { ChildProcess, ExecFileException, ExecFileOptions } from "node:child_process";
import { guardedExecFile } from "./spawn-guard.ts";

export const GRACE_MS = 2_000;
/** Between the two looks at a limit: what waited to be heard comes in meanwhile, however long this process was held up. */
const SECOND_LOOK_MS = 50;

export type WithinOptions = Omit<ExecFileOptions, "timeout" | "encoding"> & { timeout: number; encoding?: BufferEncoding };

/** Calls `over` when `ms` are over at both looks. Returns what calls it off. */
function after(ms: number, over: () => void): () => void {
  let timer = setTimeout(() => {
    timer = setTimeout(over, SECOND_LOOK_MS);
  }, ms);
  return () => clearTimeout(timer);
}

/** Kills `child`, closes its pipes and lets it go, GRACE_MS after `ms`; then calls `over`. Returns what calls it off. */
export function letGo(child: ChildProcess, ms: number, over: () => void): () => void {
  return after(ms + GRACE_MS, () => {
    child.kill("SIGKILL");
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
    over();
  });
}

/** `execFile` with a limit that ends the wait. `exec` is the runner, a test's stand-in or the guarded real one. */
export function execFileWithin(
  file: string,
  args: readonly string[],
  options: WithinOptions,
  done: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  exec: typeof guardedExecFile = guardedExecFile,
): ChildProcess {
  const { timeout: ms, killSignal, ...rest } = options;
  let waiting = true;
  let cut = false;
  const calls: (() => void)[] = [];
  const settle = (error: ExecFileException | null, stdout: string, stderr: string): void => {
    if (!waiting) return;
    waiting = false;
    for (const off of calls) off();
    if (!cut) return done(error, stdout, stderr);
    const late = Object.assign(error ?? new Error(), { message: `${file} did not answer in ${ms} ms`, killed: true }) as ExecFileException;
    delete late.code;
    done(late, stdout, stderr);
  };
  const child = exec(file, [...args], { encoding: "utf8", ...rest }, (error, stdout, stderr) => settle(error, String(stdout), String(stderr)));
  // A stand-in may have answered already.
  if (!waiting) return child;
  calls.push(
    after(ms, () => {
      cut = true;
      // Counted from here, so that a program told late still has its time to end.
      calls.push(letGo(child, 0, () => settle(null, "", "")));
      child.kill(killSignal ?? "SIGTERM");
    }),
  );
  return child;
}

/** The same as a promise, as `promisify(execFile)` answers: a rejection carries what was printed, and nothing where the program had to be let go. */
export function runWithin(file: string, args: readonly string[], options: WithinOptions, exec?: typeof guardedExecFile): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileWithin(file, args, options, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })), exec);
  });
}

/**
 * `runWithin` for a program that is asked again and again: while one that was let go hasn't really ended, no other is started beside it and the answer is a
 * failure at once. A program stuck on a drive takes no signal, so each new one would stand still too.
 */
export function notBesideStuck(exec?: typeof guardedExecFile): (file: string, args: readonly string[], options: WithinOptions) => Promise<{ stdout: string; stderr: string }> {
  let stuck = 0;
  return (file, args, options) =>
    new Promise((resolve, reject) => {
      if (stuck > 0) return reject(new Error(`${file} was let go earlier and has not ended yet`));
      let child: ChildProcess | undefined;
      const done = (error: ExecFileException | null, stdout: string, stderr: string): void => {
        if (!error) return resolve({ stdout, stderr });
        if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          stuck += 1;
          child.once("exit", () => (stuck -= 1));
        }
        reject(Object.assign(error, { stdout, stderr }));
      };
      child = execFileWithin(file, args, options, done, exec);
    });
}
