/** Card lw-windows-count: the other accounts on a Windows computer, by a stand-in for PowerShell. No program is started here. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { accountCounter } from "../src/api/far-end.ts";
import { COUNT_COMMAND, COUNT_LIMIT_MS, otherWindowsAccounts } from "../src/host/windows-accounts.ts";

const env = { SystemRoot: "D:\\Windows" };
const saying = (words: string) => otherWindowsAccounts(async () => words, env);

describe("counting the other accounts on Windows", () => {
  it.each([
    ["5 1 0 False False\r\n", 0, "one person's computer: Windows' own accounts are there and switched off"],
    ["9 1 6 False False", 6, "every other account that is switched on, a program's included"],
    ["5 1 0 True False", 1, "a computer in a domain, whatever it lists"],
    ["5 0 2 True False", 2, "somebody from the domain, who isn't among the computer's own accounts"],
    ["5 0 0 False True", 1, "a computer that belongs to an organisation in the cloud"],
  ])("%j is %i: %s", async (words, others) => {
    expect(await saying(words)).toBe(others);
  });

  it("takes anything else for no count", async () => {
    for (const words of ["", "5 1 0 False", "5 1 0 Falsch Falsch", "5 1 0 False False more", "Get-CimInstance : Access denied"]) await expect(saying(words), words).rejects.toThrow("weren't listed");
    // Not in the list it asked for: the list isn't what it is taken for.
    await expect(saying("5 0 0 False False")).rejects.toThrow("isn't in the list");
    await expect(otherWindowsAccounts(() => Promise.reject(new Error("timed out")), env)).rejects.toThrow("timed out");
  });

  it("asks Windows' own PowerShell once, by its full path, with time enough to start and no quotation mark that a command line would eat", async () => {
    const asked: unknown[][] = [];
    await otherWindowsAccounts(async (...all) => (asked.push(all), "5 1 0 False False"), env);
    expect(asked).toEqual([["D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", expect.stringMatching(/^\$ErrorActionPreference='Stop'; [^"\n]+$/)], COUNT_LIMIT_MS]]);
  });

  it("is what the daemon goes by there: shared with others, not shared alone, shared where it fails", async () => {
    const shared = (run: () => Promise<string>) => accountCounter({ platform: "win32", run })();
    expect(await shared(async () => "5 1 0 False False")).toBe(false);
    expect(await shared(async () => "5 1 1 False False")).toBe(true);
    expect(await shared(() => Promise.reject(new Error("no")))).toBe(true);
  });
});

describe("the file that only looks", () => {
  const look = readFileSync(new URL("../scripts/windows-accounts-look.ps1", import.meta.url), "utf8");
  const code = look.split("\n").filter((line) => !line.trimStart().startsWith("#"));

  it("asks in the very words of the count", () => {
    for (const line of COUNT_COMMAND.slice(0, -1)) expect(code).toContain(line);
  });

  it("can be read by Windows PowerShell 5.1 and by a person: plain letters, short", () => {
    expect(look).toMatch(/^[\n\x20-\x7e]+$/);
    expect(code.filter((line) => line.trim()).length).toBeLessThan(40);
  });

  it("changes nothing, sends nothing, and puts no name or number of an account in what it prints", () => {
    expect(look).not.toMatch(/\b(Set|New|Remove|Add|Start|Stop|Invoke|Out|Export|Enable|Disable|Rename|Clear)-\w+|Net\.|>\s*\S+\.\w+$/m);
    const printed = code.filter((line) => /^\s*"/.test(line));
    expect(printed).toHaveLength(3);
    for (const line of printed) expect(line).not.toMatch(/Name|sid|\$me\b|\$account/i);
  });
});
