/**
 * Card CK1 (24 December 2026): the contract repository's file kept current by the daemon's own clone (src/contract/clone.ts). Most of it with a stand-in for git (what is asked, in which order,
 * what is said); the end of it with real git on two local repositories in a temporary folder, no network.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContractClone, failureKind, gitEnvironment, MARKER, SAFE, type ContractCloneConfig, type GitResult, type GitRun } from "../src/contract/clone.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { DefaultPick } from "../src/programs/default-pick.ts";

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "ck1-"));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REMOTE = "https://user:secret-token@example.test/org/contract.git";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ok = (stdout = ""): GitResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const bad = (stderr: string, timedOut = false): GitResult => ({ code: 128, stdout: "", stderr, timedOut });

interface Call {
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
}
/** A stand-in for git: answers by the subcommand after the safe options, from a table the test sets; `clone` makes the folder it was told to make. */
function standIn() {
  const calls: Call[] = [];
  const say: Record<string, GitResult | (() => GitResult)> = {};
  let head = SHA_A;
  let branch = "main";
  let dirty = "";
  const git: GitRun = async (args, options) => {
    const rest = args.slice(SAFE.length);
    calls.push({ args: [...args], ...(options.cwd ? { cwd: options.cwd } : {}), env: options.env });
    const sub = rest[0]!;
    const forced = say[sub];
    if (forced) return typeof forced === "function" ? forced() : forced;
    if (sub === "clone") {
      const dest = rest.at(-1)!;
      mkdirSync(join(dest, ".git"), { recursive: true });
      return ok();
    }
    if (sub === "status") return ok(dirty);
    if (sub === "rev-parse" && rest[1] === "--abbrev-ref") return ok(`${branch}\n`);
    if (sub === "rev-parse") return ok(`${head}\n`);
    if (sub === "merge") {
      head = SHA_B;
      return ok();
    }
    return ok();
  };
  return { git, calls, say, set: (o: { head?: string; branch?: string; dirty?: string }) => { head = o.head ?? head; branch = o.branch ?? branch; dirty = o.dirty ?? dirty; } };
}

function rig(dir: string, over: Partial<ContractCloneConfig> = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  let changed = 0;
  const config: { value: ContractCloneConfig | null } = { value: { remote: REMOTE, dir, branch: "main", ...over } };
  const stand = standIn();
  const clone = new ContractClone({ config: () => config.value, git: stand.git, record: (e) => events.push(e), onChange: () => void (changed += 1), now: () => Date.UTC(2026, 11, 24, 17, 0), env: () => ({ PATH: "/usr/bin" }) });
  return { clone, events, stand, config, changed: () => changed };
}
const ours = (dir: string) => {
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", MARKER), "x\n");
};
const sub = (c: Call) => c.args[SAFE.length]!;

describe("the first clone", () => {
  it("K1: a folder that is not there is cloned (the whole branch, no --depth) into a temporary name beside it, marked inside .git, renamed, and said once", async () => {
    const parent = tmp();
    const dir = join(parent, "contract");
    const r = rig(dir);
    const look = await r.clone.look();
    expect(look).toMatchObject({ kind: "cloned" });
    const clone = r.stand.calls.find((c) => sub(c) === "clone")!;
    expect(clone.args.slice(SAFE.length)).toEqual(["clone", "--single-branch", "--branch", "main", "--", REMOTE, expect.stringMatching(/\.contract\.cloning-/)]);
    expect(clone.args).not.toContain("--depth");
    expect(dirname(clone.args.at(-1)!)).toBe(parent);
    expect(existsSync(join(dir, ".git", MARKER))).toBe(true);
    expect(readdirSync(parent)).toEqual(["contract"]);
    expect(r.events.map((e) => e.type)).toEqual(["contract.pulled"]);
    expect(r.changed()).toBe(1);
  });

  it("K2: a clone that fails leaves no folder behind, and says its kind once", async () => {
    const parent = tmp();
    const dir = join(parent, "contract");
    const r = rig(dir);
    r.stand.say["clone"] = () => {
      mkdirSync(join(parent, ".contract.cloning-half"), { recursive: true });
      return bad("fatal: Authentication failed for 'https://user:secret-token@example.test/org/contract.git'");
    };
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "sign-in needed" });
    expect(existsSync(dir)).toBe(false);
    await r.clone.look();
    expect(r.events).toEqual([{ level: "warn", type: "contract.pull_failed", msg: "the contract clone could not be updated: sign-in needed" }]);
  });
});

