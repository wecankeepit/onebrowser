/**
 * Card SG: the guard under test (src/spawn-guard.ts). Nothing here starts a real program: every "real" file is a symlink in the temporary folder to /bin/sh, which the guard refuses by
 * what the file resolves to; every stand-in is a script in the temporary folder.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { firstFound, guardedExecFile, guardedSpawn, guardMarksEvent, guardMarksSet, refuseRealProgram, underTest } from "../src/spawn-guard.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const NAMES = ["claude", "codex", "hermes", "agy", "Google Chrome", "security", "secret-tool", "gog", "wl-copy", "pbpaste", "firebase", "tailscale", "osascript", "launchctl", "systemctl", "xdg-open", "open", "env", "sh", "bash", "systemd-run", "yt-dlp", "a-name-nobody-listed"];

function fresh(): { dir: string; real: string; standIn: string } {
  const dir = mkdtempSync(join(tmpdir(), "sg-"));
  made.push(dir);
  const real = join(dir, "real");
  const standIn = join(dir, "stand-in");
  mkdirSync(real);
  mkdirSync(standIn);
  for (const name of NAMES) {
    symlinkSync("/bin/sh", join(real, name)); // looks like the thing, is a system file outside the temporary folder
    writeFileSync(join(standIn, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  return { dir, real, standIn };
}

const withEnv = (vars: Record<string, string | undefined>, run: () => void): void => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

describe("under test a guarded runner starts only a stand-in or a system tool on the short list (card SG)", () => {
  it("refuses everything that is not a stand-in, named or not, and allows the same names as stand-ins", () => {
    const { real, standIn } = fresh();
    for (const name of NAMES) {
      expect(() => refuseRealProgram(join(real, name)), name).toThrow(/tried to start .* for real/);
      expect(() => refuseRealProgram(join(standIn, name)), name).not.toThrow();
    }
    expect(() => guardedSpawn(join(real, "claude"), [])).toThrow(/hand it a stand-in/);
  });

  it("refuses `shell: true` for anything, a stand-in too", () => {
    const { standIn } = fresh();
    expect(() => refuseRealProgram(join(standIn, "open"), { shell: true })).toThrow(/shell: true/);
    expect(() => guardedSpawn(join(standIn, "open"), [], { shell: true })).toThrow(/shell: true/);
  });

  it("lets a system tool on the short list start, only where its name and the file it really is both stand on it", () => {
    const { real } = fresh();
    const ps = firstFound("ps", { env: { PATH: "/bin:/usr/bin" } });
    if (ps !== null) {
      expect(() => refuseRealProgram("ps", { env: { PATH: "/bin:/usr/bin" } })).not.toThrow();
      symlinkSync(ps, join(real, "ps-under-another-name"));
      expect(() => refuseRealProgram(join(real, "ps-under-another-name"))).toThrow(/for real/); // a link under another name is judged by its name
    }
    symlinkSync("/bin/sh", join(real, "ps")); // named like a listed tool, is a shell
    expect(() => refuseRealProgram(join(real, "ps"))).toThrow(/really/);
    expect(() => refuseRealProgram("sh", { env: { PATH: "/bin:/usr/bin" } })).toThrow(/for real/); // the shell is not on the list: `sh -c` is refused
  });

  it("lets `footprint` look at this process or a child the guard's runner started, with the one pid argument, and nothing else: another pid, more arguments, none", () => {
    if (firstFound("footprint", { env: { PATH: "/usr/bin" } }) === null) return; // only a Mac has the tool
    const env = { PATH: "/usr/bin" };
    expect(() => refuseRealProgram("/usr/bin/footprint", { env }, [String(process.pid)])).not.toThrow();
    expect(() => refuseRealProgram("/usr/bin/footprint", { env }, ["1"])).toThrow(/not this process or a child it started/); // a foreign pid
    expect(() => refuseRealProgram("/usr/bin/footprint", { env }, [String(process.pid), "-v"])).toThrow(/for real|footprint/);
    expect(() => refuseRealProgram("/usr/bin/footprint", { env }, ["-all"])).toThrow(/footprint/);
    expect(() => refuseRealProgram("/usr/bin/footprint", { env }, [])).toThrow(/footprint/);
    // A child the guard's own spawn started is one of ours (a stand-in script that only waits).
    const dir = mkdtempSync(join(tmpdir(), "sg-fp-"));
    made.push(dir);
    const idle = join(dir, "idle");
    writeFileSync(idle, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    const child = guardedSpawn(idle, [], { stdio: "ignore" });
    try {
      expect(() => refuseRealProgram("/usr/bin/footprint", { env }, [String(child.pid)])).not.toThrow();
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("starts our own node only on a script of the repository or of the temporary folder, never inline", () => {
    const { dir, standIn } = fresh();
    const inRepo = fileURLToPath(new URL("../scripts/program-turn.mjs", import.meta.url));
    const mine = join(dir, "mine.mjs");
    writeFileSync(mine, "");
    expect(() => refuseRealProgram(process.execPath, {}, [inRepo])).not.toThrow();
    expect(() => refuseRealProgram(process.execPath, {}, ["--no-warnings", "--import", mine, inRepo])).not.toThrow(); // flags and their values are skipped
    expect(() => refuseRealProgram(process.execPath, {}, [mine])).not.toThrow();
    expect(() => refuseRealProgram(process.execPath, {}, ["/etc/hosts"])).toThrow(/not in the repository/);
    expect(() => refuseRealProgram(process.execPath, {}, ["-e", "1"])).toThrow(/inline/);
    expect(() => refuseRealProgram(process.execPath, {}, [])).toThrow(/no script/);
  });

  it("refuses node on a script of the repository when the call's own environment carries no test mark: the child would run its own starts unguarded", () => {
    const { dir } = fresh();
    const inRepo = fileURLToPath(new URL("../scripts/program-turn.mjs", import.meta.url));
    const mine = join(dir, "mine.mjs");
    writeFileSync(mine, "");
    expect(() => refuseRealProgram(process.execPath, { env: { PATH: "/usr/bin" } }, [inRepo])).toThrow(/no test mark/);
    expect(() => refuseRealProgram(process.execPath, { env: { PATH: "/usr/bin", ONEBROWSER_UNDER_TEST: "" } }, [inRepo])).toThrow(/no test mark/); // empty is off
    expect(() => refuseRealProgram(process.execPath, { env: { PATH: "/usr/bin", ONEBROWSER_UNDER_TEST: "1" } }, [inRepo])).not.toThrow();
    expect(() => refuseRealProgram(process.execPath, { env: { PATH: "/usr/bin", VITEST: "true" } }, [inRepo])).not.toThrow();
    expect(() => refuseRealProgram(process.execPath, {}, [inRepo])).not.toThrow(); // no env of its own: the child has ours, which carries the mark
    expect(() => refuseRealProgram(process.execPath, { env: { PATH: "/usr/bin" } }, [mine])).not.toThrow(); // a script of the temporary folder is a stand-in
  });

  it("starts git: reading anywhere, changing only in a folder of the test's own in the temporary folder, an address only as an explicit local path in it", () => {
    const git = firstFound("git", { env: { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin" } });
    if (git === null) return;
    const env = { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin" };
    const g = mkdtempSync(join(tmpdir(), "sg-git-"));
    made.push(g);
    const bare = join(g, "bare.git");
    const repo = fileURLToPath(new URL("../", import.meta.url));
    const ok = (args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) => expect(() => refuseRealProgram("git", { env, cwd: g, ...opts }, args), args.join(" ")).not.toThrow();
    const no = (args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) => expect(() => refuseRealProgram("git", { env, cwd: g, ...opts }, args), args.join(" ")).toThrow(/for real/);
    for (const args of [["rev-parse", "HEAD"], ["ls-files"], ["status"], ["log", "-1"], ["--version"], ["init", "-q"], ["-C", g, "-c", "user.name=t", "commit", "-q", "-m", "m"], ["add", "--", "x"], ["checkout", "--quiet", "-B", "main"], ["stash"], ["remote", "add", "origin", "https://example.com/x.git"],
      ["push", bare, "HEAD"], ["push", `file://${bare}`, "HEAD"], ["clone", bare], ["clone", `file://${bare}`, join(g, "c")], ["clone", "--depth", "1", "--branch", "main", bare, join(g, "c")], ["fetch", "-q", bare], ["pull", "--rebase", `file://${bare}`, "main"], ["ls-remote", "--heads", bare]]) ok(args);
    // Reading is allowed wherever the folder is, the repository itself included (no cwd: the process's own).
    for (const args of [["rev-parse", "HEAD"], ["ls-files", "--error-unmatch", "x"], ["log", "-1"], ["diff"], ["status"]]) {
      expect(() => refuseRealProgram("git", { env }, args), args.join(" ")).not.toThrow();
      expect(() => refuseRealProgram("git", { env, cwd: repo }, args), args.join(" ")).not.toThrow();
    }
    // Changing is refused where the folder is the repository, its own worktree, the process's own (no cwd), or anywhere outside the temporary folder.
    for (const args of [["commit", "-m", "m"], ["reset", "--hard"], ["clean", "-fd"], ["stash"], ["checkout", "main"], ["worktree", "add", "x"], ["add", "-A"], ["config", "user.name", "t"], ["branch", "x"], ["tag", "x"], ["init"]]) {
      no(args, { cwd: repo });
      expect(() => refuseRealProgram("git", { env }, args), `${args.join(" ")} with no cwd`).toThrow(/for real/);
      no(args, { cwd: "/var/empty" });
    }
    // `-C`, `--git-dir` and `--work-tree` name the folder that is changed.
    no(["-C", repo, "commit", "-m", "m"]);
    no(["--git-dir", join(repo, ".git"), "reset", "--hard"]);
    no([`--work-tree=${repo}`, "checkout", "."]);
    no(["-C", "/var/empty", "add", "x"]);
    ok(["-C", g, "add", "x"], { cwd: repo });
    // `init <dir>` and `worktree add <path>` name places of their own.
    no(["init", repo]);
    no(["worktree", "add", join(repo, "wt")]);
    ok(["init", join(g, "new")]);
    // A push goes only to a folder in the temporary folder; a clone only into one.
    no(["push", join(repo, ".git"), "HEAD"]);
    no(["push", "/var/empty/x.git", "HEAD"]);
    no(["clone", bare, join(repo, "copy")]);
    no(["clone", bare, "/var/empty/copy"]);
    no(["pull", bare, "main"], { cwd: repo });
    no(["fetch", bare], { cwd: repo });
    // Network, by an address or a remote's name or an option that reaches a remote another way.
    for (const args of [["push", "https://example.com/x.git", "HEAD"], ["push", "git@example.com:x/y.git"], ["clone", "https://example.com/x"], ["ls-remote", "ssh://example.com/x"], ["fetch", "https://example.com/x"],
      ["push", "origin", "HEAD:refs/heads/main"], ["fetch", "origin"], ["pull", "--rebase", "origin", "main"], ["pull"], ["fetch"], ["push"], ["fetch", "--all"], ["fetch", "--multiple", "a", "b"], ["push", "--repo=https://example.com/x.git"], ["push", "--repo", "https://example.com/x.git", bare],
      ["fetch", "--recurse-submodules", bare], ["clone", "-u", "touch x", bare], ["fetch", "--upload-pack=touch x", bare], ["clone", bare, "--config", "remote.origin.url=https://example.com/x"]]) no(args);
    // What is not on any list: a subcommand that fetches or reaches out under another name, and `help`.
    for (const args of [["remote", "update"], ["remote", "show", "origin"], ["remote"], ["submodule", "update", "--init"], ["archive", "--remote=https://example.com/x", "HEAD"], ["bundle", "unbundle", "x"], ["daemon"], ["gc"], ["maintenance", "run"], ["lfs", "pull"], ["help"], [], ["-C", g]]) no(args);
    // `--global`, `--system` and `--file` anywhere.
    for (const args of [["config", "--global", "user.name", "t"], ["config", "--system", "x", "y"], ["config", "--file", "/x", "a", "b"], ["rev-parse", "--global"]]) no(args);
    // A `-c` that rewrites an address, runs a program or opens a connection, and the environment variables that do the same: in the call's env, and in the process's where the call gives none.
    for (const key of ["url.https://example.com/.insteadOf=/some/local", "remote.origin.pushurl=https://example.com/x", "core.sshCommand=touch x", "core.fsmonitor=touch x", "http.proxy=http://x", "credential.helper=!touch x", "protocol.ext.allow=always", "alias.push=!touch x"]) no(["-c", key, "push", bare]);
    for (const name of ["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_SSH_COMMAND", "GIT_ASKPASS", "GIT_EXEC_PATH"]) {
      no(["rev-parse", "HEAD"], { env: { ...env, [name]: "1" } });
      withEnv({ [name]: "1" }, () => expect(() => refuseRealProgram("git", { cwd: g }, ["rev-parse", "HEAD"]), `${name} in the process's own`).toThrow(/for real/));
    }
    no(["--exec-path=/x", "rev-parse"]);
    no(["--config-env=url.x.insteadOf=Y", "rev-parse"]);
  });

  it("judges the one file that would start, by the PATH the call would use: the first executable one decides", () => {
    const { dir, real, standIn } = fresh();
    expect(() => refuseRealProgram("claude", { env: { PATH: `${standIn}:${real}` } })).not.toThrow(); // Node starts the stand-in
    expect(() => refuseRealProgram("claude", { env: { PATH: `${real}:${standIn}` } })).toThrow(/for real/);
    expect(() => refuseRealProgram("claude", { env: { PATH: standIn } })).not.toThrow(); // the process's own PATH is never looked at when an env is given
    expect(() => refuseRealProgram("sg-no-such-tool-xyz", { env: {} })).not.toThrow(); // nothing found: the spawn fails by itself
    expect(() => refuseRealProgram("claude", { env: { PATH: join(dir, "nowhere") } })).not.toThrow();
    expect(firstFound("claude", { env: { PATH: `${join(dir, "nowhere")}:${standIn}` } })).toBe(join(standIn, "claude"));
    expect(() => refuseRealProgram("./claude", { cwd: real })).toThrow(/for real/); // a relative path is taken from the call's cwd
    expect(() => refuseRealProgram("./claude", { cwd: standIn })).not.toThrow();
  });

  it("reads an empty PATH entry, and a relative one, as the folder the call runs in", () => {
    const { dir, real, standIn } = fresh();
    // A folder of the test's own with nothing in it, in place of `/usr/bin` and `/bin`: a machine with a real `claude` there (linuxbox has one) must not decide the case.
    const empty = join(dir, "empty");
    mkdirSync(empty);
    expect(firstFound("claude", { env: { PATH: `:${empty}` }, cwd: standIn })).toBe(join(standIn, "claude"));
    expect(firstFound("claude", { env: { PATH: `${empty}::${empty}` }, cwd: real })).toBe(join(real, "claude"));
    expect(firstFound("claude", { env: { PATH: "." }, cwd: real })).toBe(join(real, "claude"));
    expect(() => refuseRealProgram("claude", { env: { PATH: `:${empty}` }, cwd: real })).toThrow(/for real/);
    expect(() => refuseRealProgram("claude", { env: { PATH: `${empty}::${empty}` }, cwd: standIn })).not.toThrow();
  });

  it("with no PATH, an env without one or a process without one, the system's own `/usr/bin:/bin` is searched and judged", () => {
    expect(firstFound("sh", { env: {} })).not.toBeNull();
    expect(() => refuseRealProgram("sh", { env: {} })).toThrow(/for real/);
    withEnv({ PATH: undefined }, () => {
      expect(() => refuseRealProgram("sh")).toThrow(/for real/);
    });
  });

  it("is on where VITEST or ONEBROWSER_UNDER_TEST is set and not empty, and off where neither is; an empty mark is off", () => {
    const { real } = fresh();
    withEnv({ VITEST: undefined, ONEBROWSER_UNDER_TEST: undefined }, () => {
      expect(underTest()).toBe(false);
      expect(() => refuseRealProgram(join(real, "claude"))).not.toThrow(); // neither: exactly Node's own
      expect(guardMarksSet()).toEqual([]);
    });
    withEnv({ VITEST: "", ONEBROWSER_UNDER_TEST: "" }, () => {
      expect(underTest()).toBe(false);
      expect(() => refuseRealProgram(join(real, "claude"))).not.toThrow();
      expect(guardMarksSet()).toEqual(["VITEST", "ONEBROWSER_UNDER_TEST"]); // set though empty: the daemon says so at its start
      const said = guardMarksEvent();
      expect(said?.type).toBe("guard.marks_set");
      expect(said?.msg).toMatch(/set but empty/);
      expect(said?.msg).toMatch(/OFF/);
      expect(said?.msg).not.toMatch(/guard is ON/); // an empty mark is off, and the words say so
    });
    withEnv({ VITEST: "1", ONEBROWSER_UNDER_TEST: "" }, () => {
      const said = guardMarksEvent();
      expect(said?.msg).toMatch(/VITEST is set in this daemon's environment: the spawn guard is ON/);
      expect(said?.msg).toMatch(/ONEBROWSER_UNDER_TEST is set but empty: an empty mark is off/);
    });
    withEnv({ VITEST: undefined, ONEBROWSER_UNDER_TEST: undefined }, () => expect(guardMarksEvent()).toBeNull());
    withEnv({ VITEST: undefined, ONEBROWSER_UNDER_TEST: "1" }, () => {
      expect(underTest()).toBe(true);
      expect(() => refuseRealProgram(join(real, "claude"))).toThrow(/for real/);
    });
  });

  it("lets a real Chrome through only under the e2e switch, with a profile folder inside the temporary folder", () => {
    const { dir, real } = fresh();
    const profile = join(dir, "profile");
    const args = [`--user-data-dir=${profile}`, "about:blank"];
    withEnv({ ONEBROWSER_E2E_CHROME: undefined }, () => expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, args)).toThrow(/for real/));
    withEnv({ ONEBROWSER_E2E_CHROME: "1" }, () => {
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, args)).not.toThrow();
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, ["--user-data-dir=/var/empty/profile"])).toThrow(/for real/); // a profile outside the temporary folder
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, ["about:blank"])).toThrow(/for real/); // no profile named
      expect(() => refuseRealProgram(join(real, "open"), {}, ["-g", "-n", "-a", "/Applications/Google Chrome.app", "--args", ...args])).not.toThrow();
      expect(() => refuseRealProgram(join(real, "open"), {}, ["-a", "Safari", "--args", ...args])).toThrow(/for real/);
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, [`--user-data-dir=${profile}`, "--user-data-dir=/var/empty/profile", "about:blank"])).toThrow(/for real/); // two: Chrome takes the last
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, ["--user-data-dir=/var/empty/profile", `--user-data-dir=${profile}`])).toThrow(/for real/);
      expect(() => refuseRealProgram(join(real, "Google Chrome"), {}, [`--user-data-dir=${profile}`, `--user-data-dir=${profile}`])).toThrow(/for real/); // even the same twice
      expect(() => refuseRealProgram(join(real, "claude"), {}, args)).toThrow(/for real/); // nothing else the switch could let through
      expect(() => refuseRealProgram(join(real, "open"), {}, ["https://example.com"])).toThrow(/for real/);
    });
  });

  it("keeps `promisify(execFile)` answering { stdout, stderr } and rejects (never throws) a refusal there", async () => {
    const { real, standIn } = fresh();
    writeFileSync(join(standIn, "gog"), "#!/bin/sh\necho hello\n", { mode: 0o755 });
    const run = promisify(guardedExecFile);
    expect(await run(join(standIn, "gog"), [])).toMatchObject({ stdout: "hello\n" });
    await expect(run(join(real, "gog"), [])).rejects.toThrow(/for real/);
  });
});

/**
 * `scripts/` too (card SG): a script outside the daemon's code may start things, and a test may run it or import it. Each file that imports a runner straight from node:child_process is named, with
 * the runners and why it is allowed to. None of them is imported by a daemon module, and a test that runs one gives it `scriptEnv()` (which carries the test mark), or only imports a function that
 * starts nothing. A new script, or a new runner in an old one, fails until someone reads this.
 */
