/**
 * Card NU1: what differs between operating systems on the way from a question to an answer, behind one small module a system: ending a program with all it
 * started, whether a private file is private, how the daemon starts at login, and where a program is found. macOS and Linux are `posix.ts`; Windows is `windows.ts`
 * (card NU7). Chrome's own processes (src/chrome/) aren't here: a question needs no browser.
 */
import { posixHost } from "./posix.ts";
import { windowsHost } from "./windows.ts";

/** How a file stands open, as the end of "<file> is …", and what closes it again. */
export interface Open {
  how: string;
  fix: string;
}

export interface Host {
  /** How a program is started so that `endTree` finds everything it starts. */
  ownTree: { detached: boolean; windowsHide: true };
  /** End a program started with `ownTree`, and everything it started: by the signal, or on Windows, which has none, at once. Never throws: a program that has gone is what was wanted. */
  endTree(pid: number | undefined, signal: NodeJS.Signals): void;
  /** Null where only this account can read the file; else how it stands. Throws where there is no such file, or where that can't be told. */
  openToOthers(file: string): Open | null;
  /** The script, from the repository's root, that makes the daemon start at login; null where there is none yet. */
  startAtLogin: string | null;
  /** The full path of a program by its command's name, or null: first the PATH, then where the makers' own installers put it (a daemon started at login has a short PATH). */
  findProgram(command: string, look?: { env?: NodeJS.ProcessEnv; home?: string }): string | null;
}

export const hostFor = (platform: NodeJS.Platform): Host => (platform === "win32" ? windowsHost : posixHost(platform));

export const host: Host = hostFor(process.platform);
