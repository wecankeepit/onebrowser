/**
 * A fake program for the program-seat tests: a node script that reads its prompt on stdin, writes what it was given (its
 * arguments, its environment's names, its working folder) beside itself, and replays a scenario file's lines. No real
 * program, no network, no account.
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Scenario {
  /** Lines to print, each an object (JSON) or a string (as is). */
  lines?: (object | string)[];
  /** Exit code after the lines; "hang" keeps the process until it is killed. */
  code?: number | "hang";
  stderr?: string;
  /** Files to write in the working folder before the lines: name -> text. */
  writes?: Record<string, string>;
  /** Milliseconds to wait before each line. */
  delay?: number;
}

const SCRIPT = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const here = __dirname;
// A look at the program (--help or --version: the daemon reads efforts and versions that way) is not a turn: it writes nothing and is not counted.
if (process.argv.slice(2).some((a) => a === "--help" || a === "--version")) {
  if (process.argv.includes("--help") && fs.existsSync(path.join(here, "help.txt"))) process.stdout.write(fs.readFileSync(path.join(here, "help.txt")));
  process.exit(0);
}
// Codex's app server, asked about its sign-in before a turn: answered as it answers, and not counted as a run.
if (process.argv[2] === "app-server") {
  let asked = "";
  process.stdin.on("data", (c) => { asked += c; if (asked.includes('"account/read"')) process.stdout.write('{"id":2,"result":{}}\\n', () => process.exit(0)); });
  process.stdin.on("end", () => process.exit(0));
  return;
}
const scenario = JSON.parse(fs.readFileSync(path.join(here, "scenario.json"), "utf8"));
const runs = fs.existsSync(path.join(here, "runs.txt")) ? Number(fs.readFileSync(path.join(here, "runs.txt"), "utf8")) : 0;
fs.writeFileSync(path.join(here, "runs.txt"), String(runs + 1));
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", async () => {
  fs.writeFileSync(path.join(here, "seen.json"), JSON.stringify({ argv: process.argv.slice(2), envNames: Object.keys(process.env).sort(), cwd: process.cwd(), pid: process.pid, promptLength: input.length, prompt: input, mcp: process.argv.find((a) => a.startsWith("--mcp-config=")) ? fs.readFileSync(process.argv.find((a) => a.startsWith("--mcp-config=")).slice(13), "utf8") : null }));
  for (const [name, text] of Object.entries(scenario.writes || {})) fs.writeFileSync(path.join(process.cwd(), name), text);
  if (scenario.stderr) process.stderr.write(scenario.stderr);
  for (const line of scenario.lines || []) {
    if (scenario.delay) await new Promise((r) => setTimeout(r, scenario.delay));
    process.stdout.write((typeof line === "string" ? line : JSON.stringify(line)) + "\\n");
  }
  if (scenario.code === "hang") setInterval(() => {}, 1000);
  else process.exit(scenario.code || 0);
});
`;

export interface Fake {
  dir: string;
  bin: string;
  scenario(s: Scenario): void;
  seen(): { argv: string[]; envNames: string[]; cwd: string; pid: number; promptLength: number; prompt: string; mcp: string | null };
  runs(): number;
}

export function makeFake(name = "fake-program"): Fake {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const bin = join(dir, "program");
  writeFileSync(bin, SCRIPT);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, "scenario.json"), "{}");
  return {
    dir,
    bin,
    scenario: (s) => writeFileSync(join(dir, "scenario.json"), JSON.stringify(s)),
    seen: () => JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")),
    runs: () => (existsSync(join(dir, "runs.txt")) ? Number(readFileSync(join(dir, "runs.txt"), "utf8")) : 0),
  };
}