const RAW_SCRIPTS: Record<string, { names: string[]; why: string }> = {
  "attend-harness.mjs": { names: ["execFileSync"], why: "a hand-run measurement of real Chromes (focus); no test runs or imports it" },
  "check-firestore-rules.mjs": { names: ["spawn"], why: "starts the Firebase emulator by hand; the test reads its comments only (bmoretgif-requests), it never runs it" },
  "clean-test-temp.mjs": { names: ["execFileSync"], why: "card TF1's clean-up of old test folders: runs lsof by hand (dry run first); test/clean-test-temp-tf1.test.ts imports its pure parsers only and never runs lsof" },
  "config-shape.mjs": { names: ["execFileSync"], why: "reads git's HEAD in the repository; test/config-shape-cf1.test.ts runs it with scriptEnv()" },
  "go-live.mjs": { names: ["execFileSync", "spawnSync"], why: "hand-run go-live: git, pnpm offline, the supervisor, safe-restart.sh and snapshot.sh; test/go-live.test.ts runs it in test mode with scriptEnv(), a stub pnpm and temporary folders" },
  "install-windows.mjs": { names: ["spawnSync"], why: "card NU7: runs this repository's own two config scripts with the node it runs on, on Windows only; test/windows-nu7.test.ts runs it with scriptEnv(), and it stops before it starts anything" },
  "windows-start.mjs": { names: ["spawn"], why: "card NU7: keeps the daemon running on Windows, started at login; a test runs it with scriptEnv() on a stand-in for the daemon" },
  "focus-acceptance.mjs": { names: ["spawn", "execFileSync"], why: "a hand-run acceptance of the focus guard on real Chromes; no test runs or imports it" },
  "full-start-hand-check.mjs": { names: ["spawn", "execFile"], why: "a hand check that starts a daemon and its Chrome; test/full-start-l3a.test.ts runs only its --dry modes, with scriptEnv() and the test's own node as the binary" },
  "sweep-check.mjs": { names: ["execFileSync", "spawnSync"], why: "card of 24 December 2026: a hand-run check that starts `vitest run <one test file>` for each file of test/sweep-tests.txt, one at a time, after `pgrep` and `sleep`; test/sweep-list.test.ts imports sweepers and listed only, which start nothing" },
  "joining-rehearsal.mjs": { names: ["execFileSync", "spawn"], why: "a hand-run rehearsal in a throwaway container: made-up certificates with openssl, and whole daemons in made-up homes with an environment of their own; no test runs or imports it" },
  "measure-documents.mjs": { names: ["spawnSync"], why: "a hand-run measurement through program-turn.mjs; the test imports judge and PROMPT only, and nothing there starts a child" },
  "open-page.mjs": { names: ["execFileSync", "spawn"], why: "run by hand to open the page signed in: the system's opener (osascript or xdg-open) and, on a Mac, lsof to ask whose the port is; test/open-page.test.ts imports it and names a stand-in opener in every env that reaches one" },
  "fetch-node.mjs": { names: ["execFileSync"], why: "docs/download.md: fetches the official Node for a download by hand (gpgv and tar); test/fetch-node.test.ts runs it in a temporary folder with a stand-in site and signature" },
  "mac-starter.mjs": { names: ["execFileSync"], why: "docs/download.md: makes the Mac's double-click file by hand from the packer's own lines (zip); test/extension-folder.test.ts runs it in a temporary folder" },
  "pack.mjs": { names: ["execFileSync"], why: "card NU3: makes a download by hand (git, pnpm, tar, and otool and swiftc on a Mac); test/nu3-pack.test.ts runs it on a repository it made in a temporary folder, with a stand-in Node and install" },
  "page-driver-trial.mjs": { names: ["spawn"], why: "a hand-run trial of the extension in a throwaway headless Chrome for Testing on a stand-in page; no test runs or imports it" },
  "remove-profile-data.mjs": { names: ["execFileSync"], why: "a hand-run removal of one profile's folder (lsof, du); no test runs or imports it" },
  "staged-imports.mjs": { names: ["execFileSync"], why: "the commit hook's git reads; test/staged-imports.test.ts runs it in a folder it made, with its own environment" },
  "first-line.mjs": { names: ["spawn"], why: "starts the installed Claude Code by hand, with an empty home, a key that is no key and a server of its own for the provider; no test runs it" },
  "tools-offered.ts": { names: ["spawn", "spawnSync"], why: "starts the installed programs in a box on linuxbox by hand; test/tools-offered.test.ts imports `differences` only" },
};

