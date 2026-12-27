/**
 * Card lw-windows-count: how many other accounts a Windows computer has that somebody, or some program, can use. One question to Windows PowerShell, for the
 * daemon (src/api/far-end.ts) and the installer alike. `scripts/windows-accounts-look.ps1` asks the same words on a real computer and shows more of the answer.
 *
 * Written from Microsoft's documents (Win32_UserAccount, Win32_ComputerSystem); its words answered on a real Windows 10 on 26 December 2026. Accounts that programs make for themselves
 * count too: what runs under one can reach onebrowser's ports as well.
 */
import { win32 } from "node:path";
import { envValue } from "./windows.ts";

/**
 * Prints five words: the local accounts, how many of them are the one asking (1), how many others are switched on, whether the computer is in a domain, and
 * whether it is joined to an organisation in the cloud. No name is printed. Single quotes only: it travels on a command line.
 */
export const COUNT_COMMAND = [
  "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$all = @(Get-CimInstance Win32_UserAccount -Filter 'LocalAccount=True')",
  "$mine = @($all | Where-Object { $_.SID -eq $me }).Count",
  "$others = @($all | Where-Object { $_.SID -ne $me -and -not $_.Disabled }).Count",
  "$domain = [bool](Get-CimInstance Win32_ComputerSystem).PartOfDomain",
  "$cloud = Test-Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CloudDomainJoin\\JoinInfo\\*'",
  "($all.Count, $mine, $others, $domain, $cloud) -join ' '",
] as const;

/** PowerShell alone takes a second or more to start, and longer on a computer that has just been switched on. */
export const COUNT_LIMIT_MS = 20_000;

export type Asks = (file: string, args: string[], limitMs: number) => Promise<string>;

/** The accounts besides this one; a computer that takes accounts from a domain or an organisation has others. Rejects where Windows doesn't say. */
export async function otherWindowsAccounts(ask: Asks, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const file = win32.join(envValue(env, "SystemRoot") ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const said = await ask(file, ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; ${COUNT_COMMAND.join("; ")}`], COUNT_LIMIT_MS);
  const words = /^\d+ (\d+) (\d+) (True|False) (True|False)$/.exec(said.trim());
  if (!words) throw new Error("the accounts weren't listed");
  if (words[3] === "True" || words[4] === "True") return Math.max(1, Number(words[2]));
  // The one asking has to be in the list, or the list isn't what it is taken for.
  if (words[1] !== "1") throw new Error("this account isn't in the list");
  return Number(words[2]);
}
