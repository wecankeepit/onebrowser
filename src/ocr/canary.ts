/**
 * Card OC1 (the manager's ruling of 22 December 2026): a canary for the macOS OCR.
 *
 * **Why.** On 22 December at 18:08 local macOS's compiled-model cache for our one Vision binary went bad: the same binary read K953175 at 901 characters
 * where the bench text has 1,260 (a byte copy of it under another name, a rebuild, and each of CPU, GPU and ANE gave 1,234). The failure is silent:
 * whole lines go missing, with exit 0 and no error, so a job would have stored short text as if it were the page. `test/ocr.test.ts` caught it only
 * because a hook happened to run it. This reads a fixture page through the real command and compares it with the bench's own text, by the test's own
 * agreement measure and its 0.85 threshold, before the first OCR of a `home_job` and again whenever any file of the model cache is newer than the
 * last check.
 *
 * **If it fails:** the model cache of that binary (`~/Library/Caches/ocr-vision-<hash of ocr-vision.swift>`, the name Apple keys it by) is **renamed
 * aside, never deleted**, and the read is tried once more (macOS rebuilds the cache on the next use). If that fails too the answer is the named error
 * `ocr_unreliable`, never short text; the supervisor then starts its child without `ONEBROWSER_OCR`, which is how a job that needs OCR is already not
 * handed to a node that has none. The verdict stays until a cache file changes, which is when it is checked again.
 *
 * Events, with figures only (and how long each read took, the first being cold) and never a page's text: `ocr.canary_passed`, `ocr.canary_failed`,
 * `ocr.canary_recovered`, `ocr.canary_stopped`, and `ocr.canary_unavailable` (the fixture could not be read: the check cannot be made, so OCR is
 * **withheld**, once said, and looked at again at each spawn). The fixture is `test/fixtures/ocr/K953175` page 1, which the daemon's snapshot carries
 * (`scripts/snapshot.sh` is `git archive` of the whole commit, and there is no `export-ignore`). After a stop the next spawn at least 30 minutes later checks
 * again; the cache is never renamed while one of our own runs is in progress.
 *
 * **Card LO1 (24 December 2026): the same check on Linux** (RapidOCR in the venv of `scripts/ocr-setup-linux.sh`), which would read short just as silently: the
 * same page, measure, threshold and events. Nothing is renamed there: a failed read is tried once more and then said. It is made again when a file the
 * engine rests on is another than at the last check (`linuxOcrStamp`): by size, time and inode, since a package's files carry the time they were built.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir, platform as osPlatform } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxOcrHome, ocr } from "./index.ts";

/** The bench's measure and the test's threshold (`test/ocr.test.ts`). */
export const CANARY_THRESHOLD = 0.85;
/** A cold first read took about 27 s on the mini; two reads and a rebuild fit well inside this. */
export const CANARY_TIMEOUT_MS = 120_000;
/** The named error. */
export const OCR_UNRELIABLE = "ocr_unreliable";

/** The bench's measure (score.py): the ratio of the two word lists (letters, three or more, lower case) by their longest common run of words. */
export function agreement(a: string, b: string): number {
  const words = (text: string) => (text.match(/[A-Za-z]{3,}/g) ?? []).map((w) => w.toLowerCase());
  const x = words(a);
  const y = words(b);
  if (x.length + y.length === 0) return 1;
  let previous = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const row = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) row[j] = x[i - 1] === y[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, row[j - 1]!);
    previous = row;
  }
  return (2 * previous[y.length]!) / (x.length + y.length);
}

/** The name `scripts/ocr` gives the Vision binary it builds from this source: `ocr-vision-` and the first 16 hex of the source's SHA-256. */
export function visionBinaryName(source: Buffer | string): string {
  return `ocr-vision-${createHash("sha256").update(source).digest("hex").slice(0, 16)}`;
}

/** Where macOS keeps the compiled-model cache for a binary of that name. */
export function modelCacheDir(binaryName: string, home: string = homedir()): string {
  return join(home, "Library", "Caches", binaryName);
}

/** The newest modification time (ms) of the folder and what is under it, to a few levels; 0 where it is not there. */
export function newestMtime(dir: string, depth = 6): number {
  let newest = 0;
  try {
    newest = statSync(dir).mtimeMs;
    if (depth <= 0) return newest;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      newest = Math.max(newest, entry.isDirectory() ? newestMtime(path, depth - 1) : statSync(path).mtimeMs);
    }
  } catch {
    // A folder that goes away while it is read is read as what was seen.
  }
  return newest;
}

/** Rename a folder to `<folder>.bad-<yyyymmdd>` (then `-hhmmss`, then a counter, until the name is free). Never deletes. Returns the new path. */
export function moveAside(dir: string, now: Date, exists: (path: string) => boolean = existsSync, rename: (from: string, to: string) => void = renameSync): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const day = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let target = `${dir}.bad-${day}`;
  if (exists(target)) target = `${dir}.bad-${day}-${time}`;
  for (let n = 2; exists(target); n += 1) target = `${dir}.bad-${day}-${time}-${n}`;
  rename(dir, target);
  return target;
}

