import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeExit } from "../src/chrome/supervisor.ts";
import { chromeArgs, CHROME_BINARY, HTTPS_FIRST_AUTO_FEATURES, readsHttp } from "../src/chrome/flags.ts";
import { stopOutcome } from "../src/chrome/supervisor.ts";
import { ChromeMissingError, findChrome } from "../src/chrome/binary.ts";
import { findStaleChrome, isTestProfile } from "../src/chrome/stale.ts";
import { assertProfileDataDir, ChromeSupervisor, portHeld, ProfileDirectoryError } from "../src/chrome/supervisor.ts";
import { defaultDirs, PROFILE_ROOT, profileCacheDir, profileDataDir } from "../src/paths.ts";
import { handoffArgs } from "../src/chrome/handoff.ts";

describe("chromeArgs", () => {
  const args = chromeArgs({ userDataDir: "/tmp/onebrowser/anon", cdpPort: 7710, windowIndex: 2 });

  it("always names an explicit user data directory and CDP port", () => {
    expect(args).toContain("--user-data-dir=/tmp/onebrowser/anon");
    expect(args).toContain("--remote-debugging-port=7710");
  });

  it("does not mark the browser as automated or headless", () => {
    const joined = args.join(" ");
    for (const flag of ["--headless", "--enable-automation", "--disable-extensions"]) {
      expect(joined, flag).not.toContain(flag);
    }
  });

  /** The Cowork disk hand-off, 30 October 2026: every Chrome's cache capped, and where the profile's cache dir says. */
  it("caps the disk and media caches at 100 MB and puts the disk cache where it is told, on the supervised and the hand-off Chrome", () => {
    expect(args).toEqual(expect.arrayContaining(["--disk-cache-size=104857600", "--media-cache-size=104857600"]));
    expect(args.join(" ")).not.toContain("--disk-cache-dir");
    const placed = chromeArgs({ userDataDir: "/x", cacheDir: "/Volumes/APFS1TB/mini/cache/onebrowser/profiles/anon", cdpPort: 7710 });
    expect(placed).toContain("--disk-cache-dir=/Volumes/APFS1TB/mini/cache/onebrowser/profiles/anon");
    expect(handoffArgs("/x", "https://example.test/", "/c/profiles/anon")).toEqual(
      expect.arrayContaining(["--disk-cache-dir=/c/profiles/anon", "--disk-cache-size=104857600", "--media-cache-size=104857600"]),
    );
    // The supervisor gives every profile its own, under CACHE_DIR, which is where Chrome put it by itself before.
    const source = readFileSync("src/chrome/supervisor.ts", "utf8");
    const launch = source.indexOf("const args = chromeArgs(");
    expect(source.slice(launch, launch + 300)).toContain("cacheDir: this.#options.cacheDir ?? profileCacheDir(this.profile.id)");
    // Where the host's default puts caches (card L0b): ~/Library/Caches on a Mac, XDG's cache home elsewhere (src/paths.ts defaultDirs).
    expect(profileCacheDir("anon")).toBe(join(defaultDirs(process.platform, process.env, homedir()).cache, "profiles", "anon"));
  });

  /** Plan 1742991: plain-http public pages, on the anon read profile only. */
  it("turns HTTPS-First's automatic modes off only for a profile that reads http, and keeps HTTPS-Upgrades", () => {
    expect(args.join(" ")).not.toContain("--disable-features");
    const reading = chromeArgs({ userDataDir: "/x", cdpPort: 7710, readsHttp: true });
    expect(reading).toContain(`--disable-features=${HTTPS_FIRST_AUTO_FEATURES.join(",")}`);
    expect(reading.join(" ")).not.toMatch(/HttpsUpgrades/);
    expect(readsHttp({ class: "anon", login: null })).toBe(true);
    expect(readsHttp({ class: "anon", login: "google" })).toBe(false);
    expect(readsHttp({ class: "subs", login: null })).toBe(false);
    expect(readsHttp({ class: "subs", login: "google" })).toBe(false);
    // The supervisor asks it of the profile it launches.
    const source = readFileSync("src/chrome/supervisor.ts", "utf8");
    const launch = source.indexOf("const args = chromeArgs(");
    expect(source.slice(launch, launch + 500)).toContain("readsHttp: readsHttp(this.profile)");
  });

  it("staggers windows so profiles do not stack", () => {
    expect(args).toContain("--window-position=80,80");
    expect(chromeArgs({ userDataDir: "/x", cdpPort: 7710 })).toContain("--window-position=0,0");
  });

  /**
   * The launch raise, finding 2 of 29 September 2026: the first window opened
   * on the owner's display and was parked on its own only once Chrome was
   * up. With the park rectangle known, the window opens there.
   */
  it("opens the window at its park rectangle when that is known", () => {
    const parked = chromeArgs({
      userDataDir: "/x",
      cdpPort: 7710,
      windowIndex: 2,
      windowRect: { left: -1140, top: 1110, width: 1100, height: 820 },
    });
    expect(parked).toContain("--window-position=-1140,1110");
    expect(parked).toContain("--window-size=1100,820");
    expect(parked.join(" ")).not.toContain("--window-position=80,80");
    expect(parked.filter((a) => a.startsWith("--window-position="))).toHaveLength(1);
  });

  it("gives the supervisor's park rectangle to the launch, not only to the park", () => {
    const source = readFileSync("src/chrome/supervisor.ts", "utf8");
    const launch = source.indexOf("const args = chromeArgs(");
    const rect = source.indexOf("const parkAt =");
    expect(rect).toBeGreaterThan(0);
    expect(rect, "the rectangle is worked out before the launch").toBeLessThan(launch);
    expect(source.slice(launch, launch + 400)).toContain("windowRect: parkAt");
    expect(source).toContain("parkProfileWindow(this.#cdp, parkAt)");
  });

  /**
   * 4 October 2026: a Chrome that opens its own first window raised itself
   * about 0.43 s after `open -g`. Launched with no window, it stayed in the
   * background, and the supervisor opens the first one over CDP.
   */
  it("launches a headed Chrome with no window, and so no URL to open", () => {
    expect(args).toContain("--no-startup-window");
    expect(args).not.toContain("about:blank");
  });

  it("opens a headless one on about:blank, since it has no window to raise", () => {
    const headless = chromeArgs({ userDataDir: "/x", cdpPort: 7710, headless: true });
    expect(headless[headless.length - 1]).toBe("about:blank");
    expect(headless).not.toContain("--no-startup-window");
  });

  it("opens the first window over CDP after connecting and before anything looks for a page", () => {
    const source = readFileSync("src/chrome/supervisor.ts", "utf8");
    const connect = source.indexOf("await cdp.connect(version.webSocketDebuggerUrl)");
    const open = source.indexOf("await openFirstWindow(this.#cdp, parkAt)");
    const playwright = source.indexOf("this.#browser = await connectOverCdp(");
    const park = source.indexOf("parkProfileWindow(this.#cdp, parkAt)");
    expect(connect).toBeGreaterThan(0);
    expect(open, "after the CDP client connects").toBeGreaterThan(connect);
    expect(playwright, "before Playwright connects").toBeGreaterThan(open);
    expect(park, "before the window is parked").toBeGreaterThan(open);
  });
});

