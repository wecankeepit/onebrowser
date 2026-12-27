import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Host } from "./index.ts";

/** Where installers put a command, under the home folder and outside it: npm's and the makers' own, Homebrew's on both Macs, the system's. */
const HOME_PLACES = [".local/bin", ".opencode/bin", ".npm-global/bin", ".bun/bin"];
const PLACES = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export const posixHost = (platform: NodeJS.Platform): Host => ({
  ownTree: { detached: true, windowsHide: true },
  endTree(pid, signal) {
    // A child started detached leads a group of its own, and what it starts is in it. 0 and 1 would be our own group and everybody's.
    if (pid === undefined || pid <= 1) return;
    try {
      process.kill(-pid, signal);
    } catch {
      /* already gone */
    }
  },
  openToOthers(file) {
    const mode = statSync(file).mode & 0o777;
    return mode & 0o077 ? { how: `mode ${mode.toString(8).padStart(3, "0")}`, fix: `chmod 600 ${file}` } : null;
  },
  startAtLogin: platform === "darwin" ? "scripts/install.sh" : platform === "linux" ? "scripts/install-systemd.sh" : null,
  findProgram(command, look = {}) {
    if (!/^[a-z][a-z0-9-]*$/.test(command)) return null;
    const home = look.home ?? homedir();
    // A relative PATH entry is the folder the daemon happens to run in, never a place a program was installed.
    const path = ((look.env ?? process.env)["PATH"] ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
    return [...path, ...HOME_PLACES.map((p) => join(home, p)), ...PLACES].map((folder) => join(folder, command)).find(runnable) ?? null;
  },
});
