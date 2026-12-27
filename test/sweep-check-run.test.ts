/**
 * Card B25 (26 December 2026): `scripts/sweep-check.mjs` starts the project's own `node_modules/.bin/vitest`, not `npx` (on linuxbox `npx` is another program's: 158 files "failed" in five seconds
 * and no test had started), and stops with a sentence when the first file gives no result at all. The script is run as it is, in a temporary tree whose `vitest` is a stand-in, with a made-up `npx`
 * first on the PATH.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(join("scripts", "sweep-check.mjs"));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A tree with test files `names`, a list naming them, a stand-in vitest (`body` is its shell), and a made-up npx that prints nothing and fails. */
function tree(names: string[], vitest: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "onebrowser-b25-"));
  dirs.push(dir);
  mkdirSync(join(dir, "test"));
  for (const name of names) writeFileSync(join(dir, "test", `${name}.test.ts`), "");
  writeFileSync(join(dir, "list.txt"), `${names.join("\n")}\n`);
  if (vitest !== null) {
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", ".bin", "vitest"), `#!/bin/sh\n${vitest}\n`);
    chmodSync(join(dir, "node_modules", ".bin", "vitest"), 0o755);
  }
  mkdirSync(join(dir, "fake-bin"));
  writeFileSync(join(dir, "fake-bin", "npx"), "#!/bin/sh\necho 'this npx is another program' >&2\nexit 1\n");
  chmodSync(join(dir, "fake-bin", "npx"), 0o755);
  return dir;
}

function sweep(dir: string): { out: string; code: number | null } {
  const run = spawnSync(process.execPath, [SCRIPT, "--list", join(dir, "list.txt")], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(dir, "fake-bin")}:${process.env.PATH}`, SWEEP_NO_WAIT: "1" },
  });
  return { out: `${run.stdout}${run.stderr}`, code: run.status };
}

describe("sweep-check.mjs starts the project's own vitest", () => {
  it("runs node_modules/.bin/vitest, not the npx of the PATH", () => {
    const dir = tree(["one", "two"], 'echo "      Tests  3 passed (3)"');
    const r = sweep(dir);
    expect(r.out).toContain("ok   one  3 passed (3)");
    expect(r.out).toContain("sweep: 2 run, 0 failed");
    expect(r.code).toBe(0);
  });

  it("a file that fails is named and the exit is 1, as before", () => {
    const dir = tree(["one", "two"], 'case "$2" in *one.test.ts) echo "      Tests  1 failed | 2 passed (3)"; exit 1;; *) echo "      Tests  3 passed (3)";; esac');
    const r = sweep(dir);
    expect(r.out).toContain("FAIL one");
    expect(r.out).toContain("sweep: 2 run, 1 failed: one");
    expect(r.code).toBe(1);
  });

  it("stops at the first file when it gives no result at all: one sentence, the rest not started", () => {
    const dir = tree(["one", "two", "three"], "echo 'sh: vitest: cannot start' >&2; exit 127");
    const r = sweep(dir);
    expect(r.out).toContain("sweep: stopped after the first file (one): it gave no result at all");
    expect(r.out).toContain("no test had started");
    expect(r.out).not.toContain("FAIL two");
    expect(r.out).not.toContain("sweep: 3 run");
    expect(r.code).toBe(2);
  });

  it("stops with a sentence when the tree has no node_modules/.bin/vitest", () => {
    const dir = tree(["one"], null);
    const r = sweep(dir);
    expect(r.out).toContain("sweep: stopped: node_modules/.bin/vitest is not in this tree");
    expect(r.code).toBe(2);
  });
});