/**
 * A deliberate stop asks Chrome to close before it signals it.
 *
 * Chrome writes cookies to disk on a ~30 s timer; a SIGTERM ends it without
 * that write, and M21's sleep lost a cookie set just before it (29 September
 * 2026). The behaviour is held end to end by start-on-demand.e2e.test.ts —
 * the cookie survives and `exit_type` reads "Normal" — and the order is held
 * here, where `stop()`'s private fields cannot be reached from a unit test.
 */
describe("stopping Chrome", () => {
  const source = readFileSync("src/chrome/supervisor.ts", "utf8");
  const stop = source.slice(source.indexOf("  async stop(): Promise<void> {"));
  const body = stop.slice(0, stop.indexOf("\n  }\n") + 4);

  it("sends Browser.close before any signal", () => {
    const close = body.indexOf('send("Browser.close")');
    expect(close, "stop() sends Browser.close").toBeGreaterThan(0);
    for (const signal of ['"SIGTERM"', '"SIGKILL"']) {
      expect(close, `Browser.close before ${signal}`).toBeLessThan(body.indexOf(signal));
    }
  });

  it("gives the clean exit the same grace before falling back to SIGTERM", () => {
    const wait = body.indexOf("if (closing && pid) {");
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThan(body.indexOf('"SIGTERM"'));
  });
});

