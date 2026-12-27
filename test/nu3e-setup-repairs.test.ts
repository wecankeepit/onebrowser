/**
 * Card NU3, second reading of setup.sh: the ways it could lose an installation or delete what is not its own.
 *
 * What this file starts: the setup script in temporary folders, with stand-ins first on PATH for `launchctl` (starts and stops what the written agent
 * names; no real launchd is reached), and `expect` to type the sentence at a terminal. The "daemon" is a stand-in that writes a row into a database and
 * answers health on a free loopback port. No real daemon, no real launch agent, no page opened, nothing downloaded.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { writeRelease } from "../scripts/pack.mjs";

const work = realpathSync(mkdtempSync(join(tmpdir(), "nu3e-")));
const downloads = join(work, "downloads");
const bin = join(work, "bin");
const MARK = ".made-by-onebrowser-setup";

function put(root: string, path: string, text: string | Buffer, mode?: number): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  if (mode) chmodSync(join(root, path), mode);
}

// A net under every run: a stand-in that removes only what lies in this test's own folder, and notes anything else it was asked to.
put(bin, "rm", `#!/bin/bash
for a in "$@"; do
  case "$a" in
    -*) ;;
    *..*) echo "$a" >>"$NU3_STUB/refused"; exit 1 ;;
    "$NU3_WORK"/*) ;;
    *) echo "$a" >>"$NU3_STUB/refused"; exit 1 ;;
  esac
done
exec /bin/rm "$@"
`, 0o755);
// And no real lsof, which can wait on a slow drive for minutes: one that shows no listener, so that the port is tried.
put(bin, "lsof", "#!/bin/bash\nexit 1\n", 0o755);
// No real systemd either, on a Linux: every service is reported as not running.
put(bin, "systemctl", '#!/bin/bash\ncase "$*" in *is-active*) exit 1 ;; esac\n', 0o755);
put(bin, "launchctl", `#!/bin/bash
S="$NU3_STUB"
case "$1" in
  print) [ -f "$S/pid" ] && kill -0 "$(cat "$S/pid")" 2>/dev/null && if [ -f "$S/print" ]; then cat "$S/print"; else printf '\\tpath = /stand-in/LaunchAgents/job.plist\\n\\tprogram = %s\\n' "$(cat "$S/program")"; fi ;;
  bootout) echo bootout >>"$S/bootouts"; if [ -f "$S/pid" ]; then kill "$(cat "$S/pid")" 2>/dev/null; rm -f "$S/pid"; sleep 0.2; fi ;;
  bootstrap)
    node="$(sed -n 's/.*<key>ProgramArguments<\\/key><array><string>\\(.*\\)<\\/string><string>.*<\\/string><\\/array>.*/\\1/p' "$3")"
    main="$(sed -n 's/.*<key>ProgramArguments<\\/key><array><string>.*<\\/string><string>\\(.*\\)<\\/string><\\/array>.*/\\1/p' "$3")"
    data="$(sed -n 's/.*<key>ONEBROWSER_DATA_DIR<\\/key><string>\\(.*\\)<\\/string>.*/\\1/p' "$3")"
    echo bootstrap >>"$S/bootstraps"
    if [ -f "$S/refuse-once" ]; then rm "$S/refuse-once"; echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
    if [ -f "$S/refuse" ] && [ "$(readlink "\${node%/runtime/bin/node}")" = "versions/$(cat "$S/refuse")" ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
    ONEBROWSER_DATA_DIR="$data" nohup "$node" "$main" >/dev/null 2>&1 </dev/null &
    echo "$!" >"$S/pid"
    echo "$node" >"$S/program" ;;
esac
`, 0o755);

/** A download whose daemon notes its start in the database and answers health; silent where the home holds `silent-<build>`. */
function download(letter: string): string {
  const dir = join(downloads, letter);
  if (existsSync(dir)) return dir;
  put(dir, "app/src/main.ts", [
    'import { createServer } from "node:http";',
    'import { existsSync, readFileSync } from "node:fs";',
    'import { DatabaseSync } from "node:sqlite";',
    'const build = readFileSync(new URL("../BUILD", import.meta.url), "utf8").slice(0, 7);',
    'const db = new DatabaseSync(`${process.env.ONEBROWSER_DATA_DIR}/onebrowser.sqlite`);',
    'db.exec("PRAGMA journal_mode = WAL");',
    'db.exec("CREATE TABLE IF NOT EXISTS started (build TEXT)");',
    'db.prepare("INSERT INTO started VALUES (?)").run(build);',
    'if (existsSync(`${process.env.HOME}/silent-${build}`)) setInterval(() => {}, 1000);',
    'else createServer((q, a) => a.end(JSON.stringify({ build }))).listen(Number(process.env.NU3_PORT), "127.0.0.1");',
    "",
  ].join("\n"));
  put(dir, "app/BUILD", `${letter.repeat(40)}\n`);
  put(dir, "app/scripts/first-config.mjs", 'import { mkdirSync, writeFileSync } from "node:fs";\nimport { dirname } from "node:path";\nmkdirSync(dirname(process.argv[2]), { recursive: true });\nwriteFileSync(process.argv[2], "daemon:\\n  port: 7700\\n", { flag: "wx" });\n');
  for (let i = 0; i < 20; i += 1) put(dir, `app/src/part${i}.ts`, `// ${i}\n`);
  put(dir, "app/package.json", '{"type":"module"}\n');
  put(dir, "runtime/bin/node", `#!/bin/bash\nexec -a "$0" ${JSON.stringify(process.execPath)} --no-warnings "$@"\n`, 0o755);
  put(dir, "setup.sh", readFileSync(new URL("../scripts/setup.sh", import.meta.url)), 0o755);
  writeRelease(dir, { product: "onebrowser", version: "1.0.0", commit: letter.repeat(40), os: process.platform, arch: process.arch });
  return dir;
}
const id = (letter: string): string => `1.0.0-${letter.repeat(12)}`;