describe("the folder is the daemon's own only with its marker", () => {
  it("K3: a folder that is there without the marker is handed off: no git call at all, said once, never the path or the address", async () => {
    const dir = join(tmp(), "contract");
    mkdirSync(join(dir, ".git"), { recursive: true });
    const r = rig(dir);
    for (let i = 0; i < 3; i++) expect(await r.clone.look()).toEqual({ kind: "failed", why: "folder not the daemon's own" });
    expect(r.stand.calls).toEqual([]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.msg).toBe("the contract clone could not be updated: folder not the daemon's own");
  });

  it("K4: the marker is inside .git, so a clone that has it has a clean tree (status --porcelain is empty) and is not skipped for ever", async () => {
    const dir = join(tmp(), "contract");
    const r = rig(dir);
    await r.clone.look();
    expect(existsSync(join(dir, MARKER))).toBe(false);
    expect(await r.clone.look()).toMatchObject({ kind: "pulled" });
  });
});

describe("the update", () => {
  it("K5: status, branch and head first, then a fetch of the configured remote and branch, then merge --ff-only FETCH_HEAD; a new head is said once and the readers are told", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    const look = await r.clone.look();
    expect(look).toEqual({ kind: "pulled", head: SHA_B });
    expect(r.stand.calls.map((c) => c.args.slice(SAFE.length).join(" "))).toEqual([
      "status --porcelain",
      "rev-parse --abbrev-ref HEAD",
      "rev-parse HEAD",
      `fetch --no-tags --no-recurse-submodules -- ${REMOTE} main`,
      "merge --ff-only --no-edit FETCH_HEAD",
      "rev-parse HEAD",
    ]);
    expect(r.events).toEqual([{ level: "info", type: "contract.pulled", msg: `the contract clone is now at ${SHA_B.slice(0, 7)}` }]);
    expect(r.changed()).toBe(1);
    // Nothing new: no event, nobody told.
    r.stand.say["merge"] = ok();
    r.stand.set({ head: SHA_B });
    expect(await r.clone.look()).toEqual({ kind: "current", head: SHA_B });
    expect(r.events).toHaveLength(1);
    expect(r.changed()).toBe(1);
  });

  it("K6: every call carries the safe options (no hooks, no submodules, no ext transport), and the environment is the one given: none of the daemon's own", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    await r.clone.look();
    for (const call of r.stand.calls) {
      expect(call.args.slice(0, SAFE.length)).toEqual([...SAFE]);
      expect(call.args).toContain("core.hooksPath=/dev/null");
      expect(call.env).toEqual({ PATH: "/usr/bin" });
    }
  });

  it("K7: local changes, or another branch, are not touched: no fetch, said once by kind, and said again as 'updated again' when they are gone", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    r.stand.set({ dirty: " M proposals/seat-openrouter-rows.json\n" });
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "local changes" });
    await r.clone.look();
    expect(r.stand.calls.some((c) => sub(c) === "fetch")).toBe(false);
    r.stand.set({ dirty: "", branch: "work" });
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "another branch" });
    expect(r.events.map((e) => e.msg)).toEqual(["the contract clone could not be updated: local changes", "the contract clone could not be updated: another branch"]);
    r.stand.set({ branch: "main" });
    await r.clone.look();
    expect(r.events.map((e) => e.type)).toEqual(["contract.pull_failed", "contract.pull_failed", "contract.pulled", "contract.pull_ok_again"]);
  });

  it("K8: off where seats.contract_clone is absent: nothing is asked of git; and one look at a time", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    r.config.value = null;
    expect(await r.clone.look()).toEqual({ kind: "off" });
    expect(r.stand.calls).toEqual([]);
    r.config.value = { remote: REMOTE, dir, branch: "main" };
    const [a, b] = await Promise.all([r.clone.look(), r.clone.look()]);
    expect([a.kind, b.kind].sort()).toEqual(["off", "pulled"]);
  });
});