/**
 * Every deliberate stop says how Chrome went, as a store event.
 *
 * `pgcmls` began a clean shutdown and ended without its exit record two
 * restarts running (3 October 2026), and the only account of either stop was a
 * log line in a deleted file. The label is the record; the e2e checks a real
 * one (start-on-demand.e2e.test.ts).
 */
describe("how a stop went", () => {
  const base = { alreadyGone: false, closeSent: false, sigterm: false, sigkill: false, elapsedMs: 0 };

  it.each([
    [{ closeSent: true, elapsedMs: 412.6 }, "closed when asked in 413 ms"],
    [{ closeSent: true, sigterm: true, elapsedMs: 5100 }, "Browser.close unanswered, SIGTERM after 5100 ms"],
    [{ closeSent: true, sigterm: true, sigkill: true, elapsedMs: 10200 }, "SIGKILL after 10200 ms"],
    [{ sigterm: true, elapsedMs: 900 }, "no CDP connection, SIGTERM after 900 ms"],
    [{ sigterm: true, sigkill: true, elapsedMs: 5200 }, "SIGKILL after 5200 ms"],
    [{ alreadyGone: true, elapsedMs: 3 }, "already gone"],
  ])("%j reads %s", (steps, label) => {
    expect(stopOutcome({ ...base, ...steps })).toBe(label);
  });

  it("is emitted by stop() with the exit type Chrome recorded, and not for a supervisor with nothing to stop", () => {
    const source = readFileSync("src/chrome/supervisor.ts", "utf8");
    const stop = source.slice(source.indexOf("  async stop(): Promise<void> {"));
    const body = stop.slice(0, stop.indexOf("\n  }\n") + 4);
    expect(body).toContain('type: "profile.stopped"');
    expect(body).toContain("stopOutcome(");
    expect(body).toContain("readExitType(this.userDataDir)");
    expect(body).toContain("if (!hadSomething && steps.alreadyGone) return;");
  });
});

describe("findChrome", () => {
  it("explains itself when Chrome is not where it should be", () => {
    expect(() => findChrome("/nope/Google Chrome", { platform: "darwin" })).toThrow(ChromeMissingError);
    expect(() => findChrome("/nope/Google Chrome", { platform: "darwin" })).toThrow(/install it at the standard/);
  });

  // The mini's own Chrome is at a macOS path (card L1: Linux looks on PATH, tried in chrome-linux-l1.test.ts).
  it.runIf(process.platform === "darwin")("finds the installed Chrome on this host", () => {
    expect(findChrome()).toBe(CHROME_BINARY);
  });
});

