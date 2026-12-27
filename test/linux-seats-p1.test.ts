/**
 * Card P1 (the manager's, 23 December 2026): web seats and the browse route on linuxbox, behind the existing platform seams. Each seam takes the OS as an
 * argument and, where it is not given, is a Mac's exactly as it was; the daemon's own runners pass `process.platform`. These tests name the OS they mean, so
 * they say the same on a Mac and on Linux.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowseStream, onThisComputer, onThisMac } from "../src/browse/stream.ts";
import { chromeWatcher, operatorChromeIn } from "../src/seats/bridge/chrome.ts";
import { downloadsDir, folderCall, probeFolders, takeFile, trashPlaces } from "../src/seats/images.ts";
import { folderRefusedWords, scheduleFolderProbe } from "../src/seats/folder-probe.ts";
import { modifierKey } from "../src/seats/turn.ts";
import { hostPasteboard, waylandEnv, waylandPasteboard, type WaylandExec } from "../src/seats/pasteboard.ts";

const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);

/** One list_connected_browsers use and its result, fed to a stream; what the result returned. */
function listed(platform: NodeJS.Platform | undefined, browsers: object[], devices = [DEVICE]) {
  const stream = new BrowseStream({ devices, hosts: null, maxSteps: 40, ...(platform ? { platform } : {}) });
  stream.line(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_list", name: "mcp__claude-in-chrome__list_connected_browsers", input: {} }] } }));
  const violation = stream.line(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_list", content: [{ type: "text", text: JSON.stringify(browsers) }] }] } }));
  return { violation, stream };
}

describe("which of his browsers is on this computer", () => {
  const here = { isLocal: true, onThisComputer: true as boolean | null };
  it("is a Mac's by the word macOS on a Mac, and a Linux machine's by the word linux on Linux, never the other's", () => {
    expect(onThisComputer({ osPlatform: "macOS", ...here }, "darwin")).toBe(true);
    expect(onThisComputer({ osPlatform: "Linux", ...here }, "linux")).toBe(true);
    expect(onThisComputer({ osPlatform: "linux", ...here }, "linux")).toBe(true);
    expect(onThisComputer({ osPlatform: "macOS", ...here }, "linux")).toBe(false);
    expect(onThisComputer({ osPlatform: "Linux", ...here }, "darwin")).toBe(false);
    expect(onThisComputer({ osPlatform: "Windows", ...here }, "linux")).toBe(false);
    expect(onThisComputer({ osPlatform: null, ...here }, "linux")).toBe(false);
    expect(onThisComputer({ osPlatform: "Lin", ...here }, "linux")).toBe(false);
  });

  it("still needs isLocal and, whenever the extension says it, onThisComputer", () => {
    expect(onThisComputer({ osPlatform: "Linux", isLocal: false, onThisComputer: true }, "linux")).toBe(false);
    expect(onThisComputer({ osPlatform: "Linux", isLocal: true, onThisComputer: false }, "linux")).toBe(false);
    expect(onThisComputer({ osPlatform: "Linux", isLocal: true, onThisComputer: null }, "linux")).toBe(true);
  });

  it("is a platform this daemon does not run on never here, and onThisMac is the Mac's rule as it was", () => {
    expect(onThisComputer({ osPlatform: "Windows", ...here }, "win32")).toBe(false);
    expect(onThisMac({ osPlatform: "macOS", ...here })).toBe(true);
    expect(onThisMac({ osPlatform: "Linux", ...here })).toBe(false);
  });

  it("a stream on Linux chooses his Linux Chrome from the list and refuses a Mac's, in words that say the computer", () => {
    const linux = listed("linux", [{ deviceId: DEVICE, name: "Browser 1", osPlatform: "Linux", isLocal: true, inUse: true }]);
    expect(linux.violation).toBeNull();
    expect(linux.stream.summary.device).toBe(DEVICE);
    const mac = listed("linux", [{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }]);
    expect(mac.violation).toMatchObject({ kind: "device_absent", detail: expect.stringMatching(/^the owner's Chrome is not open, or not connected; the extension listed: .* osPlatform="macOS" isLocal=true/) });
    const unknown = listed("linux", [{ deviceId: "0b5e0000-0000-4000-8000-00000000b002", name: "Browser 1", osPlatform: "Linux", isLocal: true, inUse: false }]);
    expect(unknown.violation).toMatchObject({ kind: "device_absent", detail: expect.stringMatching(/^the owner's Chrome is not open, or not connected; a browser on this computer not in browse\.devices: 0b5e0000-0000-4000-8000-00000000b002; the extension listed: /) });
  });

  it("a stream on a Mac, or with no platform said, is what it was: macOS here, a Linux machine not, and the same words 'this Mac'", () => {
    for (const platform of [undefined, "darwin" as const]) {
      expect(listed(platform, [{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }]).violation).toBeNull();
      expect(listed(platform, [{ deviceId: DEVICE, name: "Browser 1", osPlatform: "Linux", isLocal: true, inUse: true }]).violation).toMatchObject({ kind: "device_absent" });
      expect(listed(platform, [{ deviceId: "0b5e0000-0000-4000-8000-00000000b002", name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: false }]).violation).toEqual({
        kind: "device_absent",
        detail: "the owner's Chrome is not open, or not connected; a browser on this Mac not in browse.devices: 0b5e0000-0000-4000-8000-00000000b002",
      });
    }
  });
});

describe("a node with no Chrome profile named", () => {
  it("parses a browse block with no devices (search and answer only), and an empty list is the same", async () => {
    const { browseSchema } = await import("../src/config/schema.ts");
    const effort = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }]));
    expect(browseSchema.parse({ effort }).devices).toEqual([]);
    expect(browseSchema.parse({ effort, devices: [] }).devices).toEqual([]);
    expect(browseSchema.parse({ effort, devices: [DEVICE] }).devices).toEqual([DEVICE]);
    expect(() => browseSchema.parse({ effort, devices: ["not-a-device"] })).toThrow();
  });

  it("refuses a call that drives Chrome by name, before a process is started, and runs a search or an answer as ever", async () => {
    const { BrowseRunner } = await import("../src/browse/run.ts");
    const { browseSchema } = await import("../src/config/schema.ts");
    const effort = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }]));
    const spawned: string[] = [];
    const runner = new BrowseRunner({ config: () => browseSchema.parse({ effort }), deps: { record: () => undefined, appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined }, spawn: (command) => (spawned.push(command), (() => { throw new Error("must not start"); })()), platform: "linux" });
    const outcome = await runner.run({ prompt: "open https://example.com", effort: 1, maxSteps: 10, timeoutMs: 5_000 })!;
    expect(outcome).toMatchObject({ ok: false, device: null, pages: [], actions: [], steps: 0, failure: expect.stringMatching(/^no_device: browse\.devices names no Chrome profile/) });
    expect(spawned).toEqual([]);
    // a search call is not refused for want of a device: it gets as far as starting the CLI (here a stand-in that throws, which is the call's own failure)
    const searched = await runner.run({ prompt: "q", effort: 1, maxSteps: 10, timeoutMs: 5_000, mode: "search" })!.catch((error: Error) => ({ failure: error.message }));
    expect(spawned.length).toBe(1);
    expect(String((searched as { failure?: string }).failure ?? "")).not.toMatch(/^no_device/);
  });

  it("names the extension's own words for each browser in the refusal on Linux (the first live call shows what it says), and a Mac's refusal is as it was", () => {
    const linux = listed("linux", [{ deviceId: "0b5e0000-0000-4000-8000-00000000b002", name: "Browser 1", osPlatform: "Ubuntu", isLocal: true, inUse: false }]);
    expect(linux.violation?.detail).toContain('the extension listed: 0b5e0000-0000-4000-8000-00000000b002 osPlatform="Ubuntu" isLocal=true onThisComputer=null');
    expect(listed("linux", []).violation?.detail).toBe("the owner's Chrome is not open, or not connected; the extension listed: no browser");
    expect(listed("darwin", [{ deviceId: "0b5e0000-0000-4000-8000-00000000b002", name: "Browser 1", osPlatform: "Windows", isLocal: true, inUse: false }]).violation?.detail).toBe("the owner's Chrome is not open, or not connected");
  });
});