let n = 0;
let at = { root: "", home: "", stub: "", data: "", prefix: "", agent: "", port: 0 };
const freePort = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });

beforeEach(async () => {
  const root = join(work, `case${++n}`);
  const home = join(root, "home");
  const data = process.platform === "linux" ? join(home, ".local/share/onebrowser") : join(home, "Library/Application Support/onebrowser");
  at = { root, home, stub: join(root, "stub"), data, prefix: join(data, "app"), agent: join(home, "Library/LaunchAgents/app.onebrowser.daemon.plist"), port: await freePort() };
  mkdirSync(at.home, { recursive: true });
  mkdirSync(at.stub, { recursive: true });
});
function stopAll(): void {
  spawnSync("pkill", ["-f", work]);
  if (existsSync(join(at.stub, "pid"))) spawnSync("kill", [readFileSync(join(at.stub, "pid"), "utf8").trim()]);
}
afterEach(async () => {
  // Most tests here run setup synchronously; without a pause between them the runner's own messages wait past their limit.
  await new Promise((done) => setTimeout(done, 20));
  stopAll();
  expect(existsSync(join(at.stub, "refused")), "setup asked to remove something outside the test's folder").toBe(false);
});
afterAll(() => {
  stopAll();
  rmSync(work, { recursive: true, force: true });
});

const env = () => ({ PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: at.home, NU3_PORT: String(at.port), NU3_STUB: at.stub, NU3_WORK: work });
const args = (extra: string[]) => [...extra, "--home", at.home, "--port", String(at.port), "--no-open", "--wait", "4"];
/** A run of a download's setup.sh: as a background process unless `service` says through the (stand-in) launch agent. */
function setup(letter: string, extra: string[] = [], { service = false } = {}) {
  const ran = spawnSync("/bin/bash", [join(download(letter), "setup.sh"), ...args([...extra, ...(service ? [] : ["--no-service"])])], { encoding: "utf8", env: env(), timeout: 60_000, killSignal: "SIGKILL" });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
}
/** The same at a terminal, with the sentence typed when it is asked for. */
function typed(letter: string, extra: string[]) {
  const quoted = [join(download(letter), "setup.sh"), "uninstall", "--remove-data", "--home", at.home, ...extra].map((a) => `'${a}'`).join(" ");
  put(at.root, "typed.sh", `exec /bin/bash ${quoted}\n`);
  const script = [
    "set timeout 40",
    "spawn -noecho /bin/bash $env(NU3_TYPED)",
    "expect {",
    '  "to do it: " { send "delete my data\\r"; expect eof }',
    "  eof {}",
    '  timeout { puts "<no prompt>"; exit 98 }',
    "}",
    "exit [lindex [wait] 3]",
    "",
  ].join("\n");
  put(at.root, "typed.exp", script);
  const ran = spawnSync("/usr/bin/expect", ["-f", join(at.root, "typed.exp")], { encoding: "utf8", env: { ...env(), NU3_TYPED: join(at.root, "typed.sh") }, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, killSignal: "SIGKILL" });
  return { code: ran.status, out: ran.stdout.replace(/\r/g, "") };
}