export type CanaryVerdict = { ok: true } | { ok: false; error: typeof OCR_UNRELIABLE; detail: string };

/** After `ocr.canary_stopped` the node is asked again at the next spawn at least this long later, so one bad spell does not last until a restart. */
export const RETRY_AFTER_STOPPED_MS = 30 * 60_000;

export interface CanaryDeps {
  /** The text the OCR command reads from the fixture page. */
  read: () => Promise<string>;
  /** The bench's own text for the same page; throws when the fixture is missing or unreadable. */
  bench: () => string;
  /** The model cache folder, or null where there is none to look at. */
  cacheDir: () => string | null;
  newest: (dir: string) => number;
  exists: (dir: string) => boolean;
  /** Rename the folder aside and return where it went. */
  moveAside: (dir: string) => string;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now: () => number;
  threshold?: number;
  /** The engine in an event's words; "the macOS OCR" where not given. */
  engine?: string;
  /** Card LO1: what the engine's files are now; where given, a change of it is what asks for a new check, and there is no cache to rename. */
  stamp?: () => string;
}

export class OcrCanary {
  readonly #deps: CanaryDeps;
  #checkedAt: number | null = null;
  #stoppedAt: number | null = null;
  #verdict: CanaryVerdict = { ok: true };
  #inflight: Promise<CanaryVerdict> | null = null;
  #unavailableSaid = false;
  #stamp: string | null = null;

  constructor(deps: CanaryDeps) {
    this.#deps = deps;
  }

  /** Card LO2: when the check behind the current verdict was made (epoch ms); null before the first, or while a fixture could not be read. A cached "yes" has the time of the check it came from. */
  get checkedAt(): number | null {
    return this.#checkedAt;
  }

  /**
   * Whether the OCR reads a page whole: checked before the first use, again once a file of its model cache is newer than the last check, and, after a
   * stop, at the next call at least 30 minutes after it. `othersRunning` is how many of our own OCR children are running now: the cache is never renamed
   * under one (a failure then waits for the next spawn, and OCR is withheld from this one). Never throws.
   */
  ensure(othersRunning = 0): Promise<CanaryVerdict> {
    if (this.#inflight) return this.#inflight;
    const run = this.#ensure(othersRunning)
      .catch((error: unknown): CanaryVerdict => ({ ok: false, error: OCR_UNRELIABLE, detail: `the canary itself failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}` }))
      .finally(() => {
        this.#inflight = null;
      });
    this.#inflight = run;
    return run;
  }

  async #ensure(othersRunning: number): Promise<CanaryVerdict> {
    const dir = this.#deps.cacheDir();
    const newest = dir ? this.#deps.newest(dir) : 0;
    const now = this.#deps.now();
    // Read before the check, so a file replaced while the page is being read is seen at the next call.
    const stamp = this.#deps.stamp?.() ?? null;
    const changed = this.#checkedAt !== null && (newest > this.#checkedAt || stamp !== this.#stamp);
    const retry = this.#stoppedAt !== null && now - this.#stoppedAt >= RETRY_AFTER_STOPPED_MS;
    if (this.#checkedAt !== null && !changed && !retry) return this.#verdict;
    const verdict = await this.#check(dir, othersRunning);
    if (verdict === null) return { ok: false, error: OCR_UNRELIABLE, detail: "the canary could not be checked now" };
    this.#verdict = verdict.verdict;
    this.#stamp = stamp;
    // A fixture that could not be read is looked at again at the next call, not remembered.
    this.#checkedAt = this.#unavailableSaid ? null : this.#deps.now();
    this.#stoppedAt = verdict.verdict.ok || this.#checkedAt === null ? null : this.#checkedAt;
    return this.#verdict;
  }

  async #measure(bench: string): Promise<{ pass: boolean; said: string }> {
    const threshold = this.#deps.threshold ?? CANARY_THRESHOLD;
    const started = this.#deps.now();
    const took = () => `${Math.max(0, this.#deps.now() - started)} ms`;
    try {
      const text = await this.#deps.read();
      const score = agreement(text, bench);
      return { pass: score > threshold, said: `${score.toFixed(2)} agreement with the bench text (needs more than ${threshold}), the read took ${took()}` };
    } catch (error) {
      const name = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "error";
      return { pass: false, said: `no reading (${name}), after ${took()}` };
    }
  }

