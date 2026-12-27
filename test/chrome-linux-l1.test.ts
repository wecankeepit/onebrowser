/**
 * Card L1: the daemon's own Chrome supervisor on Linux (the anon profile only), tried with fixtures. No real Chrome is started and no real site is
 * touched: the binary choice is a PATH of temporary folders, the launch is a fixture script, and the process reading is real `ps` run on a
 * fixture process, so on the Linux box the same file proves procps takes the forms the daemon uses. The Mac's behaviour is pinned beside it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChromeMissingError, LINUX_CHROME_NAMES, defaultChromeBinary, findChrome } from "../src/chrome/binary.ts";
import { cloneRoot } from "../src/chrome/clones.ts";
import { CHROME_BINARY, chromeArgs } from "../src/chrome/flags.ts";
import { browserPidIn, findBrowserPid, launchChrome } from "../src/chrome/launch.ts";
import { findStaleChrome, memoryMb, profileMemoryMb, profilePids, psBinary } from "../src/chrome/stale.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "l1-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A folder holding these names as executable (or not) files. */
function folder(name: string, files: Record<string, { mode: number } | "dir">): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, kind] of Object.entries(files)) {
    if (kind === "dir") mkdirSync(join(dir, file));
    else {
      writeFileSync(join(dir, file), "#!/bin/sh\n");
      chmodSync(join(dir, file), kind.mode);
    }
  }
  return dir;
}
const EXEC = { mode: 0o755 };
const PLAIN = { mode: 0o644 };

describe("which Chrome, by platform (card L1)", () => {
  it("lists the Linux names as the card ruled, and says no path for them", () => {
    expect([...LINUX_CHROME_NAMES]).toEqual(["google-chrome-stable", "google-chrome", "chromium"]);
    expect(CHROME_BINARY).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  });

  it("macOS: the one path it always had, whatever PATH holds", () => {
    const bin = folder("bin", { "google-chrome-stable": EXEC, chromium: EXEC });
    expect(defaultChromeBinary({ platform: "darwin", pathEnv: bin })).toBe(CHROME_BINARY);
    expect(findChrome(undefined, { platform: "darwin", pathEnv: bin, executable: () => true })).toBe(CHROME_BINARY);
  });

  it("Linux: the first of google-chrome-stable, google-chrome, chromium on PATH, by name before folder", () => {
    const a = folder("a", { chromium: EXEC, "google-chrome": EXEC });
    const b = folder("b", { "google-chrome-stable": EXEC });
    expect(defaultChromeBinary({ platform: "linux", pathEnv: `${a}:${b}` })).toBe(join(b, "google-chrome-stable"));
    expect(defaultChromeBinary({ platform: "linux", pathEnv: a })).toBe(join(a, "google-chrome"));
    const c = folder("c", { chromium: EXEC });
    expect(defaultChromeBinary({ platform: "linux", pathEnv: c })).toBe(join(c, "chromium"));
  });

  it("Linux: a file that is not executable, a directory of that name, an empty or missing PATH are not a Chrome", () => {
    const plain = folder("plain", { "google-chrome-stable": PLAIN, "google-chrome": "dir" });
    expect(defaultChromeBinary({ platform: "linux", pathEnv: plain })).toBeNull();
    expect(defaultChromeBinary({ platform: "linux", pathEnv: "" })).toBeNull();
    expect(defaultChromeBinary({ platform: "linux", pathEnv: `::${join(root, "nowhere")}:` })).toBeNull();
    // It moves on to a later name or folder that is one.
    const real = folder("real", { chromium: EXEC });
    expect(defaultChromeBinary({ platform: "linux", pathEnv: `${plain}:${real}` })).toBe(join(real, "chromium"));
  });

  it("a configured path is the browser, on either platform, and is not looked for on PATH", () => {
    const bin = folder("bin", { "google-chrome-stable": EXEC });
    const mine = folder("mine", { "my-chrome": EXEC });
    expect(findChrome(join(mine, "my-chrome"), { platform: "linux", pathEnv: bin })).toBe(join(mine, "my-chrome"));
    expect(findChrome(join(mine, "my-chrome"), { platform: "darwin" })).toBe(join(mine, "my-chrome"));
    expect(findChrome(undefined, { platform: "linux", pathEnv: bin })).toBe(join(bin, "google-chrome-stable"));
  });

  it("says what the platform expected when there is none", () => {
    const linuxNone = (() => {
      try {
        findChrome(undefined, { platform: "linux", pathEnv: "" });
      } catch (error) {
        return error as Error;
      }
      throw new Error("did not throw");
    })();
    expect(linuxNone).toBeInstanceOf(ChromeMissingError);
    expect(linuxNone.message).toBe("Chrome was not found: none of google-chrome-stable, google-chrome, chromium is an executable file on PATH. Install one of them, or set chrome_binary in the config to the browser's full path.");

    const linuxNamed = (() => {
      try {
        findChrome("/opt/nope/chrome", { platform: "linux" });
      } catch (error) {
        return error as Error;
      }
      throw new Error("did not throw");
    })();
    expect(linuxNamed.message).toBe("Chrome is not executable at /opt/nope/chrome (the config's chrome_binary). Install it there, or set chrome_binary in the config to the browser's full path.");

    // macOS says what it always said, for its own path and for a named one.
    expect(() => findChrome(CHROME_BINARY, { platform: "darwin", executable: () => false })).toThrow(
      "Google Chrome is not executable at /Applications/Google Chrome.app/Contents/MacOS/Google Chrome. onebrowser drives the owner's own Chrome; install it at the standard Applications path.",
    );
    expect(() => findChrome(undefined, { platform: "darwin", executable: () => false })).toThrow(/install it at the standard Applications path/);
    expect(() => findChrome("/nope/Google Chrome", { platform: "darwin" })).toThrow(/install it at the standard/);
  });
});