describe("whether his own Chrome is running, by the process list", () => {
  const ROOT = "/data/profiles";
  it("on Linux is the main browser process outside the daemon's profiles: not a helper, not a profile of the daemon's", () => {
    const linux = (lines: string[]) => operatorChromeIn(lines, ROOT, "linux");
    expect(linux(["/opt/google/chrome/chrome"])).toBe(true);
    expect(linux(["/opt/google/chrome/chrome --ozone-platform=wayland --enable-features=UseOzonePlatform"])).toBe(true);
    expect(linux(["/opt/google/chrome/chrome --user-data-dir=/home/x/.config/google-chrome-work"])).toBe(true);
    expect(linux(["/usr/bin/google-chrome-stable"])).toBe(true);
    expect(linux(["google-chrome"])).toBe(true);
    // helpers carry --type=
    expect(linux(["/opt/google/chrome/chrome --type=renderer --crashpad-handler-pid=1"])).toBe(false);
    expect(linux(["/opt/google/chrome/chrome --type=zygote --no-zygote-sandbox"])).toBe(false);
    expect(linux(["/opt/google/chrome/chrome --type=gpu-process"])).toBe(false);
    expect(linux(["/opt/google/chrome/chrome_crashpad_handler --monitor-self"])).toBe(false);
    // the daemon's own profiles
    expect(linux([`/opt/google/chrome/chrome --user-data-dir=${ROOT}/anon --remote-debugging-port=9300`])).toBe(false);
    expect(linux([`/opt/google/chrome/chrome --headless=new --user-data-dir=${ROOT}/gsearch`])).toBe(false);
    // other programs
    expect(linux(["/usr/lib/firefox/firefox", "node /app/chrome-launcher.js", "/usr/bin/chromium"])).toBe(false);
    expect(linux([""])).toBe(false);
    // a daemon's profile beside the owner's own browser: the owner's own is enough
    expect(linux([`/opt/google/chrome/chrome --user-data-dir=${ROOT}/anon`, "/opt/google/chrome/chrome"])).toBe(true);
  });

  it("on a Mac, or with no platform said, is what it was: the bundle's main binary, and a Linux line is nothing", () => {
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    for (const platform of [undefined, "darwin" as const]) {
      expect(operatorChromeIn([mac], ROOT, platform)).toBe(true);
      expect(operatorChromeIn(["/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer"], ROOT, platform)).toBe(false);
      expect(operatorChromeIn(["/opt/google/chrome/chrome"], ROOT, platform)).toBe(false);
    }
  });

  it("the watcher takes the OS it is given, caches for its time, and says false where ps cannot be read", async () => {
    let calls = 0;
    const watch = chromeWatcher(60_000, async () => (++calls, "/opt/google/chrome/chrome\n/usr/bin/bash"), "linux");
    expect(await watch()).toBe(true);
    expect(await watch()).toBe(true);
    expect(calls).toBe(1);
    const failing = chromeWatcher(0, async () => Promise.reject(new Error("no ps")), "linux");
    expect(await failing()).toBe(false);
    const asMac = chromeWatcher(0, async () => "/opt/google/chrome/chrome", undefined);
    expect(await asMac()).toBe(false);
  });
});

