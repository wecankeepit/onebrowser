#!/usr/bin/env node
// Card CF1: prints the shape of this machine's config, to compare it with another machine's (scripts/config-compare.mjs, src/config/shape.ts).
//   node scripts/config-shape.mjs [config file] [--code <commit>]   -> one line a setting; switches, numbers and a few fixed words, any other text as <text>
// No address, path, account or secret's name is printed. Exit 1 when the config can't be read; the reason is a count of problems, never their text.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import { shapeHeader, shapeLines } from "../src/config/shape.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--code");
const given = at < 0 ? null : args.splice(at, 2)[1];
if (at >= 0 && !/^[0-9a-f]{7,40}$/.test(given ?? "")) {
  process.stderr.write("--code needs the commit this tree was extracted from\n");
  process.exit(64);
}
const file = args[0] ?? join(homedir(), ".config/onebrowser/profiles.yaml");
let code = given?.slice(0, 12) ?? "unknown";
if (given === null) try {
  const git = (...args) => execFileSync("git", ["-C", join(import.meta.dirname, ".."), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  code = git("rev-parse", "--short=12", "HEAD") + (git("status", "--porcelain", "--untracked-files=no", "--", "src/config") === "" ? "" : "-changed");
} catch {
  // An extract has no git: name its commit with --code, or the comparison says that the code isn't known.
}
let config;
try {
  config = parseConfig(readFileSync(file, "utf8"), file);
} catch (error) {
  process.stderr.write(`the config could not be read (${error?.code ?? error?.name ?? "error"}); scripts/check-node-config.mjs says why\n`);
  process.exit(1);
}
process.stdout.write(`${[shapeHeader(code), ...shapeLines(config)].join("\n")}\n`);