const health = (): string => spawnSync("/usr/bin/curl", ["-s", "--max-time", "2", `http://127.0.0.1:${at.port}/api/health`], { encoding: "utf8" }).stdout;
const current = (): string | null => (existsSync(join(at.prefix, "current")) ? readlinkSync(join(at.prefix, "current")) : null);
const versions = (): string[] => (existsSync(join(at.prefix, "versions")) ? readdirSync(join(at.prefix, "versions")).sort() : []);
const rows = (file: string): string[] => {
  const db = new DatabaseSync(file);
  try {
    return db.prepare("SELECT build FROM started ORDER BY rowid").all().map((row) => String((row as { build: string }).build));
  } finally {
    db.close();
  }
};
const silence = (letter: string) => put(at.home, `silent-${letter.repeat(7)}`, "");
const copies = (): string[] => readdirSync(join(at.data, "before-update")).sort();
const copyFrom = (letter: string): string => join(at.data, "before-update", `onebrowser-from-${id(letter)}.sqlite`);

describe("two runs, and a run that fails", () => {
  it("lets one run at a time, and is not held by what a dead run left", async () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    const first = spawn("/bin/bash", [join(download("b"), "setup.sh"), ...args(["--no-service"])], { env: env(), stdio: "ignore" });
    const done = new Promise((resolve) => first.once("exit", resolve));
    for (let i = 0; i < 100 && current() !== `versions/${id("b")}`; i += 1) await new Promise((r) => setTimeout(r, 100));
    const second = setup("c");
    expect(second.code).not.toBe(0);
    expect(second.err).toContain("another onebrowser setup is running");
    expect(await done).not.toBe(0);
    expect(current()).toBe(`versions/${id("a")}`);
    expect(health()).toContain("aaaaaaa");
    // What a run that died leaves: a note of a process that is gone, and of one whose number went to something else.
    put(at.prefix, ".run/999999", "");
    put(at.prefix, `.run/${process.pid}`, "");
    expect(setup("c")).toMatchObject({ code: 0 });
    expect(health()).toContain("ccccccc");
  }, 60_000);

  it("keeps a working installation when the same version run again does not answer", () => {
    expect(setup("a", [], { service: process.platform === "darwin" }).code).toBe(0);
    silence("a");
    const again = setup("a", [], { service: process.platform === "darwin" });
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("left in place");
    expect(current()).toBe(`versions/${id("a")}`);
    if (process.platform === "darwin") expect(existsSync(at.agent)).toBe(true);
  }, 60_000);

  it.runIf(process.platform === "darwin")("tries launchd again, and goes back where it keeps refusing the new version", () => {
    expect(setup("a", [], { service: true }).code).toBe(0);
    put(at.stub, "refuse-once", "");
    expect(setup("b", [], { service: true })).toMatchObject({ code: 0 });
    expect(health()).toContain("bbbbbbb");
    put(at.stub, "refuse", id("c"));
    const refused = setup("c", [], { service: true });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain(`${id("b")} is running again`);
    expect(current()).toBe(`versions/${id("b")}`);
    expect(health()).toContain("bbbbbbb");
  }, 90_000);

  it("stops a background daemon on uninstall without being told it is one", () => {
    expect(setup("a").code).toBe(0);
    const pid = Number(readFileSync(join(at.prefix, "daemon.pid"), "utf8"));
    expect(setup("a", ["uninstall"], { service: true }).code).toBe(0);
    expect(spawnSync("kill", ["-0", String(pid)]).status).not.toBe(0);
    expect(existsSync(join(at.prefix, "versions"))).toBe(false);
  }, 30_000);
});

