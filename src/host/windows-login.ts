/**
 * Card NU7: starting at login on Windows, for this person alone and without administrator rights: one value under `HKCU\\…\\Run`, which starts `scripts/windows-start.mjs` with no window.
 * That one keeps the daemon running, as systemd and launchd do elsewhere; it is there once, and is asked to end over a named pipe of this person's.
 */
import { createHash } from "node:crypto";
import { createConnection, createServer, type Server } from "node:net";
import { envValue, type WindowsTools } from "./windows.ts";
import { win32 } from "node:path";

export const RUN_NAME = "onebrowser";
/** What Windows takes for one value (learn.microsoft.com, "Run and RunOnce Registry Keys"). */
export const RUN_MAX = 260;
/** Between two starts, so a daemon that can't start doesn't spin: the Linux unit's `RestartSec`. */
export const AGAIN_MS = 10_000;

const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`;

/** What starts it with no window, in PowerShell's words. */
export const startCommand = (node: string, script: string): string => `Start-Process -WindowStyle Hidden ${quoted(node)} ${quoted(`"${script}"`)}`;

/** The whole value: PowerShell is asked through a command line, where a quotation mark inside the command needs its backslash. */
export function runValue(node: string, script: string): string {
  const value = `powershell -NoProfile -WindowStyle Hidden -Command "${startCommand(node, script).replaceAll('"', '\\"')}"`;
  if (value.length > RUN_MAX) throw new Error(`the folder's path is too long for Windows' start list (${value.length} of ${RUN_MAX} characters). Move onebrowser to a shorter path, such as C:\\onebrowser`);
  return value;
}

const KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** One PowerShell command, with what it needs in variables, so nothing of a path is read as a command. Its output, or null where it failed. */
export function powershell(tools: Pick<WindowsTools, "run" | "env">, command: string, env: Record<string, string> = {}): string | null {
  const file = win32.join(envValue(tools.env(), "SystemRoot") ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { status, stdout } = tools.run(file, ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; ${command}`], env);
  return status === 0 ? stdout.trim() : null;
}

/** Writes the value and reads it back. */
export function addToLogin(tools: Pick<WindowsTools, "run" | "env">, value: string): void {
  const read = powershell(tools, `New-ItemProperty -Path '${KEY}' -Name '${RUN_NAME}' -Value $env:ONEBROWSER_RUN -PropertyType String -Force | Out-Null; (Get-ItemProperty -Path '${KEY}').${RUN_NAME}`, { ONEBROWSER_RUN: value });
  if (read !== value) throw new Error("Windows didn't take the entry in its start list");
}

export function removeFromLogin(tools: Pick<WindowsTools, "run" | "env">): void {
  const left = powershell(tools, `Remove-ItemProperty -Path '${KEY}' -Name '${RUN_NAME}' -ErrorAction SilentlyContinue; [string](Get-ItemProperty -Path '${KEY}').${RUN_NAME}`);
  if (left !== "") throw new Error("the entry in Windows' start list couldn't be removed");
}

/** The name the keeper listens on: one for each person and data folder. */
export function pipeName(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const id = createHash("sha256").update(dataDir.toLowerCase()).digest("hex").slice(0, 16);
  return platform === "win32" ? `\\\\.\\pipe\\onebrowser-${id}` : `${dataDir}/keeper.sock`;
}

/** Null where another keeper listens already. `stop` is called once, when somebody asks. */
export async function listen(pipe: string, stop: () => void): Promise<Server | null> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (said) => {
      if (String(said).trim() !== "stop") return void socket.destroy();
      socket.end("stopping");
      stop();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => (error.code === "EADDRINUSE" || error.code === "EACCES" ? resolve(null) : reject(error)));
    server.listen(pipe, () => resolve(server));
  });
}

/** Whether a keeper was there and heard it. */
export function askToStop(pipe: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(pipe, () => socket.write("stop"));
    const timer = setTimeout(() => (socket.destroy(), resolve(false)), 5_000);
    const done = (heard: boolean) => (clearTimeout(timer), socket.destroy(), resolve(heard));
    socket.once("data", (said) => done(String(said) === "stopping"));
    socket.once("error", () => done(false));
  });
}

