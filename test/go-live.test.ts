/**
 * scripts/go-live.mjs (26 December 2026): a commit whose packages and settings lines differ from the running build's, put live with a way back.
 * All in test mode: a stub daemon, a stub pnpm, a scratch tree and temporary folders; the restart itself is the real scripts/safe-restart.sh.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MIGRATIONS } from "../src/store/schema.ts";
import { baseConfig, configYaml, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = resolve("scripts/go-live.mjs");
const HOST_OS = process.platform === "darwin" ? "Darwin" : "Linux";
let server: Server;
let port: number;
/** What the stub daemon says it runs: what run/current named at the last kick. */
let running = "";
let busy = false;
let root: string;
let home: string;
let tree: string;
let data: string;
let bin: string;
let before: string;
let after: string;

const CONFIG = () => join(home, ".config/onebrowser/profiles.yaml");
const PREPARED = () => join(root, "prepared.yaml");
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  scriptEnv({
    HOME: home,
    PATH: `${bin}:${process.env["PATH"]}`,
    ONEBROWSER_OS: HOST_OS,
    ONEBROWSER_PORT: String(port),
    ONEBROWSER_TREE: tree,
    ONEBROWSER_DATA_DIR: data,
    ONEBROWSER_KICKSTART: `curl -s "http://127.0.0.1:${port}/__kicked?build=$(cut -c1-7 "${data}/run/current/BUILD")" >/dev/null; echo KICKED`,
    ONEBROWSER_CONFIRM_TRIES: "1",
    // Not the room this computer happens to have.
    ONEBROWSER_TEST_FREE_BYTES: String(100 * 1024 ** 3),
    ...extra,
  });
const git = (...args: string[]): string => execFileSync("git", ["-C", tree, ...args], { env: env(), encoding: "utf8" }).trim();
const commit = (message: string): string => {
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const goLive = (args: string[], extra: Record<string, string> = {}): Promise<{ status: number | null; out: string }> =>
  new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: env(extra) });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (status) => done({ status, out }));
  });
const current = (): string => readFileSync(join(data, "run/current/BUILD"), "utf8").trim();
const identity = (): unknown => {
  const db = new DatabaseSync(join(data, "onebrowser.sqlite"), { readOnly: true });
  const row = db.prepare("SELECT recipe_identity AS i FROM sign_in_attempts").get() as { i: unknown };
  db.close();
  return row.i;
};

