/**
 * Card N3 (commit 2): scripts/snapshot.sh and scripts/safe-restart.sh on Linux, tried on the Mac through ONEBROWSER_OS=Linux and
 * GNU-flag shims of `stat`, `mv` and `systemctl` that accept ONLY the GNU spellings the script is meant to use (a BSD spelling in
 * the Linux branch fails the test) and log what they were given. What this cannot prove is real GNU `stat` and `mv` and a real
 * systemd: those are the Linux worker's first-run checklist (docs/linux-programs-node.md).
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { scriptEnv } from "./script-env.ts";

const SNAPSHOT = resolve("scripts/snapshot.sh");
const RESTART = resolve("scripts/safe-restart.sh");

let root: string;
let tree: string;
let shims: string;
let log: string;

/** An allow-list (card L0a, test/script-env.ts): the shims in front of the real PATH, a fake HOME, the Linux branch named, and what a test sets. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return scriptEnv({ ONEBROWSER_OS: "Linux", SHIM_LOG: log, ...extra }, { path: `${shims}:${process.env["PATH"]}` });
}

function shim(name: string, body: string): void {
  writeFileSync(join(shims, name), `#!/bin/bash\necho "${name} $*" >> "$SHIM_LOG"\n${body}\n`);
  chmodSync(join(shims, name), 0o755);
}

function git(...args: string[]): string {
  return execFileSync("git", ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { env: cleanEnv({}) }).toString().trim();
}

const logged = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "n3-scripts-"));
  tree = join(root, "tree");
  shims = join(root, "shims");
  log = join(root, "shim.log");
  mkdirSync(tree);
  mkdirSync(shims);
  // Card L0b: on a Mac the shims turn the GNU spellings into BSD ones for the BSD tools underneath; on a Linux host the tools underneath ARE GNU, so the
  // shim still refuses any other spelling and passes the GNU one straight through.
  shim(
    "stat",
    `if [ "$1" = "-c" ] && [ "$2" = "%Y %n" ]; then if [ "$(uname)" = Linux ]; then exec /usr/bin/stat "$@"; fi; shift 2; exec /usr/bin/stat -f '%m %N' "$@"; fi\necho "stat: not GNU spelling: $*" >&2; exit 64`,
  );
  shim(
    "mv",
    `case "$1" in -T) if [ "$(uname)" = Linux ]; then exec /bin/mv "$@"; fi; shift; exec /bin/mv -h "$@" ;; -*) echo "mv: not GNU spelling: $*" >&2; exit 64 ;; *) exec /bin/mv "$@" ;; esac`,
  );
  shim("systemctl", "exit 0");
  git("init", "-q");
  mkdirSync(join(tree, "src"));
  writeFileSync(join(tree, "src/main.ts"), "export {};\n");
  git("add", ".");
  git("commit", "-q", "-m", "one");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("snapshot.sh on Linux (card N3)", () => {
  const run = () => join(root, "run");
  const snap = (...args: string[]) => execFileSync("bash", [SNAPSHOT, ...args], { env: cleanEnv({ ONEBROWSER_TREE: tree, ONEBROWSER_RUN_DIR: run() }), stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

  it("switches current with `mv -T`, atomically and without moving the link into the old snapshot", () => {
    const first = snap("--switch").split("\n").pop()!;
    writeFileSync(join(tree, "b.ts"), "export const b = 1;\n");
    git("add", "b.ts");
    git("commit", "-q", "-m", "two");
    const second = snap("--switch").split("\n").pop()!;
    expect(readlinkSync(join(run(), "current"))).toBe(second.split("/").pop());
    expect(lstatSync(join(first, "current"), { throwIfNoEntry: false })).toBeUndefined();
    expect(logged().some((l) => l.startsWith("mv -T "))).toBe(true);
    expect(logged().some((l) => l.startsWith("mv -h "))).toBe(false);
  });

  it("prunes by the GNU `stat -c '%Y %n'`: the newest three and current are kept", () => {
    mkdirSync(run(), { recursive: true });
    const names = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd", "eeeeeeeeeeee"];
    names.forEach((n, i) => {
      mkdirSync(join(run(), n));
      writeFileSync(join(run(), n, "BUILD"), `${n}\n`); // card SR2: only a directory with a BUILD file is a snapshot
      utimesSync(join(run(), n), 1_700_000_000 + i * 1000, 1_700_000_000 + i * 1000);
    });
    const kept = snap("--switch").split("\n").pop()!;
    snap("--prune");
    expect(readdirSync(run()).sort()).toEqual(["cccccccccccc", "current", "dddddddddddd", "eeeeeeeeeeee", kept.split("/").pop()!].sort());
    expect(logged().some((l) => l.startsWith("stat -c %Y %n "))).toBe(true);
  });

  it("puts run/ under XDG's data directory, not ~/Library, when nothing names one", () => {
    const home = join(root, "home");
    mkdirSync(home);
    const out = execFileSync("bash", [SNAPSHOT], { env: cleanEnv({ ONEBROWSER_TREE: tree, HOME: home, XDG_DATA_HOME: join(root, "xdg") }), stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
    expect(out.startsWith(join(root, "xdg", "onebrowser", "run") + "/")).toBe(true);
    const bare = execFileSync("bash", [SNAPSHOT], { env: cleanEnv({ ONEBROWSER_TREE: tree, HOME: home }), stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
    expect(bare.startsWith(join(home, ".local/share/onebrowser/run") + "/")).toBe(true);
    expect(existsSync(join(home, "Library"))).toBe(false);
  });
});

describe("safe-restart.sh on Linux (card N3)", () => {
  let server: Server;
  let port: number;
  let build = "";
  let home: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(request.url === "/api/health" ? JSON.stringify({ ok: true, build }) : '{"safe":true,"busy":[],"idle":[]}');
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  beforeEach(() => {
    home = join(root, "home");
    mkdirSync(join(home, ".config/onebrowser"), { recursive: true });
    writeFileSync(join(home, ".config/onebrowser/token"), "t\n");
    build = execFileSync("git", ["-C", tree, "rev-parse", "--short=7", "HEAD"], { env: cleanEnv({}) }).toString().trim();
  });

  function restart(unit: string | null, ...args: string[]): Promise<{ status: number | null; out: string }> {
    return new Promise((done) => {
      const extra: Record<string, string> = { HOME: home, ONEBROWSER_PORT: String(port), ONEBROWSER_TREE: tree, ONEBROWSER_CONFIRM_TRIES: "1" };
      if (unit !== null) extra["ONEBROWSER_AGENT_UNIT"] = unit;
      const child = spawn("bash", [RESTART, ...args], { env: cleanEnv(extra) });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("close", (status) => done({ status, out }));
    });
  }

  it("reads the unit, exports into the data directory it names, restarts through systemctl --user, and says nothing of swiftc", async () => {
    const data = join(root, "data");
    const unit = join(root, "onebrowser.service");
    writeFileSync(unit, `[Service]\nExecStart=/usr/bin/node ${data}/run/current/src/main.ts\nEnvironment="PATH=/usr/bin:/bin"\nEnvironment="ONEBROWSER_DATA_DIR=${data}"\n`);
    writeFileSync(join(tree, "dirty.ts"), "export const d = 1;\n");
    const result = await restart(unit, "--dirty", "5");
    expect(result.status).toBe(0);
    expect(result.out).toContain("restarting with uncommitted files present (--dirty); they are NOT in the snapshot");
    expect(readFileSync(join(data, "run", "current", "BUILD"), "utf8").startsWith(build)).toBe(true);
    expect(existsSync(join(data, "run", "current", "dirty.ts"))).toBe(false);
    expect(logged()).toContain("systemctl --user restart onebrowser.service");
    expect(result.out).toContain(`running ${build}`);
    expect(result.out).not.toMatch(/swiftc|pasteboard/);
    expect(result.out).not.toMatch(/launchctl|plutil/);
  });

  it("refuses a dirty tree as ever, and does not restart", async () => {
    writeFileSync(join(tree, "dirty.ts"), "x\n");
    const result = await restart(join(root, "absent.service"), "5");
    expect(result.status).toBe(3);
    expect(result.out).toContain("NOT restarting");
    expect(logged().filter((l) => l.startsWith("systemctl --user restart"))).toEqual([]);
  });

  /** Card SR2 (24 December 2026): no session bus in the shell that runs it, so `systemctl --user` cannot answer. Nothing is switched, nothing is restarted. */
  it("stops with exit 7, nothing switched, when systemctl --user cannot reach the session bus", async () => {
    shim("systemctl", 'if [ "$2" = "is-active" ]; then echo "Failed to connect to bus: No medium found" >&2; exit 1; fi; exit 0');
    const data = join(root, "data");
    const unit = join(root, "onebrowser.service");
    writeFileSync(unit, `[Service]\nExecStart=/usr/bin/node ${data}/run/current/src/main.ts\nEnvironment="ONEBROWSER_DATA_DIR=${data}"\n`);
    const result = await restart(unit, "5");
    expect(result.status).toBe(7);
    expect(result.out).toContain("the supervisor did not answer");
    expect(result.out).toContain("DBUS_SESSION_BUS_ADDRESS");
    expect(existsSync(join(data, "run"))).toBe(false);
    expect(logged().filter((l) => l.startsWith("systemctl --user restart"))).toEqual([]);
  });

  it("a stopped unit still answers (is-active says inactive, exit 3): the restart goes on", async () => {
    shim("systemctl", 'if [ "$2" = "is-active" ]; then echo inactive; exit 3; fi; exit 0');
    const data = join(root, "data");
    const unit = join(root, "onebrowser.service");
    writeFileSync(unit, `[Service]\nExecStart=/usr/bin/node ${data}/run/current/src/main.ts\nEnvironment="ONEBROWSER_DATA_DIR=${data}"\n`);
    const result = await restart(unit, "5");
    expect(result.status).toBe(0);
    expect(logged()).toContain("systemctl --user restart onebrowser.service");
  });

  it("treats a unit that runs the repository itself as not a snapshot, and says so", async () => {
    const unit = join(root, "repo.service");
    writeFileSync(unit, `[Service]\nExecStart=/usr/bin/node ${tree}/src/main.ts\n`);
    writeFileSync(join(tree, "dirty.ts"), "x\n");
    const result = await restart(unit, "--dirty", "5");
    expect(result.out).toContain("the agent runs the repository, so these run too");
  });
});