describe("what is said, and what is never said", () => {
  const cases: [string, GitResult, string][] = [
    ["an authentication failure", bad("fatal: Authentication failed for 'https://user:secret-token@example.test/x.git/'"), "sign-in needed"],
    ["a terminal prompt refused", bad("fatal: could not read Username for 'https://example.invalid': terminal prompts disabled"), "sign-in needed"],
    ["an ssh key refused", bad("git@example.test: Permission denied (publickey)."), "sign-in needed"],
    ["no network", bad("fatal: unable to access 'https://example.invalid/x.git/': Could not resolve host: example.invalid"), "no connection"],
    ["the minute's limit", bad("", true), "timed out"],
    ["a history that differs", bad("fatal: Not possible to fast-forward, aborting."), "history differs"],
    ["something else", bad("error: something odd with /Users/someone/secret/path"), "git failed"],
  ];
  for (const [name, result, kind] of cases) {
    it(`K9: ${name} is "${kind}", and nothing of git's words is in the event`, async () => {
      expect(failureKind(result)).toBe(kind);
      const dir = join(tmp(), "contract");
      ours(dir);
      const r = rig(dir);
      r.stand.say["fetch"] = result;
      await r.clone.look();
      // A connection that drops now and then is said at the second look in a row (card CK1 review); the other kinds at the first.
      if (kind === "no connection" || kind === "timed out") await r.clone.look();
      const said = JSON.stringify(r.events);
      expect(said).toContain(kind);
      for (const secret of ["secret-token", "example.invalid", "/Users/someone", dir]) expect(said).not.toContain(secret);
    });
  }

  it("K10: one event a kind, a new one when the kind changes, one 'updated again' when it is good, and again after the next failure", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    r.stand.say["fetch"] = bad("fatal: Authentication failed");
    for (let i = 0; i < 4; i++) await r.clone.look();
    r.stand.say["fetch"] = bad("fatal: Could not resolve host: x");
    await r.clone.look();
    await r.clone.look();
    delete r.stand.say["fetch"];
    await r.clone.look();
    await r.clone.look();
    r.stand.say["fetch"] = bad("fatal: Authentication failed");
    await r.clone.look();
    expect(r.events.map((e) => `${e.type}:${e.msg.split(": ").at(-1)}`)).toEqual([
      "contract.pull_failed:sign-in needed",
      "contract.pull_failed:no connection",
      `contract.pulled:the contract clone is now at ${SHA_B.slice(0, 7)}`,
      "contract.pull_ok_again:the contract clone is updated again",
      "contract.pull_failed:sign-in needed",
    ]);
  });

  it("K11: the environment git gets is a short list of names; the daemon's keys, tokens and the rest of its environment are not in it", () => {
    const env = gitEnvironment({ PATH: "/usr/bin", HOME: "/home/x", USER: "x", ANTHROPIC_API_KEY: "k", GEMINI_API_KEY: "k", NOUS_API_KEY: "k", GITHUB_TOKEN: "t", SSH_AUTH_SOCK: "/run/agent", SOME_SECRET: "s", GIT_DIR: "/elsewhere", GIT_CONFIG_PARAMETERS: "'x=y'" });
    expect(Object.keys(env).sort()).toEqual(["GIT_SSH_COMMAND", "GIT_TERMINAL_PROMPT", "HOME", "LC_ALL", "PATH", "SSH_AUTH_SOCK", "USER"]);
    expect(env["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(env["GIT_SSH_COMMAND"]).toBe("ssh -o BatchMode=yes");
  });
});

describe("before the first good clone, DF1's table is missing and the config's default_model applies", () => {
  it("K12: opencode's default is the config's line until the clone is made, then the file's pick (the pick reads again when the head changes)", async () => {
    const parent = tmp();
    const dir = join(parent, "contract");
    const table = join(dir, "proposals", "seat-openrouter-rows.json");
    const events: unknown[] = [];
    const pick = new DefaultPick({
      table: () => table,
      listed: () => ["opencode-go/minimax-m4", "opencode-go/kimi-k3"],
      configured: () => "opencode-go/kimi-k3",
      record: (e) => events.push(e),
      newestEvent: () => null,
    });
    pick.refresh();
    expect(pick.pick("opencode")).toBe("opencode-go/kimi-k3");
    const stand = standIn();
    const git: GitRun = async (args, options) => {
      const rest = args.slice(SAFE.length);
      if (rest[0] === "clone") {
        const dest = rest.at(-1)!;
        mkdirSync(join(dest, ".git"), { recursive: true });
        mkdirSync(join(dest, "proposals"), { recursive: true });
        writeFileSync(join(dest, "proposals", "seat-openrouter-rows.json"), JSON.stringify({ defaults: { opencode: { id: "opencode-go/minimax-m4" } }, rows: [] }));
        return ok();
      }
      return stand.git(args, options);
    };
    const clone = new ContractClone({ config: () => ({ remote: REMOTE, dir, branch: "main" }), git, record: () => undefined, onChange: () => pick.refresh() });
    expect(await clone.look()).toMatchObject({ kind: "cloned" });
    expect(pick.pick("opencode")).toBe("opencode-go/minimax-m4");
  });

  it("K13: a failed first clone leaves the config's line in force and the next look tries again", async () => {
    const dir = join(tmp(), "contract");
    const r = rig(dir);
    r.stand.say["clone"] = bad("fatal: Could not resolve host: x");
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "no connection" });
    expect(existsSync(dir)).toBe(false);
    delete r.stand.say["clone"];
    expect(await r.clone.look()).toMatchObject({ kind: "cloned" });
  });
});