beforeAll(async () => {
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const url = new URL(request.url ?? "/", "http://stub");
    if (url.pathname === "/__kicked") {
      running = url.searchParams.get("build")!;
      response.end("{}");
    } else if (url.pathname === "/api/health") response.end(JSON.stringify({ ok: true, build: running, dependencies: "match" }));
    else response.end(JSON.stringify(busy ? { safe: false, busy: ["a turn"], idle: [] } : { safe: true, busy: [], idle: [] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

beforeEach(async () => {
  busy = false;
  root = mkdtempSync(join(tmpdir(), "go-live-"));
  [home, tree, data, bin] = ["home", "tree", "data", "bin"].map((name) => join(root, name)) as [string, string, string, string];
  for (const dir of [join(home, ".config/onebrowser"), tree, data, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".config/onebrowser/token"), "test-token\n");
  writeFileSync(CONFIG(), yaml(baseConfig()));
  writeFileSync(PREPARED(), `${yaml(baseConfig())}\nbackup_dir: off\n`);
  // pnpm: `store path`, and an install that writes the copy of the lockfile pnpm keeps, or fails as an offline install without a package does.
  writeFileSync(join(bin, "pnpm"), '#!/bin/sh\nif [ "$1" = store ]; then echo /nowhere/store; exit 0; fi\nif [ -n "$STUB_MISSING" ]; then echo "ERR_PNPM_NO_OFFLINE_TARBALL a package is missing"; exit 1; fi\nmkdir -p node_modules/.pnpm && cp pnpm-lock.yaml node_modules/.pnpm/lock.yaml\n');
  chmodSync(join(bin, "pnpm"), 0o755);

  git("init", "-q");
  writeFileSync(join(tree, ".gitignore"), "node_modules\n");
  writeFileSync(join(tree, "package.json"), '{"name":"x","dependencies":{}}\n');
  writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 1\n");
  before = commit("running");
  execFileSync("bash", [resolve("scripts/snapshot.sh"), "--switch", "HEAD"], { env: env(), stdio: "ignore" });
  running = before.slice(0, 7);
  writeFileSync(join(tree, "package.json"), '{"name":"x","dependencies":{"a":"1.0.0"}}\n');
  writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 2\n");
  after = commit("to go live");

  const db = new DatabaseSync(join(data, "onebrowser.sqlite"));
  db.exec("CREATE TABLE sign_in_attempts (profile TEXT, recipe_identity TEXT)");
  db.exec("INSERT INTO sign_in_attempts VALUES ('p', 'made-by-the-new-build')");
  db.close();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("go-live", () => {
  it("--check names every step and changes nothing", async () => {
    const config = readFileSync(CONFIG(), "utf8");
    const run = await goLive(["--check", "--config", PREPARED()]);
    expect(run.out).toContain("checks passed; nothing was changed");
    expect(run.status).toBe(0);
    for (const step of ["1 tree", "2 daemon", "3 packages", "4 store", "5 settings", "6 restart", "7 first look"]) expect(run.out).toContain(step);
    expect(readFileSync(CONFIG(), "utf8")).toBe(config);
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
    expect(existsSync(join(home, ".config/onebrowser/go-live.json"))).toBe(false);
    expect(existsSync(join(data, "backups"))).toBe(false);
    expect(current()).toBe(before);
  }, 30_000);

  it("--check says so where the restart is certain to refuse, and the go-live stops there too, before the store is copied", async () => {
    // As the running build but for what no install settles: safe-restart.sh stops at it.
    writeFileSync(join(tree, "pnpm-lock.yaml"), "lock: 1\n");
    writeFileSync(join(tree, "package.json"), '{"name":"x","dependencies":{},"engines":{"node":">=26"}}\n');
    commit("another Node");
    for (const args of [["--check"], []]) {
      const run = await goLive(args);
      expect(run.status).toBe(1);
      expect(run.out).toContain("safe-restart.sh would not restart: dependency files differ");
      expect(run.out).not.toContain("checks passed");
      expect(run.out).not.toContain("KICKED");
    }
    expect(existsSync(join(data, "backups"))).toBe(false);
    expect(current()).toBe(before);
    // A sentence alone stops neither.
    writeFileSync(join(tree, "package.json"), '{"name":"x","dependencies":{},"description":"new words"}\n');
    commit("words");
    expect((await goLive(["--check"])).out).toContain("checks passed");
  }, 60_000);

  it("stops with nothing changed where a package is not in the local store, or the new code refuses the settings", async () => {
    const missing = await goLive([], { STUB_MISSING: "1" });
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("not all of them are in pnpm's local store");
    writeFileSync(PREPARED(), "nonsense_key: 1\n");
    const refused = await goLive(["--config", PREPARED()]);
    expect(refused.out).toContain("the new code refuses");
    expect(readFileSync(CONFIG(), "utf8")).toBe(yaml(baseConfig()));
    expect(current()).toBe(before);
    expect(existsSync(join(home, ".config/onebrowser/go-live.json"))).toBe(false);
  }, 30_000);

  // Card of 26 December: a machine that is swapping isn't switched. The figures are handed in, and nothing waits.
  const swaps = (os: "Darwin" | "Linux", pages: number): Record<string, string> => {
    const text = (n: number) => (os === "Darwin" ? `Pageouts: 1.\nSwapins: 7.\nSwapouts:     ${n}.\n` : `pgpgout 1\npswpin 7\npswpout ${n}\n`);
    return { ONEBROWSER_OS: os, ONEBROWSER_TEST_SWAP_FIRST: text(5_000), ONEBROWSER_TEST_SWAP_SECOND: text(5_000 + pages) };
  };

  it.each(["Darwin", "Linux"] as const)("prints the pages swapped out and the load, and stops above 1,000 pages (%s's figures)", async (os) => {
    const under = await goLive(["--check"], { ...swaps(os, 1_000), ONEBROWSER_TEST_LOAD: "1.5" });
    expect(under.status, under.out).toBe(0);
    expect(under.out).toContain(`machine: 1000 pages swapped out in 10 s, load 1.5 on ${availableParallelism()} cores`);
    const over = await goLive(["--check"], swaps(os, 1_001));
    expect(over.status, over.out).toBe(1);
    expect(over.out).toContain("it is swapping (1001 pages swapped out in 10 s, over 1000)");
    expect(over.out).toContain("--swapping-anyway goes on");
  }, 30_000);

  it("stops before anything changes where the load is over twice the cores, and goes on with --swapping-anyway", async () => {
    const most = 2 * availableParallelism();
    expect((await goLive(["--check"], { ONEBROWSER_TEST_LOAD: String(most) })).status).toBe(0);
    const heavy = { ONEBROWSER_TEST_LOAD: String(most + 1) };
    const stopped = await goLive([], heavy);
    expect(stopped.status, stopped.out).toBe(1);
    expect(stopped.out).toContain(`its load is ${(most + 1).toFixed(1)} on ${availableParallelism()} cores (over ${most})`);
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
    expect(existsSync(join(data, "backups"))).toBe(false);
    expect(current()).toBe(before);
    const anyway = await goLive(["--swapping-anyway"], heavy);
    expect(anyway.status, anyway.out).toBe(0);
    expect(anyway.out).toContain("going on all the same");
    expect(current()).toBe(after);
    // The way back looks at nothing of this.
    const back = await goLive(["--back"], { ...heavy, ...swaps(HOST_OS, 50_000) });
    expect(back.status, back.out).toBe(0);
    expect(back.out).not.toContain("machine:");
    expect(current()).toBe(before);
  }, 60_000);

  it("says so and goes on where a figure can't be read", async () => {
    const run = await goLive(["--check"], { ONEBROWSER_TEST_SWAP_FIRST: "nothing of the kind", ONEBROWSER_TEST_LOAD: "" });
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain("machine: pages swapped out can't be read here, the load can't be read");
  }, 30_000);

  it("stops in a tree other than the one whose packages the running build uses", async () => {
    const link = join(data, "run/current/node_modules");
    rmSync(link);
    symlinkSync(join(home, "node_modules"), link);
    const run = await goLive(["--config", PREPARED()]);
    expect(run.status).toBe(1);
    expect(run.out).toContain(`run this from ${home}`);
    expect(readFileSync(CONFIG(), "utf8")).toBe(yaml(baseConfig()));
    expect(current()).toBe(before);
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
  }, 30_000);

  const folder = () => join(home, ".config/onebrowser");
  const files = (start: string) => readdirSync(folder()).filter((name) => name.startsWith(start));
  const theRead = (name: string) => readFileSync(join(folder(), name), "utf8");
  const record = () => JSON.parse(theRead("go-live.json")) as { from: string; to: string; confirmed: boolean; back: boolean; kept: string };
  const original = () => yaml(baseConfig());
  const live = () => readFileSync(CONFIG(), "utf8");
  const assertBack = () => {
    expect(current()).toBe(before);
    expect(live()).toBe(original());
    expect(identity()).toBeNull();
    expect(record().back).toBe(true);
  };
  const putLive = async (extra: Record<string, string> = {}) => {
    const run = await goLive(["--config", PREPARED()], extra);
    expect(run.status, run.out).toBe(0);
  };

  it("installs, copies the store, has the settings put in place for the restart, and --back puts both back", async () => {
    const run = await goLive(["--config", PREPARED()]);
    expect(run.out).toContain("KICKED");
    expect(run.status, run.out).toBe(0);
    expect(current()).toBe(after);
    expect(live()).toContain("backup_dir: off");
    expect(files("profiles.yaml.before-go-live-")).toHaveLength(1);
    expect(theRead(files("profiles.yaml.before-go-live-")[0]!)).toBe(original());
    expect(record()).toMatchObject({ from: before, to: after, confirmed: true, back: false });
    const copies = readdirSync(join(data, "backups"));
    expect(copies).toEqual([expect.stringMatching(new RegExp(`^before-go-live-${after.slice(0, 12)}-\\d{8}T\\d{9}Z\\.sqlite$`))]);
    expect(identity()).toBe("made-by-the-new-build");

    const check = await goLive(["--back", "--check"]);
    expect(check.out).toContain("nothing was changed");
    expect(current()).toBe(after);
    expect(files("profiles.yaml.before-back-")).toEqual([]);

    const back = await goLive(["--back"]);
    expect(back.status, back.out).toBe(0);
    expect(back.out).toContain(`running ${before.slice(0, 7)}`);
    expect(back.out).toContain("nothing was edited since the go-live");
    assertBack();
    expect((await goLive(["--back"])).out).toContain("already gone back from");
  }, 60_000);

  it("--back copies the file in place first and names what was edited since, never a value", async () => {
    await putLive();
    writeFileSync(CONFIG(), live().replace("backup_dir: off", "backup_dir: /qq/QQSECRET"));
    const back = await goLive(["--back"]);
    expect(back.status, back.out).toBe(0);
    expect(back.out).toContain("edited since the go-live and set aside: backup_dir");
    expect(back.out).not.toContain("QQSECRET");
    expect(files("profiles.yaml.before-back-")).toHaveLength(1);
    expect(theRead(files("profiles.yaml.before-back-")[0]!)).toContain("QQSECRET");
    assertBack();
  }, 60_000);

  it("--back stops where something was restarted since the go-live, unless --force", async () => {
    await putLive();
    writeFileSync(join(tree, "later.ts"), "export {};\n");
    const later = commit("later");
    execFileSync("bash", [resolve("scripts/snapshot.sh"), "--switch", "HEAD"], { env: env(), stdio: "ignore" });
    running = later.slice(0, 7);
    const stopped = await goLive(["--back"]);
    expect(stopped.status).toBe(1);
    expect(stopped.out).toContain("something was restarted since");
    expect(current()).toBe(later);
    expect(live()).toContain("backup_dir: off");
    expect((await goLive(["--back", "--force"])).status).toBe(0);
    assertBack();
  }, 60_000);

  // One row for each step --back can stop at: it stops with words that say so, and a second run finishes.
  const STOPS: [string, () => Promise<{ extra?: Record<string, string>; says: string; repair: () => void }>][] = [
    ["the daemon is busy", async () => ((busy = true), { says: "busy or cannot say", repair: () => (busy = false) })],
    ["the settings cannot be put back", async () => (mkdirSync(`${CONFIG()}.placing`), { says: "could not be put back", repair: () => rmSync(`${CONFIG()}.placing`, { recursive: true }) })],
    ["run/current cannot be switched", async () => (renameSync(join(tree, ".git"), join(tree, ".git-away")), { says: "run/current could not be switched", repair: () => renameSync(join(tree, ".git-away"), join(tree, ".git")) })],
    ["the store cannot be written", async () => {
      const db = join(data, "onebrowser.sqlite");
      renameSync(db, `${db}.away`);
      writeFileSync(db, "not a database, and longer than a header would be. ".repeat(20));
      return { says: "the store could not be written", repair: () => renameSync(`${db}.away`, db) };
    }],
    ["the supervisor refuses", async () => ({ extra: { ONEBROWSER_KICKSTART: "false" }, says: "the supervisor refused", repair: () => {} })],
    ["health says nothing of the old build", async () => ({ extra: { ONEBROWSER_KICKSTART: "echo KICKED" }, says: "did not report", repair: () => {} })],
  ];
  for (const [name, stopAt] of STOPS) {
    it(`--back can be run again after it stops because ${name}`, async () => {
      await putLive();
      const { extra, says, repair } = await stopAt();
      const first = await goLive(["--back"], extra ?? {});
      expect(first.status, first.out).toBe(1);
      expect(first.out).toContain(says);
      repair();
      const again = await goLive(["--back"]);
      expect(again.status, again.out).toBe(0);
      assertBack();
      expect(files("profiles.yaml.before-back-").length).toBeLessThanOrEqual(2);
      for (const copy of files("profiles.yaml.before-back-")) expect(theRead(copy)).toContain("backup_dir: off");
    }, 60_000);
  }

  it.skipIf(process.platform !== "darwin")("--back finds the data folder and the job again where the old settings name neither", async () => {
    const agents = join(home, "Library/LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "com.example.x.plist"), `<?xml version="1.0"?><plist version="1.0"><dict><key>EnvironmentVariables</key><dict><key>ONEBROWSER_DATA_DIR</key><string>${data}</string></dict></dict></plist>`);
    writeFileSync(PREPARED(), `${readFileSync(PREPARED(), "utf8")}launchd_label: com.example.x\n`);
    const none = { ONEBROWSER_DATA_DIR: "" };
    expect((await goLive(["--config", PREPARED()], none)).status).toBe(0);
    expect((await goLive(["--back"], { ...none, ONEBROWSER_KICKSTART: "false" })).out).toContain("the supervisor refused");
    const again = await goLive(["--back"], none);
    expect(again.status, again.out).toBe(0);
    assertBack();
  }, 60_000);

  it("after a go-live that was not confirmed, the way back stays the last build that ran well, with its settings", async () => {
    const stuck = await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "echo KICKED" });
    expect(stuck.out).toContain("did not answer as expected");
    expect(record()).toMatchObject({ from: before, to: after, confirmed: false });
    writeFileSync(join(tree, "fix.ts"), "export {};\n");
    const fixed = commit("fix");
    running = after.slice(0, 7);
    writeFileSync(PREPARED(), `${live()}\n# a second change\n`);
    const second = await goLive(["--config", PREPARED()]);
    expect(second.status, second.out).toBe(0);
    expect(second.out).toContain("the way back stays where it was");
    expect(record()).toMatchObject({ from: before, to: fixed, confirmed: true });
    expect(theRead(record().kept.split("/").at(-1)!)).toBe(original());
    expect(files("profiles.yaml.before-go-live-")).toHaveLength(2);
    expect(readdirSync(join(data, "backups"))).toHaveLength(2);
    const back = await goLive(["--back"]);
    expect(back.status, back.out).toBe(0);
    assertBack();
  }, 60_000);

  it("release_copies keeps that many of its own copies, the newest, and deletes nothing else", async () => {
    const dir = join(data, "backups");
    mkdirSync(dir, { recursive: true });
    const old = (hex: string, at: string) => `before-go-live-${hex.repeat(12)}-${at}T000000000Z.sqlite`;
    // The names' first part sorts against the time in them.
    const [first, second, third, fourth] = [old("f", "20260101"), old("e", "20260102"), old("a", "20260103"), old("b", "20260104")];
    const others = ["onebrowser-2026-01-01.sqlite", "before-go-live-notes.sqlite", `${first}.part`, "before-x1-20260101.sqlite"];
    for (const name of [first, second, third, fourth, ...others]) writeFileSync(join(dir, name), "made up");
    const keeps = (line: string) => writeFileSync(PREPARED(), `${original()}${line}`);

    keeps("release_copies: 3\n");
    const check = await goLive(["--check", "--config", PREPARED()]);
    expect(check.out).toContain(`these are deleted: ${second}, ${first}; 2 stay with the new one`);
    expect(readdirSync(dir)).toHaveLength(8);

    // Not confirmed: nothing is deleted yet.
    const stuck = await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "echo KICKED" });
    expect(stuck.out).toContain("did not answer as expected");
    expect(readdirSync(dir)).toHaveLength(9);
    const needed = readdirSync(dir).find((name) => name.includes(after.slice(0, 12)))!;

    // The next one is confirmed. The copy the way back needs stays, also where it is over the number.
    writeFileSync(join(tree, "fix.ts"), "export {};\n");
    const fixed = commit("fix");
    running = after.slice(0, 7);
    const later = old("c", "20990101");
    writeFileSync(join(dir, later), "made up");
    keeps("release_copies: 2\n");
    const run = await goLive(["--config", PREPARED(), "--prepared-wins"]);
    expect(run.status, run.out).toBe(0);
    const left = readdirSync(dir);
    const made = left.find((name) => name.includes(fixed.slice(0, 12)))!;
    expect(left.sort()).toEqual([...others, needed, made, later].sort());
  }, 60_000);

  it("without release_copies, and after an unconfirmed go-live whose record names no copy, it deletes none", async () => {
    const dir = join(data, "backups");
    mkdirSync(dir, { recursive: true });
    for (const day of ["01", "02", "03"]) writeFileSync(join(dir, `before-go-live-${"a".repeat(12)}-202601${day}T000000000Z.sqlite`), "made up");
    const stuck = await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "echo KICKED" });
    expect(stuck.out).toContain("did not answer as expected");
    const { copy, ...older } = record() as ReturnType<typeof record> & { copy: string };
    expect(copy).toContain(after.slice(0, 12));
    writeFileSync(join(folder(), "go-live.json"), JSON.stringify(older));
    writeFileSync(join(tree, "fix.ts"), "export {};\n");
    commit("fix");
    running = after.slice(0, 7);
    writeFileSync(PREPARED(), `${live()}release_copies: 2\n`);
    const run = await goLive(["--config", PREPARED()]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).not.toContain("deleted");
    expect(readdirSync(dir)).toHaveLength(5);
  }, 60_000);

  it("never touches the settings while it waits: cut off there, the old build has the old file, and a second run still knows the way back", async () => {
    busy = true;
    const child = spawn(process.execPath, [SCRIPT, "--config", PREPARED(), "--wait", "60"], { env: env(), detached: true });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    await vi.waitFor(() => expect(out).toContain("busy:"), { timeout: 20_000 });
    expect(live()).toBe(original());
    process.kill(-child.pid!, "SIGINT");
    await new Promise((done) => child.on("close", done));
    expect(live()).toBe(original());
    expect(current()).toBe(before);
    busy = false;
    await putLive();
    expect((await goLive(["--back"])).status).toBe(0);
    assertBack();
  }, 60_000);

  it("is finished by running it again where the same commit was switched to and not confirmed (a reboot in the middle)", async () => {
    expect((await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "echo KICKED" })).out).toContain("did not answer as expected");
    running = after.slice(0, 7);
    expect((await goLive([])).out).toContain("nothing to put live");
    const again = await goLive(["--config", PREPARED()]);
    expect(again.status, again.out).toBe(0);
    expect(record()).toMatchObject({ from: before, to: after, confirmed: true });
    expect((await goLive(["--back"])).status).toBe(0);
    assertBack();
  }, 60_000);

  it("never takes the prepared file for its own temporary one", async () => {
    const prepared = `${CONFIG()}.next`;
    writeFileSync(prepared, readFileSync(PREPARED(), "utf8"));
    const text = readFileSync(prepared, "utf8");
    expect((await goLive(["--config", prepared])).status).toBe(0);
    expect((await goLive(["--back"])).status).toBe(0);
    expect(readFileSync(prepared, "utf8")).toBe(text);
    assertBack();
  }, 60_000);

  it("has nothing to go back from where the first go-live restarted nothing", async () => {
    busy = true;
    expect((await goLive(["--config", PREPARED(), "--wait", "0"])).out).toContain("nothing was restarted");
    busy = false;
    const back = await goLive(["--back"]);
    expect(back.status).toBe(1);
    expect(back.out).toContain("nothing to go back from");
    expect(back.out).not.toContain("KICKED");
  }, 60_000);

  it("leaves the record of the go-live before where a later one restarts nothing", async () => {
    await putLive();
    const first = theRead("go-live.json");
    writeFileSync(join(tree, "more.ts"), "export {};\n");
    commit("more");
    busy = true;
    const run = await goLive(["--wait", "0"]);
    expect(run.out).toContain("nothing was restarted (safe-restart exit 2)");
    expect(theRead("go-live.json")).toBe(first);
  }, 60_000);

  /** A file written `seconds` ago, or from now where that is negative: which of two files is newer, without waiting a second for it. */
  const writtenAgo = (file: string, seconds: number) => utimesSync(file, new Date(Date.now() - seconds * 1000), new Date(Date.now() - seconds * 1000));
  const backups = () => (existsSync(join(data, "backups")) ? readdirSync(join(data, "backups")) : []);

  it("names what differs between the live and the prepared file, never a value, and stops where the live one was written later", async () => {
    const edited = `${configYaml((doc) => (doc.daemon.home_ip_check = "https://qqsecret.invalid"))}launchd_label: local.qqlabel\n`;
    writeFileSync(CONFIG(), edited);
    writtenAgo(PREPARED(), 60);
    for (const args of [["--check"], []]) {
      const run = await goLive([...args, "--config", PREPARED()]);
      expect(run.status, run.out).toBe(1);
      expect(run.out).toContain("in the live file and not in the new one: launchd_label");
      expect(run.out).toContain("in the new file and not in the live one: backup_dir");
      expect(run.out).toContain("not the same in the two: daemon.home_ip_check");
      expect(run.out).toContain("the live file was written after");
      expect(run.out).not.toMatch(/qqsecret|qqlabel/);
      expect(live()).toBe(edited);
      expect(current()).toBe(before);
      expect(backups()).toEqual([]);
    }
    const wins = await goLive(["--config", PREPARED(), "--prepared-wins"]);
    expect(wins.status, wins.out).toBe(0);
    expect(live()).toContain("backup_dir: off");
  }, 60_000);

  it("only names the differences where the prepared file is the newer one", async () => {
    writtenAgo(CONFIG(), 60);
    const run = await goLive(["--check", "--config", PREPARED()]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain("in the new file and not in the live one: backup_dir");
  }, 30_000);

  it("stops where the live file is edited while it waits for quiet", async () => {
    busy = true;
    writtenAgo(CONFIG(), 60);
    const child = spawn(process.execPath, [SCRIPT, "--config", PREPARED(), "--wait", "60"], { env: env() });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    await vi.waitFor(() => expect(out).toContain("busy:"), { timeout: 20_000 });
    writeFileSync(CONFIG(), `${original()}# edited during the wait\n`);
    writtenAgo(CONFIG(), -5);
    busy = false;
    const status = await new Promise((done) => child.on("close", done));
    expect(status, out).toBe(1);
    expect(out).toContain("was written after the one that was to take its place");
    expect(out).toContain("safe-restart exit 9");
    expect(out).not.toContain("KICKED");
    expect(live()).toContain("# edited during the wait");
    expect(current()).toBe(before);
  }, 60_000);

  it("--back gives the file it puts back the time it had", async () => {
    writtenAgo(CONFIG(), 3600);
    const was = statSync(CONFIG()).mtimeMs;
    await putLive();
    expect((await goLive(["--back"])).status).toBe(0);
    expect(Math.abs(statSync(CONFIG()).mtimeMs - was)).toBeLessThan(1000);
  }, 60_000);

  it("stops before anything where the drive has not room for the store's copy", async () => {
    for (const args of [["--check"], []]) {
      const run = await goLive([...args, "--config", PREPARED()], { ONEBROWSER_TEST_FREE_BYTES: "1000000" });
      expect(run.status, run.out).toBe(1);
      expect(run.out).toMatch(/has 1 MB free, and \d+ MB are needed/);
    }
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
    expect(existsSync(join(data, "backups"))).toBe(false);
    expect(current()).toBe(before);
    expect(live()).toBe(original());
  }, 30_000);

  it("stops before anything where the copy would leave the home folder's drive under 25 GB, and goes on when told to or where the copy goes to another drive", async () => {
    const size = statSync(join(data, "onebrowser.sqlite")).size;
    const room = (bytes: number) => ({ ONEBROWSER_TEST_FREE_BYTES: String(size + bytes) });
    const gb = 1024 ** 3;
    for (const args of [["--check"], []]) {
      const run = await goLive([...args, "--config", PREPARED()], room(25 * gb - 1));
      expect(run.status, run.out).toBe(1);
      expect(run.out).toContain("STOP: 4 store: the copy would leave 25.0 GB free on the drive the home folder is on, under 25 GB");
    }
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
    expect(existsSync(join(data, "backups"))).toBe(false);
    expect(current()).toBe(before);
    expect(live()).toBe(original());
    const checked = (extra: Record<string, string>, ...args: string[]) => goLive(["--check", "--config", PREPARED(), ...args], extra);
    expect((await checked(room(25 * gb))).status).toBe(0);
    expect((await checked({ ...room(2 * gb), ONEBROWSER_TEST_OTHER_DRIVE: "1" })).status).toBe(0);
    const told = await checked(room(2 * gb), "--low-room-anyway");
    expect(told.status, told.out).toBe(0);
    expect(told.out).toContain("going on all the same (--low-room-anyway): the copy would leave 2.0 GB free");
    // The 1 GB beside the copy is needed whatever is said.
    expect((await checked(room(gb - 1), "--low-room-anyway")).out).toMatch(/STOP: 4 store: .* MB are needed/);
  }, 60_000);

  it("--back is not held up by a full drive: it makes no copy", async () => {
    await putLive();
    const run = await goLive(["--back"], { ONEBROWSER_TEST_FREE_BYTES: "0" });
    expect(run.status, run.out).toBe(0);
    expect(current()).toBe(before);
  }, 60_000);

  it("leaves no half-made copy where the copy fails or does not end", async () => {
    const db = join(data, "onebrowser.sqlite");
    const good = readFileSync(db);
    writeFileSync(db, "not a database, and longer than a header would be. ".repeat(20));
    const failed = await goLive(["--config", PREPARED()]);
    expect(failed.status, failed.out).toBe(1);
    expect(failed.out).toContain("the copy could not be made");
    expect(backups()).toEqual([]);
    writeFileSync(db, good);
    const slow = await goLive(["--config", PREPARED()], { ONEBROWSER_TEST_COPY_MS: "1" });
    expect(slow.status, slow.out).toBe(1);
    expect(slow.out).toContain("was given up: another program may be using the drive");
    expect(backups()).toEqual([]);
    expect(current()).toBe(before);
    expect(live()).toBe(original());
  }, 60_000);

  it("names the steps the store will get, or says it stays, with the drive's room and the copy's time", async () => {
    // Names alone count: the numbers beside them say only when each came.
    const recorded = (names: string[]) => {
      const db = new DatabaseSync(join(data, "onebrowser.sqlite"));
      db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)");
      db.exec("DELETE FROM schema_version");
      for (const name of names) db.prepare("INSERT INTO schema_version (name) VALUES (?)").run(name);
      db.close();
    };
    const said = async () => (await goLive(["--check"])).out;
    expect(await said()).toContain("which steps the new build adds to the store can't be read");
    const names = MIGRATIONS.map((migration) => migration.name);
    recorded(names.slice(0, -2));
    expect(await said()).toContain(`the new build adds 2 steps to the store: ${names.slice(-2).join(", ")}`);
    // As many as ours and more, by number; by name one of ours is still to come.
    recorded([...names.slice(0, -1), "own-notes", "own-more"]);
    expect(await said()).toContain(`the new build adds 1 step to the store: ${names.at(-1)} (--back leaves them in); it holds 2 the new build doesn't know, which stay: own-notes, own-more`);
    recorded(names);
    expect(await said()).toContain("the store stays as it is");
    expect(await said()).not.toContain("doesn't know");
    expect(await said()).toMatch(/the drive it goes to has \d+\.\d GB free/);
    const run = await goLive([]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toMatch(/4 done: copied in \d+ s/);
  }, 60_000);

  it("copies the store while the daemon keeps writing to it", async () => {
    const file = join(data, "onebrowser.sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE much (n INTEGER, words BLOB)");
    db.exec("WITH RECURSIVE one(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM one WHERE i < 4000) INSERT INTO much SELECT i, randomblob(3000) FROM one");
    db.close();
    const writer = spawn(
      process.execPath,
      ["-e", 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("PRAGMA busy_timeout = 5000"); setInterval(() => db.exec("UPDATE much SET n = n + 1 WHERE rowid = 1"), 1); process.stdout.write("writing");', file],
      { env: env() },
    );
    try {
      await new Promise((done) => writer.stdout.once("data", done));
      const run = await goLive(["--config", PREPARED()], { ONEBROWSER_TEST_COPY_MS: "20000" });
      expect(run.status, run.out).toBe(0);
      expect(writer.exitCode).toBeNull();
      expect(backups()).toEqual([expect.stringMatching(/\.sqlite$/)]);
    } finally {
      writer.kill("SIGKILL");
    }
  }, 60_000);

  it("goes on where it was cut off between the switch and the restart, with no reboot", async () => {
    const cut = await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "kill -KILL $$" });
    expect(cut.out).toContain("safe-restart.sh was cut off");
    expect(current()).toBe(after);
    expect(running).toBe(before.slice(0, 7));
    const again = await goLive(["--config", PREPARED()]);
    expect(again.status, again.out).toBe(0);
    expect(record()).toMatchObject({ from: before, to: after, confirmed: true });
    expect((await goLive(["--back"])).status).toBe(0);
    assertBack();
  }, 60_000);

  it("names --back where the run that goes on lacks the settings file the cut one was putting", async () => {
    await goLive(["--config", PREPARED()], { ONEBROWSER_KICKSTART: "kill -KILL $$" });
    // As a cut before the settings went in leaves it: the old file live, and nothing kept yet.
    writeFileSync(CONFIG(), original());
    writtenAgo(CONFIG(), 3600);
    rmSync(join(folder(), files("profiles.yaml.before-go-live-")[0]!));
    const without = await goLive([]);
    expect(without.status).toBe(1);
    expect(without.out).toContain("The way back: --back");
    const withIt = await goLive(["--config", PREPARED()]);
    expect(withIt.status, withIt.out).toBe(0);
    expect(live()).toContain("backup_dir: off");
  }, 60_000);

  it("names the missing launchd_label line where the job and its data folder cannot be found", async () => {
    const none = { ONEBROWSER_OS: "Darwin", ONEBROWSER_DATA_DIR: "" };
    const unnamed = await goLive(["--check", "--config", PREPARED()], none);
    expect(unnamed.status, unnamed.out).toBe(1);
    expect(unnamed.out).toContain("has no launchd_label: line");
    writeFileSync(PREPARED(), `${readFileSync(PREPARED(), "utf8")}launchd_label: com.example.none\n`);
    const named = await goLive(["--check", "--config", PREPARED()], none);
    expect(named.out).toContain("no build at");
    expect(named.out).not.toContain("has no launchd_label");
  }, 30_000);

  it("puts the settings back where nothing was restarted", async () => {
    busy = true;
    const run = await goLive(["--config", PREPARED(), "--wait", "0"]);
    expect(run.status).toBe(1);
    expect(run.out).toContain("nothing was restarted (safe-restart exit 2); run/current and the settings are as they were");
    expect(readFileSync(CONFIG(), "utf8")).toBe(yaml(baseConfig()));
    expect(current()).toBe(before);
  }, 30_000);
});