/**
 * The list turned round (card SG): every file of `src/` that imports a runner straight from node:child_process must be named here, with the runners it may import and why. Today that is the
 * guard alone: every other module takes the guard's runner, and a system tool it starts is on the guard's short list. A new file, or a new runner in an old file, fails until someone reads this.
 */
const RAW: Record<string, { names: string[]; why: string }> = {
  "spawn-guard.ts": { names: ["execFile", "execFileSync", "spawn"], why: "the guard itself" },
};

const RUNNERS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : []));
}

describe("no file starts a child without the guard or a reason (card SG, the list turned round)", () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const found = new Map<string, string[]>();
  for (const file of sources(root)) {
    const text = readFileSync(file, "utf8");
    const names: string[] = [];
    // import { a, type B, c as d } from "node:child_process" | "child_process"; a namespace import or require takes everything.
    for (const m of text.matchAll(/import\s*(type\s+)?\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g)) {
      if (m[1]) continue;
      for (const part of m[2]!.split(",")) {
        const name = part.trim().replace(/^type\s+.*$/, "").split(/\s+as\s+/)[0]!.trim();
        if (name) names.push(name);
      }
    }
    if (/import\s*\*\s*as\s+\w+\s*from\s*["'](?:node:)?child_process["']|import\s+\w+\s+from\s*["'](?:node:)?child_process["']|require\(\s*["'](?:node:)?child_process["']\s*\)|import\(\s*["'](?:node:)?child_process["']\s*\)/.test(text)) names.push(...RUNNERS);
    if (names.length) found.set(relative(root, file), names);
  }

  it("names every file that imports a runner straight from node:child_process, with the runners it may import", () => {
    const unknown = [...found].filter(([file]) => RAW[file] === undefined).map(([file, names]) => `${file}: ${names.join(", ")}`);
    expect(unknown, "take guardedSpawn/guardedExecFile/guardedExecFileSync from src/spawn-guard.ts, or add the file to RAW with a reason").toEqual([]);
    const wider = [...found].filter(([file, names]) => RAW[file] !== undefined && names.some((n) => !RAW[file]!.names.includes(n))).map(([file, names]) => `${file}: ${names.join(", ")}`);
    expect(wider, "a listed file imports a runner its line does not name").toEqual([]);
  });

  it("has no line in the list that is stale (a file that no longer imports a runner)", () => {
    const stale = Object.keys(RAW).filter((file) => !found.has(file));
    expect(stale).toEqual([]);
  });
});

describe("the same for scripts/ (card SG): each file that imports a runner is named, with a reason", () => {
  const root = fileURLToPath(new URL("../scripts/", import.meta.url));
  const found = new Map<string, string[]>();
  for (const file of sources(root)) {
    const text = readFileSync(file, "utf8");
    const names: string[] = [];
    for (const m of text.matchAll(/import\s*(type\s+)?\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g)) {
      if (m[1]) continue;
      for (const part of m[2]!.split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0]!.trim();
        if (name) names.push(name);
      }
    }
    if (/import\s*\*\s*as\s+\w+\s*from\s*["'](?:node:)?child_process["']|import\s+\w+\s+from\s*["'](?:node:)?child_process["']|require\(\s*["'](?:node:)?child_process["']\s*\)|import\(\s*["'](?:node:)?child_process["']\s*\)/.test(text)) names.push("ALL");
    if (names.length) found.set(relative(root, file), names);
  }

  it("names every script that imports a runner, with the runners it may import and why", () => {
    const unknown = [...found].filter(([file]) => RAW_SCRIPTS[file] === undefined).map(([file, names]) => `${file}: ${names.join(", ")}`);
    expect(unknown, "add the script to RAW_SCRIPTS with a reason (who runs it, and with what environment)").toEqual([]);
    const wider = [...found].filter(([file, names]) => RAW_SCRIPTS[file] !== undefined && names.some((n) => !RAW_SCRIPTS[file]!.names.includes(n))).map(([file, names]) => `${file}: ${names.join(", ")}`);
    expect(wider, "a listed script imports a runner its line does not name").toEqual([]);
    expect(Object.values(RAW_SCRIPTS).every((s) => s.why.length > 20)).toBe(true);
  });

  it("has no line in the list that is stale", () => {
    expect(Object.keys(RAW_SCRIPTS).filter((file) => !found.has(file))).toEqual([]);
  });
});