describe("the clipboard under Wayland", () => {
  type Call = { command: string; args: string[]; input?: Buffer };
  function rig(answers: Record<string, { code: number | null; stdout?: Buffer }> = {}) {
    const calls: Call[] = [];
    const exec: WaylandExec = async (command, args, options) => {
      calls.push({ command, args, ...(options.input ? { input: options.input } : {}) });
      const answer = answers[`${command} ${args.join(" ")}`] ?? { code: 0 };
      return { code: answer.code, stdout: answer.stdout ?? Buffer.alloc(0) };
    };
    const board = waylandPasteboard({ exec, env: { XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-1" }, uid: 1000, has: () => true, exists: () => true, read: () => PNG });
    return { board, calls };
  }

  it("is available only with both programs and the compositor's socket", () => {
    const base = { env: { XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-1" }, uid: 1000 };
    expect(waylandPasteboard({ ...base, has: () => true, exists: () => true }).available()).toBe(true);
    expect(waylandPasteboard({ ...base, has: (c) => c !== "wl-paste", exists: () => true }).available()).toBe(false);
    expect(waylandPasteboard({ ...base, has: (c) => c !== "wl-copy", exists: () => true }).available()).toBe(false);
    expect(waylandPasteboard({ ...base, has: () => true, exists: () => false }).available()).toBe(false);
    expect(waylandPasteboard({ env: {}, uid: 1000, has: () => true, exists: () => false }).available()).toBe(false);
  });

  it("finds the compositor from the user's runtime folder when the unit has no WAYLAND_DISPLAY, and never invents one", () => {
    const sockets = new Set(["/run/user/1000/wayland-1"]);
    expect(waylandEnv({}, 1000, (p) => sockets.has(p))).toMatchObject({ XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-1" });
    expect(waylandEnv({ WAYLAND_DISPLAY: "wayland-9", XDG_RUNTIME_DIR: "/x" }, 1000, () => false)).toMatchObject({ XDG_RUNTIME_DIR: "/x", WAYLAND_DISPLAY: "wayland-9" });
    expect(waylandEnv({}, 1000, () => false)["WAYLAND_DISPLAY"]).toBeUndefined();
  });

  it("sets text on this host's clipboard by wl-copy, as UTF-8 on its stdin, and says true only when it did", async () => {
    const { board, calls } = rig();
    expect(await board.set("a – b\nsecond line")).toBe(true);
    expect(calls.filter((c) => c.args[0] !== "--help")).toEqual([{ command: "wl-copy", args: ["--type", "text/plain;charset=utf-8"], input: Buffer.from("a – b\nsecond line", "utf8") }]);
    const refused = rig({ "wl-copy --type text/plain;charset=utf-8": { code: 1 } });
    expect(await refused.board.set("x")).toBe(false);
  });

  it("copies with --sensitive where the installed wl-copy says it has it (2.3.0), asked once, for text and images; a tool without it copies as before, and says so", async () => {
    const withFlag = rig({ "wl-copy --help": { code: 0, stdout: Buffer.from("Usage: wl-copy [OPTIONS] [TEXT]\n  -s, --sensitive   do not keep in clipboard history\n") } });
    expect(await withFlag.board.set("a")).toBe(true);
    expect(await withFlag.board.set("b")).toBe(true);
    expect(await withFlag.board.setImage!("/tmp/x.png")).toBe(true);
    await withFlag.board.clear();
    expect(withFlag.calls.filter((c) => c.args[0] === "--help").length).toBe(1);
    expect(withFlag.calls.filter((c) => c.input).map((c) => c.args)).toEqual([["--sensitive", "--type", "text/plain;charset=utf-8"], ["--sensitive", "--type", "text/plain;charset=utf-8"], ["--sensitive", "--type", "image/png"]]);
    expect(withFlag.calls.find((c) => c.args[0] === "--clear")).toBeDefined();
    expect(await withFlag.board.sensitive!()).toBe(true);
    const without = rig({ "wl-copy --help": { code: 0, stdout: Buffer.from("Usage: wl-copy [OPTIONS] [TEXT]\n") } });
    await without.board.set("a");
    expect(without.calls.some((c) => c.args.includes("--sensitive"))).toBe(false);
    expect(await without.board.sensitive!()).toBe(false);
    const broken = rig({ "wl-copy --help": { code: 1 } });
    expect(await broken.board.sensitive!()).toBe(false);
  });

  it("clears with wl-copy --clear, and reads text with wl-paste (null where there is none or it failed)", async () => {
    const { board, calls } = rig({ "wl-paste --no-newline --type text/plain": { code: 0, stdout: Buffer.from("copied – text", "utf8") } });
    await board.clear();
    expect(calls[0]).toEqual({ command: "wl-copy", args: ["--clear"] });
    expect(calls.some((c) => c.args.includes("--sensitive") || c.args[0] === "--help")).toBe(false);
    expect(await board.read!()).toBe("copied – text");
    const empty = rig({ "wl-paste --no-newline --type text/plain": { code: 1 } });
    expect(await empty.board.read!()).toBeNull();
  });

  it("reads an image as PNG, else JPEG, else WebP, checked by its first bytes and its size, and null where there is none", async () => {
    const png = rig({ "wl-paste --no-newline --type image/png": { code: 0, stdout: PNG } });
    expect(await png.board.readImage!()).toMatchObject({ mime: "image/png", ext: "png", bytes: PNG.length });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const second = rig({ "wl-paste --no-newline --type image/png": { code: 1 }, "wl-paste --no-newline --type image/jpeg": { code: 0, stdout: jpeg } });
    expect(await second.board.readImage!()).toMatchObject({ mime: "image/jpeg" });
    expect(second.calls.map((c) => c.args[2])).toEqual(["image/png", "image/jpeg"]);
    const none = rig({});
    expect(await none.board.readImage!()).toBeNull(); // empty output for every type
    const text = rig({ "wl-paste --no-newline --type image/png": { code: 0, stdout: Buffer.from("not an image at all") } });
    expect(await text.board.readImage!()).toBeNull();
  });

  it("puts a PNG file's image on the clipboard as image/png, and offers no file by reference: a site that needs one says unavailable, a paste that does not land is never tried", async () => {
    const { board, calls } = rig();
    expect(await board.setImage!("/tmp/x.png")).toBe(true);
    expect(calls.filter((c) => c.args[0] !== "--help")).toEqual([{ command: "wl-copy", args: ["--type", "image/png"], input: PNG }]);
    expect(board.setFile).toBeUndefined();
    const unreadable = waylandPasteboard({ exec: async () => ({ code: 0, stdout: Buffer.alloc(0) }), env: { XDG_RUNTIME_DIR: "/r", WAYLAND_DISPLAY: "w" }, uid: 1, has: () => true, exists: () => true, read: () => { throw new Error("gone"); } });
    expect(await unreadable.setImage!("/tmp/none.png")).toBe(false);
  });

  it("hostPasteboard is a Mac's helper where no platform is said or darwin, and wl-clipboard on Linux", () => {
    const mac = hostPasteboard("/nonexistent/helper");
    expect(mac.available()).toBe(false);
    expect(mac.setFile).toBeDefined();
    expect(hostPasteboard("/nonexistent/helper", "darwin").setFile).toBeDefined();
    expect(hostPasteboard("/nonexistent/helper", "linux").setFile).toBeUndefined();
  });
});

describe("the seats' download folder and its trash", () => {
  const scratch = mkdtempSync(join(tmpdir(), "p1-folders-"));
  const home = join(scratch, "home");

  it("is the Mac's ~/.Trash with no info folder, and on Linux the XDG trash's files folder and its info folder", () => {
    expect(trashPlaces("darwin", "/Users/x", {})).toEqual({ trash: "/Users/x/.Trash" });
    expect(trashPlaces(undefined, "/Users/x", {})).toEqual({ trash: "/Users/x/.Trash" });
    expect(trashPlaces("linux", "/home/x", {})).toEqual({ trash: "/home/x/.local/share/Trash/files", info: "/home/x/.local/share/Trash/info" });
    expect(trashPlaces("linux", "/home/x", { XDG_DATA_HOME: "/data/xdg" })).toEqual({ trash: "/data/xdg/Trash/files", info: "/data/xdg/Trash/info" });
  });

  it("moves a taken file into the XDG trash, makes the folders, lists it by a .trashinfo, and never deletes (a name taken gets a suffix)", async () => {
    const downloads = join(home, "Downloads");
    mkdirSync(downloads, { recursive: true });
    const { trash, info } = trashPlaces("linux", home, {});
    writeFileSync(join(downloads, "pic.png"), PNG);
    expect(await folderCall("trash", { path: join(downloads, "pic.png"), trash, info })).toEqual({ ok: true });
    expect(existsSync(join(downloads, "pic.png"))).toBe(false);
    expect(readFileSync(join(trash!, "pic.png"))).toEqual(PNG);
    const entry = readFileSync(join(info!, "pic.png.trashinfo"), "utf8");
    expect(entry).toMatch(/^\[Trash Info\]\nPath=.*\/Downloads\/pic\.png\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
    writeFileSync(join(downloads, "pic.png"), PNG);
    expect(await folderCall("trash", { path: join(downloads, "pic.png"), trash, info })).toEqual({ ok: true });
    expect(readdirSync(trash!).sort()).toEqual(["pic 1.png", "pic.png"]);
    expect(readdirSync(info!).sort()).toEqual(["pic 1.png.trashinfo", "pic.png.trashinfo"]);
  });

  it("a name whose .trashinfo is already in the info folder is taken too, though its file is gone from the trash (the trash is not left with two entries for one name)", async () => {
    const downloads = join(scratch, "dl3");
    mkdirSync(downloads, { recursive: true });
    const { trash, info } = trashPlaces("linux", join(scratch, "home3"), {});
    mkdirSync(info!, { recursive: true });
    writeFileSync(join(info!, "pic.png.trashinfo"), "[Trash Info]\nPath=/old\nDeletionDate=2026-01-01T00:00:00\n");
    writeFileSync(join(downloads, "pic.png"), PNG);
    await folderCall("trash", { path: join(downloads, "pic.png"), trash, info });
    expect(readdirSync(trash!)).toEqual(["pic 1.png"]);
    expect(readFileSync(join(info!, "pic.png.trashinfo"), "utf8")).toContain("Path=/old");
  });

  it("the downloads folder is the system's own on Linux (user-dirs.dirs, $HOME expanded, absolute only), ~/Downloads where it says nothing, and a Mac's is as it was", () => {
    const dirs = (text: string | null) => (file: string) => (file === "/home/x/.config/user-dirs.dirs" ? text : null);
    expect(downloadsDir(undefined, "linux", "/home/x", {}, dirs('# comment\nXDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOWNLOAD_DIR="$HOME/Descargas"\n'))).toBe("/home/x/Descargas");
    expect(downloadsDir(undefined, "linux", "/home/x", {}, dirs('XDG_DOWNLOAD_DIR="/data/dl"\n'))).toBe("/data/dl");
    expect(downloadsDir(undefined, "linux", "/home/x", {}, dirs('XDG_DOWNLOAD_DIR="relative"\n'))).toBe("/home/x/Downloads");
    expect(downloadsDir(undefined, "linux", "/home/x", {}, dirs(null))).toBe("/home/x/Downloads");
    expect(downloadsDir(undefined, "linux", "/home/x", { XDG_CONFIG_HOME: "/cfg" }, (f) => (f === "/cfg/user-dirs.dirs" ? 'XDG_DOWNLOAD_DIR="$HOME/Dl"' : null))).toBe("/home/x/Dl");
    expect(downloadsDir("~/Elsewhere", "linux", "/home/x", {}, dirs('XDG_DOWNLOAD_DIR="/data/dl"'))).toBe("/home/x/Elsewhere");
    expect(downloadsDir("/abs/dir", "linux", "/home/x")).toBe("/abs/dir");
    expect(downloadsDir(undefined, "darwin", "/Users/x", {}, () => 'XDG_DOWNLOAD_DIR="/data/dl"')).toBe("/Users/x/Downloads");
    expect(downloadsDir(undefined)).toBe(join(process.env["HOME"] ?? "", "Downloads"));
  });

  it("makes the XDG trash private to the user", async () => {
    const { trash, info } = trashPlaces("linux", join(scratch, "home4"), {});
    const downloads = join(scratch, "dl4");
    mkdirSync(downloads, { recursive: true });
    writeFileSync(join(downloads, "a.png"), PNG);
    await folderCall("trash", { path: join(downloads, "a.png"), trash, info });
    expect(statSync(trash).mode & 0o777).toBe(0o700);
    expect(statSync(info!).mode & 0o777).toBe(0o700);
  });

  it("a Mac's trash is as it was: a rename into the folder, no info", async () => {
    const downloads = join(scratch, "mac-downloads");
    const trash = join(scratch, "mac-trash");
    mkdirSync(downloads, { recursive: true });
    mkdirSync(trash, { recursive: true });
    writeFileSync(join(downloads, "a.png"), PNG);
    expect(await folderCall("trash", { path: join(downloads, "a.png"), trash })).toEqual({ ok: true });
    expect(readdirSync(trash)).toEqual(["a.png"]);
  });

  it("probes the XDG trash as writable where the nearest folder that exists is, and a missing downloads folder is its code", async () => {
    const downloads = join(home, "Downloads");
    const fresh = trashPlaces("linux", join(scratch, "fresh-home"), {});
    mkdirSync(join(scratch, "fresh-home"), { recursive: true });
    expect(await probeFolders(downloads, fresh.trash, undefined, fresh.info)).toEqual({ read: "ok", trash: "ok" });
    expect(await probeFolders(join(scratch, "nowhere"), fresh.trash, undefined, fresh.info)).toMatchObject({ read: "ENOENT", trash: "ok" });
  });

  it("takes a file a site made, from a Linux folder, into the trash with its info: the whole path of a picture the daemon brings back", async () => {
    const downloads = join(scratch, "dl2");
    mkdirSync(downloads, { recursive: true });
    const { trash, info } = trashPlaces("linux", join(scratch, "home2"), {});
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "image.png"), PNG);
    const got = await takeFile({ dir: downloads, trash, trashInfo: info!, platform: "linux", sleep: async () => undefined }, since, { image: true, waitMs: 5_000, noneMs: 5_000 });
    expect(got).toMatchObject({ file: { kind: "image", mime: "image/png", bytes: PNG.length } });
    expect(readdirSync(trash)).toEqual(["image.png"]);
    expect(readdirSync(info!)).toEqual(["image.png.trashinfo"]);
  });

  it("says a refused folder in words that fit the OS: a Mac's System Settings, Linux's file permissions", async () => {
    expect(folderRefusedWords("/d", "EACCES")).toContain("System Settings");
    expect(folderRefusedWords("/d", "EACCES", "darwin")).toContain("System Settings");
    const linux = folderRefusedWords("/d", "EACCES", "linux");
    expect(linux).toContain("(EACCES)");
    expect(linux).not.toContain("System Settings");
    expect(linux).toContain("seats.downloads_dir");
    expect(folderRefusedWords("/d", "blocked", "linux")).not.toContain("mini");
    const notes: (string | null)[] = [];
    const missing = await takeFile({ dir: join(scratch, "no-such-folder"), platform: "linux", note: (_what, detail) => notes.push(detail), sleep: async () => undefined }, Date.now(), { image: true, waitMs: 1_000, noneMs: 1_000 });
    expect(missing).toEqual({ missed: "folder" });
    expect(notes[0]).toMatch(/give the daemon's user read access/);
  });

  it("the probe runs on Linux for a node that has web seats, and not for a bridge-only node (card L3c), and always on a Mac", async () => {
    const run = (platform: NodeJS.Platform, webSeats?: boolean) => {
      const asked: string[] = [];
      const outcome = scheduleFolderProbe({ platform, seats: { downloads_dir: "/x" }, ...(webSeats === undefined ? {} : { webSeats }), delayMs: 0, probe: async (dir) => (asked.push(dir), { read: "ok", trash: "ok" }), folder: (c) => c ?? "/x", note: () => undefined, answered: () => undefined, skipped: () => undefined });
      return { outcome, asked };
    };
    expect(run("linux", true).outcome).toBe("scheduled");
    expect(run("linux", false).outcome).toBe("skipped");
    expect(run("linux").outcome).toBe("skipped");
    expect(run("darwin").outcome).toBe("scheduled");
    expect(run("darwin", false).outcome).toBe("scheduled");
  });

  it("removes its scratch folder", () => {
    rmSync(scratch, { recursive: true, force: true });
    expect(existsSync(scratch)).toBe(false);
  });
});

describe("the keys the driver is told to press", () => {
  const source = readFileSync("src/seats/turn.ts", "utf8");
  it("name the modifier by the OS: no literal cmd+ is left in the seat turn's words, and the helper says cmd on a Mac or with no platform and ctrl elsewhere", () => {
    expect(source.match(/cmd\+[av]/g) ?? []).toEqual([]);
    expect(source.match(/\$\{this\.#cmd\(\)\}\+[av]/g)?.length).toBe(6);
    expect(source).toContain('return modifierKey(this.#deps.platform ?? "darwin");');
    expect([modifierKey("darwin"), modifierKey("linux"), modifierKey("win32")]).toEqual(["cmd", "ctrl", "ctrl"]);
  });

  it("a runner's OS reaches the stream it builds, in both runners", () => {
    expect(readFileSync("src/seats/turn.ts", "utf8")).toContain('platform: this.#deps.platform ?? "darwin",\n      hosts: [this.#driver.site],');
    expect(readFileSync("src/browse/run.ts", "utf8")).toContain("platform: this.#platform, ...request.rules");
  });

  it("the daemon's own runners are given the OS they run on", () => {
    const main = readFileSync("src/main.ts", "utf8");
    expect(main).toContain("platform: process.platform,\n    config: () => registry.config.browse,");
    expect(main).toContain("platform: process.platform,\n    handoff: handoffs,");
    expect(main).toContain("hostPasteboard(undefined, process.platform)");
    expect(main).toContain("chromeWatcher(undefined, undefined, process.platform)");
  });
});
