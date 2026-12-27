/**
 * `scripts/staged-imports.mjs`, run the way the hook runs it: in a real
 * repository, against a real index.
 *
 * On 29 September 2026 HEAD failed `tsc` twice in one morning, and the second
 * time was a line in `loadEngines()` — a dynamic import of an engine file that
 * was still untracked — committed by pathspec while the file stayed behind.
 * The check matched only `from` imports and said nothing. These tests are that
 * commit, and the spellings next to it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = resolve("scripts/staged-imports.mjs");
/**
 * The keywords, spelled at run time. This file writes import statements into
 * scratch repositories as strings, and the check it tests reads string
 * literals as imports — so written out plainly, this test is refused by the
 * hook it tests. That false positive is the one the script documents, and this
 * is its cure.
 */
const IMPORT = "imp" + "ort";
const FROM = "fr" + "om";
/**
 * No inherited `GIT_*`. Inside a pre-commit hook git exports `GIT_INDEX_FILE`
 * (and for a pathspec commit it is a temporary index), so when this suite runs
 * *as part of the hook*, every scratch repository's git would read and write
 * this repository's index instead of its own — green when run by hand, red in
 * exactly the place it has to pass.
 */
const ENV = {
  ...scriptEnv(),
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.test",
  GIT_CONFIG_NOSYSTEM: "1",
};

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): { dir: string; git: (...args: string[]) => string; write: (path: string, text: string) => void } {
  const dir = mkdtempSync(join(tmpdir(), "staged-imports-"));
  repos.push(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgsign", "false");
  return { dir, git, write: (path, text) => writeFileSync(join(dir, path), text) };
}

function check(dir: string): { status: number | null; stderr: string } {
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: dir, env: ENV, encoding: "utf8" });
  return { status: run.status, stderr: run.stderr };
}

describe("a staged file whose import the commit does not contain", () => {
  it("refuses a dynamic import of a file that is only in the working tree", () => {
    const { dir, git, write } = repo();
    write("index.ts", `export async function load() {\n  await ${IMPORT}("./engine.ts");\n}\n`);
    write("engine.ts", "export const engine = 1;\n");
    git("add", "index.ts");

    const result = check(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("index.ts imports ./engine.ts, which this commit does not contain");
  });

  it("passes the same import once the file it names is staged", () => {
    const { dir, git, write } = repo();
    write("index.ts", `await ${IMPORT}("./engine.ts");\n`);
    write("engine.ts", "export const engine = 1;\n");
    git("add", "index.ts", "engine.ts");
    expect(check(dir).status).toBe(0);
  });

  it("refuses a bare side-effect import and a single-quoted one", () => {
    const { dir, git, write } = repo();
    write("a.ts", `${IMPORT} "./registers.ts";\n${IMPORT} { x } ${FROM} './helper.ts';\nexport const a = x;\n`);
    git("add", "a.ts");

    const result = check(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("a.ts imports ./registers.ts");
    expect(result.stderr).toContain("a.ts imports ./helper.ts");
  });

  it("still refuses the static import it was written for", () => {
    const { dir, git, write } = repo();
    write("a.ts", `${IMPORT} { b } ${FROM} "../lib/b.ts";\nexport const a = b;\n`);
    git("add", "a.ts");
    expect(check(dir).stderr).toContain("a.ts imports ../lib/b.ts");
  });

  it("accepts an import of a file already committed", () => {
    const { dir, git, write } = repo();
    write("engine.ts", "export const engine = 1;\n");
    git("add", "engine.ts");
    git("commit", "-q", "-m", "engine");
    write("index.ts", `await ${IMPORT}("./engine.ts");\n`);
    git("add", "index.ts");
    expect(check(dir).status).toBe(0);
  });

  it("leaves a template-literal import alone, since it names nothing checkable", () => {
    const { dir, git, write } = repo();
    write("index.ts", "const name = 'x';\nawait " + IMPORT + "(`./${name}.ts`);\n");
    git("add", "index.ts");
    expect(check(dir).status).toBe(0);
  });

  /**
   * The commit that actually broke HEAD was a pathspec commit, and git runs
   * the hook for one of those against a temporary index — HEAD plus the named
   * paths — not the shared one. So this goes through `git commit -- path`
   * with the script installed as the hook, rather than trusting that the
   * script reads whichever index git hands it.
   */
  it("stops a pathspec commit that carries the import without the file", () => {
    const { dir, git, write } = repo();
    // Tracked already, as src/engines/index.ts was: a pathspec commit names
    // files git knows.
    write("index.ts", "export {};\n");
    git("add", "index.ts");
    git("commit", "-q", "-m", "base");

    const hook = join(dir, ".git", "hooks", "pre-commit");
    writeFileSync(hook, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPT}"\n`);
    chmodSync(hook, 0o755);

    write("index.ts", `await ${IMPORT}("./engine.ts");\n`);
    write("engine.ts", "export const engine = 1;\n");
    git("add", "engine.ts"); // staged in the shared index, but not named below

    const commit = spawnSync("git", ["commit", "-q", "-m", "loader only", "--", "index.ts"], {
      cwd: dir,
      env: ENV,
      encoding: "utf8",
    });
    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toContain("index.ts imports ./engine.ts");
    expect(git("log", "--format=%s")).not.toContain("loader only");
  });
});
