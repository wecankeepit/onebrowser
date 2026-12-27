/**
 * The question on the computer's own screen that a press waits for (press.ts, point 4): a Mac's dialog, on Linux `zenity` (GNOME's) or `kdialog` (KDE's).
 *
 * **A yes is said in one way only,** by the button that agrees; an error, a closed window, a key pressed by mistake (it starts on Cancel) and silence are none.
 *
 * **No notification with buttons stands in** where neither program is there: notification services answer a button for any program that asks them to
 * (Omarchy's, dunst's and mako's have a command for it), so it would stop nobody who has a shell.
 */
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { letGo } from "../run-within.ts";
import { guardedExecFile } from "../spawn-guard.ts";
import { PRESS_WAIT_MS, type PressWindow, type Question } from "./press.ts";

const TITLE = "onebrowser";
const SECONDS = String(PRESS_WAIT_MS / 1000);
/** Longer than press.ts waits, for a program whose own clock doesn't end it. */
const LIMIT_MS = PRESS_WAIT_MS + 5_000;

/** What ran: its exit code (null where it didn't end by itself) and what it printed. */
export interface Ran {
  code: number | null;
  stdout: string;
}
export type RunWindow = (file: string, args: string[], signal: AbortSignal) => Promise<Ran>;

export interface PressWindowDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  run?: RunWindow;
  /** Where the two programs are looked for on Linux, and whether a file there is the system's own. */
  folders?: readonly string[];
  has?: (file: string) => boolean;
  /** The account that sits at a Mac's screen: whose `/dev/console` is. */
  atScreen?: () => number;
}

/** Runs one until it ends, or until `signal` says it's over: then it is told to end, and let go if it doesn't. */
const start: RunWindow = (file, args, signal) =>
  new Promise((done) => {
    if (signal.aborted) return done({ code: null, stdout: "" });
    let off = (): void => undefined;
    const end = (ran: Ran): void => {
      off();
      signal.removeEventListener("abort", over);
      clearTimeout(limit);
      done(ran);
    };
    const child = guardedExecFile(file, args, { encoding: "utf8", maxBuffer: 64 * 1024 }, (error, stdout) => {
      const code = error ? (error as { code?: unknown }).code : 0;
      end({ code: typeof code === "number" ? code : null, stdout: String(stdout) });
    });
    const over = (): void => {
      off();
      off = letGo(child, 0, () => end({ code: null, stdout: "" }));
      child.kill();
    };
    const limit = setTimeout(over, LIMIT_MS);
    signal.addEventListener("abort", over, { once: true });
  });

/** Not the PATH: the daemon's has the person's own `~/.local/bin` first, where any program of theirs can put a `zenity` that says yes and shows nothing. */
const FOLDERS = ["/usr/bin", "/usr/local/bin"];

/** Whether nobody but the system can have put this file there or can change it: root's, as is every folder above it, and writable by nobody else. */
export function systemsOwn(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    const real = realpathSync(file);
    if (!statSync(real).isFile()) return false;
    for (const end of [real, dirname(file)]) {
      for (let at = end; ; at = dirname(at)) {
        const { uid, mode } = statSync(at);
        if (uid !== 0 || (mode & 0o022) !== 0) return false;
        if (at === dirname(at)) break;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** One line of plain text: a browser's or a computer's name in it can start no line of its own and turn nothing round. */
const plain = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ");
/** zenity and kdialog read `\\n` in their words as a new line. */
const doubled = (text: string): string => text.replaceAll("\\", "\\\\");

/**
 * The words go in as arguments, so nothing in them is read as part of the script. Without `activate` the dialog opens behind the browser when launchd's
 * daemon starts it, and nobody sees it (measured 26 December 2026, macOS 27.0.1).
 */
const MAC_SCRIPT = [
  "on run argv",
  "tell current application to activate",
  `display dialog (item 1 of argv) with title "${TITLE}" buttons {"Cancel", (item 2 of argv)} default button "Cancel" cancel button "Cancel" giving up after ${SECONDS}`,
  "end run",
].flatMap((line) => ["-e", line]);

/** Asks, and answers with whether the person agreed; fails where it could not be asked. */
type Asks = (question: Question, signal: AbortSignal) => Promise<boolean>;

export function pressWindow(deps: PressWindowDeps = {}): PressWindow {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const uid = deps.uid ?? process.getuid?.() ?? -1;
  const run = deps.run ?? start;
  const has = deps.has ?? systemsOwn;
  const folders = deps.folders ?? FOLDERS;
  const atScreen = deps.atScreen ?? (() => statSync("/dev/console").uid);

  const mac: Asks = async ({ text, yes }, signal) => {
    const { code, stdout } = await run("/usr/bin/osascript", [...MAC_SCRIPT, text, yes], signal);
    return code === 0 && stdout.trim() === `button returned:${yes}, gave up:false`;
  };
  const zenity =
    (file: string): Asks =>
    async ({ text, yes }, signal) =>
      (await run(file, ["--question", `--title=${TITLE}`, `--text=${doubled(text)}`, "--no-markup", `--ok-label=${yes}`, "--cancel-label=Cancel", "--default-cancel", `--timeout=${SECONDS}`], signal)).code === 0;
  // The warning, since a plain question of kdialog's starts on the button that agrees; that the warning starts on Cancel is not proven. A `<` would have it
  // read the words as a page's.
  const kdialog =
    (file: string): Asks =>
    async ({ text, yes }, signal) =>
      (await run(file, ["--title", TITLE, "--yes-label", yes, "--no-label", "Cancel", "--warningyesno", doubled(text).replaceAll("<", "‹")], signal)).code === 0;

  /** Looked at each time: the person may sign in at the screen, or install one, while the daemon runs. */
  const asks = (): Asks | null => {
    // With another account at the screen, that account's person would never see it.
    if (platform === "darwin") return atScreen() === uid ? mac : null;
    if (platform !== "linux" || !(env["WAYLAND_DISPLAY"] || env["DISPLAY"])) return null;
    const find = (name: string): string | undefined => folders.map((dir) => join(dir, name)).find(has);
    const first = find("zenity");
    if (first) return zenity(first);
    const second = find("kdialog");
    return second ? kdialog(second) : null;
  };

  return {
    able: async () => asks() !== null,
    ask: async (question, signal) => {
      const ask = asks();
      if (!ask) throw new Error("no window can be shown here");
      return ask({ ...question, text: plain(question.text) }, signal);
    },
  };
}