describe("assertProfileDataDir", () => {
  it("refuses to launch with no user data directory at all", () => {
    for (const value of [undefined, null, "", "   "]) {
      expect(() => assertProfileDataDir(value), String(value)).toThrow(ProfileDirectoryError);
    }
    expect(() => assertProfileDataDir("")).toThrow(/without an explicit --user-data-dir/);
  });

  it("refuses anything outside the onebrowser profile root", () => {
    // The owner's own Chrome's profile, where this host keeps it (card L0b).
    const chromeOwnProfile =
      process.platform === "darwin"
        ? join(process.env["HOME"]!, "Library", "Application Support", "Google", "Chrome")
        : join(process.env["HOME"]!, ".config", "google-chrome");
    for (const dir of [chromeOwnProfile, "/tmp", `${PROFILE_ROOT}/../elsewhere`]) {
      expect(() => assertProfileDataDir(dir), dir).toThrow(/outside the onebrowser profile root/);
    }
  });

  it("accepts a directory under the profile root", () => {
    expect(assertProfileDataDir(profileDataDir("anon"))).toBe(profileDataDir("anon"));
  });
});

describe("findStaleChrome", () => {
  it("matches on the onebrowser profile root, so the owner's own Chrome is never a candidate", async () => {
    const stale = await findStaleChrome("/definitely/not/a/real/profile/root");
    expect(stale).toEqual([]);
  });

  it("never returns this process", async () => {
    const stale = await findStaleChrome(PROFILE_ROOT);
    expect(stale.map((s) => s.pid)).not.toContain(process.pid);
  });
});

describe("what stale cleanup will not kill", () => {
  const ROOT = "/root/profiles";
  const chrome = (dir: string, rest = "--remote-debugging-port=7711") =>
    `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${ROOT}/${dir} ${rest}`;

  /**
   * A daemon restarting while the suite is running took the suite's browsers
   * with it on 6 September 2026, failing 46 tests with "profile e2epgcmls is
   * crashed" during an unrelated commit. Test profile ids all begin with e2e.
   */
  it("leaves the test suite's browsers alone", () => {
    expect(isTestProfile(chrome("e2epgcmls"), ROOT)).toBe(true);
    expect(isTestProfile(chrome("e2esitea"), ROOT)).toBe(true);
    expect(isTestProfile(chrome("e2e"), ROOT)).toBe(true);
  });

  it("still claims the profiles the daemon actually runs", () => {
    expect(isTestProfile(chrome("pgcmls"), ROOT)).toBe(false);
    expect(isTestProfile(chrome("anon"), ROOT)).toBe(false);
    expect(isTestProfile(chrome("ft"), ROOT)).toBe(false);
  });

  /**
   * The flag has to end at the directory: a profile named "e2etrap" must not be
   * shielded by one named "e2e", and a real profile must not be excused because
   * some later argument happens to contain the letters.
   */
  it("reads the directory, not the rest of the command line", () => {
    expect(isTestProfile(chrome("real", "--flag=/root/profiles/e2e"), ROOT)).toBe(false);
    expect(isTestProfile(chrome("real", "--user-agent=e2e"), ROOT)).toBe(false);
    // A directory that merely starts with the letters is a test profile, which
    // is why the ids are reserved rather than merely conventional.
    expect(isTestProfile(chrome("e2etrap"), ROOT)).toBe(true);
  });

  it("says nothing about a Chrome outside the profile root", () => {
    expect(
      isTestProfile("/Chrome --user-data-dir=/Users/me/Library/Application Support/Google/Chrome", ROOT),
    ).toBe(false);
  });
});

/**
 * What the daemon actually knows about a Chrome that has gone, M25.
 *
 * `profile.crashed` read `chrome exited with code null` for every headed
 * profile, and on 16 September the manager reasonably took that as evidence of
 * a signal — *"which is a signal, not a clean exit"* — and went looking for a
 * crash to explain the owner's trouble.
 *
 * It is not evidence of anything of the kind. The daemon launches Chrome
 * through `open` so the window is not activated, which means **Chrome is not
 * this process's child**: its death is found by polling `isAlive(pid)`, and
 * there is no code and no signal to report. The two nulls were not a status;
 * they were the absence of one, printed as though it were a reading.
 *
 * A crash, the owner quitting Chrome, and the OS reclaiming it under memory
 * pressure are indistinguishable from here — and the sentence now says so. The
 * state stays `crashed` and the crash-loop accounting is unchanged, because an
 * unexpected disappearance is what that counts whatever caused it.
 *
 * **Tested against the real function**, which is the second attempt: the first
 * rebuilt the sentence inside the test and passed by agreeing with itself.
 */
