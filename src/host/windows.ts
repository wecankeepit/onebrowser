/**
 * Card NU7: Windows, for the way from a question to an answer. Written on Linux from Microsoft's and the makers' documents and tested with stand-ins for `taskkill` and PowerShell;
 * `docs/windows-check.md` lists what only a real Windows can show, and none of it has been seen on one yet.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { win32 } from "node:path";
import { guardedExecFileSync } from "../spawn-guard.ts";
import type { Host } from "./index.ts";

export interface WindowsTools {
  /** Runs one of the system's own programs to its end, with no window: its exit code (null where it didn't start or took too long) and what it said. */
  run(file: string, args: string[], env?: Record<string, string>): { status: number | null; stdout: string };
  isFile(path: string): boolean;
  /** Whether it is a file that begins as every Windows program does, with `MZ`. */
  isProgram(path: string): boolean;
  /** Throws where there is no such file. */
  mustExist(path: string): void;
  env: () => NodeJS.ProcessEnv;
  now: () => number;
}

export const realTools: WindowsTools = {
  run: (file, args, env = {}) => {
    try {
      return { status: 0, stdout: String(guardedExecFileSync(file, args, { env: { ...process.env, ...env }, encoding: "utf8", timeout: 15_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] })) };
    } catch (error) {
      const { status } = error as { status?: unknown };
      return { status: typeof status === "number" ? status : null, stdout: "" };
    }
  },
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  isProgram: (path) => {
    let file: number | undefined;
    try {
      if (!statSync(path).isFile()) return false;
      file = openSync(path, "r");
      const start = Buffer.alloc(2);
      return readSync(file, start, 0, 2, 0) === 2 && start.toString("latin1") === "MZ";
    } catch {
      return false;
    } finally {
      if (file !== undefined) closeSync(file);
    }
  },
  mustExist: (path) => void statSync(path),
  env: () => process.env,
  now: Date.now,
};

/** A variable by its name in any spelling: Windows has `Path`, and only `process.env` itself, no copy of it, finds that under `PATH`. */
export function envValue(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key] || undefined;
}

/** The system's own programs by their full path, never by the PATH, where a folder of somebody's could stand first. */
const system = (env: NodeJS.ProcessEnv, ...rest: string[]): string => win32.join(envValue(env, "SystemRoot") ?? "C:\\Windows", "System32", ...rest);

/** Who may open a file beside its owner and leave it private: Windows itself, and administrators, who can open everything anyway. The other names stand for the owner. */
const PRIVATE_TO = new Set(["SY", "S-1-5-18", "BA", "S-1-5-32-544", "OW", "S-1-3-4"]);
const NAMES: Record<string, string> = { WD: "Everyone", "S-1-1-0": "Everyone", BU: "Users", "S-1-5-32-545": "Users", AU: "Authenticated Users", "S-1-5-11": "Authenticated Users", BG: "Guests", "S-1-5-32-546": "Guests", AN: "Anonymous", IU: "Interactive" };

/**
 * Who else an access list (SDDL, as `Get-Acl` writes it) lets at the file, in words; none for a private one. Every entry that allows anything counts, whatever it allows, and so does one we
 * can't read; a file without a list is open to everybody. Entries that deny, and those that are only for files made later, open nothing.
 */
export function othersIn(sddl: string, own: string): string[] {
  const list = /D:([A-Z_]*)((?:\((?:[^()]|\([^()]*\))*\))*)/.exec(sddl);
  if (!list || list[1]!.includes("NO_ACCESS_CONTROL")) return ["Everyone"];
  // What follows the entries can only be the audit list. Anything else is an entry we can't read.
  const rest = sddl.slice(list.index + list[0].length);
  if (rest !== "" && !rest.startsWith("S:")) return ["another account"];
  const others = new Set<string>();
  for (const [, entry] of list[2]!.matchAll(/\(((?:[^()]|\([^()]*\))*)\)/g)) {
    const [type = "", flags = "", , , , who = ""] = entry!.split(";");
    if (["D", "OD", "XD"].includes(type) || /IO/.test(flags.match(/../g)?.join(" ") ?? "")) continue;
    if (who === own || PRIVATE_TO.has(who)) continue;
    // The built-in administrator is written LA; its own number ends in 500.
    if (who === "LA" && own.endsWith("-500")) continue;
    others.add(NAMES[who] ?? "another account");
  }
  return [...others];
}

