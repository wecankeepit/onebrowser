/**
 * Card NU3: the download on Linux. What this file starts: the setup script, in temporary folders, with stand-ins first on PATH for `uname` (says Linux)
 * and `systemctl` (starts and stops what the written unit names; no real systemd is reached), and one for the program that would open a browser. The
 * "daemon" is a stand-in that answers on a free loopback port. The unit is rendered by the program's own src/systemd/unit.ts from its own template.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { foreignNeeded, installLine, neededLibraries, pack, writeRelease } from "../scripts/pack.mjs";

const work = mkdtempSync(join(tmpdir(), "nu3d-"));
const root = join(work, "linux");
const home = join(root, "home");
const units = join(home, ".config", "systemd", "user");
const prefix = join(home, ".local", "share", "onebrowser", "app");
const seen = join(root, "opened.txt");
const calls = join(root, "systemctl.txt");
let port = 0;

function put(at: string, path: string, text: string | Buffer, mode?: number): void {
  mkdirSync(dirname(join(at, path)), { recursive: true });
  writeFileSync(join(at, path), text);
  if (mode) chmodSync(join(at, path), mode);
}
const repo = (path: string): Buffer => readFileSync(new URL(`../${path}`, import.meta.url));

put(root, "fakebin/uname", '#!/bin/bash\nif [ "${1:-}" = -s ]; then echo Linux; else exec /usr/bin/uname "$@"; fi\n', 0o755);
put(root, "fakebin/systemctl", `#!/bin/bash
[ "$1" = --user ] || exit 9
shift; verb="$1"; shift
prop=""
# "show -p NAME --value UNIT"
if [ "$verb" = show ]; then prop="$2"; shift 3; fi
[ "\${1:-}" = --quiet ] && shift
file="${units}/\${1:-}"; pid="$file.pid"
echo "$verb \${1:-}" >>${JSON.stringify(calls)}
stop() { if [ -f "$pid" ]; then kill "$(cat "$pid")" 2>/dev/null; rm -f "$pid"; sleep 0.3; fi; }
running() { [ -f "$pid" ] && kill -0 "$(cat "$pid")" 2>/dev/null; }
case "$verb" in
  show-environment | daemon-reload | disable) ;;
  enable) [ -f "$file" ] ;;
  is-active) running ;;
  show)
    # A unit that is somebody else's: what systemd would say of it, as the test wrote it.
    if [ "$prop" = ExecStart ] && [ -f "$file.foreign" ]; then cat "$file.foreign"
    elif [ -f "$file.foreign" ]; then echo active
    elif [ "$prop" = ExecStart ]; then
      [ -f "$file" ] && sed -n 's/^ExecStart="\\([^"]*\\)".*/{ path=\\1 ; argv[]=\\1 ; ignore_errors=no ; }/p' "$file"
    elif [ -f "$file.going" ]; then rm "$file.going"; echo deactivating; echo gone >>${JSON.stringify(calls)}
    elif [ -f "$file.activating" ]; then echo activating
    elif running; then echo active
    else echo inactive
    fi ;;
  stop)
    # A unit that was between two starts takes a moment to go.
    if [ -f "$file.activating" ]; then rm "$file.activating"; : >"$file.going"; fi
    stop ;;
  restart)
    stop
    while IFS= read -r line; do case "$line" in Environment=*) eval "export \${line#Environment=}" ;; esac; done <"$file"
    eval "set -- $(sed -n 's/^ExecStart=//p' "$file")"
    nohup "$@" >/dev/null 2>&1 </dev/null &
    echo "$!" >"$pid" ;;
  *) exit 9 ;;
esac
`, 0o755);
// Whether services run before the login: yes where the test has written the file.
put(root, "fakebin/loginctl", `#!/bin/bash\n[ "$1" = show-user ] && if [ -f ${JSON.stringify(join(root, "lingers"))} ]; then echo yes; else echo no; fi\n`, 0o755);
// Not asked on Linux; here so that no run can reach the real one.
put(root, "fakebin/lsof", "#!/bin/bash\nexit 1\n", 0o755);
put(root, "fakebin/xdg-open", `#!/bin/bash\nprintf '%s\\n' "$*" >>${JSON.stringify(seen)}\n`, 0o755);