describe("how a profile says its Chrome went away", () => {
  it("does not claim an exit status it never received", () => {
    const said = describeExit(null, null, "vanished");
    expect(said).not.toContain("code null");
    expect(said).toContain("polls for it");
    expect(said).toContain("cannot tell a crash from");
  });

  /**
   * And where a real status *was* reported — a headless child, which the daemon
   * does spawn — it still says it. The fix is about not inventing knowledge,
   * not about discarding it.
   */
  it("still reports a real code or signal when there is one", () => {
    expect(describeExit(9, null, "reported")).toBe("chrome exited with code 9");
    expect(describeExit(null, "SIGSEGV", "reported")).toBe("chrome exited with signal SIGSEGV");
    // And the default is the honest one for a spawned child.
    expect(describeExit(0, null)).toBe("chrome exited with code 0");
  });
});

/**
 * A test profile never connects to a Chrome it did not start (2 November 2026): a scratch run's keepalive and via e2e
 * files took jewishtimes's and bizjournals's ports, drove the live Chromes to fixtures and closed them.
 */
describe("a test profile on a port already held", () => {
  // The helper's anon profile as resolved, given a test's id and the held port: the schema has no say over an ephemeral one.
  const profile = (id: string, port: number) => ({ ...parseConfig(configYaml()).profiles[0]!, id, cdp_port: port });

  it("fails before launching anything, says why, and leaves the holder alone", async () => {
    const holder = createServer((socket) => socket.end());
    await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
    const port = (holder.address() as AddressInfo).port;
    const events: { type: string; msg: string }[] = [];
    try {
      expect(await portHeld(port)).toBe(true);
      const supervisor = new ChromeSupervisor({ profile: profile("e2eheld", port), logger: pino({ level: "silent" }), headless: true });
      supervisor.on("event", (event: { type: string; msg: string }) => events.push(event));
      await expect(supervisor.start()).rejects.toThrow(`cdp port ${port} is already held by a process this did not start; not launching, and not connecting to it`);
      expect(supervisor.state).not.toBe("running");
      expect(supervisor.pid).toBeNull();
      expect(events.map((e) => e.type)).toContain("profile.start_failed");
      expect(holder.listening).toBe(true);
    } finally {
      await new Promise<void>((r) => holder.close(() => r()));
    }
    expect(await portHeld(port)).toBe(false);
  });

  /** 26 December 2026: where `ps` can't be read, a Chrome left by a previous daemon isn't ended, and a profile's own start would connect to it. */
  it("refuses a real profile too, but only where the look for leftover Chrome could not be made", async () => {
    const holder = createServer((socket) => socket.end());
    await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
    const port = (holder.address() as AddressInfo).port;
    // No Chrome is there, so a start that isn't refused ends at the look for it, before anything is launched or connected to.
    const start = (leftoversUnread?: () => boolean) =>
      new ChromeSupervisor({ profile: profile("a-paper", port), logger: pino({ level: "silent" }), chromePath: "/nowhere/chrome", headless: true, ...(leftoversUnread ? { leftoversUnread } : {}) }).start();
    try {
      await expect(start(() => true)).rejects.toThrow(`a-paper isn't started: something already answers on its port ${port}`);
      await expect(start(() => false)).rejects.toThrow(ChromeMissingError);
      await expect(start()).rejects.toThrow(ChromeMissingError);
    } finally {
      await new Promise<void>((r) => holder.close(() => r()));
    }
    await expect(start(() => true)).rejects.toThrow(ChromeMissingError);
  });
});