const OWN_AND_LIST = "$ErrorActionPreference='Stop'; [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; (Get-Acl -LiteralPath $env:ONEBROWSER_LOOK_AT).Sddl";

/** Where the makers' installers put a program (code.claude.com, antigravity.google, opencode.ai, 26 December 2026), and npm's own folder. */
const placesOf = (env: NodeJS.ProcessEnv, home: string): string[] => {
  const local = envValue(env, "LOCALAPPDATA") ?? win32.join(home, "AppData", "Local");
  const roaming = envValue(env, "APPDATA") ?? win32.join(home, "AppData", "Roaming");
  return [win32.join(home, ".local", "bin"), win32.join(home, ".opencode", "bin"), win32.join(home, ".bun", "bin"), win32.join(local, "agy", "bin"), win32.join(roaming, "npm")];
};

/**
 * What npm puts on the PATH is a `.cmd`, which is never started. The program itself lies in the package beside it, for those whose package names an `.exe` as its
 * command (npm's own page of each, 26 December 2026). An older Claude Code is a script and has none; codex keeps its own elsewhere and isn't looked for here.
 * Both packages arrive with a short text under that name, and only npm's install step puts the program over it. Where that step was skipped, the text is passed over.
 */
const NPM_EXE: Readonly<Record<string, readonly string[]>> = {
  claude: ["node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"],
  opencode: ["node_modules", "opencode-ai", "bin", "opencode.exe"],
};

/** A process number is soon another program's: a second call for one just ended does nothing for this long. */
const SAME_PID_MS = 30_000;

export function windowsHostWith(tools: WindowsTools): Host {
  const ended = new Map<number, number>();
  return {
    // No console of its own, or a window would open for each question; what it starts is found by `taskkill /T`, not by a group.
    ownTree: { detached: false, windowsHide: true },
    endTree(pid) {
      if (pid === undefined || pid <= 4) return;
      for (const [old, at] of ended) if (tools.now() - at > SAME_PID_MS) ended.delete(old);
      if (ended.has(pid)) return;
      // Always /F: without it a program with no window is only asked, and doesn't hear it. /T finds what it started while the program itself is there, and not once it has gone.
      if (tools.run(system(tools.env(), "taskkill.exe"), ["/PID", String(pid), "/T", "/F"]).status === 0) ended.set(pid, tools.now());
    },
    openToOthers(file) {
      tools.mustExist(file);
      const { status, stdout } = tools.run(system(tools.env(), "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", OWN_AND_LIST], { ONEBROWSER_LOOK_AT: file });
      const [own = "", sddl = ""] = stdout.split(/\r?\n/).map((line) => line.trim());
      // Not known is not private: whoever asked stops here.
      if (status !== 0 || !/^S-1-[\d-]+$/.test(own) || !sddl) throw new Error(`Windows didn't say who can read ${file}`);
      const others = othersIn(sddl, own);
      return others.length === 0 ? null : { how: `readable by ${others.join(", ")}`, fix: `icacls "${file}" /inheritance:r /grant:r "%USERNAME%:F" (in a Command Prompt)` };
    },
    startAtLogin: "scripts/install-windows.mjs",
    findProgram(command, look = {}) {
      if (!/^[a-z][a-z0-9-]*$/.test(command)) return null;
      const env = look.env ?? tools.env();
      const home = look.home ?? homedir();
      const path = (envValue(env, "PATH") ?? "").split(";").map((folder) => folder.trim().replace(/^"(.*)"$/, "$1")).filter((folder) => /^[a-z]:[\\/]/i.test(folder));
      // Only `.exe`: a `.cmd` runs through a shell, which would read the arguments again as commands.
      const inNpm = Object.hasOwn(NPM_EXE, command) ? NPM_EXE[command]! : null;
      return [...path, ...placesOf(env, home)].reduce<string | null>((found, folder) => {
        if (found) return found;
        const own = win32.join(folder, `${command}.exe`);
        if (tools.isFile(own)) return own;
        const npms = inNpm && win32.join(folder, ...inNpm);
        return npms && tools.isProgram(npms) ? npms : null;
      }, null);
    },
  };
}

export const windowsHost: Host = windowsHostWith(realTools);
