/**
 * scripts/snapshot.sh: a commit as a directory the daemon can run from.
 *
 * 4 October 2026: the daemon ran the working tree, and a restart loaded another
 * session's uncommitted edits and applied their migration to the live store. A
 * snapshot is the commit and nothing else, so the tests below are mostly about
 * what it does *not* carry, and about the three things it must supply anyway.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = resolve("scripts/snapshot.sh");
let tree: string;
let run: string;

/**
 * An allow-list (card L0a, test/script-env.ts), with the HOST's own branch named (card L0b): these tests are about what a snapshot is, and the script's BSD
 * branch calls BSD `mv -h` and `stat -f`, which a Linux host does not have. The Linux branch on a Mac is test/linux-scripts-n3.test.ts, with shims.
 */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return scriptEnv({ ONEBROWSER_OS: process.platform === "darwin" ? "Darwin" : "Linux", ...extra });
}

function git(...args: string[]): string {
  return execFileSync("git", ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    env: cleanEnv({}),
  })
    .toString()
    .trim();
}

function snapshot(...args: string[]): { dir: string } {
  const result = execFileSync("bash", [SCRIPT, ...args], {
    env: cleanEnv({ ONEBROWSER_TREE: tree, ONEBROWSER_RUN_DIR: run }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { dir: result.toString().trim() };
}

function snapshotSaying(...args: string[]): string {
  const result = execFileSync("bash", ["-c", `"${SCRIPT}" "$@" 2>&1 >/dev/null`, "snapshot", ...args], {
    env: cleanEnv({ ONEBROWSER_TREE: tree, ONEBROWSER_RUN_DIR: run }),
  });
  return result.toString();
}

beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), "snapshot-tree-"));
  run = join(mkdtempSync(join(tmpdir(), "snapshot-run-")), "run");
  git("init", "-q");
  mkdirSync(join(tree, "src"));
  writeFileSync(join(tree, "src/main.ts"), "export {};\n");
  mkdirSync(join(tree, "tools/focus"), { recursive: true });
  writeFileSync(join(tree, "tools/focus/focus.swift"), "// source\n");
  writeFileSync(join(tree, ".gitignore"), ".env\nnode_modules/\ntools/focus/focus\n");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  // What a commit does not carry: a secrets file, the dependencies, a built helper.
  writeFileSync(join(tree, ".env"), "SECRET=never-copied\n");
  mkdirSync(join(tree, "node_modules"));
  writeFileSync(join(tree, "tools/focus/focus"), "#!/bin/sh\n");
  chmodSync(join(tree, "tools/focus/focus"), 0o755);
});

afterEach(() => {
  rmSync(tree, { recursive: true, force: true });
  rmSync(resolve(run, ".."), { recursive: true, force: true });
});

describe("a snapshot", () => {
  it("is the commit, in a directory named for it, with BUILD saying which", () => {
    const sha = git("rev-parse", "HEAD");
    const { dir } = snapshot();
    expect(dir).toBe(join(run, sha.slice(0, 12)));
    expect(readFileSync(join(dir, "BUILD"), "utf8").trim()).toBe(sha);
    expect(readFileSync(join(dir, "src/main.ts"), "utf8")).toBe("export {};\n");
  });

  it("does not carry an uncommitted edit or an untracked file", () => {
    writeFileSync(join(tree, "src/main.ts"), "export const edited = true;\n");
    writeFileSync(join(tree, "src/new.ts"), "export {};\n");
    const { dir } = snapshot();
    expect(readFileSync(join(dir, "src/main.ts"), "utf8")).toBe("export {};\n");
    expect(existsSync(join(dir, "src/new.ts"))).toBe(false);
  });

  it("never holds .env, as a copy or as a link", () => {
    const { dir } = snapshot();
    expect(existsSync(join(dir, ".env"))).toBe(false);
    expect(() => lstatSync(join(dir, ".env"))).toThrow();
  });

  it("links node_modules and the built helpers to the repository's", () => {
    const { dir } = snapshot();
    expect(readlinkSync(join(dir, "node_modules"))).toBe(join(tree, "node_modules"));
    // The built Swift helpers are a Mac's (card N3): a Linux node links none and says nothing of them.
    if (process.platform === "darwin") expect(readlinkSync(join(dir, "tools/focus/focus"))).toBe(join(tree, "tools/focus/focus"));
    else expect(existsSync(join(dir, "tools/focus/focus"))).toBe(false);
  });

  it.skipIf(process.platform !== "darwin")("says when a helper is not built, and runs without it (macOS only: the Swift helpers)", () => {
    const said = snapshotSaying();
    expect(said).toContain("tools/screens is not built");
    expect(said).toContain("tools/awareness is not built");
    expect(said).not.toContain("tools/focus is not built");
  });

  it("is reused for the same commit rather than exported again", () => {
    snapshot();
    expect(snapshotSaying()).toContain("reusing");
  });
});

