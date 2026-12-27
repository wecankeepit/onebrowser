/**
 * Card DH1: the wait for the desktop at a boot (`scripts/wait-display.sh`, against a made-up `systemctl`), and the word when Chromes run without
 * windows though a desktop is there. Nothing here asks the real user manager: PATH's first folder holds the stand-in.
 */
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopThere, WindowlessWatch } from "../src/chrome/windowless.ts";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "wait-display.sh");
/** What the stand-in says, by the case and the looks so far (one `show-environment` each). */
const SYSTEMCTL = `#!/bin/sh
n=$(cat "$LOOKS" 2>/dev/null || echo 0)
case "$*" in
  get-default) [ "$CASE" = nodesk ] && echo multi-user.target || echo graphical.target ;;
  *show-environment*)
    n=$((n + 1)); echo $n > "$LOOKS"
    echo PATH=/usr/bin; echo OTHER_NAME=made-up
    case "$CASE" in
      there) printf 'WAYLAND_DISPLAY=wayland-1\\nDISPLAY=:0\\nXAUTHORITY=/x\\n' ;;
      late) [ $n -ge 3 ] && echo WAYLAND_DISPLAY=wayland-1; [ $n -ge 4 ] && echo DISPLAY=:0 ;;
      notarget) echo WAYLAND_DISPLAY=wayland-1 ;;
      onlyxauth) echo XAUTHORITY=/x ;;
      fail) exit 1 ;;
    esac ;;
  *is-active*) case "$CASE" in there) exit 0 ;; late) [ $n -ge 3 ] ;; *) exit 3 ;; esac ;;
esac
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-dh1-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform !== "linux")("scripts/wait-display.sh", () => {
  const wait = (name: string, most: number, config = "node: made-up\n# chrome_headless: true\n") => {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "systemctl"), SYSTEMCTL);
    chmodSync(join(bin, "systemctl"), 0o755);
    writeFileSync(join(dir, "profiles.yaml"), config);
    const out = join(dir, "display.env");
    writeFileSync(out, "DISPLAY=:9\n"); // an older start's
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, CASE: name, LOOKS: join(dir, "looks"), WAIT_DISPLAY_CONFIG: join(dir, "profiles.yaml") };
    return new Promise<{ code: number; said: string; file: string }>((done) =>
      execFile("/bin/sh", [SCRIPT, out, String(most)], { env, timeout: 20_000 }, (error, said) => done({ code: error ? Number(error.code ?? 1) : 0, said, file: readFileSync(out, "utf8") })),
    );
  };

  it("W1: a display that is there costs nothing, and only its three names are written", async () => {
    const r = await wait("there", 60);
    expect(r).toMatchObject({ code: 0, file: "WAYLAND_DISPLAY=wayland-1\nDISPLAY=:0\nXAUTHORITY=/x\n" });
    expect(r.said).toMatch(/the display is there after [01] s/);
  });

  it("W2: a display that comes late is waited for, and a name that came last is in the file", async () => {
    expect(await wait("late", 60)).toMatchObject({ code: 0, file: "WAYLAND_DISPLAY=wayland-1\nDISPLAY=:0\n", said: expect.stringContaining("the display is there") });
  });

  it("W3: none, or a systemctl that fails: it goes on after its time, ends well, and an older start's display is gone", async () => {
    for (const name of ["never", "fail"]) expect(await wait(name, 1), name).toMatchObject({ code: 0, file: "", said: expect.stringContaining("no whole desktop after 1 s") });
    expect(await wait("onlyxauth", 1)).toMatchObject({ code: 0, said: expect.stringContaining("no whole desktop") });
  });

  it("W4: without a session target the display is taken after three seconds", async () => {
    expect(await wait("notarget", 60)).toMatchObject({ code: 0, file: "WAYLAND_DISPLAY=wayland-1\n", said: expect.stringMatching(/after [34] s/) });
  });

  it("W5: no wait where no windows are wanted: a machine without a desktop, a config that says headless (a comment does not)", async () => {
    expect((await wait("nodesk", 60)).said).toContain("not waiting (no: this machine boots without a desktop)");
    expect((await wait("never", 60, "chrome_headless: true # meant\n")).said).toContain("not waiting (no: the config says chrome_headless)");
  });
});

describe("a desktop beside Chromes without windows", () => {
  const fallback = { headless: true, why: "no WAYLAND_DISPLAY or DISPLAY in the daemon's environment" };
  const watch = (over: Partial<ConstructorParameters<typeof WindowlessWatch>[0]> = {}, there = { desktop: false }) => {
    const events: { type: string; msg: string }[] = [];
    return { events, there, w: new WindowlessWatch({ mode: fallback, configured: false, desktop: () => there.desktop, record: (e) => events.push(e), now: () => new Date("2026-12-25T13:00:00Z"), ...over }) };
  };

  it("D1: said once, when the desktop comes, with its time; the page's look alone says nothing", () => {
    vi.useFakeTimers();
    try {
      const { w, there, events } = watch();
      w.start(1000);
      vi.advanceTimersByTime(5000);
      expect(events).toEqual([]);
      there.desktop = true;
      expect(w.state()).toEqual({ headless: true, configured: false, desktop: true, since: null });
      expect(events).toEqual([]);
      vi.advanceTimersByTime(5000);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ level: "warn", type: "chrome.no_windows" });
      expect(w.state().since).toBe("2026-12-25T13:00:00.000Z");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing while no profile is on, and says it once one is switched on later", () => {
    let on = false;
    const { events, w } = watch({ profilesOn: () => on }, { desktop: true });
    w.look();
    expect(events).toEqual([]);
    on = true;
    w.look();
    expect(events).toHaveLength(1);
    w.stop();
  });

  it("D2: never where it is meant or right: the config's word, Chromes with windows", () => {
    for (const over of [{ configured: true }, { mode: { headless: false, why: "a display is in the daemon's environment" } }]) {
      const { w, events } = watch(over, { desktop: true });
      w.start(1000);
      w.look();
      expect(events, JSON.stringify(over)).toEqual([]);
      w.stop();
    }
  });

  it.skipIf(process.platform === "win32")("D3: a desktop is a compositor's socket in the account's runtime folder, or an X server's; a plain file of that name is none", async () => {
    const uid = process.getuid!();
    const env = { XDG_RUNTIME_DIR: dir };
    const x11 = join(dir, "x11");
    mkdirSync(x11);
    expect(desktopThere(env, uid, x11)).toBe(false);
    writeFileSync(join(dir, "wayland-1"), "");
    writeFileSync(join(dir, "wayland-1.lock"), "");
    expect(desktopThere(env, uid, x11)).toBe(false);
    const listen = (path: string) => new Promise<Server>((done) => { const s = createServer(); s.listen(path, () => done(s)); });
    const x = await listen(join(x11, "X0"));
    expect(desktopThere(env, uid, x11)).toBe(true);
    expect(desktopThere(env, uid + 1, x11)).toBe(false);
    await new Promise((done) => x.close(done));
    const wl = await listen(join(dir, "wayland-0"));
    expect(desktopThere(env, uid, x11)).toBe(true);
    await new Promise((done) => wl.close(done));
    expect(desktopThere({ XDG_RUNTIME_DIR: join(dir, "none") }, uid, join(dir, "none"))).toBe(false);
  });
});