describe("the database at an update", () => {
  it("is copied first, and comes back with the old program when the new one does not answer", () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    const failed = setup("b");
    expect(failed.err).toContain(`${id("a")} is running again`);
    // The old program has the database as it was before the new one touched it, and then its own start.
    expect(rows(join(at.data, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "aaaaaaa"]);
    expect(rows(copyFrom("a"))).toEqual(["aaaaaaa"]);
    const aside = readdirSync(join(at.data, "set-aside"));
    expect(aside).toHaveLength(1);
    expect(rows(join(at.data, "set-aside", aside[0]!, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "bbbbbbb"]);
    expect(failed.err).toContain(join(at.data, "set-aside"));
    // A good update leaves only the latest copy, and sets nothing aside.
    expect(setup("c").code).toBe(0);
    expect(rows(copyFrom("a"))).toEqual(["aaaaaaa", "aaaaaaa"]);
    expect(copies()).toEqual([`onebrowser-from-${id("a")}.sqlite`]);
    expect(readdirSync(join(at.data, "set-aside"))).toHaveLength(1);
  }, 60_000);

  it("says how to get back what the new version made of it, and the line it prints does that", () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    const line = setup("b").err.split("\n").find((printed) => printed.startsWith("  "))!.trim();
    rmSync(join(at.home, "silent-bbbbbbb"));
    expect(setup("b").code).toBe(0);
    // As printed, with a shorter wait for the stand-in to stop.
    expect(line).toContain("sleep 10; ");
    expect(spawnSync("/bin/bash", ["-c", line.replace("sleep 10; ", "sleep 1; ")], { env: env() }).status).toBe(0);
    expect(setup("b").code).toBe(0);
    expect(rows(join(at.data, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "bbbbbbb", "bbbbbbb"]);
  }, 120_000);

  it("stays where it is when the copy can't be put back, as on a full disk", () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    put(bin, "cp", '#!/bin/bash\nfor last in "$@"; do :; done\ncase "$last" in *.restoring) head -c 100 "$2" >"$last"; echo "cp: No space left on device" >&2; exit 1 ;; esac\nexec /bin/cp "$@"\n', 0o755);
    try {
      const failed = setup("b");
      expect(failed.code).not.toBe(0);
      expect(failed.err).toContain("could not be put back");
      expect(rows(join(at.data, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "bbbbbbb"]);
      expect(rows(copyFrom("a"))).toEqual(["aaaaaaa"]);
      expect(existsSync(join(at.data, "onebrowser.sqlite.restoring"))).toBe(false);
    } finally {
      rmSync(join(bin, "cp"), { force: true });
    }
  }, 60_000);

  it("keeps the good copy when the older download is run after an update that broke off", async () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    const broken = spawn("/bin/bash", [join(download("b"), "setup.sh"), ...args(["--no-service", "--wait", "30"])], { env: env(), stdio: "ignore" });
    const gone = new Promise((resolve) => broken.once("exit", resolve));
    // Cut off once the new version has written to the database.
    const touched = () => { try { return rows(join(at.data, "onebrowser.sqlite")).includes("bbbbbbb"); } catch { return false; } };
    for (let i = 0; i < 200 && !touched(); i += 1) await new Promise((r) => setTimeout(r, 100));
    broken.kill("SIGKILL");
    await gone;
    expect(setup("a")).toMatchObject({ code: 0 });
    expect(rows(copyFrom("a"))).toEqual(["aaaaaaa"]);
    expect(rows(copyFrom("b"))).toEqual(["aaaaaaa", "bbbbbbb"]);
  }, 60_000);

  it("keeps a version's own copy through a step back to it", () => {
    for (const letter of ["a", "b"]) expect(setup(letter).code, letter).toBe(0);
    expect(setup("a").code).toBe(0);
    expect(rows(copyFrom("a"))).toEqual(["aaaaaaa"]);
    expect(rows(copyFrom("b"))).toEqual(["aaaaaaa", "bbbbbbb"]);
    // Going on from there, only what can still be wanted is kept.
    expect(setup("c").code).toBe(0);
    expect(copies()).toEqual([`onebrowser-from-${id("a")}.sqlite`]);
  }, 60_000);

  it("goes back to the version that last answered when the one that broke off is run again and still does not", async () => {
    expect(setup("a").code).toBe(0);
    silence("b");
    const broken = spawn("/bin/bash", [join(download("b"), "setup.sh"), ...args(["--no-service", "--wait", "30"])], { env: env(), stdio: "ignore" });
    const gone = new Promise((resolve) => broken.once("exit", resolve));
    const touched = () => { try { return rows(join(at.data, "onebrowser.sqlite")).includes("bbbbbbb"); } catch { return false; } };
    for (let i = 0; i < 200 && !touched(); i += 1) await new Promise((r) => setTimeout(r, 100));
    broken.kill("SIGKILL");
    await gone;
    const again = setup("b");
    expect(again.err).toContain(`${id("a")} is running again`);
    expect(current()).toBe(`versions/${id("a")}`);
    expect(health()).toContain("aaaaaaa");
    expect(rows(join(at.data, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "aaaaaaa"]);
    expect(rows(copyFrom("a"))).toEqual(["aaaaaaa"]);
  }, 60_000);

  it("does not go back where the version the mark stands beside answers before it is stopped", () => {
    for (const letter of ["a", "b"]) expect(setup(letter).code, letter).toBe(0);
    // The mark an update leaves when it is cut off during its wait, beside a version that has been serving since.
    symlinkSync(`versions/${id("a")}`, join(at.prefix, "before"));
    // Its next start misses.
    silence("b");
    const again = setup("b");
    expect(again.err).toContain("left in place");
    expect(current()).toBe(`versions/${id("b")}`);
    expect(rows(join(at.data, "onebrowser.sqlite"))).toEqual(["aaaaaaa", "bbbbbbb", "bbbbbbb"]);
    expect(existsSync(join(at.prefix, "before"))).toBe(false);
    expect(readlinkSync(join(at.prefix, "previous"))).toBe(`versions/${id("a")}`);
  }, 60_000);

  it("is not switched over where it cannot be copied", () => {
    expect(setup("a").code).toBe(0);
    spawnSync("pkill", ["-f", at.root]);
    for (const extra of ["", "-wal", "-shm"]) rmSync(join(at.data, `onebrowser.sqlite${extra}`), { force: true });
    writeFileSync(join(at.data, "onebrowser.sqlite"), "this is no database, ".repeat(400));
    const failed = setup("b");
    expect(failed.code).not.toBe(0);
    expect(failed.err).toContain("could not be copied");
    expect(current()).toBe(`versions/${id("a")}`);
    expect(versions()).toContain(id("a"));
  }, 60_000);
});

describe.runIf(process.platform === "darwin")("a service of the same name that is somebody else's", () => {
  /** A loaded job under our default label whose program is elsewhere, with no file of ours. */
  function other(): number {
    const job = spawn("/bin/sleep", ["600"], { stdio: "ignore", detached: true });
    job.unref();
    put(at.stub, "pid", `${job.pid}\n`);
    put(at.stub, "program", "/somewhere/else/runtime/bin/node\n");
    return job.pid!;
  }
  // Not `kill -0`: a stopped child of this process that is not yet reaped would still answer to it.
  const alive = (pid: number) => /^[^Z\s]/.test(spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).stdout.trim());

  it("is not stopped, and an installation refuses its name before anything is made", () => {
    const pid = other();
    expect(setup("a", ["uninstall"], { service: true }).code).toBe(0);
    expect(alive(pid)).toBe(true);
    const refused = setup("a", [], { service: true });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("choose another --label");
    expect(existsSync(at.data)).toBe(false);
    // A trial with no service leaves it alone too, and so does taking the trial off.
    expect(setup("a").code).toBe(0);
    expect(setup("a", ["uninstall"]).code).toBe(0);
    expect(alive(pid)).toBe(true);
    expect(existsSync(join(at.stub, "bootouts"))).toBe(false);
  }, 60_000);

  it("is not stopped though a file of ours is there", () => {
    expect(setup("a", [], { service: true }).code).toBe(0);
    spawnSync("kill", [readFileSync(join(at.stub, "pid"), "utf8").trim()]);
    const pid = other();
    expect(setup("a", ["uninstall"], { service: true }).code).toBe(0);
    expect(alive(pid)).toBe(true);
    expect(existsSync(at.agent)).toBe(false);
  }, 60_000);

  it("is not taken for ours, and nothing is removed, where what launchd says of it reads otherwise", () => {
    expect(setup("a", [], { service: true }).code).toBe(0);
    const pid = Number(readFileSync(join(at.stub, "pid"), "utf8"));
    // Our own folder is named, but not on a program line.
    put(at.stub, "print", `\tworking directory = ${at.prefix}/current/app\n\tstarts = ${at.prefix}/current/runtime/bin/node\n`);
    const refused = setup("a", ["uninstall"], { service: true });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("can't tell");
    expect(alive(pid)).toBe(true);
    expect(existsSync(at.agent)).toBe(true);
    expect(existsSync(join(at.prefix, "versions", id("a")))).toBe(true);
    expect(setup("b", [], { service: true }).err).toContain("can't tell");
    expect(current()).toBe(`versions/${id("a")}`);
  }, 60_000);

  it("keeps its file when it starts another installation", () => {
    put(at.home, "Library/LaunchAgents/app.onebrowser.daemon.plist", "<string>/somewhere/else/current/runtime/bin/node</string>\n");
    const refused = setup("a", [], { service: true });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("starts another installation");
    expect(readFileSync(at.agent, "utf8")).toContain("/somewhere/else/");
  }, 60_000);
});