describe("with real git, on two local repositories (no network)", () => {
  const env = (home: string): NodeJS.ProcessEnv => ({ PATH: process.env["PATH"], HOME: home, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" });
  const real = (home: string): GitRun => async (args, options) => {
    try {
      const stdout = execFileSync("git", [...args], { cwd: options.cwd, env: { ...options.env, HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { code: 0, stdout, stderr: "", timedOut: false };
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string };
      return { code: e.status ?? null, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), timedOut: false };
    }
  };
  const g = (cwd: string, home: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false", ...args], { cwd, env: env(home), encoding: "utf8" }).trim();
  let root = "";
  let home = "";
  let origin = "";
  let dir = "";
  beforeEach(() => {
    root = tmp();
    home = join(root, "home");
    mkdirSync(home);
    origin = join(root, "origin");
    dir = join(root, "daemon", "contract");
    mkdirSync(join(origin, "proposals"), { recursive: true });
    g(origin, home, "init", "-q", "-b", "main");
    writeFileSync(join(origin, "proposals", "seat-openrouter-rows.json"), '{"rows":[],"v":1}\n');
    g(origin, home, "add", "-A");
    g(origin, home, "commit", "-q", "-m", "one");
  });
  const commit = (text: string, name = "two") => {
    writeFileSync(join(origin, "proposals", "seat-openrouter-rows.json"), text);
    g(origin, home, "commit", "-q", "-am", name);
  };
  const make = () => {
    const events: { type: string; msg: string }[] = [];
    let changed = 0;
    const clone = new ContractClone({ config: () => ({ remote: origin, dir, branch: "main" }), git: real(home), record: (e) => events.push(e), onChange: () => void (changed += 1), env: () => env(home) });
    return { clone, events, changed: () => changed };
  };

  it("R1: clones the whole branch, takes a new commit by fast-forward (the parent is known: it is not a shallow clone), leaves the tree clean, and says each head once", async () => {
    const r = make();
    expect(await r.clone.look()).toMatchObject({ kind: "cloned" });
    expect(readFileSync(join(dir, "proposals", "seat-openrouter-rows.json"), "utf8")).toContain('"v":1');
    expect(g(dir, home, "rev-parse", "--is-shallow-repository")).toBe("false");
    commit('{"rows":[],"v":2}\n');
    commit('{"rows":[],"v":3}\n', "three");
    expect(await r.clone.look()).toMatchObject({ kind: "pulled" });
    expect(readFileSync(join(dir, "proposals", "seat-openrouter-rows.json"), "utf8")).toContain('"v":3');
    expect(g(dir, home, "status", "--porcelain")).toBe("");
    expect(g(dir, home, "rev-parse", "HEAD")).toBe(g(origin, home, "rev-parse", "HEAD"));
    expect(await r.clone.look()).toMatchObject({ kind: "current" });
    expect(r.events.map((e) => e.type)).toEqual(["contract.pulled", "contract.pulled"]);
    expect(r.changed()).toBe(2);
    expect(readdirSync(dirname(dir)).filter((n) => n.includes("cloning"))).toEqual([]);
  });

  it("R2: a hook in the clone does not run (core.hooksPath is /dev/null on every call)", async () => {
    const r = make();
    await r.clone.look();
    const hook = join(dir, ".git", "hooks", "post-merge");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch "${join(root, "hook-ran")}"\n`, { mode: 0o755 });
    commit('{"rows":[],"v":2}\n');
    expect(await r.clone.look()).toMatchObject({ kind: "pulled" });
    expect(existsSync(join(root, "hook-ran"))).toBe(false);
  });

  it("R3: a local edit in the clone stops the update, and is left as it is; a history that was rewritten at the origin is 'history differs', and nothing is reset", async () => {
    const r = make();
    await r.clone.look();
    writeFileSync(join(dir, "proposals", "seat-openrouter-rows.json"), "edited here\n");
    commit('{"rows":[],"v":2}\n');
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "local changes" });
    expect(readFileSync(join(dir, "proposals", "seat-openrouter-rows.json"), "utf8")).toBe("edited here\n");
    g(dir, home, "checkout", "-q", "--", "proposals/seat-openrouter-rows.json");
    expect(await r.clone.look()).toMatchObject({ kind: "pulled" });
    expect(g(dir, home, "log", "-1", "--format=%s")).toBe("two");
    const before = g(dir, home, "rev-parse", "HEAD");
    // Rewrite the origin: its newest commit is replaced by another one that does not descend from what the clone has.
    g(origin, home, "reset", "-q", "--hard", "HEAD~1");
    commit('{"rows":[],"v":9}\n', "other two");
    commit('{"rows":[],"v":10}\n', "other three");
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "history differs" });
    expect(g(dir, home, "rev-parse", "HEAD")).toBe(before);
    expect(r.events.filter((e) => e.type === "contract.pull_failed").map((e) => e.msg.split(": ").at(-1))).toEqual(["local changes", "history differs"]);
  });

  it("R4: a folder that is there without the marker is left alone by real git too", async () => {
    mkdirSync(dirname(dir), { recursive: true });
    g(root, home, "clone", "-q", origin, dir);
    commit('{"rows":[],"v":2}\n');
    const r = make();
    expect(await r.clone.look()).toEqual({ kind: "failed", why: "folder not the daemon's own" });
    expect(readFileSync(join(dir, "proposals", "seat-openrouter-rows.json"), "utf8")).toContain('"v":1');
    expect(basename(dir)).toBe("contract");
  });
});

describe("the review's five (24 December, 16:50Z)", () => {
  it("V1: a line that drops now and then is not a warning at the first look, is one at the second in a row, and a good look in between starts the count again; the other kinds are said at once", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const r = rig(dir);
    r.stand.say["fetch"] = bad("fatal: unable to access 'x': Could not resolve host: x");
    await r.clone.look();
    expect(r.events).toEqual([]);
    delete r.stand.say["fetch"];
    await r.clone.look();
    expect(r.events.map((e) => e.type)).toEqual(["contract.pulled"]);
    r.stand.say["fetch"] = bad("fatal: Could not resolve host: x");
    await r.clone.look();
    expect(r.events.map((e) => e.type)).toEqual(["contract.pulled"]);
    await r.clone.look();
    expect(r.events.at(-1)).toMatchObject({ type: "contract.pull_failed", msg: "the contract clone could not be updated: no connection" });
    // A timeout and then a refusal: the refusal at once.
    r.stand.say["fetch"] = bad("fatal: Authentication failed");
    await r.clone.look();
    expect(r.events.at(-1)!.msg).toContain("sign-in needed");
  });

  it("V2: after a restart the newest failure is read back: the same fault is not said twice, a different one is, and a good look says 'again' once", async () => {
    const dir = join(tmp(), "contract");
    ours(dir);
    const events: { at: string; type: string; msg: string }[] = [];
    const make = () => {
      const stand = standIn();
      let t = events.length;
      const clone = new ContractClone({
        config: () => ({ remote: REMOTE, dir, branch: "main" }),
        git: stand.git,
        record: (e) => events.push({ ...e, at: new Date(Date.UTC(2026, 11, 24, 17, 0, t++)).toISOString() }),
        newestEvent: (type) => events.filter((e) => e.type === type).at(-1) ?? null,
      });
      return { clone, stand };
    };
    const one = make();
    one.stand.say["fetch"] = bad("fatal: Authentication failed");
    await one.clone.look();
    expect(events).toHaveLength(1);
    const two = make();
    two.stand.say["fetch"] = bad("fatal: Authentication failed");
    await two.clone.look();
    expect(events).toHaveLength(1);
    two.stand.say["fetch"] = bad("fatal: Not possible to fast-forward, aborting.");
    await two.clone.look();
    expect(events.map((e) => e.msg.split(": ").at(-1))).toEqual(["sign-in needed", "history differs"]);
    const three = make();
    await three.clone.look();
    await three.clone.look();
    expect(events.filter((e) => e.type === "contract.pull_ok_again")).toHaveLength(1);
    const four = make();
    await four.clone.look();
    expect(events.filter((e) => e.type === "contract.pull_ok_again")).toHaveLength(1);
  });

  it("V3: the config refuses a user part in an https address (a sign-in inside the address would put a secret into the file), with a text that does not repeat the address; ssh and git@ addresses keep theirs", () => {
    const parse = (remote: string) =>
      seatsSchema.safeParse({ contract_clone: { remote, dir: "/srv/contract" } });
    for (const bad of ["https://name:xxxxn@example.invalid/org/c.git", "https://name@example.test/org/c.git", "http://example.invalid/c.git"]) {
      const result = parse(bad);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error!.issues)).not.toContain("tok3n");
      expect(JSON.stringify(result.error!.issues)).not.toContain("example.invalid");
    }
    for (const good of ["https://example.invalid/org/c.git", "git@example.test:org/c.git", "ssh://git@example.test/org/c.git", "file:///srv/origin", "/srv/origin"]) expect(parse(good).success).toBe(true);
    expect(parse("-oProxyCommand=x").success).toBe(false);
  });
});
