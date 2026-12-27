/**
 * scripts/safe-restart.sh refuses a dirty tree, 4 October 2026.
 *
 * The daemon runs the working tree. A restart 35 seconds after a clean check
 * loaded another session's uncommitted edits and applied their migration 024 to
 * the live store. So the script checks the tree itself, after the quiet wait and
 * immediately before the kickstart, and a test proves it without restarting
 * anything: the kickstart is replaced, the daemon is a stub, the tree is a
 * scratch repository.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync, utimesSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderPlist } from "../src/launchd/plist.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = resolve("scripts/safe-restart.sh");
let server: Server;
let port: number;
let answer = '{"safe":true,"busy":[],"idle":[]}';
/** What the stub daemon's /api/health says it runs; the scratch commit unless a test says otherwise. */
let healthBuild = "";
/** Card SR2: how the stub's restart-safety route behaves, and what it counts. */
/** How the stub daemon takes the safety question: the answer, none at all, a server error, a connection cut, or another status with the answer. */
let safetyMode: "ok" | "hang" | "error" | "cut" | number = "ok";
let safetyAsks = 0;
/** After this many asks the answer turns busy (null: never). */
let busyAfterAsks: number | null = null;
/** Whether the script has "kicked" the stub (the test's stand-in for the restart); with `uptimeMode` "restarts" the uptime drops then. */
let kicked = false;
let uptimeMode: "none" | "same" | "restarts" | "before3" = "none";
let kickedAt = 0;
let home: string;
let tree: string;
let runDir: string;

/**
 * The script's environment is an allow-list (card L0a, test/script-env.ts): the hook's GIT_INDEX_FILE and friends, and a real shell's
 * XDG_* and ONEBROWSER_*, never reach it. ONEBROWSER_OS is named for the HOST's own branch (card L0b): a Mac test of the script's BSD tools cannot run
 * on a Linux host, nor the reverse. What is the macOS branch alone (the plist, the Swift helper) is skipped off darwin below; the systemd branch is
 * test/linux-scripts-n3.test.ts and test/linux-unit-n3.test.ts.
 */
const HOST_OS = process.platform === "darwin" ? "Darwin" : "Linux";
const darwinOnly = it.skipIf(process.platform !== "darwin");
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return scriptEnv({ ONEBROWSER_OS: HOST_OS, ...extra });
}

function git(...args: string[]): void {
  execFileSync("git", ["-C", tree, ...args], { env: cleanEnv({}), stdio: "ignore" });
}

/**
 * Asynchronous on purpose: the stub daemon answering the script's curl lives in
 * this process, and a synchronous spawn would block the loop it answers on.
 */
function restart(...args: string[]): Promise<{ status: number | null; out: string }> {
  return restartWith({ ONEBROWSER_RUN_DIR: runDir }, ...args);
}

/** With the run dir and the agent's plist as given, rather than the default run dir. */
function restartWith(extra: Record<string, string>, ...args: string[]): Promise<{ status: number | null; out: string }> {
  return new Promise((done) => {
    const env = cleanEnv({
      HOME: home,
      ONEBROWSER_PORT: String(port),
      ONEBROWSER_TREE: tree,
      ONEBROWSER_KICKSTART: "echo KICKED",
      ONEBROWSER_CONFIRM_TRIES: "1",
      ...extra,
    });
    if (!("ONEBROWSER_DATA_DIR" in extra)) delete env["ONEBROWSER_DATA_DIR"];
    if (!("ONEBROWSER_RUN_DIR" in extra)) delete env["ONEBROWSER_RUN_DIR"];
    const child = spawn("bash", [SCRIPT, ...args], { env });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (status) => done({ status, out }));
  });
}

beforeAll(async () => {
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/__kicked") {
      kicked = true;
      kickedAt = Date.now();
      response.end("{}");
    } else if (request.url === "/api/health") {
      // "restarts": a new process that started at the kick, its uptime the real time since; "before3": the same, but the old process had run only 3 s.
      const sinceKick = Math.floor((Date.now() - kickedAt) / 1000);
      const uptime = uptimeMode === "none" ? {} : { uptime_s: uptimeMode === "same" ? 500 : kicked ? sinceKick : uptimeMode === "before3" ? 3 : 500 };
      response.end(JSON.stringify({ ok: true, build: healthBuild, ...uptime }));
    } else if (request.url === "/api/restart-safety?waiting=1") {
      safetyAsks += 1;
      if (safetyMode === "hang") return; // never answers: the script's --max-time has to end it
      if (safetyMode === "cut") return void request.socket.destroy();
      if (typeof safetyMode === "number") response.statusCode = safetyMode;
      if (safetyMode === "error") {
        response.statusCode = 500;
        response.end("{}");
      } else if (busyAfterAsks !== null && safetyAsks > busyAfterAsks) response.end('{"safe":false,"busy":["a read began"],"idle":[]}');
      else response.end(answer);
    } else response.end(answer);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  home = mkdtempSync(join(tmpdir(), "safe-restart-home-"));
  mkdirSync(join(home, ".config/onebrowser"), { recursive: true });
  writeFileSync(join(home, ".config/onebrowser/token"), "test-xxxxn\n");
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  answer = '{"safe":true,"busy":[],"idle":[]}';
  safetyMode = "ok";
  safetyAsks = 0;
  busyAfterAsks = null;
  kicked = false;
  kickedAt = 0;
  uptimeMode = "none";
  tree = mkdtempSync(join(tmpdir(), "safe-restart-tree-"));
  git("init", "-q");
  writeFileSync(join(tree, "a.ts"), "export const a = 1;\n");
  git("add", "a.ts");
  git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", "one");
  healthBuild = execFileSync("git", ["-C", tree, "rev-parse", "--short=7", "HEAD"], { env: cleanEnv({}) })
    .toString()
    .trim();
  runDir = mkdtempSync(join(tmpdir(), "safe-restart-run-"));
});