/** Versions set aside, by the version each was. */
const asides = (): string[] => (existsSync(join(at.prefix, "set-aside")) ? readdirSync(join(at.prefix, "set-aside")).sort() : []);
const kept = (letter: string): string => {
  const name = asides().find((dir) => dir.startsWith(`changed-${id(letter)}-`));
  expect(name, `${letter} set aside`).toBeDefined();
  return join(at.prefix, "set-aside", name!);
};
const installed = (letter: string, path: string): string => join(at.prefix, "versions", id(letter), path);
/** What a person might do to the program: change a file of it, and put one of their own in. */
function change(letter: string): void {
  appendFileSync(installed(letter, "app/src/part1.ts"), "// mine\n");
  writeFileSync(installed(letter, "app/src/my-own.ts"), "// mine too\n");
}

describe("what somebody changed in the program", () => {
  it("is set aside at an update, whole, said at the end, and never deleted by a later one", () => {
    expect(setup("a").code).toBe(0);
    change("a");
    const updated = setup("b");
    expect(updated.code).toBe(0);
    const dir = kept("a");
    expect(updated.out.trim().split("\n").at(-1)).toBe(`A version of the program that was not as downloaded is kept, whole, in ${dir}: what was changed in it is not in the version installed now.`);
    expect(versions()).toEqual([id("b")]);
    // The way back leads to it where it is now.
    expect(realpathSync(join(at.prefix, "previous"))).toBe(dir);
    for (const letter of ["c", "d"]) expect(setup(letter).out, letter).not.toContain("not as downloaded");
    expect(versions()).toEqual([id("c"), id("d")]);
    expect(readFileSync(join(dir, "app/src/part1.ts"), "utf8")).toBe("// 1\n// mine\n");
    expect(readFileSync(join(dir, "app/src/my-own.ts"), "utf8")).toBe("// mine too\n");
  }, 60_000);

  it("is set aside when the same version is installed again, and the fresh one is as downloaded", () => {
    for (const letter of ["a", "b"]) expect(setup(letter).code, letter).toBe(0);
    change("b");
    const again = setup("b");
    expect(again.code).toBe(0);
    expect(again.out).toContain(`is kept, whole, in ${kept("b")}`);
    expect(readFileSync(installed("b", "app/src/part1.ts"), "utf8")).toBe("// 1\n");
    expect(existsSync(installed("b", "app/src/my-own.ts"))).toBe(false);
    expect(readFileSync(join(kept("b"), "app/src/my-own.ts"), "utf8")).toBe("// mine too\n");
    expect(readlinkSync(join(at.prefix, "previous"))).toBe(`versions/${id("a")}`);
  }, 60_000);

  it("counts a file taken away, or a list that can't be read, and not what the Finder leaves", () => {
    for (const letter of ["a", "b"]) expect(setup(letter).code, letter).toBe(0);
    writeFileSync(installed("a", "app/.DS_Store"), "finder");
    rmSync(installed("b", "app/src/part2.ts"));
    expect(setup("c").code).toBe(0);
    expect(asides()).toEqual([expect.stringContaining(id("b"))]);
    expect(versions()).toEqual([id("c")]);
    rmSync(installed("c", "RELEASE.json"));
    expect(setup("d").code).toBe(0);
    expect(existsSync(kept("c"))).toBe(true);
  }, 60_000);

  it("stays through uninstall, which says where it is", () => {
    for (const letter of ["a", "b"]) expect(setup(letter).code, letter).toBe(0);
    change("b");
    const removed = setup("b", ["uninstall"]);
    expect(removed.code).toBe(0);
    expect(removed.out).toContain(`Kept, because it was not as downloaded: ${kept("b")}`);
    expect(versions()).toEqual([]);
    expect(current()).toBeNull();
    expect(asides()).toHaveLength(1);
    expect(readFileSync(join(kept("b"), "app/src/my-own.ts"), "utf8")).toBe("// mine too\n");
    // And the folder takes an installation again.
    expect(setup("c").code).toBe(0);
    expect(asides()).toHaveLength(1);
  }, 60_000);
});