  /**
   * The verdict, or null when nothing was decided and nothing is remembered (a failure with one of our OCR children running: the next spawn tries again).
   * A fixture that cannot be read withholds OCR, says so once, and is looked at again at each spawn (a file read, no OCR).
   */
  async #check(dir: string | null, othersRunning: number): Promise<{ verdict: CanaryVerdict } | null> {
    const { record } = this.#deps;
    const engine = this.#deps.engine ?? "the macOS OCR";
    const renames = !this.#deps.stamp;
    let bench: string;
    try {
      bench = this.#deps.bench();
    } catch {
      if (!this.#unavailableSaid) record({ level: "warn", type: "ocr.canary_unavailable", msg: `the OCR canary's fixture page or its bench text could not be read, so ${engine} cannot be checked and is withheld from the child (error ${OCR_UNRELIABLE})` });
      this.#unavailableSaid = true;
      this.#checkedAt = null;
      return { verdict: { ok: false, error: OCR_UNRELIABLE, detail: "the canary's fixture could not be read" } };
    }
    this.#unavailableSaid = false;
    const first = await this.#measure(bench);
    if (first.pass) {
      record({ level: "info", type: "ocr.canary_passed", msg: `${engine} read the canary page whole: ${first.said}` });
      return { verdict: { ok: true } };
    }
    if (renames && othersRunning > 0) {
      record({ level: "warn", type: "ocr.canary_failed", msg: `${engine} read the canary page short: ${first.said}; ${othersRunning} of our OCR children are running, so the model cache is not renamed now and OCR is withheld from this spawn; the next spawn checks again` });
      return null;
    }
    let moved = renames ? "no model cache was found to move" : "nothing is renamed on this system";
    if (dir && this.#deps.exists(dir)) {
      try {
        moved = `the model cache was renamed aside (kept, not deleted) as ${basename(this.#deps.moveAside(dir))}`;
      } catch (error) {
        moved = `the model cache could not be renamed aside (${String(error instanceof Error ? error.message : error).slice(0, 80)})`;
      }
    }
    record({ level: "warn", type: "ocr.canary_failed", msg: `${engine} read the canary page short: ${first.said}; ${moved}; trying once more` });
    const second = await this.#measure(bench);
    if (second.pass) {
      record({ level: "info", type: "ocr.canary_recovered", msg: `${engine} reads the canary page whole again (${second.said}) ${renames ? "after the model cache was rebuilt" : "at the second try"}` });
      return { verdict: { ok: true } };
    }
    const detail = `${engine} still reads the canary page short ${renames ? "after a rebuilt model cache" : "at the second try"} (${second.said})`;
    record({ level: "warn", type: "ocr.canary_stopped", msg: `${detail}; it is withheld from this node (error ${OCR_UNRELIABLE}); the next spawn at least 30 minutes later, or one after ${renames ? "a model cache file" : "a file of the engine"} changes, checks again` });
    return { verdict: { ok: false, error: OCR_UNRELIABLE, detail } };
  }
}

/**
 * What the Linux OCR rests on, as one text that changes when any of it does: the setup's marker and models, the venv's packages, the python behind it, the
 * renderer and our own script. A file that is not there is said as such.
 */
export function linuxOcrStamp(command: string, home: string = linuxOcrHome()): string {
  const paths = [join(home, "ocr-setup.json"), join(home, "bin", "python"), "/usr/bin/pdftoppm", join(dirname(command), "ocr_rapid.py")];
  const list = (dir: string) => {
    try {
      return readdirSync(dir).sort().map((name) => join(dir, name));
    } catch {
      return [];
    }
  };
  paths.push(...list(join(home, "models")), ...list(join(home, "lib")).flatMap((python) => [join(python, "site-packages"), ...list(join(python, "site-packages")).filter((p) => p.endsWith(".dist-info"))]));
  return paths
    .map((path) => {
      try {
        const s = statSync(path);
        return `${path}|${s.size}|${s.mtimeMs}|${s.ino}`;
      } catch {
        return `${path}|none`;
      }
    })
    .join("\n");
}

/**
 * The canary for this machine's own OCR command, or null where none applies (neither macOS nor Linux). The fixture is the repository's own
 * `test/fixtures/ocr/K953175` page 1, which a snapshot of the code carries.
 */
export function makeOcrCanary(options: { command: string; record: CanaryDeps["record"]; platform?: NodeJS.Platform; fixtures?: string; home?: string; now?: () => number }): OcrCanary | null {
  const platform = options.platform ?? osPlatform();
  if (platform !== "darwin" && platform !== "linux") return null;
  const fixtures = options.fixtures ?? fileURLToPath(new URL("../../test/fixtures/ocr/", import.meta.url));
  const source = join(dirname(options.command), "ocr-vision.swift");
  return new OcrCanary({
    read: async () => (await ocr(join(fixtures, "K953175.pdf"), { maxPages: 1, command: options.command, timeoutMs: CANARY_TIMEOUT_MS })).pages.map((p) => p.text).join("\n"),
    bench: () => {
      // The page itself must be there too, or a failed read would be taken for a bad model and the cache renamed for nothing.
      if (!existsSync(join(fixtures, "K953175.pdf"))) throw new Error("the canary page is missing");
      return readFileSync(join(fixtures, "K953175-1.vision.txt"), "utf8");
    },
    ...(platform === "linux" ? { engine: "the Linux OCR", stamp: () => linuxOcrStamp(options.command, options.home) } : {}),
    cacheDir: () => {
      if (platform === "linux") return null;
      try {
        return modelCacheDir(visionBinaryName(readFileSync(source)), options.home);
      } catch {
        return null;
      }
    },
    newest: newestMtime,
    exists: existsSync,
    moveAside: (dir) => moveAside(dir, new Date((options.now ?? Date.now)())),
    record: options.record,
    now: options.now ?? Date.now,
  });
}