/** A download whose daemon is a stand-in: health with the BUILD it was made with and where it was told to keep things; a sign-in code to the token. */
function download(commit: string, broken = false): string {
  const dir = join(root, `dl-${commit.slice(0, 4)}${broken ? "-broken" : ""}`);
  put(dir, "app/src/main.ts", broken ? "process.exit(1);\n" : [
    'import { createServer } from "node:http";',
    'import { readFileSync, writeFileSync } from "node:fs";',
    'const build = readFileSync(new URL("../BUILD", import.meta.url), "utf8").slice(0, 7);',
    'const e = process.env;',
    'writeFileSync(`${e.HOME}/told.json`, JSON.stringify([e.ONEBROWSER_REPO, e.ONEBROWSER_DATA_DIR, e.ONEBROWSER_CACHE_DIR, e.ONEBROWSER_LOG_DIR, e.ONEBROWSER_BACKUP_DIR]));',
    'createServer((q, a) => {',
    '  if (q.url !== "/api/sign-in/code") return void a.end(JSON.stringify({ ok: true, build }));',
    '  a.statusCode = 201;',
    '  a.end(JSON.stringify({ code: "stand-in_code" }));',
    '}).listen(Number(e.NU3_PORT), "127.0.0.1");',
    "",
  ].join("\n"));
  put(dir, "app/BUILD", `${commit}\n`);
  put(dir, "app/scripts/first-config.mjs", 'import { mkdirSync, writeFileSync } from "node:fs";\nimport { dirname } from "node:path";\nmkdirSync(dirname(process.argv[2]), { recursive: true });\nwriteFileSync(process.argv[2], `node: ${process.argv[3] ?? "linux-0000"}   # its name\\ndaemon:\\n  port: 7700\\n`, { flag: "wx" });\n');
  // What rendering the unit loads, and the one package it may read a settings file with: a real download holds all of src/ and its packages.
  for (const path of ["src/systemd/unit.ts", "src/paths.ts", "src/holds/mini.ts", "src/config/safe-parse.ts", "systemd/onebrowser.service", "scripts/wait-display.sh"]) put(dir, `app/${path}`, repo(path));
  cpSync("node_modules/yaml", join(dir, "app/node_modules/yaml"), { recursive: true, dereference: true });
  put(dir, "app/package.json", '{"type":"module"}\n');
  put(dir, "runtime/bin/node", `#!/bin/bash\nexec -a "$0" ${JSON.stringify(process.execPath)} "$@"\n`, 0o755);
  put(dir, "setup.sh", repo("scripts/setup.sh"), 0o755);
  writeRelease(dir, { product: "onebrowser", version: "1.0.0", commit, os: process.platform, arch: process.arch });
  return dir;
}
const setup = (dir: string, args: string[] = [], env: Record<string, string> = {}): string =>
  execFileSync("/bin/bash", [join(dir, "setup.sh"), ...args, "--home", home, "--port", String(port), "--wait", "8"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: `${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, NU3_PORT: String(port), ONEBROWSER_SETUP_NSSWITCH: join(root, "no-nsswitch"), ONEBROWSER_SETUP_SSSD: join(root, "no-sssd"), ONEBROWSER_SETUP_SSS_SOCKET: join(root, "no-socket"), ...env },
  });
const build = (): Promise<string> => fetch(`http://127.0.0.1:${port}/api/health`).then(async (r) => ((await r.json()) as { build: string }).build);

afterAll(() => {
  const pid = join(units, "onebrowser-app.service.pid");
  if (existsSync(pid)) process.kill(Number(readFileSync(pid, "utf8")));
  // The sign-in page's remover waits a minute on its own.
  spawnSync("pkill", ["-f", basename(work)]);
  rmSync(work, { recursive: true, force: true });
});

describe("setup on Linux", () => {
  it("writes the program's own unit, starts it, updates, goes back when the new one does not answer, and takes it off", async () => {
    port = await new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
    const data = join(home, ".local", "share", "onebrowser");
    // A name nobody can use stops it before anything is made.
    for (const name of ["mini", "Mac Book", "x".repeat(25)]) expect(() => setup(download("a".repeat(40)), ["--no-open", "--name", name]), name).toThrow(/name/);
    expect(existsSync(join(home, ".config/onebrowser/profiles.yaml"))).toBe(false);
    const first = setup(download("a".repeat(40)), ["--no-open", "--name", "attic"]);
    expect(first).toMatch(/1\.0\.0-aaaaaaaaaaaa answers on port/);
    expect(first).toContain("This computer is called attic beside your other ones.");
    expect(first).toMatch(/change it in the line "node:" of .*profiles\.yaml and run {2}bash ".*\/current\/setup\.sh" {2}before you pair this computer/);
    const unit = readFileSync(join(units, "onebrowser-app.service"), "utf8");
    expect(unit.split("\n")[0]).toBe("# written by the onebrowser setup");
    expect(unit).toContain(`ExecStart="${prefix}/current/runtime/bin/node" "${prefix}/current/app/src/main.ts"`);
    expect(unit).toContain(`ExecStartPre=-/bin/sh "${prefix}/current/app/scripts/wait-display.sh"`);
    expect(unit).not.toMatch(/\{\{\w+\}\}/);
    // Its own display file, not the one an installation from the source writes.
    expect(unit).toContain("EnvironmentFile=-%t/onebrowser-app-display.env");
    expect(unit).not.toContain("onebrowser-display.env");
    expect(JSON.parse(readFileSync(join(home, "told.json"), "utf8"))).toEqual([data, data, join(home, ".cache/onebrowser"), join(home, ".local/state/onebrowser/logs"), join(data, "backup")]);
    // What is kept, fetched and logged is this person's only, whatever the home folder lets others see.
    for (const dir of [data, join(home, ".cache/onebrowser"), join(home, ".local/state/onebrowser/logs"), prefix]) expect(statSync(dir).mode & 0o777, dir).toBe(0o700);
    expect(await build()).toBe("aaaaaaa");

    // An update keeps the name, says so where another is asked for, and doesn't speak of it otherwise.
    const update = setup(download("b".repeat(40)), ["--no-open", "--name", "cellar"]);
    expect(update).toMatch(/bbbbbbbbbbbb answers/);
    expect(update).toContain("its name stays as it is there");
    expect(update).not.toContain("is called");
    expect(readFileSync(join(home, ".config/onebrowser/profiles.yaml"), "utf8")).toContain("node: attic ");
    expect(await build()).toBe("bbbbbbb");
    put(root, "lingers", "");
    expect(setup(download("b".repeat(40)), ["--no-open"])).not.toContain("enable-linger");
    rmSync(join(root, "lingers"));
    let said = "";
    try {
      setup(download("c".repeat(40), true), ["--no-open"]);
    } catch (error) {
      said = String((error as { stderr: string }).stderr);
    }
    expect(said).toMatch(/did not answer; 1\.0\.0-bbbbbbbbbbbb is running again\. Logs: journalctl --user -u onebrowser-app/);
    expect(await build()).toBe("bbbbbbb");

    // With a desktop: the opener is given a file, never the address with the code, and only its owner can read the file.
    const page = join(home, "onebrowser-sign-in.html");
    put(home, ".config/onebrowser/token", "MADEUP-token-for-setup\n", 0o600);
    const opened = setup(download("b".repeat(40)), [], { DISPLAY: ":99" });
    expect(opened).toContain("The page is opening in your browser.");
    expect(opened).toContain("loginctl enable-linger");
    expect(opened).not.toMatch(/MADEUP|stand-in_code/);
    expect(readFileSync(seen, "utf8")).toBe(`${page}\n`);
    expect(statSync(page).mode & 0o777).toBe(0o600);
    expect(readFileSync(page, "utf8")).toContain(`location.replace("http://127.0.0.1:${port}/ui/#code=stand-in_code")`);
    // By the Terminal line, the whole of it: its folder goes, and nothing installed or started needs it.
    rmSync(seen);
    const fetched = join(root, "a folder");
    const line = "onebrowser-line";
    mkdirSync(join(root, "from"));
    mkdirSync(fetched);
    cpSync(download("d".repeat(40)), join(root, "from", line), { recursive: true });
    execFileSync("tar", ["-czf", join(root, `${line}.tar.gz`), "-C", join(root, "from"), line]);
    put(root, "linebin/mktemp", `#!/bin/bash\nexec /usr/bin/mktemp -d ${JSON.stringify(join(fetched, "x.XXXXXX"))}\n`, 0o755);
    put(root, "linebin/curl", `#!/bin/bash\ncp ${JSON.stringify(join(root, `${line}.tar.gz`))} .\n`, 0o755);
    put(root, "linebin/xdg-open", `#!/bin/bash\npwd >>${JSON.stringify(seen)}\n`, 0o755);
    const sum = createHash("sha256").update(readFileSync(join(root, `${line}.tar.gz`))).digest("hex");
    const ran = execFileSync("/bin/bash", ["-c", installLine({ base: "https://example.org/get", name: line, sum, os: "linux", needMb: 1 })], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: `${join(root, "linebin")}:${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, NU3_PORT: String(port), ONEBROWSER_SETUP_NSSWITCH: join(root, "no-nsswitch"), ONEBROWSER_SETUP_SSSD: join(root, "no-sssd"), DISPLAY: ":99" },
    });
    expect(ran).toMatch(/dddddddddddd answers/);
    expect(readdirSync(fetched)).toEqual([]);
    expect(readFileSync(seen, "utf8")).toBe("/\n");
    for (const link of ["current", "previous"]) expect(readlinkSync(join(prefix, link)), link).toMatch(/^versions\//);
    expect(readFileSync(join(units, "onebrowser-app.service"), "utf8")).not.toContain(fetched);
    // Again from the installed copy, as setup's last words say, now that the folder is gone.
    expect(setup(join(prefix, "current"), ["--no-open"])).toMatch(/dddddddddddd answers/);
    // Without one: the address and the file the key is in, and nothing is opened.
    rmSync(seen);
    const headless = setup(download("b".repeat(40)), []);
    expect(headless).toContain(`The page is http://127.0.0.1:${port}/ui/ on this computer.`);
    expect(headless).toContain(join(home, ".config/onebrowser/token"));
    expect(existsSync(seen)).toBe(false);

    put(data, "onebrowser.sqlite", "data\n");
    expect(setup(download("b".repeat(40)), ["uninstall"])).toMatch(/Your data is kept/);
    expect(existsSync(join(units, "onebrowser-app.service"))).toBe(false);
    expect(existsSync(join(prefix, "versions"))).toBe(false);
    expect(existsSync(join(data, "onebrowser.sqlite"))).toBe(true);
    await expect(build()).rejects.toThrow();
    expect(readFileSync(calls, "utf8")).toContain("disable onebrowser-app.service");
  }, 120_000);

  it("stops its unit though it is between two starts, and waits until it is gone", () => {
    const named = ["--label", "crashing", "--no-open"];
    // The test above leaves a stand-in where the database goes.
    rmSync(join(home, ".local/share/onebrowser/onebrowser.sqlite"), { force: true });
    setup(download("a".repeat(40)), named);
    const unit = join(units, "crashing.service");
    // It crashed and is about to be started again: not "active", and not gone.
    process.kill(Number(readFileSync(`${unit}.pid`, "utf8")));
    rmSync(`${unit}.pid`);
    writeFileSync(`${unit}.activating`, "");
    writeFileSync(calls, "");
    try {
      setup(download("b".repeat(40)), named);
      const log = readFileSync(calls, "utf8").split("\n");
      const stopped = log.indexOf("stop crashing.service");
      expect(stopped).toBeGreaterThanOrEqual(0);
      expect(log.indexOf("gone")).toBeGreaterThan(stopped);
      expect(log.indexOf("restart crashing.service")).toBeGreaterThan(log.indexOf("gone"));
    } finally {
      setup(download("b".repeat(40)), ["uninstall", "--label", "crashing"]);
    }
  }, 60_000);

  it("leaves somebody else's service of the same name running, and refuses the name", () => {
    const unit = join(units, "theirs.service");
    writeFileSync(`${unit}.foreign`, "{ path=/somewhere/else/bin/node ; argv[]=/somewhere/else/bin/node ; ignore_errors=no ; }\n");
    writeFileSync(calls, "");
    const named = ["--label", "theirs", "--no-open"];
    expect(() => setup(download("a".repeat(40)), named)).toThrow(/starts another program: choose another --label/);
    // A trial with no service leaves it alone too, and so does taking the trial off.
    setup(download("a".repeat(40)), [...named, "--no-service"]);
    setup(download("a".repeat(40)), ["uninstall", "--label", "theirs"]);
    expect(readFileSync(calls, "utf8")).not.toMatch(/^(stop|disable|restart|enable) theirs/m);
    expect(existsSync(unit)).toBe(false);
  }, 60_000);

  it("removes nothing where it can't tell what a running service of that name starts", () => {
    const unit = join(units, "unread.service");
    const named = ["--label", "unread", "--no-open"];
    setup(download("a".repeat(40)), [...named, "--no-service"]);
    writeFileSync(`${unit}.foreign`, `something new: ${prefix}/current/runtime/bin/node\n`);
    writeFileSync(calls, "");
    try {
      expect(() => setup(download("a".repeat(40)), ["uninstall", "--label", "unread"])).toThrow(/can't tell/);
      expect(existsSync(join(prefix, "versions"))).toBe(true);
      expect(readFileSync(calls, "utf8")).not.toMatch(/^(stop|disable) unread/m);
      expect(() => setup(download("b".repeat(40)), named)).toThrow(/can't tell/);
    } finally {
      rmSync(`${unit}.foreign`);
      setup(download("a".repeat(40)), ["uninstall", "--label", "unread"]);
    }
  }, 60_000);

  it("takes a computer with a directory for accounts to have others, whatever it lists, and sss only with settings", async () => {
    put(root, "nsswitch.conf", "passwd: files sss\ngroup: files\n");
    const refusal = (env: Record<string, string>): string => {
      try {
        setup(download("a".repeat(40)), ["--no-open"], { ONEBROWSER_SETUP_NSSWITCH: join(root, "nsswitch.conf"), ...env });
      } catch (error) {
        return `${(error as { stdout?: string }).stdout}${(error as Error).message}`;
      }
      return "";
    };
    put(root, "set/sssd.conf", "");
    put(root, "dropin/conf.d/site.conf", "");
    for (const dir of ["set", "dropin"]) expect(refusal({ ONEBROWSER_SETUP_SSSD: join(root, dir) }), dir).toMatch(/takes accounts from a directory[^]*nothing was installed/);
    // With another account there, so that nothing is installed here: it is that account that is said, and no directory.
    put(root, "sssbin/getent", `#!/bin/bash\nprintf '%s\\n' "me:x:$(id -u):20::/home/me:/bin/bash" ben:x:1201:1201::/home/ben:/bin/zsh\n`, 0o755);
    mkdirSync(join(root, "bare/conf.d"), { recursive: true });
    const bare = refusal({ ONEBROWSER_SETUP_SSSD: join(root, "bare"), PATH: `${join(root, "sssbin")}:${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin` });
    expect(bare).toMatch(/has other accounts[^]*nothing was installed/);
    expect(bare).not.toMatch(/directory/);
    // A conf.d an ordinary account can't list: sssd's socket for names says whether it answers. (Root lists it whatever its mode.)
    if (process.getuid?.() === 0) return;
    mkdirSync(join(root, "kept/conf.d"), { recursive: true });
    chmodSync(join(root, "kept/conf.d"), 0o111);
    const short = mkdtempSync("/tmp/ob-sss-");
    const socket = createServer();
    await new Promise<void>((done) => socket.listen(join(short, "nss"), done));
    try {
      const env = { ONEBROWSER_SETUP_SSSD: join(root, "kept"), PATH: `${join(root, "sssbin")}:${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin` };
      expect(refusal(env)).not.toMatch(/directory/);
      // Linux's list of sockets, made up: flags 00010000 is one that is listened on.
      const listed = (flags: string): string => {
        put(root, "proc-unix", `Num       RefCount Protocol Flags    Type St Inode Path\n0000000000000000: 00000002 00000000 ${flags} 0001 01 4242 ${join(short, "nss")}\n`);
        return join(root, "proc-unix");
      };
      const there = { ...env, ONEBROWSER_SETUP_SSS_SOCKET: join(short, "nss") };
      expect(refusal({ ...there, ONEBROWSER_SETUP_PROC_UNIX: listed("00010000") })).toMatch(/takes accounts from a directory[^]*nothing was installed/);
      // The socket file left behind: nobody listens, so it is no answer.
      expect(refusal({ ...there, ONEBROWSER_SETUP_PROC_UNIX: listed("00000000") })).not.toMatch(/directory/);
      // No list to read: the file counts.
      expect(refusal({ ...there, ONEBROWSER_SETUP_PROC_UNIX: join(root, "no-list") })).toMatch(/takes accounts from a directory[^]*nothing was installed/);
    } finally {
      socket.close();
      rmSync(short, { recursive: true, force: true });
      chmodSync(join(root, "kept/conf.d"), 0o755);
    }
  });

  it("counts another person's account, not the system's or one nobody signs in to", () => {
    put(root, "twobin/getent", `#!/bin/bash\nprintf '%s\\n' root:x:0:0::/root:/bin/bash sddm:x:970:970::/var/lib/sddm:/usr/bin/nologin nobody:x:65534:65534::/:/usr/bin/nologin builder:x:1200:1200::/:/usr/bin/nologin "me:x:$(id -u):20::/home/me:/bin/bash" ben:x:1201:1201::/home/ben:/bin/zsh\n`, 0o755);
    expect(() => setup(download("a".repeat(40)), ["--no-open"], { PATH: `${join(root, "twobin")}:${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin` })).toThrow(/nothing was installed/);
  });

  it("takes a list of accounts it can't have for others, and installs nothing without a yes", () => {
    put(root, "nobin/getent", "#!/bin/bash\nexit 0\n", 0o755);
    let said = "";
    try {
      setup(download("a".repeat(40)), ["--no-open"], { PATH: `${join(root, "nobin")}:${join(root, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin` });
    } catch (error) {
      said = `${(error as { stdout?: string }).stdout}${(error as Error).message}`;
    }
    expect(said).toMatch(/accounts couldn't be counted[^]*nothing was installed/);
  });

  it("leaves a service file it did not write, and changes nothing", () => {
    put(units, "onebrowser-app.service", "[Service]\nExecStart=/bin/true\n");
    expect(() => setup(download("d".repeat(40)), ["--no-open"])).toThrow(/this setup did not write it/);
    expect(readFileSync(join(units, "onebrowser-app.service"), "utf8")).toBe("[Service]\nExecStart=/bin/true\n");
  });
});

/** A 64-bit Linux program with one loaded segment and a list of the libraries it asks for. */
function elf(libraries: string[]): Buffer {
  const strings = Buffer.from(`\0${libraries.join("\0")}\0`);
  const stringsAt = 64 + 2 * 56, dynamicAt = stringsAt + strings.length;
  const bytes = Buffer.alloc(dynamicAt + (libraries.length + 2) * 16);
  bytes.writeUInt32BE(0x7f454c46, 0);
  bytes[4] = 2;
  bytes[5] = 1;
  bytes.writeUInt16LE(62, 18);
  bytes.writeBigUInt64LE(64n, 32);
  bytes.writeUInt16LE(56, 54);
  bytes.writeUInt16LE(2, 56);
  const header = (at: number, type: number, offset: number, address: number, length: number) => {
    bytes.writeUInt32LE(type, at);
    bytes.writeBigUInt64LE(BigInt(offset), at + 8);
    bytes.writeBigUInt64LE(BigInt(address), at + 16);
    bytes.writeBigUInt64LE(BigInt(length), at + 32);
  };
  header(64, 1, 0, 0x400000, bytes.length);
  header(120, 2, dynamicAt, 0x400000 + dynamicAt, (libraries.length + 2) * 16);
  strings.copy(bytes, stringsAt);
  let at = dynamicAt, name = 1;
  const entry = (tag: number, value: number) => {
    bytes.writeBigUInt64LE(BigInt(tag), at);
    bytes.writeBigUInt64LE(BigInt(value), at + 8);
    at += 16;
  };
  for (const library of libraries) {
    entry(1, name);
    name += library.length + 1;
  }
  entry(5, 0x400000 + stringsAt);
  return bytes;
}

describe("a Node for Linux", () => {
  const runtime = ["libdl.so.2", "libstdc++.so.6", "libm.so.6", "libgcc_s.so.1", "libpthread.so.0", "libc.so.6", "libatomic.so.1", "ld-linux-x86-64.so.2"];

  it("is asked what libraries it needs, and one built for a distribution is told apart", () => {
    put(root, "nodes/official", elf(runtime));
    put(root, "nodes/distro", elf(["libuv.so.1", "libnode.so.137", "libc.so.6"]));
    expect(neededLibraries(join(root, "nodes/official"))).toEqual(runtime);
    expect(foreignNeeded(runtime)).toEqual([]);
    expect(foreignNeeded(neededLibraries(join(root, "nodes/distro")))).toEqual(["libuv.so.1", "libnode.so.137"]);
    put(root, "nodes/short", Buffer.from("#!/bin/sh\n"));
    expect(neededLibraries(join(root, "nodes/short"))).toEqual([]);
  });

  it("is refused in a download unless it is a trial", () => {
    const source = join(root, "source");
    put(source, "package.json", '{"version":"1.0.0","type":"module"}\n');
    put(source, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    put(source, "src/main.ts", "export {};\n");
    put(source, "scripts/setup.sh", "#!/bin/bash\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", source, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "one");
    const options = { repo: source, out: join(root, "out"), node: join(root, "nodes/distro"), os: "linux", arch: "x64", nodeVersion: "v24.1.0", install: () => undefined, store: undefined };
    expect(() => pack(options)).toThrow(/2 libraries a bare Linux does not have/);
    const made = pack({ ...options, trial: true });
    expect(made.node.portable).toBe(false);
    expect(existsSync(join(made.folder, "setup.sh"))).toBe(true);
  });

  it("keeps a service file somebody changed beside the new one, at an update and at uninstall, and says so", () => {
    const file = join(units, "onebrowser-app.service");
    const copies = () => readdirSync(units).filter((name) => name.startsWith("onebrowser-app.service.before-"));
    const changed = () => writeFileSync(file, readFileSync(file, "utf8") + "# mine\n");
    const clean = () => { for (const name of copies()) rmSync(join(units, name)); };
    // An earlier case leaves a unit of its own behind.
    rmSync(file, { force: true });
    setup(download("a".repeat(40)), ["--no-open"]);
    clean();

    // As setup wrote it: replaced without a word.
    expect(setup(download("b".repeat(40)), ["--no-open"])).not.toContain("had been changed");
    expect(copies()).toEqual([]);

    changed();
    const said = setup(download("c".repeat(40)), ["--no-open"]);
    expect(copies()).toHaveLength(1);
    expect(said).toContain(`yours is kept as ${join(units, copies()[0]!)}`);
    expect(readFileSync(join(units, copies()[0]!), "utf8")).toMatch(/# mine\n$/);
    expect(readFileSync(file, "utf8")).not.toContain("# mine");

    // No note of what was written last (an installation from before this): a file that differs counts as changed.
    clean();
    rmSync(join(prefix, "service-written"));
    changed();
    expect(setup(download("d".repeat(40)), ["--no-open"])).toContain("had been changed");
    expect(copies()).toHaveLength(1);

    clean();
    changed();
    expect(setup(download("d".repeat(40)), ["uninstall"])).toContain("had been changed");
    expect(existsSync(file)).toBe(false);
    expect(copies()).toHaveLength(1);
    expect(existsSync(prefix)).toBe(false);
    clean();
  }, 90_000);
});