describe("restarting only a committed tree", () => {
  it("restarts a clean tree once the daemon is quiet", async () => {
    const run = await restart("5");
    expect(run.status).toBe(0);
    expect(run.out).toContain("quiet; tree clean; restarting");
    expect(run.out).toContain("KICKED");
    expect(run.out).toContain(`running ${healthBuild}`);
  });

  /**
   * 5 October 2026: a restart dropped two live views nobody was using, and the
   * report found them only afterwards. Idle views still do not block; they are
   * named before the kick.
   */
  it("names the idle views it will drop, before the kickstart", async () => {
    answer = JSON.stringify({
      safe: true,
      busy: [],
      idle: ["live view · bcpl (open 417s, no input since it opened)", "live view · google (open 291s, last input 140s ago)"],
    });
    const run = await restart("5");
    expect(run.status).toBe(0);
    expect(run.out).toContain("will drop: live view · bcpl (open 417s, no input since it opened)");
    expect(run.out).toContain("will drop: live view · google (open 291s, last input 140s ago)");
    expect(run.out.indexOf("will drop:")).toBeLessThan(run.out.indexOf("KICKED"));
  });

  describe("a config the daemon about to start would refuse (card TM1)", () => {
    const CONFIG = () => join(home, ".config/onebrowser/profiles.yaml");
    const check = (body: string) => {
      mkdirSync(join(tree, "scripts"), { recursive: true });
      writeFileSync(join(tree, "scripts/check-node-config.mjs"), body);
      git("add", "scripts");
      git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", "check");
      healthBuild = execFileSync("git", ["-C", tree, "rev-parse", "--short=7", "HEAD"], { env: cleanEnv({}) }).toString().trim();
    };
    const REAL = `import { spawnSync } from "node:child_process";
const run = spawnSync(process.execPath, [${JSON.stringify(resolve("scripts/check-node-config.mjs"))}, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(run.status);\n`;
    afterEach(() => rmSync(CONFIG(), { force: true }));

    it("names the missing line and stops nothing, before it even waits for a quiet moment", async () => {
      check(REAL);
      const doc = baseConfig() as any;
      doc.holds = { enabled: true, identities: ["anon"], peers: ["linuxbox"] };
      writeFileSync(CONFIG(), yaml(doc));
      answer = '{"safe":false,"busy":["a turn"],"idle":[]}';
      const run = await restart("0");
      expect(run.status).toBe(5);
      expect(run.out).toContain("NOT restarting, nothing was stopped");
      expect(run.out).toContain("the line `node: <this machine's name>` is missing");
      expect(run.out).not.toMatch(/KICKED|busy:/);
      expect(readdirSync(runDir)).toEqual([]);
    });

    it("a config that is not valid YAML is said by its code and place: no line of the file reaches the terminal (card YM1)", async () => {
      check(REAL);
      for (const text of [`node: linuxbox\ndaemon:\n  notify: QQMARKERQQ\n bind: QQMARKERQQ\n`, `node: linuxbox\nseats: { bridge: { api_key: QQMARKERQQ\n`, `node: linuxbox\ndaemon:\n  notify: *QQMARKERQQ\n`, `node: linuxbox\ndaemon:\n\tnotify: QQMARKERQQ\n`]) {
        writeFileSync(CONFIG(), text);
        const run = await restart("0");
        expect(run.status).toBe(5);
        expect(run.out).toContain("NOT restarting, nothing was stopped");
        expect(run.out).toMatch(/not valid YAML \(/);
        expect(run.out).not.toContain("QQMARKER");
      }
    });

    it("restarts with the line there, also where an installer would refuse (requests taken, the mini's own sections)", async () => {
      check(REAL);
      const doc = baseConfig() as any;
      doc.node = "linuxbox";
      doc.seats = { bridge: { project_id: "p", api_key: "AIzaXXXX-not-a-real-key-0123456789", take_requests: true } };
      writeFileSync(CONFIG(), yaml(doc));
      const run = await restart("5");
      expect(run.status, run.out).toBe(0);
      expect(run.out).toContain("KICKED");
    });

    it("a check that cannot run at all stops nothing either; a tree without one (an older build) restarts as before", async () => {
      writeFileSync(CONFIG(), "node: linuxbox\n");
      expect((await restart("5")).out).toContain("KICKED");
      check("throw new Error('no such module');\n");
      const run = await restart("5");
      expect(run.status).toBe(5);
      expect(run.out).not.toContain("KICKED");
    });
  });

  it("says nothing about dropping when nothing is idle", async () => {
    const run = await restart("5");
    expect(run.out).not.toContain("will drop");
  });

  it("leaves the restart mark in the data directory just before the kickstart, so the daemon releases its holds as a restart's (card R1g)", async () => {
    const data = mkdtempSync(join(tmpdir(), "safe-restart-data-"));
    try {
      const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_DATA_DIR: data, ONEBROWSER_KICKSTART: `test -f "${data}/restarting" && echo MARKED-BEFORE-KICK` }, "5");
      expect(run.status).toBe(0);
      expect(run.out).toContain("MARKED-BEFORE-KICK");
      expect(Number(readFileSync(join(data, "restarting"), "utf8").trim())).toBeGreaterThan(1_700_000_000);
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });

  it("leaves no mark where the data directory is not known: a stop is released at once, as it was", async () => {
    const run = await restart("5");
    expect(run.status).toBe(0);
    expect(existsSync(join(home, "restarting"))).toBe(false);
  });

  it("snapshots HEAD and points current at it before the kickstart", async () => {
    const run = await restart("5");
    expect(run.out.indexOf("current is")).toBeLessThan(run.out.indexOf("KICKED"));
    expect(readFileSync(join(runDir, "current", "BUILD"), "utf8").startsWith(healthBuild)).toBe(true);
    expect(readFileSync(join(runDir, "current", "a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("does not prune, and says so, when health never reports the snapshot's commit", async () => {
    for (const old of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"]) {
      mkdirSync(join(runDir, old));
    }
    healthBuild = "0000000";
    const run = await restart("5");
    expect(run.status).toBe(4);
    expect(run.out).toContain("snapshots NOT pruned");
    expect(readdirSync(runDir).filter((d) => !d.startsWith(".")).length).toBe(6);
  });

  it("refuses a modified file, names it, and does not restart", async () => {
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    const run = await restart("5");
    expect(run.status).toBe(3);
    expect(run.out).toContain("NOT restarting");
    expect(run.out).toContain("a.ts");
    expect(run.out).not.toContain("KICKED");
  });

  it("counts an untracked file, which is how a new migration's test arrives", async () => {
    mkdirSync(join(tree, "test"));
    writeFileSync(join(tree, "test/new.test.ts"), "");
    const run = await restart("5");
    expect(run.status).toBe(3);
    expect(run.out).toContain("test/new.test.ts");
    expect(run.out).not.toContain("KICKED");
  });

  it("restarts a dirty tree with --dirty, and still names what it is running", async () => {
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    const run = await restart("--dirty", "5");
    expect(run.status).toBe(0);
    expect(run.out).toContain("restarting a dirty tree (--dirty)");
    expect(run.out).toContain("a.ts");
    expect(run.out).toContain("KICKED");
    // What was snapshotted is HEAD, not the edit.
    expect(readFileSync(join(runDir, "current", "a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  /** 30 October 2026: the agent behind the mount guard, its data directory on APFS1TB. */
  darwinOnly("finds the snapshot behind the mount guard, and exports into the data directory the agent's plist names", async () => {
    const data = mkdtempSync(join(tmpdir(), "safe-restart-data-"));
    const plist = join(data, "agent.plist");
    writeFileSync(
      plist,
      renderPlist({ node: "/opt/homebrew/bin/node", dataDir: data, cacheDir: join(data, "cache"), waitForVolume: { script: "/Users/x/bin/wait-for-volume.sh", volume: "/Volumes/APFS1TB" } }),
    );
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    const run = await restartWith({ ONEBROWSER_AGENT_PLIST: plist }, "--dirty", "5");
    expect(run.status).toBe(0);
    // A snapshot agent, though ProgramArguments.1 is the volume now.
    expect(run.out).toContain("restarting with uncommitted files present (--dirty); they are NOT in the snapshot");
    // Into the plist's data directory, with no ONEBROWSER_RUN_DIR or ONEBROWSER_DATA_DIR in the shell.
    expect(readFileSync(join(data, "run", "current", "BUILD"), "utf8").startsWith(healthBuild)).toBe(true);
    expect(readFileSync(join(data, "run", "current", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    rmSync(data, { recursive: true, force: true });
  });

  it("still waits for quiet first, and gives up busy without looking at the tree", async () => {
    answer = '{"safe":false,"busy":["reading nytimes.com (3s)"],"idle":[]}';
    const run = await restart("0");
    expect(run.status).toBe(2);
    expect(run.out).toContain("still busy");
    expect(run.out).not.toContain("KICKED");
  });
});

/**
 * Card SR2 (24 December 2026): what the script did when something was not as it assumed. Each test fails without the repair it names. All in test mode:
 * the kick is the stub's, the run directory a temporary folder (21 December: a test that reached the real run/current).
 */
describe("a restart that cannot be trusted to finish (card SR2)", () => {
  const commit = (message: string) => {
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", message);
    return execFileSync("git", ["-C", tree, "rev-parse", "--short=7", "HEAD"], { env: cleanEnv({}) }).toString().trim();
  };
  const KICK = 'curl -s "http://127.0.0.1:${PORT}/__kicked" >/dev/null; echo KICKED';

  it("A: stops with a reason, nothing switched, when the supervisor does not answer", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_SUPERVISOR_CHECK: "exit 1" }, "5");
    expect(run.status).toBe(7);
    expect(run.out).toContain("the supervisor did not answer");
    expect(run.out).toContain("nothing was changed");
    expect(run.out).not.toContain("KICKED");
    expect(readdirSync(runDir)).toEqual([]);
  });

  it("A: a kick that fails puts run/current back where it pointed, and says so", async () => {
    expect((await restart("5")).status).toBe(0); // current is the first commit
    const first = healthBuild;
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    commit("two");
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: "echo KICK-REFUSED; exit 1" }, "5");
    expect(run.status).toBe(7);
    expect(run.out).toContain("the kick failed");
    expect(run.out).toContain("run/current is back at");
    expect(readFileSync(join(runDir, "current", "BUILD"), "utf8").startsWith(first)).toBe(true);
  });

  it("B: the restart mark is left in the platform's default data directory when nothing names one", async () => {
    const data = join(home, HOST_OS === "Darwin" ? "Library/Application Support/onebrowser" : ".local/share/onebrowser");
    mkdirSync(data, { recursive: true });
    try {
      const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: `test -f "${data}/restarting" && echo MARKED-BEFORE-KICK` }, "5");
      expect(run.status).toBe(0);
      expect(run.out).toContain("MARKED-BEFORE-KICK");
    } finally {
      rmSync(join(home, HOST_OS === "Darwin" ? "Library" : ".local"), { recursive: true, force: true });
    }
  });

  it("stops with exit 8 when restart-safety stalls (--max-time), and does not take silence for quiet", async () => {
    safetyMode = "hang";
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CURL_MAX_TIME: "1" }, "5");
    expect(run.status).toBe(8);
    expect(run.out).toContain("restart-safety could not be read");
    expect(run.out).toContain("--force");
    expect(run.out).not.toContain("KICKED");
    expect(readdirSync(runDir)).toEqual([]);
  });

  it("stops with exit 8 on a server error from restart-safety too; --force restarts anyway", async () => {
    safetyMode = "error";
    const stopped = await restart("5");
    expect(stopped.status).toBe(8);
    expect(stopped.out).not.toContain("KICKED");
    const forced = await restart("--force", "5");
    expect(forced.out).toContain("restarting anyway (--force)");
    expect(forced.out).toContain("KICKED");
  });

  it("a daemon that is not running (connection refused) is still restarted, with no flag", async () => {
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise((done) => probe.close(done));
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_PORT: String(closedPort) }, "5");
    expect(run.out).toContain("KICKED");
    expect(run.status).toBe(4); // nothing answers health either, so it is not confirmed; it was restarted
  });

  it("looks at the daemon again after the export, and does not switch or kick if it became busy meanwhile", async () => {
    busyAfterAsks = 1;
    const run = await restart("0");
    expect(run.status).toBe(2);
    expect(run.out).toContain("busy again after the export");
    expect(run.out).not.toContain("KICKED");
    expect(existsSync(join(runDir, "current"))).toBe(false);
    expect(readdirSync(runDir).filter((name) => !name.startsWith("."))).toHaveLength(1); // the export, ready for the next try
  });

  it("does not take the same build answering at once for the new process: it has to have started after the kick", async () => {
    uptimeMode = "same";
    const stuck = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: KICK }, "5");
    expect(stuck.status).toBe(4);
    expect(stuck.out).toContain("as a new process");
    expect(stuck.out).not.toContain("running ");
    kicked = false;
    uptimeMode = "restarts";
    const ok = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: KICK }, "5");
    expect(ok.status).toBe(0);
    expect(ok.out).toContain(`running ${healthBuild}`);
  });

  it("a restart within a minute of the last: the new process, already older than the old one was, is still confirmed by when it started", async () => {
    uptimeMode = "before3"; // the old process had run 3 s; the kick below takes 4 s, so the new one is 4 s old at the first look
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: `${KICK}; sleep 4` }, "5");
    expect(run.status).toBe(0);
    expect(run.out).toContain(`running ${healthBuild}`);
  }, 30_000);

  it("stops before anything changes when package.json or the lockfile differ from the running build's", async () => {
    writeFileSync(join(tree, "package.json"), '{"dependencies":{}}\n');
    healthBuild = commit("deps one"); // what is running
    writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 2\n");
    commit("deps two");
    const run = await restart("5");
    expect(run.status).toBe(6);
    expect(run.out).toContain("differ between the running build");
    expect(run.out).toContain("nothing was changed");
    expect(run.out).not.toContain("KICKED");
    expect(readdirSync(runDir)).toEqual([]);
  });

  // The manager's ruling of 24 December (17:40Z): what decides which modules are installed is the lockfile and package.json without its `scripts` block, compared as JSON.
  const pkg = (o: object) => JSON.stringify(o, null, 2) + "\n";
  const BASE = { name: "x", dependencies: { a: "1.0.0" }, engines: { node: ">=24" }, packageManager: "pnpm@10.0.0", scripts: { test: "vitest run" } };
  const afterPackage = async (next: object, lock?: string) => {
    writeFileSync(join(tree, "package.json"), pkg(BASE));
    writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 1\n");
    healthBuild = commit("deps one");
    writeFileSync(join(tree, "package.json"), pkg(next));
    if (lock !== undefined) writeFileSync(join(tree, "pnpm-lock.yaml"), lock);
    commit("deps two");
    return restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CONFIRM_TRIES: "1" }, "5");
  };

  it("DC1: only the `scripts` block differs (a test command, a new script, a reordering of keys): the restart goes on", async () => {
    const run = await afterPackage({ ...BASE, scripts: { test: "ONEBROWSER_E2E_CHROME=1 vitest run", lint: "x" } });
    expect(run.out).toContain("KICKED");
    expect(run.out).not.toContain("differ between");
    const reordered = await afterPackage({ scripts: BASE.scripts, packageManager: BASE.packageManager, engines: BASE.engines, dependencies: BASE.dependencies, name: "x" });
    expect(reordered.out).not.toContain("differ between");
  }, 30_000);

  it("DC1: only the description or the version differs, which install nothing: the restart goes on; a dependency beside them still stops it", async () => {
    const words = { ...BASE, description: "another sentence", version: "0.2.0" };
    const run = await afterPackage(words);
    expect(run.out).toContain("KICKED");
    expect(run.out).not.toContain("differ between");
    const more = await afterPackage({ ...words, dependencies: { a: "1.0.1" } });
    expect(more.status).toBe(6);
    expect(more.out).not.toContain("KICKED");
  }, 30_000);

  it("DC2: a dependency differs: exit 6, nothing changed", async () => {
    const run = await afterPackage({ ...BASE, dependencies: { a: "1.0.1" } });
    expect(run.status).toBe(6);
    expect(run.out).toContain("differ between the running build");
    expect(run.out).not.toContain("KICKED");
    expect(readdirSync(runDir)).toEqual([]);
  });

  it("DC5: the installed packages are HEAD's already (scripts/go-live.mjs installs them first): the restart goes on, and says why", async () => {
    mkdirSync(join(tree, "node_modules", ".pnpm"), { recursive: true });
    writeFileSync(join(tree, ".gitignore"), "node_modules\n");
    writeFileSync(join(tree, "node_modules", ".pnpm", "lock.yaml"), "lock: 2\n");
    const run = await afterPackage({ ...BASE, dependencies: { a: "1.0.1" } }, "lock: 2\n");
    expect(run.out).toContain("the installed packages are HEAD's");
    expect(run.out).toContain("KICKED");
    writeFileSync(join(tree, "node_modules", ".pnpm", "lock.yaml"), "lock: 3\n");
    writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 4\n");
    commit("deps three");
    expect((await restart("5")).status).toBe(6);
  }, 30_000);

  it("DC3: the lockfile alone differs: exit 6", async () => {
    const run = await afterPackage(BASE, "lock: 2\n");
    expect(run.status).toBe(6);
    expect(run.out).toContain("pnpm-lock.yaml");
    expect(run.out).not.toContain("KICKED");
  });

  it("DC4: `engines` or `packageManager` differs: exit 6", async () => {
    const engines = await afterPackage({ ...BASE, engines: { node: ">=26" } });
    expect(engines.status).toBe(6);
    expect(engines.out).not.toContain("KICKED");
    const manager = await afterPackage({ ...BASE, packageManager: "pnpm@11.0.0" });
    expect(manager.status).toBe(6);
    expect(manager.out).not.toContain("KICKED");
  });

  it("DC5: a package.json that cannot be read as JSON in either commit stops, as before", async () => {
    writeFileSync(join(tree, "package.json"), pkg(BASE));
    healthBuild = commit("deps one");
    writeFileSync(join(tree, "package.json"), "{ not json\n");
    commit("deps two");
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CONFIRM_TRIES: "1" }, "5");
    expect(run.status).toBe(6);
    expect(run.out).toContain("could not be read as JSON");
    expect(run.out).not.toContain("KICKED");
  });

  it("restarts when the dependency files are the same in the running build and HEAD", async () => {
    writeFileSync(join(tree, "package.json"), '{"dependencies":{}}\n');
    healthBuild = commit("deps one");
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    commit("code only");
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CONFIRM_TRIES: "1" }, "5");
    expect(run.out).toContain("KICKED");
    expect(run.out).not.toContain("differ between");
  });
});

