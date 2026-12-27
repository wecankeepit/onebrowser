#!/usr/bin/env node
// The sweep: the tests that read the tree (its sources, docs, scripts, config, or the test folder itself), one file at a time. A card's own test files never show a break in one of these:
// a new name in src/ that the vocabulary or key list does not know, a script that spawns something, a doc a test quotes. Run it on every head before the head is called final.
//   node scripts/sweep-check.mjs                 run every file of test/sweep-tests.txt from the current tree, one vitest process at a time, and say which failed
//   node scripts/sweep-check.mjs --list FILE     another list (for a tree that predates this file: run the script and the list from the newest tree, with the older tree as the working directory)
//   node scripts/sweep-check.mjs --only a,b      only these names (file names without .test.ts)
//   node scripts/sweep-check.mjs --print         print the names the criteria find in this tree (what test/sweep-list.test.ts compares the list with)
//   node scripts/sweep-check.mjs --imports-of BASE        also run every test file whose imports (a chain of them, `from`, `import()` and `vi.mock`) reach a src/ or scripts/ file changed since BASE
//                                                (`git diff --name-only BASE HEAD`), and every test file changed since BASE; the files the list holds are run too unless --without-list
//   node scripts/sweep-check.mjs --print-imports BASE     print those names and run nothing
// It waits while another vitest or check:fast of this machine runs (one suite at a time on a 16 GB mini), starts nothing but `vitest run <one file>`, and never runs an end-to-end file.
// Card B25 (26 December): it starts the project's own `node_modules/.bin/vitest`, never `npx` (on linuxbox `npx` is another program's: 158 files "failed" in five seconds and no test had started),
// and stops with a sentence when the first file gives no result at all (no "Test Files" and no "Tests" line), instead of calling every file after it a failure. `SWEEP_NO_WAIT=1` skips the wait
// for another vitest (for its own test, which runs inside one).
// What these files start is the business of each file (stand-in programs and temporary trees, read before they were listed); this script only runs them.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The criteria: a test file that lists a folder, or reads a file of the tree by name. Kept here, once; the guard test imports it. */
export const READS_TREE = [
  /readdirSync\(|globSync\(|readdir\(/,
  /(readFileSync|readFile|existsSync|statSync|readdirSync)\([^)]*("|'|`)(\.\.\/)?(src|docs|scripts|config|hosting|\.github)\//,
  /(resolve|join)\([^)]*"(src|docs|scripts|config|hosting)"/,
  /readFileSync\([^)]*(package\.json|AGENTS\.md|\.gitignore|tsconfig|vitest\.config)/,
  /new URL\("\.\.\/(src|docs|scripts|config)/,
  // Card SW1 (24 December: the first criteria missed what a variable, a copy or a started program held): a file copied from the tree (the example config), a script or source of the tree
  // started as a program, a path of the tree made with resolve/join as its first part.
  /copyFileSync\([^)]*("|'|`)(\.\.\/)?(src|docs|scripts|config)\//,
  /(spawn|spawnSync|execFile|execFileSync|fork)\([^)]*("|'|`)(\.\.\/)?(src|docs|scripts)\/[^"'`]*\.(m?js|ts|sh)\b/,
  /(resolve|join)\(\s*("|'|`)(\.\.\/)?(src|docs|scripts|config|hosting)\//,
];

/**
 * Card SW1 (`cloud-lookup-dn1` read `src/main.ts` through a variable, `for (const file of ["src/main.ts", …]) readFileSync(file)`, and was never run): a file that reads files at all and names a
 * file of the tree in a string that is no import (`from`, `import()`, `vi.mock()` name modules, they read nothing) is a test of the tree. A test that reads only its own fixtures or a temporary
 * folder names none, so it stays out by this, not by a list of exceptions.
 */
const READS_FILES = /\b(readFileSync|readFile|existsSync|statSync|readdirSync|copyFileSync)\(/;
const NAMES_TREE_FILE = /(?<!(?:from|import\(|mock\(|importActual\(|importOriginal\()\s*)("|'|`)(\.\.\/)?(src|docs|scripts|config)\/[^"'`\s]+\.(ts|mjs|js|yaml|yml|md|json|sh)\1/;
/** The text without its comments (a block comment, and a `//` that follows no `:` as in `https://`): a path named in a comment is no read. */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
const readsTree = (text) => READS_TREE.some((pattern) => pattern.test(text)) || (READS_FILES.test(text) && NAMES_TREE_FILE.test(withoutComments(text)));

/** Test file names (without `.test.ts`) in `dir` that meet the criteria; end-to-end files are never in it. */
export function sweepers(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.ts") && !name.endsWith(".e2e.test.ts"))
    .filter((name) => readsTree(readFileSync(join(dir, name), "utf8")))
    .map((name) => name.slice(0, -".test.ts".length))
    .sort();
}

/** The names a list file holds: one per line, `#` starts a comment. */
export function listed(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean);
}

/** Every .ts and .mjs file under `dir` (relative paths, `/`), never node_modules. */
function filesUnder(root, dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(root, path));
    else if (/\.(ts|mjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

const IMPORTS = /(?:\bfrom|\bimport\(|\bmock\(|\bimportActual\(|\bimportOriginal\()\s*["'`](\.{1,2}\/[^"'`]+)["'`]/g;

/**
 * Card SW1: the test files (never an end-to-end file) whose imports reach one of `changed`: the changed test files themselves, and every test file that imports, directly or through
 * the modules it imports, a changed file of src/ or scripts/. Imports are read as written (`from "./x.ts"`, `import("./x.ts")`, `vi.mock("./x.ts")`); one built from a variable is not seen.
 * `root` is the repository (the working directory by default).
 */
export function importsOf(changed, root = ".") {
  const files = new Set(["src", "scripts", "test", "docs"].filter((d) => existsSync(join(root, d))).flatMap((d) => filesUnder(root, d)));
  const importedBy = new Map();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    for (const [, spec] of text.matchAll(IMPORTS)) {
      const target = join(dirname(file), spec).split("\\").join("/");
      const hit = [target, `${target}.ts`, `${target}/index.ts`].find((candidate) => files.has(candidate));
      if (hit) importedBy.set(hit, (importedBy.get(hit) ?? new Set()).add(file));
    }
  }
  const seen = new Set(changed.filter((file) => files.has(file)));
  const queue = [...seen];
  while (queue.length) {
    for (const by of importedBy.get(queue.pop()) ?? []) if (!seen.has(by)) { seen.add(by); queue.push(by); }
  }
  return [...seen].filter((file) => /^test\/[^/]+\.test\.ts$/.test(file) && !file.endsWith(".e2e.test.ts")).map((file) => file.slice("test/".length, -".test.ts".length)).sort();
}

/** The files changed between `base` and HEAD, by git (committed work only). */
function changedSince(base) {
  return execFileSync("git", ["diff", "--name-only", base, "HEAD", "--", "src", "scripts", "test"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (args.includes("--print")) {
    process.stdout.write(`${sweepers("test").join("\n")}\n`);
    process.exit(0);
  }
  if (args.includes("--print-imports")) {
    process.stdout.write(`${importsOf(changedSince(arg("--print-imports"))).join("\n")}\n`);
    process.exit(0);
  }
  const list = arg("--list") ?? join(HERE, "..", "test", "sweep-tests.txt");
  const only = arg("--only")?.split(",");
  const more = args.includes("--imports-of") ? importsOf(changedSince(arg("--imports-of"))) : [];
  const names = [...new Set([...(args.includes("--without-list") ? [] : listed(list)), ...more])].filter((name) => !only || only.includes(name));
  const vitest = resolve("node_modules", ".bin", "vitest");
  if (!existsSync(vitest)) {
    process.stdout.write("sweep: stopped: node_modules/.bin/vitest is not in this tree (run `pnpm install` here, or link node_modules from the tree that has it); no test was started\n");
    process.exit(2);
  }
  const busy = () => process.env.SWEEP_NO_WAIT !== "1" && spawnSync("pgrep", ["-f", "^(node|npm|pnpm)( exec| run)? .*(vitest|check:fast)"]).status === 0;
  const failed = [];
  const absent = [];
  let ran = 0;
  for (const name of names) {
    const file = `test/${name}.test.ts`;
    if (!existsSync(file)) {
      absent.push(name);
      continue;
    }
    for (let waited = 0; busy() && waited < 600; waited += 5) execFileSync("sleep", ["5"]);
    const started = Date.now();
    const run = spawnSync(vitest, ["run", file], { encoding: "utf8", env: { ...process.env, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" } });
    ran += 1;
    if (ran === 1 && !/Test Files\s|Tests\s/.test(run.stdout ?? "")) {
      const why = run.error ? String(run.error.message).split("\n")[0] : String(run.stderr ?? "").trim().split("\n")[0] || `exit ${run.status}`;
      process.stdout.write(`sweep: stopped after the first file (${name}): it gave no result at all (${why.slice(0, 160)}); no test had started, so none of the ${names.length} files is called failed and the rest were not started\n`);
      process.exit(2);
    }
    const tests = /Tests\s+(.*)/.exec(run.stdout ?? "")?.[1]?.trim() ?? "no result";
    process.stdout.write(`${run.status === 0 ? "ok  " : "FAIL"} ${name}  ${tests}  ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
    if (run.status !== 0) failed.push(name);
  }
  process.stdout.write(`\nsweep: ${ran} run, ${failed.length} failed${failed.length ? `: ${failed.join(", ")}` : ""}${absent.length ? `; ${absent.length} not in this tree: ${absent.join(", ")}` : ""}\n`);
  process.exit(failed.length ? 1 : 0);
}
