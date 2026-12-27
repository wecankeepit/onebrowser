/**
 * Card PU7: the real readers behind the daily line (`stale-line.ts`), shared by both mains: the programs' own level states, this process's Node and the `engines` of package.json, Chrome's version
 * from its `Info.plist` (macOS; absent elsewhere), and `--version` of the tools outside the repository, through the guard's runner.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { FFMPEG, YT_DLP, childEnv, ytDlpEnv } from "../media/tools.ts";
import { guardedExecFile } from "../spawn-guard.ts";
import { chromeVersionOfPlist, ffmpegVersionOfWords, startStaleLine, type StaleDeps } from "./stale-line.ts";
import { VERSION_IN_WORDS } from "./service.ts";

const CHROME_PLIST = "/Applications/Google Chrome.app/Contents/Info.plist";

const read = (path: string | URL): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

export function nodeRangeOfPackage(text: string | null): string | null {
  try {
    const range = (JSON.parse(text ?? "") as { engines?: { node?: unknown } }).engines?.node;
    return typeof range === "string" ? range : null;
  } catch {
    return null;
  }
}

export function startRealStaleLine(options: {
  newestEvent: StaleDeps["newestEvent"];
  record: StaleDeps["record"];
  levelStates: () => readonly { surface: string; level: string; lacks: string | null }[];
  /** The memory of a first miss of a level list (the store's `notice_told`, by exact subject). Absent, an unread list is said at once. */
  marks?: StaleDeps["marks"];
  /** The version a running profile's Chrome says of itself (the daemon's own connection); null where none runs, and then `Info.plist` is read. */
  chromeVersion?: () => Promise<string | null>;
  /** The two tools' files (tests give stand-ins; the daemon's own are the defaults). */
  toolFiles?: { ytDlp: string; ffmpeg: string };
  /** A test's: how long a tool may take to say its version (default 10 s). */
  toolTimeoutMs?: number;
  /** A test's: the runner of a tool start (default the spawn guard's `execFile`). */
  exec?: typeof guardedExecFile;
  cwd: string;
  env: () => Readonly<Record<string, string | undefined>>;
}): { tick: () => Promise<"said" | "same" | "failed">; stop: () => void } {
  // The tools get the environment a tool of the daemon gets (`childEnv`, `ytDlpEnv`: four names, nothing else of the daemon's), never `process.env`: keys are exported in the owner's shell.
  const home = (): string => options.env()["HOME"] ?? "";
  // One start of a tool, from its own file or its name on the tool PATH: what it printed, and whether the start itself said `ENOENT` (the file is not there, or the name is on no PATH). A missing
  // working folder says ENOENT too, which is why `mkdir` comes first. A slow or failed read is no `gone`: it keeps the last line's words.
  const exec = options.exec ?? guardedExecFile;
  const start = (file: string, args: string[], env: Record<string, string>): Promise<{ text: string | null; gone: boolean }> =>
    new Promise((resolve) => {
      exec(file, args, { env, cwd: options.cwd, timeout: options.toolTimeoutMs ?? 10_000, maxBuffer: 200_000 }, (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code !== "number") return resolve({ text: null, gone: (error as NodeJS.ErrnoException).code === "ENOENT" });
        resolve({ text: `${stdout}\n${stderr}`, gone: false });
      });
    });
  const toolVersions = async (): Promise<{ name: string; version: string | null; gone?: boolean }[]> => {
    // The look makes its own working folder: nothing else may have.
    mkdirSync(options.cwd, { recursive: true, mode: 0o700 });
    const yt = await start(options.toolFiles?.ytDlp ?? YT_DLP, ["--version"], ytDlpEnv(home()));
    const ff = await start(options.toolFiles?.ffmpeg ?? FFMPEG, ["-version"], childEnv(home()));
    return [
      yt.gone ? { name: "yt-dlp", version: null, gone: true } : { name: "yt-dlp", version: yt.text === null ? null : (VERSION_IN_WORDS.exec(yt.text.slice(0, 2_000))?.[1]?.slice(0, 40) ?? null) },
      ff.gone ? { name: "ffmpeg", version: null, gone: true } : { name: "ffmpeg", version: ffmpegVersionOfWords(ff.text) },
    ];
  };
  return startStaleLine({
    now: () => Date.now(),
    newestEvent: options.newestEvent,
    record: options.record,
    // Only a level whose model or effort the program no longer lists: not one whose list could not be read at all.
    retired: () => options.levelStates().filter((s) => s.lacks === "model" || s.lacks === "effort").map((s) => `${s.surface} level ${s.level} (${s.lacks})`),
    // A list that could not be read (`list`, `unknown`) is not "no level left unlisted": it is said as "list not read".
    marks: options.marks,
    unread: () => options.levelStates().filter((s) => s.lacks === "list" || s.lacks === "unknown").map((s) => s.surface),
    nodeVersion: () => process.versions.node,
    nodeRange: () => nodeRangeOfPackage(read(new URL("../../package.json", import.meta.url))),
    chromeVersion: async () => (await options.chromeVersion?.().catch(() => null)) ?? null,
    chromeFallback: () => chromeVersionOfPlist(read(CHROME_PLIST)),
    toolVersions,
  });
}