describe("the config key chrome_binary (card L1)", () => {
  it("is absent on the mini (null), and a full path when given; a relative one is refused by name", () => {
    expect(parseConfig(configYaml()).chrome_binary).toBeNull();
    expect(parseConfig(configYaml((doc) => { doc.chrome_binary = "/usr/bin/chromium"; })).chrome_binary).toBe("/usr/bin/chromium");
    expect(() => parseConfig(configYaml((doc) => { doc.chrome_binary = "chromium"; }))).toThrow(/chrome_binary/);
  });
});

describe("the launch on Linux (card L1)", () => {
  let child: ChildProcess | null = null;
  afterEach(() => {
    child?.kill("SIGKILL");
    child = null;
  });

  it("is a direct spawn of the binary with the same arguments the Mac passes, even for a path that looks like an app bundle, and never `open`", async () => {
    const out = join(root, "argv.txt");
    const fake = join(root, "Fake.app", "Contents", "MacOS", "chrome");
    mkdirSync(join(root, "Fake.app", "Contents", "MacOS"), { recursive: true });
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}'\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    const args = chromeArgs({ userDataDir: join(root, "profiles", "anon"), cdpPort: 9301, windowRect: { left: 0, top: 0, width: 1280, height: 900 }, readsHttp: true });
    const started = launchChrome({ binary: fake, args, userDataDir: join(root, "profiles", "anon"), platform: "linux" });
    child = (started as unknown as { child: ChildProcess }).child;
    expect(started.mode).toBe("direct");
    expect(started.pid).toBeGreaterThan(0);
    await started.whenReady();
    for (let i = 0; i < 40; i++) {
      try {
        if (readFileSync(out, "utf8")) break;
      } catch {
        // not yet
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(readFileSync(out, "utf8").trimEnd().split("\n")).toEqual(args);
    started.kill("SIGKILL");
  });

  it("macOS keeps its Launch Services path for a headed app bundle and the direct spawn for headless (unchanged)", () => {
    // Pinned from the code's own gate: bundleFor gives the bundle only for a .app path, and only darwin-not-headless uses it.
    // A stand-in script in the temp folder that only waits (the spawn guard does not let `sleep` itself be started for real in a test).
    const idle = join(root, "idle-chrome");
    writeFileSync(idle, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(idle, 0o755);
    const headedLinux = launchChrome({ binary: idle, args: [], userDataDir: join(root, "x"), platform: "linux" });
    expect(headedLinux.mode).toBe("direct");
    (headedLinux as unknown as { child: ChildProcess }).child.kill("SIGKILL");
    const headlessMac = launchChrome({ binary: idle, args: [], userDataDir: join(root, "x"), platform: "darwin", headless: true });
    expect(headlessMac.mode).toBe("direct");
    (headlessMac as unknown as { child: ChildProcess }).child.kill("SIGKILL");
    // A non-bundle binary on macOS is also direct (bundleFor is null), so `open` needs a real .app path.
    const plainMac = launchChrome({ binary: idle, args: [], userDataDir: join(root, "x"), platform: "darwin" });
    expect(plainMac.mode).toBe("direct");
    (plainMac as unknown as { child: ChildProcess }).child.kill("SIGKILL");
  });

  it("passes no flag the Mac does not: the arguments are chromeArgs alone, so no sandbox, display, user-agent or automation switch is in them", () => {
    const args = chromeArgs({ userDataDir: "/d", cdpPort: 9301 }).join(" ");
    for (const banned of ["--no-sandbox", "--disable-gpu", "--ozone-platform", "--user-agent", "--enable-automation", "--headless", "--disable-blink-features", "--disable-dev-shm-usage"]) expect(args).not.toContain(banned);
  });
});

describe("finding the browser process and the profile's processes (card L1)", () => {
  // `ps ax -o pid=,command=` as procps prints it on Linux, a wrapper script's exec'd browser, its helpers and an unrelated profile.
  const LINUX_PS = [
    "    1 /sbin/init",
    " 2301 /opt/google/chrome/chrome --user-data-dir=/home/op/.local/share/onebrowser/profiles/anon --remote-debugging-port=9301 --no-first-run",
    " 2340 /opt/google/chrome/chrome --type=zygote --user-data-dir=/home/op/.local/share/onebrowser/profiles/anon --no-zygote-sandbox",
    " 2350 /opt/google/chrome/chrome --type=renderer --user-data-dir=/home/op/.local/share/onebrowser/profiles/anon --lang=en-US",
    " 2399 /opt/google/chrome/chrome --user-data-dir=/home/op/.local/share/onebrowser/profiles/anontest --remote-debugging-port=9399",
    " 2410 /opt/google/chrome/chrome_crashpad_handler --monitor-self-annotation=ptype=crashpad-handler --database=/tmp/Crashpad",
  ].join("\n");

  it("takes the process with the profile's --user-data-dir and no --type=, not a helper, a longer-named profile or the crash handler", () => {
    expect(browserPidIn(LINUX_PS, "/home/op/.local/share/onebrowser/profiles/anon")).toBe(2301);
    expect(browserPidIn(LINUX_PS, "/home/op/.local/share/onebrowser/profiles/none")).toBeNull();
    // Only helpers up yet: the browser is not found.
    expect(browserPidIn(LINUX_PS.split("\n").filter((l) => l.includes("--type=")).join("\n"), "/home/op/.local/share/onebrowser/profiles/anon")).toBeNull();
  });

  it("says where ps is: the Mac's literal path, and by name elsewhere", () => {
    expect(psBinary("darwin")).toBe("/bin/ps");
    expect(psBinary("linux")).toBe("ps");
  });

  describe("with real `ps`, on this host, against fixture processes (on the Linux box: procps)", () => {
    const kids: ChildProcess[] = [];
    afterEach(() => {
      for (const k of kids.splice(0)) k.kill("SIGKILL");
    });
    /** A sleeping process whose argv carries the given words, as Chrome's do. */
    const fixture = (...words: string[]) => {
      const k = spawn("sh", ["-c", "sleep 60; true", "fixture", ...words], { stdio: "ignore" });
      kids.push(k);
      return k;
    };
    const settle = () => new Promise((r) => setTimeout(r, 300));

    it("finds the browser by its --user-data-dir, ignores its --type= helper, and sums and lists the profile's processes", async () => {
      const dir = join(root, "profiles", "anon");
      const browser = fixture(`--user-data-dir=${dir}`, "--remote-debugging-port=9301");
      const helper = fixture("--type=renderer", `--user-data-dir=${dir}`);
      const other = fixture(`--user-data-dir=${dir}test`);
      await settle();
      expect(await findBrowserPid(dir)).toBe(browser.pid);
      expect(await findBrowserPid(`${dir}test`)).toBe(other.pid);
      expect(await findBrowserPid(join(root, "profiles", "nobody"))).toBeNull();
      expect((await profilePids(dir)).sort()).toEqual([browser.pid!, helper.pid!].sort());
      expect(await profileMemoryMb(dir)).toBeGreaterThanOrEqual(0);
      expect(await memoryMb(browser.pid!)).toBeGreaterThanOrEqual(0);
      expect(await memoryMb(2_000_000_000)).toBeNull();
      const stale = await findStaleChrome(join(root, "profiles"));
      expect(stale.map((s) => s.pid).sort()).toEqual([browser.pid!, helper.pid!, other.pid!].sort());
    });

    it("leaves a test profile's processes alone, and finds none once they are gone", async () => {
      const profiles = join(root, "profiles");
      const e2e = fixture(`--user-data-dir=${profiles}/e2e-anon`);
      const gone = fixture(`--user-data-dir=${profiles}/gone`);
      await settle();
      expect((await findStaleChrome(profiles)).map((s) => s.pid)).toEqual([gone.pid]);
      gone.kill("SIGKILL");
      await new Promise((r) => gone.once("exit", r));
      await settle();
      expect(await findBrowserPid(`${profiles}/gone`)).toBeNull();
      expect(e2e.pid).toBeGreaterThan(0);
    });
  });

  it("clones are a macOS thing: no folder is named on Linux, so none is swept", async () => {
    expect(await cloneRoot("linux")).toBeNull();
    expect(await cloneRoot("freebsd")).toBeNull();
  });
});
