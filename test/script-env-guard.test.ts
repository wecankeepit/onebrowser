/**
 * Card L0a: a test of a script cannot reach the machine's real install. On 21 December 2026 one `pnpm run check:fast` on the Linux node switched that
 * node's live `run/current` to a fixture snapshot: a test copied the whole real environment, the shell exported XDG_CONFIG_HOME and XDG_DATA_HOME,
 * and `scripts/safe-restart.sh` followed them to the live systemd unit and its live data directory (it only showed there; the mini has no XDG).
 *
 * Two layers, each tried against a sentinel standing in for the live install, which the real shell's variables are made to point at:
 *   1. test/script-env.ts, the helper every script test now builds its child environment with: an allow-list, so none of that reaches a child.
 *   2. the scripts' own test mode (ONEBROWSER_KICKSTART, or ONEBROWSER_UNDER_TEST which the helper sets): scripts/snapshot.sh and
 *      scripts/safe-restart.sh refuse, exit 70, a run directory, data directory or agent file outside the temporary folder. Tried here with the
 *      old, leaking environment passed by hand, which is what the helper exists to prevent.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PASSED_FROM_THE_REAL_ENVIRONMENT, scriptEnv } from "./script-env.ts";

const SNAPSHOT = resolve("scripts/snapshot.sh");
const RESTART = resolve("scripts/safe-restart.sh");

let root: string;
let sentinel: string;
let testTmp: string;
let home: string;
let tree: string;
const saved: Record<string, string | undefined> = {};

/** Every path under a folder with its kind, link target or content hash: what "untouched" means. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out.push(`${p} -> ${readlinkSync(p)}`);
      else if (st.isDirectory()) {
        out.push(`${p}/`);
        walk(p);
      } else out.push(`${p} ${createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12)}`);
    }
  };
  walk(dir);
  return out;
}

const REAL_SHELL = (): Record<string, string> => ({
  XDG_CONFIG_HOME: join(sentinel, "config"),
  XDG_DATA_HOME: join(sentinel, "xdg-data"),
  XDG_STATE_HOME: join(sentinel, "state"),
  ONEBROWSER_DATA_DIR: join(sentinel, "data"),
  ONEBROWSER_RUN_DIR: join(sentinel, "data", "run"),
  ONEBROWSER_AGENT_UNIT: join(sentinel, "config", "systemd", "user", "onebrowser.service"),
  ONEBROWSER_AGENT_PLIST: join(sentinel, "LaunchAgents", "x.plist"),
  ONEBROWSER_TREE: join(sentinel, "tree"),
  ONEBROWSER_KICKSTART: "echo REAL-KICK",
  SECRET_API_KEY: "xxxx-not-pass",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "l0a-"));
  sentinel = join(root, "real-install");
  testTmp = join(root, "test-tmp");
  home = join(root, "home");
  tree = join(root, "tree");
  mkdirSync(testTmp);
  mkdirSync(join(home, ".config", "onebrowser"), { recursive: true });
  writeFileSync(join(home, ".config", "onebrowser", "token"), "t\n");
  // The stand-in for the live install: a unit naming the live data directory, whose run/ has a snapshot the link points at, and an older one.
  mkdirSync(join(sentinel, "config", "systemd", "user"), { recursive: true });
  writeFileSync(join(sentinel, "config", "systemd", "user", "onebrowser.service"), `[Service]\nExecStart="/n" "${sentinel}/data/run/current/src/main.ts"\nEnvironment="ONEBROWSER_DATA_DIR=${sentinel}/data"\n`);
  mkdirSync(join(sentinel, "LaunchAgents"), { recursive: true });
  for (const name of ["live1111", "live2222", "live3333", "live4444", "live5555"]) {
    mkdirSync(join(sentinel, "data", "run", name), { recursive: true });
    writeFileSync(join(sentinel, "data", "run", name, "BUILD"), `${name}\n`);
  }
  symlinkSync("live5555", join(sentinel, "data", "run", "current"));
  // A scratch repository to snapshot.
  mkdirSync(tree);
  const git = (...a: string[]) => execFileSync("git", ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { env: scriptEnv() });
  git("init", "-q");
  writeFileSync(join(tree, "a.ts"), "export const a = 1;\n");
  git("add", "a.ts");
  git("commit", "-q", "-m", "one");
  for (const [name, value] of Object.entries(REAL_SHELL())) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("the helper's environment (card L0a)", () => {
  it("carries the allow-listed names and a fake HOME, and nothing of the real shell's XDG_*, ONEBROWSER_*, secrets or bus", () => {
    const env = scriptEnv({ ONEBROWSER_TREE: tree });
    expect(Object.keys(env).sort()).toEqual(
      [...PASSED_FROM_THE_REAL_ENVIRONMENT.filter((name) => process.env[name] !== undefined), "HOME", "NODE_OPTIONS", "ONEBROWSER_TREE", "ONEBROWSER_UNDER_TEST"].sort(),
    );
    expect(env["HOME"]!.startsWith(tmpdir())).toBe(true);
    expect(env["ONEBROWSER_TREE"]).toBe(tree);
    expect(JSON.stringify(env)).not.toContain(sentinel);
    expect(JSON.stringify(env)).not.toContain("xxxx-not-pass");
  });

  it("takes what a test names, lets it override a passed name, and leaves out a name given as undefined", () => {
    const env = scriptEnv({ PATH: "/stand-in", HOME: "/h", ONEBROWSER_OS: "Linux", TZ: undefined });
    expect(env).toMatchObject({ PATH: "/stand-in", HOME: "/h", ONEBROWSER_OS: "Linux" });
    expect("TZ" in env).toBe(false);
    expect(scriptEnv({}, { path: "/shims:/bin" })["PATH"]).toBe("/shims:/bin");
  });
});

describe("a script run with the helper's environment while the real shell points at the live install (card L0a)", () => {
  it.each(["Darwin", "Linux"])("snapshot.sh and safe-restart.sh (OS %s) leave the sentinel untouched: no file made, no link switched, nothing pruned", (os) => {
    const before = listing(sentinel);
    const env = (extra: Record<string, string> = {}) => scriptEnv({ HOME: home, TMPDIR: testTmp, ONEBROWSER_OS: os, ONEBROWSER_TREE: tree, ...extra });
    // Whether either succeeds is no business of this test (the Linux branch needs GNU tools; the stand-in daemon is absent): they must not reach the sentinel.
    spawnSync("bash", [SNAPSHOT, "--switch", "HEAD"], { env: env(), encoding: "utf8" });
    spawnSync("bash", [RESTART, "--dirty", "1"], { env: env({ ONEBROWSER_KICKSTART: "echo KICKED", ONEBROWSER_PORT: "9" }), encoding: "utf8" });
    expect(listing(sentinel)).toEqual(before);
    expect(readlinkSync(join(sentinel, "data", "run", "current"))).toBe("live5555");
  });
});

describe("the scripts' own test mode refuses a path outside the temporary folder (card L0a)", () => {
  /** The old kind of environment: the real shell's variables, passed through by hand. TMPDIR is the test's own folder, apart from the sentinel. */
  const leaking = (os: string, extra: Record<string, string> = {}) => ({ ...scriptEnv({ HOME: home, TMPDIR: testTmp, ONEBROWSER_OS: os }), ...REAL_SHELL(), ...extra });

  it.each(["ONEBROWSER_KICKSTART", "ONEBROWSER_UNDER_TEST"])("snapshot.sh, in test mode by %s, will not switch or prune a run directory outside it", (marker) => {
    const before = listing(sentinel);
    const env = leaking("Darwin", { ONEBROWSER_KICKSTART: "", ONEBROWSER_UNDER_TEST: "", [marker]: "1" });
    const run = spawnSync("bash", [SNAPSHOT, "--switch", "HEAD"], { env, encoding: "utf8" });
    expect(run.status).toBe(70);
    expect(run.stderr).toContain("not inside the temporary folder");
    expect(listing(sentinel)).toEqual(before);
  });

  it("safe-restart.sh, given the real shell's unit, refuses before the gate, a snapshot or a kick, on either OS", () => {
    for (const os of ["Darwin", "Linux"]) {
      const before = listing(sentinel);
      const run = spawnSync("bash", [RESTART, "--dirty", "1"], { env: leaking(os, { ONEBROWSER_PORT: "9" }), encoding: "utf8" });
      expect(run.status).toBe(70);
      expect(run.stderr).toContain("not inside the temporary folder");
      expect(run.stdout).not.toContain("REAL-KICK");
      expect(listing(sentinel)).toEqual(before);
    }
  });

  it("safe-restart.sh refuses a run directory outside it even when the agent file is the test's own", () => {
    const unit = join(testTmp, "x.service");
    writeFileSync(unit, "");
    const before = listing(sentinel);
    const run = spawnSync("bash", [RESTART, "--dirty", "1"], {
      env: { ...scriptEnv({ HOME: home, TMPDIR: testTmp, ONEBROWSER_OS: "Linux", ONEBROWSER_AGENT_UNIT: unit, ONEBROWSER_AGENT_PLIST: join(testTmp, "x.plist") }), ONEBROWSER_RUN_DIR: join(sentinel, "data", "run") },
      encoding: "utf8",
    });
    expect(run.status).toBe(70);
    expect(listing(sentinel)).toEqual(before);
  });

  it("works as before on paths inside the temporary folder", () => {
    const run = join(testTmp, "run");
    const out = spawnSync("bash", [SNAPSHOT, "--switch", "HEAD"], { env: scriptEnv({ HOME: home, TMPDIR: testTmp, ONEBROWSER_OS: "Darwin", ONEBROWSER_TREE: tree, ONEBROWSER_RUN_DIR: run }), encoding: "utf8" });
    // Darwin's `stat -f` is the Mac's: on another host the script fails there, but never for the guard.
    expect(out.status).not.toBe(70);
    if (process.platform === "darwin") {
      expect(out.status).toBe(0);
      expect(readlinkSync(join(run, "current"))).toBe(out.stdout.trim().split("/").pop());
    }
  });
});