/**
 * 26 December 2026. Silence, a refused token and an unreadable answer are not a quiet daemon. --hung is for one known to hang: it restarts over
 * silence and nothing else.
 */
describe("an answer to the safety question that is not the daemon's own", () => {
  const stopped = async (says: string, ...args: string[]) => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CURL_MAX_TIME: "1" }, ...args, "5");
    expect(run.status, run.out).toBe(8);
    expect(run.out).toContain(says);
    expect(run.out).toContain("NOT restarting, nothing was changed");
    expect(run.out).not.toContain("KICKED");
    expect(run.out).not.toContain("QQMARKER");
    expect(run.out).not.toContain("test-token");
    expect(readdirSync(runDir)).toEqual([]);
  };

  it("says what stopped it: a refused token, another status, a cut connection", async () => {
    answer = '{"safe":true,"busy":[],"m":"QQMARKER"}';
    safetyMode = 401;
    await stopped("HTTP 401, the daemon refused the token");
    safetyMode = 503;
    await stopped("(HTTP 503)");
    safetyMode = "cut";
    await stopped("(curl exit ");
  });

  it("stops on a 200 that is not the expected JSON, rather than waiting it out as busy", async () => {
    for (const body of ["<html>QQMARKER</html>", "", '{"ok":true,"m":"QQMARKER"}', '{"safe":"true","busy":[]}', '{"safe":true}', "null"]) {
      answer = body;
      await stopped("the answer is not the expected JSON");
    }
  });

  it("names --hung for silence, and restarts a silent daemon only with it", async () => {
    safetyMode = "hang";
    await stopped("run again with --hung");
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CURL_MAX_TIME: "1" }, "--hung", "5");
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain("restarting it as hung (--hung)");
    expect(run.out).toContain("KICKED");
  });

  it("--hung restarts over nothing but silence, and a daemon that answers busy is still waited for", async () => {
    safetyMode = 401;
    await stopped("HTTP 401", "--hung");
    safetyMode = "ok";
    answer = '{"safe":false,"busy":["a turn"],"idle":[]}';
    const run = await restart("--hung", "0");
    expect(run.status, run.out).toBe(2);
    expect(run.out).not.toContain("KICKED");
  });

  it("takes a connection that was never made in time for a daemon that is not running", async () => {
    // A stand-in curl for the safety question alone: what curl says when it gives up before connecting. Everything else goes to the real one.
    const bin = mkdtempSync(join(tmpdir(), "safe-restart-curl-"));
    const real = execFileSync("sh", ["-c", "command -v curl"], { env: cleanEnv({}) }).toString().trim();
    writeFileSync(join(bin, "curl"), `#!/bin/sh\ncase "$*" in *restart-safety*) printf '\\n000 0.000000'; exit 28 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    try {
      const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, PATH: `${bin}:${process.env["PATH"]}` }, "5");
      expect(run.status, run.out).toBe(0);
      expect(run.out).toContain("KICKED");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

/** docs/new-token.md: the daemon makes a token when it starts and finds none, so the file is renamed by the restart itself, after the gate. */
describe("--new-token", () => {
  const folder = () => join(home, ".config/onebrowser");
  const file = () => join(folder(), "token");
  const kept = () => readdirSync(folder()).filter((name) => name.startsWith("token.old-"));
  const reset = () => {
    for (const name of kept()) rmSync(join(folder(), name));
    writeFileSync(file(), "test-token\n");
    chmodSync(file(), 0o600);
  };
  beforeEach(reset);
  afterAll(reset);

  /** What the daemon does as it starts, and a word on what it found. */
  const STARTS = `test -e "$HOME/.config/onebrowser/token" || { echo GONE-BEFORE-KICK; printf 'new-token\\n' > "$HOME/.config/onebrowser/token"; }`;
  const unchanged = () => {
    expect(readFileSync(file(), "utf8")).toBe("test-token\n");
    expect(kept()).toEqual([]);
  };

  it("sets the old file aside just before the kickstart, keeps it, and prints neither token", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: STARTS }, "--new-token", "5");
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain("GONE-BEFORE-KICK");
    expect(run.out.indexOf("quiet; tree clean; restarting")).toBeLessThan(run.out.indexOf("GONE-BEFORE-KICK"));
    expect(kept()).toHaveLength(1);
    expect(kept()[0]).toMatch(/^token\.old-\d{8}T\d{6}Z$/);
    expect(readFileSync(join(folder(), kept()[0]!), "utf8")).toBe("test-token\n");
    expect(statSync(join(folder(), kept()[0]!)).mode & 0o777).toBe(0o600);
    expect(readFileSync(file(), "utf8")).toBe("new-token\n");
    expect(run.out).toContain(kept()[0]);
    expect(run.out).toContain("the way back");
    expect(run.out).not.toMatch(/test-token|new-token\b(?!\.)/);
    expect(run.out).not.toContain(home);
  });

  it("leaves the token alone without the flag", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: STARTS }, "5");
    expect(run.status, run.out).toBe(0);
    expect(run.out).not.toContain("GONE-BEFORE-KICK");
    unchanged();
  });

  it("changes nothing when something stops the restart first: busy, a dirty tree, a refused token, a silent daemon", async () => {
    answer = '{"safe":false,"busy":["a turn"],"idle":[]}';
    expect((await restart("--new-token", "0")).status).toBe(2);
    unchanged();
    answer = '{"safe":true,"busy":[],"idle":[]}';
    safetyMode = 401;
    expect((await restart("--new-token", "5")).status).toBe(8);
    unchanged();
    safetyMode = "hang";
    expect((await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_CURL_MAX_TIME: "1" }, "--new-token", "5")).status).toBe(8);
    unchanged();
    safetyMode = "ok";
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    expect((await restart("--new-token", "5")).status).toBe(3);
    unchanged();
  });

  it("puts the file and run/current back when the restart command fails", async () => {
    expect((await restart("5")).status).toBe(0);
    const first = healthBuild;
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    git("add", "a.ts");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "two");
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: "false" }, "--new-token", "5");
    expect(run.status, run.out).toBe(7);
    expect(run.out).toContain("the token file was put back");
    expect(run.out).toContain("run/current is back at");
    expect(readFileSync(join(runDir, "current", "BUILD"), "utf8").startsWith(first)).toBe(true);
    unchanged();
  });

  it("does not put it back over a token the daemon has already made", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: `${STARTS}; false` }, "--new-token", "5");
    expect(run.status).toBe(7);
    expect(run.out).toContain("the daemon did start");
    expect(run.out).not.toContain("still running");
    expect(readFileSync(file(), "utf8")).toBe("new-token\n");
    expect(kept()).toHaveLength(1);
  });
});

/** scripts/go-live.mjs: the settings file goes in after the gate, with only the switch before it, and comes back out if nothing is started. */
describe("--config", () => {
  const folder = () => join(home, ".config/onebrowser");
  const live = () => join(folder(), "profiles.yaml");
  const next = () => join(folder(), "profiles.yaml.next-one");
  const kept = () => join(folder(), "kept-before");
  const reset = () => {
    for (const name of readdirSync(folder())) if (name !== "token") rmSync(join(folder(), name), { recursive: true, force: true });
  };
  beforeEach(() => {
    reset();
    writeFileSync(live(), "node: mini\n");
    writeFileSync(next(), "node: mini\nlaunchd_label: com.example.next\n");
  });
  afterAll(reset);
  const args = () => ["--config", next(), "--keep", kept()];
  const SEES = `cp "$HOME/.config/onebrowser/profiles.yaml" "$HOME/.config/onebrowser/seen-at-kick"`;

  it("puts the file in place for the restart, keeps the one before, and says where", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: SEES }, ...args(), "5");
    expect(run.status, run.out).toBe(0);
    expect(readFileSync(join(folder(), "seen-at-kick"), "utf8")).toContain("com.example.next");
    expect(readFileSync(live(), "utf8")).toBe(readFileSync(next(), "utf8"));
    expect(readFileSync(kept(), "utf8")).toBe("node: mini\n");
    expect(statSync(live()).mode & 0o777).toBe(0o600);
    expect(statSync(kept()).mode & 0o777).toBe(0o600);
    expect(run.out).toContain("kept-before");
  });

  it("names the kept file by the time where --keep is not given", async () => {
    const run = await restart("--config", next(), "5");
    expect(run.status, run.out).toBe(0);
    expect(readdirSync(folder()).filter((name) => /^profiles\.yaml\.before-\d{8}T\d{6}Z$/.test(name))).toHaveLength(1);
  });

  it("leaves the live file alone while the daemon is busy, and when anything else stops the restart first", async () => {
    answer = '{"safe":false,"busy":["a turn"],"idle":[]}';
    expect((await restart(...args(), "0")).status).toBe(2);
    safetyMode = 401;
    answer = '{"safe":true,"busy":[],"idle":[]}';
    expect((await restart(...args(), "5")).status).toBe(8);
    safetyMode = "ok";
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    expect((await restart(...args(), "5")).status).toBe(3);
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
    expect(existsSync(kept())).toBe(false);
  });

  it("puts the file back when the restart command fails", async () => {
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: "false" }, ...args(), "5");
    expect(run.status, run.out).toBe(7);
    expect(run.out).toContain("the settings file was put back");
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
  });

  it("never writes over a kept file", async () => {
    writeFileSync(kept(), "older\n");
    const run = await restart(...args(), "5");
    expect(run.status, run.out).toBe(9);
    expect(run.out).not.toContain("KICKED");
    expect(readFileSync(kept(), "utf8")).toBe("older\n");
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
  });

  it("switches back where the file cannot be kept: run/current moves first and the settings second, never the old build with new lines", async () => {
    expect((await restart("5")).status).toBe(0);
    const before = readlinkSync(join(runDir, "current"));
    writeFileSync(join(tree, "a.ts"), "export const a = 2;\n");
    git("add", "a.ts");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "two");
    const run = await restart("--config", next(), "--keep", join(folder(), "no-such-folder", "kept"), "5");
    expect(run.status, run.out).toBe(9);
    expect(run.out).not.toContain("KICKED\n");
    expect(readlinkSync(join(runDir, "current"))).toBe(before);
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
  });

  it("changes nothing where the file to put is not there, or a flag has no path", async () => {
    expect((await restart("--config", join(folder(), "none"), "5")).status).toBe(5);
    expect((await restart("--config")).status).toBe(5);
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
  });

  it("does not put it over a live file written after it was: the change there would be lost", async () => {
    utimesSync(live(), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    const run = await restart(...args(), "5");
    expect(run.status, run.out).toBe(9);
    expect(run.out).toContain("was written after the one that was to take its place");
    expect(run.out).not.toContain("KICKED");
    expect(readFileSync(live(), "utf8")).toBe("node: mini\n");
    expect(existsSync(kept())).toBe(false);
  });

  it("gives a file it puts back the time it had", async () => {
    const then = new Date(Date.now() - 3_600_000);
    utimesSync(live(), then, then);
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: "false" }, ...args(), "5");
    expect(run.status, run.out).toBe(7);
    expect(Math.abs(statSync(live()).mtimeMs - then.getTime())).toBeLessThan(1000);
  });

  it("in a test, writes only inside the temporary folder", async () => {
    const run = await restart("--config", next(), "--keep", "/nowhere/kept", "5");
    expect(run.status).toBe(70);
    expect(run.out).not.toContain("KICKED");
  });

  it("is not cut off between the switch and the restart by a Ctrl-C", async () => {
    // The stand-in signals the script itself while it is being asked to restart.
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, ONEBROWSER_KICKSTART: `kill -INT $$; kill -HUP $$; echo WENT-ON` }, ...args(), "5");
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain("WENT-ON");
  });
});

/**
 * The seat runner's host-only pasteboard helper (card r1, plan d34cfbb): the restart builds tools/pasteboard when its
 * binary is missing or older than its source, before the quiet wait, and a build that cannot happen is said and does
 * not stop the restart. A fake swiftc on PATH stands in for the compiler.
 */
describe.skipIf(process.platform !== "darwin")("the pasteboard helper on a restart (macOS only: the Swift helper is a Mac seat's)", () => {
  function withHelperSource(): void {
    mkdirSync(join(tree, "tools/pasteboard"), { recursive: true });
    writeFileSync(join(tree, "tools/pasteboard/pasteboard.swift"), "// source\n");
    writeFileSync(join(tree, ".gitignore"), "tools/pasteboard/pasteboard\n");
    git("add", ".gitignore", "tools/pasteboard/pasteboard.swift");
    git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", "helper");
    healthBuild = execFileSync("git", ["-C", tree, "rev-parse", "--short=7", "HEAD"], { env: cleanEnv({}) }).toString().trim();
  }
  function fakeSwiftc(): string {
    const bin = mkdtempSync(join(tmpdir(), "safe-restart-bin-"));
    // `swiftc -O -o <out> <src>`: writes <out>, executable.
    writeFileSync(join(bin, "swiftc"), '#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf "#!/bin/sh\\n" > "$2"; chmod +x "$2"\n', { mode: 0o755 });
    return bin;
  }

  it("builds a missing helper before the quiet wait, and the tree stays clean", async () => {
    withHelperSource();
    const bin = fakeSwiftc();
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, PATH: `${bin}:${process.env["PATH"]}` }, "5");
    expect(run.status).toBe(0);
    expect(run.out).toContain("built tools/pasteboard/pasteboard");
    expect(run.out.indexOf("built tools/pasteboard")).toBeLessThan(run.out.indexOf("quiet; tree clean; restarting"));
    expect(readdirSync(join(tree, "tools/pasteboard"))).toContain("pasteboard");
  });

  it("does not rebuild a helper newer than its source", async () => {
    withHelperSource();
    const bin = fakeSwiftc();
    await restartWith({ ONEBROWSER_RUN_DIR: runDir, PATH: `${bin}:${process.env["PATH"]}` }, "5");
    const again = await restartWith({ ONEBROWSER_RUN_DIR: runDir, PATH: `${bin}:${process.env["PATH"]}` }, "5");
    expect(again.out).not.toContain("built tools/pasteboard");
    expect(again.out).toContain("KICKED");
  });

  it("says when the build fails, and restarts anyway", async () => {
    withHelperSource();
    const bin = mkdtempSync(join(tmpdir(), "safe-restart-bin-"));
    writeFileSync(join(bin, "swiftc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const run = await restartWith({ ONEBROWSER_RUN_DIR: runDir, PATH: `${bin}:${process.env["PATH"]}` }, "5");
    expect(run.status).toBe(0);
    expect(run.out).toContain("WARNING: could not build tools/pasteboard");
    expect(run.out).toContain("KICKED");
  });
});
