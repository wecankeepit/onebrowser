/**
 * The LaunchAgent is rendered here and linted by the same tool launchd would
 * choke on, so a template that cannot parse fails in CI rather than as a
 * silently absent agent on the mini.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** The plist is checked with macOS's own `plutil` (card L0b): a test that needs it runs on a Mac and is skipped elsewhere; the rest run on both. */
const macOnly = it.skipIf(process.platform !== "darwin");
import {
  agentPath,
  DEFAULT_PATH,
  PlistRenderError,
  renderPlist,
  RUN_DIR,
  TEMPLATE_PATH,
} from "../src/launchd/plist.ts";
import { launchdLabel, LOG_DIR } from "../src/paths.ts";
import { scriptEnv } from "./script-env.ts";

const NODE = "/opt/homebrew/bin/node";
let scratch: string | null = null;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

/** Write the rendered plist somewhere and run the linter macOS itself uses. */
function lint(plist: string): void {
  scratch = mkdtempSync(join(tmpdir(), "onebrowser-plist-"));
  const file = join(scratch, "agent.plist");
  writeFileSync(file, plist);
  execFileSync("/usr/bin/plutil", ["-lint", file], { stdio: "pipe" });
}

describe("the checked-in template", () => {
  it("is a template and not a loadable agent", () => {
    const template = readFileSync(TEMPLATE_PATH, "utf8");
    expect(template).toContain("{{NODE}}");
    expect(template).toContain("{{REPO}}");
    expect(template).toContain("{{RUN_FROM}}");
  });
});

describe("rendering", () => {
  macOnly("produces a plist that plutil accepts", () => {
    expect(() => lint(renderPlist({ node: NODE }))).not.toThrow();
  });

  it("names node absolutely, because launchd has almost no PATH", () => {
    const plist = renderPlist({ node: NODE });
    expect(plist).toContain(`<string>${NODE}</string>`);
    expect(plist).toContain(`<string>${RUN_DIR}/current/src/main.ts</string>`);
    expect(plist).toContain(`<string>${DEFAULT_PATH}</string>`);
  });

  it("carries the supervision settings the plan asks for", () => {
    const plist = renderPlist({ node: NODE });
    expect(plist).toContain(`<string>${launchdLabel()}</string>`);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
    expect(plist).toContain(`<string>${LOG_DIR}/daemon.log</string>`);
    expect(plist).toContain(`<string>${LOG_DIR}/daemon.err.log</string>`);
  });

  it("loads only in a GUI session, since a headed profile needs a screen", () => {
    expect(renderPlist({ node: NODE })).toContain("<string>Aqua</string>");
  });

  macOnly("parses back with the values it was given", () => {
    scratch = mkdtempSync(join(tmpdir(), "onebrowser-plist-"));
    const file = join(scratch, "agent.plist");
    writeFileSync(file, renderPlist({ node: NODE, repo: "/tmp/repo", logDir: "/tmp/logs" }));
    const json = JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]).toString(),
    );
    expect(json.ProgramArguments).toEqual([NODE, `${RUN_DIR}/current/src/main.ts`]);
    expect(json.WorkingDirectory).toBe(`${RUN_DIR}/current`);
    expect(json.EnvironmentVariables.ONEBROWSER_REPO).toBe("/tmp/repo");
    expect(json.StandardOutPath).toBe("/tmp/logs/daemon.log");
    expect(json.KeepAlive).toBe(true);
    expect(json.ThrottleInterval).toBe(10);
  });

  /**
   * 4 October 2026: a restart loaded another session's uncommitted edits, because
   * the agent ran the working tree. By default it runs a snapshot of a commit;
   * the repository form remains, rendered on purpose, as the rollback.
   */
  macOnly("runs a snapshot, run/current, and tells it where the repository is for .env", () => {
    const json = parsed(renderPlist({ node: NODE, repo: "/tmp/repo", runDir: "/tmp/data/run" }));
    expect(json.ProgramArguments).toEqual([NODE, "/tmp/data/run/current/src/main.ts"]);
    expect(json.WorkingDirectory).toBe("/tmp/data/run/current");
    expect(json.EnvironmentVariables.ONEBROWSER_REPO).toBe("/tmp/repo");
  });

  macOnly("runs the repository only in the repo form, for a rollback", () => {
    const json = parsed(renderPlist({ node: NODE, repo: "/tmp/repo", runFrom: "repo" }));
    expect(json.ProgramArguments).toEqual([NODE, "/tmp/repo/src/main.ts"]);
    expect(json.WorkingDirectory).toBe("/tmp/repo");
  });

  macOnly("puts the snapshot under the data directory, where a path with a space still renders", () => {
    expect(RUN_DIR.endsWith("/Library/Application Support/onebrowser/run")).toBe(true);
    expect(() => lint(renderPlist({ node: NODE }))).not.toThrow();
  });
});

function parsed(plist: string): {
  ProgramArguments: string[];
  WorkingDirectory: string;
  EnvironmentVariables: Record<string, string>;
} {
  scratch = mkdtempSync(join(tmpdir(), "onebrowser-plist-"));
  const file = join(scratch, "agent.plist");
  writeFileSync(file, plist);
  return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]).toString());
}