describe.runIf(process.platform === "darwin")("what the system says of who holds the port", () => {
  const stand = () => join(at.root, "asked");
  /** setup with this `lsof` first on PATH. */
  const run = (letter: string, lsof: string) => {
    put(stand(), "lsof", `#!/bin/bash\n${lsof}\n`, 0o755);
    const ran = spawnSync("/bin/bash", [join(download(letter), "setup.sh"), ...args(["--no-service"])], { encoding: "utf8", env: { ...env(), PATH: `${stand()}:${env().PATH}` }, timeout: 25_000, killSignal: "SIGKILL" });
    return { code: ran.status, out: ran.stdout, err: ran.stderr };
  };

  it("is believed where it names a listener", () => {
    const refused = run("a", "exit 0");
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("another program already listens");
    expect(versions()).toEqual([]);
  }, 30_000);

  it("is waited for 5 s where it says nothing, is said, and the port is tried all the same", async () => {
    const free = run("a", "exec /bin/sleep 30");
    expect(free.code, free.err).toBe(0);
    expect(free.out).toContain(`didn't say in 5 s who holds port ${at.port}`);
    expect(health()).toContain("aaaaaaa");
    // Another program's: taken, by trying it, and nothing is made.
    expect(setup("a", ["uninstall"]).code).toBe(0);
    const other = createServer();
    await new Promise<void>((done) => other.listen(at.port, "127.0.0.1", done));
    try {
      const refused = run("b", "exec /bin/sleep 30");
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain("another program already listens");
      expect(versions()).toEqual([]);
    } finally {
      other.close();
    }
  }, 60_000);

  it("is not waited for though it ignores the signal to end, or leaves something of itself behind", () => {
    const deaf = run("a", 'trap "" TERM INT HUP\n/bin/sleep 30');
    expect(deaf.code, deaf.err).toBe(0);
    expect(deaf.out).toContain("didn't say in 5 s");
    expect(health()).toContain("aaaaaaa");
  }, 30_000);
});