describe("current", () => {
  it("points at the snapshot after --switch, and moves to the next one", () => {
    const first = snapshot("--switch").dir;
    expect(realpathSync(join(run, "current"))).toBe(realpathSync(first));

    writeFileSync(join(tree, "src/main.ts"), "export const two = 2;\n");
    git("commit", "-q", "-am", "two");
    const second = snapshot("--switch").dir;
    expect(realpathSync(join(run, "current"))).toBe(realpathSync(second));
    // A link, not a directory moved into the old snapshot (what BSD mv does without -h).
    expect(lstatSync(join(run, "current")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(first, "current"))).toBe(false);
  });

  it("is not moved by an export without --switch", () => {
    const first = snapshot("--switch").dir;
    git("commit", "-q", "--allow-empty", "-m", "two");
    snapshot();
    expect(realpathSync(join(run, "current"))).toBe(realpathSync(first));
  });
});

describe("pruning", () => {
  it("keeps the newest three and whatever current points at, however old", () => {
    const kept = snapshot("--switch").dir;
    const old = new Date("2026-01-01T00:00:00Z");
    utimesSync(kept, old, old);
    for (const [i, name] of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"].entries()) {
      mkdirSync(join(run, name));
      writeFileSync(join(run, name, "BUILD"), `${name}\n`);
      const at = new Date(Date.UTC(2026, 9, 1 + i));
      utimesSync(join(run, name), at, at);
    }
    snapshot("--prune");
    const left = readdirSync(run).filter((name) => !name.startsWith(".") && name !== "current").sort();
    expect(left).toEqual(["bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd", kept.split("/").pop()].sort());
  });
  /** Card SR2 (24 December 2026). */
  it("never removes what is not a snapshot (no BUILD), names it, and does not count it among the three", () => {
    const kept = snapshot("--switch").dir;
    mkdirSync(join(run, "notes-from-someone"));
    writeFileSync(join(run, "notes-from-someone", "x.txt"), "keep\n");
    for (const [i, name] of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"].entries()) {
      mkdirSync(join(run, name));
      writeFileSync(join(run, name, "BUILD"), `${name}\n`);
      const at = new Date(Date.UTC(2026, 9, 1 + i));
      utimesSync(join(run, name), at, at);
    }
    const old = new Date("2026-01-01T00:00:00Z");
    utimesSync(join(run, "notes-from-someone"), old, old);
    const said = snapshotSaying("--prune");
    expect(said).toContain("left alone, not a snapshot (no BUILD): notes-from-someone");
    expect(readdirSync(run)).toContain("notes-from-someone");
    expect(readdirSync(run)).not.toContain("aaaaaaaaaaaa");
    expect(readdirSync(run)).toContain(kept.split("/").pop());
  });

  it("removes the leftover of a killed export once it is over a day old, by that exact name only", () => {
    snapshot("--switch");
    const dayAndMore = new Date(Date.now() - 26 * 3600 * 1000);
    const leftover = ".0123456789ab.tmp.4242";
    const recent = ".0123456789cd.tmp.4343";
    const other = [".notes", ".0123456789ab.tmp.4242x", ".0123456789a.tmp.1", ".current.keep"];
    for (const name of [leftover, ...other]) {
      mkdirSync(join(run, name));
      utimesSync(join(run, name), dayAndMore, dayAndMore);
    }
    mkdirSync(join(run, recent));
    const said = snapshotSaying("--prune");
    expect(readdirSync(run)).not.toContain(leftover);
    expect(said).toContain("pruned the leftover of a killed export: .0123456789ab.tmp.4242");
    expect(readdirSync(run)).toContain(recent);
    for (const name of other) {
      expect(readdirSync(run)).toContain(name);
      expect(said).toContain(`left alone, not a snapshot: ${name}`);
    }
  });
});