/** 30 October 2026: the data and caches on /Volumes/APFS1TB, the agent behind the mount guard, rendered not hand-edited. */
describe("the moved directories and the mount guard", () => {
  const moved = {
    node: NODE,
    dataDir: "/Volumes/APFS1TB/mini/appdata/onebrowser",
    cacheDir: "/Volumes/APFS1TB/mini/cache/onebrowser",
    waitForVolume: { script: "/Users/examplefamily/bin/wait-for-volume.sh", volume: "/Volumes/APFS1TB" },
  };

  macOnly("adds nothing by default", () => {
    const json = parsed(renderPlist({ node: NODE }));
    expect(json.ProgramArguments).toEqual([NODE, `${RUN_DIR}/current/src/main.ts`]);
    expect(Object.keys(json.EnvironmentVariables).sort()).toEqual(["HOME", "ONEBROWSER_REPO", "PATH"]);
  });

  macOnly("waits for the volume, runs the snapshot under the moved data directory, names both directories, and keeps the logs where they were", () => {
    const plist = renderPlist(moved);
    expect(() => lint(plist)).not.toThrow();
    const json = parsed(plist) as ReturnType<typeof parsed> & { StandardOutPath: string; StandardErrorPath: string };
    expect(json.ProgramArguments).toEqual([
      "/Users/examplefamily/bin/wait-for-volume.sh",
      "/Volumes/APFS1TB",
      NODE,
      "/Volumes/APFS1TB/mini/appdata/onebrowser/run/current/src/main.ts",
    ]);
    expect(json.WorkingDirectory).toBe("/Volumes/APFS1TB/mini/appdata/onebrowser/run/current");
    expect(json.EnvironmentVariables).toMatchObject({ ONEBROWSER_DATA_DIR: moved.dataDir, ONEBROWSER_CACHE_DIR: moved.cacheDir });
    // launchd opens the logs before the guard runs: they stay on the internal disk.
    expect(json.StandardOutPath).toBe(`${LOG_DIR}/daemon.log`);
    expect(json.StandardErrorPath).toBe(`${LOG_DIR}/daemon.err.log`);
  });

  macOnly("renders each part on its own", () => {
    const json = parsed(renderPlist({ node: NODE, cacheDir: "/Users/x/cache" }));
    expect(json.ProgramArguments[0]).toBe(NODE);
    expect(json.EnvironmentVariables["ONEBROWSER_CACHE_DIR"]).toBe("/Users/x/cache");
    expect(json.EnvironmentVariables["ONEBROWSER_DATA_DIR"]).toBeUndefined();
  });

  it("refuses a directory on a volume without the guard, and a relative or marked-up path", () => {
    expect(() => renderPlist({ node: NODE, dataDir: moved.dataDir })).toThrow(/on a volume .* no wait-for-volume guard/);
    expect(() => renderPlist({ node: NODE, cacheDir: "mini/cache" })).toThrow(/must be an absolute path/);
    expect(() => renderPlist({ ...moved, waitForVolume: { script: "/x/<y>", volume: "/Volumes/APFS1TB" } })).toThrow(/without XML markup/);
  });

  it("is what install.sh renders from the environment, and refuses a guard that is not there", () => {
    scratch = mkdtempSync(join(tmpdir(), "onebrowser-plist-"));
    const script = join(scratch, "wait-for-volume.sh");
    writeFileSync(script, "#!/bin/sh\n");
    // HOME is this process's own: the rendered plist names it, and the expectation below is rendered here.
    const env = { ...scriptEnv({ HOME: homedir() }), ONEBROWSER_DATA_DIR: moved.dataDir, ONEBROWSER_CACHE_DIR: moved.cacheDir, ONEBROWSER_WAIT_FOR_VOLUME: "/Volumes/APFS1TB", ONEBROWSER_WAIT_SCRIPT: script };
    const out = execFileSync(process.execPath, ["scripts/render-plist.mjs", NODE], { env }).toString();
    expect(out).toBe(renderPlist({ ...moved, waitForVolume: { script, volume: "/Volumes/APFS1TB" } }));
    let failed: { status?: number; stderr?: Buffer } = {};
    try {
      execFileSync(process.execPath, ["scripts/render-plist.mjs", NODE], { env: { ...env, ONEBROWSER_WAIT_SCRIPT: join(scratch, "absent.sh") }, stdio: "pipe" });
    } catch (error) {
      failed = error as typeof failed;
    }
    expect(failed.status).toBe(2);
    expect(failed.stderr?.toString()).toContain("is not there");
  });
});

describe("refusing to render something broken", () => {
  it("refuses an empty value rather than emitting an agent that cannot start", () => {
    expect(() => renderPlist({ node: "" })).toThrow(PlistRenderError);
  });

  it("refuses a path carrying XML markup", () => {
    // A path with an ampersand would make a plist that does not parse, and the
    // symptom would be an agent that quietly never runs.
    expect(() => renderPlist({ node: NODE, repo: "/tmp/a&b" })).toThrow(/XML markup/);
  });

  it("refuses to leave a placeholder behind", () => {
    expect(() => renderPlist({ node: NODE }, "<plist>{{UNKNOWN}}</plist>")).toThrow(
      /\{\{UNKNOWN\}\}/,
    );
  });
});

describe("where it would go", () => {
  it("is the user's LaunchAgents directory, which nothing here writes to", () => {
    expect(agentPath("/Users/someone")).toBe(
      `/Users/someone/Library/LaunchAgents/${launchdLabel("/Users/someone")}.plist`,
    );
  });
});