describe("what is in the program folder", () => {
  it("keeps the version before when the same one is installed again", () => {
    for (const letter of ["a", "b", "b"]) expect(setup(letter).code, letter).toBe(0);
    expect(versions()).toEqual([id("a"), id("b")]);
    expect(setup("c").code).toBe(0);
    expect(versions()).toEqual([id("b"), id("c")]);
  }, 60_000);

  it("still knows which version was running after an update that was cut off", () => {
    for (const letter of ["a", "b", "c"]) expect(setup(letter).code, letter).toBe(0);
    // Cut off between the switch and the answer: the link names the new version, the note the one that was running.
    cpSync(download("d"), join(at.prefix, "versions", id("d")), { recursive: true });
    rmSync(join(at.prefix, "current"));
    symlinkSync(`versions/${id("d")}`, join(at.prefix, "current"));
    symlinkSync(`versions/${id("c")}`, join(at.prefix, "before"));
    expect(setup("d")).toMatchObject({ code: 0 });
    expect(versions()).toEqual([id("c"), id("d")]);
  }, 60_000);

  it("never trusts half a copy", () => {
    expect(setup("a").code).toBe(0);
    // A copy that is cut short after RELEASE.json and a few files, once.
    put(bin, "cp", `#!/bin/bash\nif [ -f "$NU3_STUB/cp-breaks" ] && [ "$1" = -R ]; then rm "$NU3_STUB/cp-breaks"; mkdir -p "$3/app"; /bin/cp "$2/RELEASE.json" "$3/"; /bin/cp -R "$2/runtime" "$3/"; /bin/cp "$2/app/BUILD" "$3/app/"; echo "cp: No space left on device" >&2; exit 1; fi\nexec /bin/cp "$@"\n`, 0o755);
    try {
      put(at.stub, "cp-breaks", "");
      expect(setup("b").code).not.toBe(0);
      expect(health()).toContain("aaaaaaa");
      expect(setup("b")).toMatchObject({ code: 0 });
      expect(health()).toContain("bbbbbbb");
      // And a version that was damaged where it lies is put right.
      appendFileSync(join(at.prefix, "versions", id("b"), "app/src/part3.ts"), "// damaged\n");
      expect(setup("b").code).toBe(0);
      expect(readFileSync(join(at.prefix, "versions", id("b"), "app/src/part3.ts"), "utf8")).toBe("// 3\n");
      expect(versions()).toEqual([id("a"), id("b")]);
    } finally {
      rmSync(join(bin, "cp"), { force: true });
    }
  }, 60_000);

  it("goes only into an empty folder or its own, and changes nothing about another", () => {
    const project = join(at.home, "project");
    put(project, "versions/my-work/notes", "mine\n");
    chmodSync(project, 0o755);
    const refused = setup("a", ["--prefix", project]);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("did not make it");
    expect(readFileSync(join(project, "versions/my-work/notes"), "utf8")).toBe("mine\n");
    expect(statSync(project).mode & 0o777).toBe(0o755);
    expect(readdirSync(project)).toEqual(["versions"]);
    expect(setup("a", ["uninstall", "--prefix", project]).code).toBe(0);
    expect(existsSync(join(project, "versions/my-work/notes"))).toBe(true);

    const empty = join(at.home, "empty");
    mkdirSync(empty, { mode: 0o755 });
    chmodSync(empty, 0o755);
    expect(setup("a", ["--prefix", empty]).code).toBe(0);
    expect(statSync(empty).mode & 0o777).toBe(0o755);
    expect(setup("a", ["uninstall", "--prefix", empty]).code).toBe(0);
    expect(existsSync(join(empty, "versions"))).toBe(false);
  }, 60_000);
});

describe("an archive", () => {
  it("is unpacked only against a sum, or when the person says it is unchecked", () => {
    mkdirSync(at.root, { recursive: true });
    const archive = join(at.root, "one.tar.gz");
    cpSync(download("a"), join(at.root, "onebrowser-a"), { recursive: true });
    execFileSync("tar", ["-czf", archive, "-C", at.root, "onebrowser-a"]);
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");

    const bare = setup("a", ["--archive", archive]);
    expect(bare.code).not.toBe(0);
    expect(bare.err).toContain("--unchecked");
    const wrong = setup("a", ["--archive", archive, "--sha256", "0".repeat(64)]);
    expect(wrong.err).toContain("does not match");
    expect(existsSync(at.data)).toBe(false);
    expect(setup("a", ["--archive", archive, "--sha256", sum.toUpperCase()]).code).toBe(0);
    expect(setup("a", ["--archive", archive, "--unchecked"]).code).toBe(0);
    writeFileSync(`${archive}.sha256`, `${sum}  one.tar.gz\n`);
    expect(setup("a", ["--archive", archive]).code).toBe(0);
    expect(health()).toContain("aaaaaaa");
  }, 60_000);
});

describe.runIf(existsSync("/usr/bin/expect"))("deleting the data", () => {
  const conf = () => join(at.home, ".config/onebrowser");

  it("says that changed versions are among what it would delete", () => {
    expect(setup("a").code).toBe(0);
    change("a");
    const removed = typed("a", []);
    expect(removed.out.indexOf("Among them are versions of the program")).toBeGreaterThan(-1);
    expect(removed.out.indexOf("Among them are versions of the program")).toBeLessThan(removed.out.indexOf("to do it: "));
    expect(removed.out).toContain("data deleted");
  }, 60_000);

  it("deletes the folders setup made, through a link to where the data really is", () => {
    expect(setup("a").code).toBe(0);
    for (const dir of [at.data, conf()]) expect(existsSync(join(dir, MARK)), dir).toBe(true);
    const disk = join(at.root, "disk");
    renameSync(at.data, disk);
    symlinkSync(disk, at.data);
    const removed = typed("a", []);
    expect(removed.out).toContain("data deleted");
    expect(removed.out).toContain(disk);
    expect(existsSync(disk)).toBe(false);
    expect(existsSync(at.data)).toBe(false);
    expect(existsSync(conf())).toBe(false);
  }, 60_000);

  it("counts /, a home folder and what holds one as not to be deleted", () => {
    // The guard alone, so that nothing that could delete ever runs against these.
    const source = readFileSync(new URL("../scripts/setup.sh", import.meta.url), "utf8");
    const functions = source.slice(source.indexOf("real() {"), source.indexOf("# The service of an installation from the source"));
    expect(functions).not.toMatch(/\brm\b/);
    const holds = (folder: string) => spawnSync("/bin/bash", ["-c", `set -euo pipefail\nHOME_DIR="$1"\n${functions}\nholds_home "$2"`, "guard", at.home, folder], { env: env() }).status === 0;
    for (const folder of ["/", at.home, at.root, work]) expect(holds(folder), folder).toBe(true);
    for (const folder of [join(at.home, "Library"), at.stub]) expect(holds(folder), folder).toBe(false);
  });

  it("refuses a home folder and what holds it, however they are written", () => {
    put(at.home, "letter.txt", "mine\n");
    // Even with the mark in them.
    put(at.home, MARK, "");
    for (const data of [`${at.home}//`, at.root]) {
      const refused = typed("a", ["--data", data]);
      expect(refused.out, data).toContain("refusing to delete");
      expect(refused.code, data).not.toBe(0);
    }
    expect(readFileSync(join(at.home, "letter.txt"), "utf8")).toBe("mine\n");
  }, 60_000);

  it("leaves a folder it did not make, and names it", () => {
    put(at.data, "from-before", "mine\n");
    chmodSync(at.data, 0o755);
    expect(setup("a").code).toBe(0);
    expect(statSync(at.data).mode & 0o777).toBe(0o755);
    const removed = typed("a", []);
    expect(removed.out).toContain("not made by this setup");
    expect(readFileSync(join(at.data, "from-before"), "utf8")).toBe("mine\n");
    expect(existsSync(conf())).toBe(false);
  }, 60_000);

  it("deletes nothing while an installation from the source has its service there", () => {
    expect(setup("a").code).toBe(0);
    const service = process.platform === "linux" ? ".config/systemd/user/onebrowser.service" : "Library/LaunchAgents/org.example.onebrowser.plist";
    put(at.home, service, process.platform === "linux" ? 'ExecStart="/usr/bin/node" "/somewhere/onebrowser/src/main.ts"\n' : "<string>org.example.onebrowser</string>\n<string>/somewhere/onebrowser/run/current/src/main.ts</string>\n");
    const removed = typed("a", []);
    expect(removed.out).toContain("installation from the source");
    expect(removed.out).toContain(at.data);
    expect(removed.out).not.toContain("to do it:");
    expect(existsSync(join(at.data, "onebrowser.sqlite"))).toBe(true);
    expect(existsSync(conf())).toBe(true);
  }, 60_000);
});
