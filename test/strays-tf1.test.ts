/**
 * Card TF1: the end-of-run reaper (test/strays.ts). The selection is pure and tested on lines of `ps`; one real stand-in (a node script in this run's folder) is left running and reaped.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parentGone } from "./fixtures/seats/parent-gone.mjs";
import { orphaned, parseProcesses, reapStrays, report, strays } from "./strays.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PS = `
  100     1   501 /usr/sbin/cfprefsd agent
  200   150   501 node /var/folders/x/T/obt-AbC123/fake/program -p
  201     1   501 node /var/folders/x/T/obt-AbC123/other/thing.mjs
  202     1   501 node /var/folders/x/T/obt-ZzZzZz/fake/program -p
  300     1   501 node /tree/test/fixtures/seats/fake-seat-claude.mjs -p --chrome
  301   777   501 node /tree/test/fixtures/seats/fake-seat-claude.mjs -p --chrome
  302     1   501 node /tree/test/fixtures-other/x.mjs
  400   150   501 /bin/zsh -c sleep 1
`;

describe("which processes are the run's strays (card TF1)", () => {
  const where = { parent: "/var/folders/x/T/obt-AbC123", fixtures: "/tree/test/fixtures", self: 150, selfParent: 140 };

  it("reads ps's lines", () => {
    expect(parseProcesses(PS)).toHaveLength(8);
    expect(parseProcesses(PS)[1]).toEqual({ pid: 200, ppid: 150, uid: 501, args: "node /var/folders/x/T/obt-AbC123/fake/program -p" });
  });

  it("takes whatever names a path in the run's own folder, and a stand-in of test/fixtures whose parent is 1; nothing else", () => {
    expect(strays(parseProcesses(PS), where).map((p) => p.pid)).toEqual([200, 201, 300]);
  });

  it("leaves another run's folder, a stand-in with a live parent (a second suite in the same tree), a similar-looking folder, and the run itself", () => {
    const left = strays(parseProcesses(PS), where).map((p) => p.pid);
    for (const pid of [100, 202, 301, 302, 400]) expect(left).not.toContain(pid);
    expect(strays([{ pid: 150, ppid: 1, args: "node /var/folders/x/T/obt-AbC123/self" }, { pid: 140, ppid: 1, args: "node /var/folders/x/T/obt-AbC123/parent" }], where)).toEqual([]);
    // the folder's name is a prefix of another's: not the same folder
    expect(strays([{ pid: 9, ppid: 1, args: "node /var/folders/x/T/obt-AbC1234/x" }], where)).toEqual([]);
  });

  it("names each by pid, parent and arguments, and says nothing for none", () => {
    expect(report([])).toBe("");
    expect(report([{ pid: 5, ppid: 1, args: "node /a/b" }])).toContain("pid 5 (parent 1): node /a/b");
  });
});

// Card TF1b (24 December 2026): on Linux an orphan is adopted by the user's `systemd --user`, not by pid 1, so a stand-in whose test had gone stayed (the reaper) and polled for ever (the stand-in).
describe("a parent that is gone is 1 or the same user's systemd --user (card TF1b)", () => {
  const where = { parent: "/tmp/obt-AbC123", fixtures: "/tree/test/fixtures", self: 150, selfParent: 140, uid: 1000 };
  const FIXTURE = "node /tree/test/fixtures/seats/fake-seat-claude.mjs -p --chrome";
  // omarchy: the user's manager is pid 2100 (uid 1000); the owner's own Chrome, extension host and claude hang from it or from the session.
  const LINUX = `
      1     0     0 /usr/lib/systemd/systemd --switched-root --system
   2100     1  1000 /usr/lib/systemd/systemd --user
   2200  2100  1000 /usr/bin/chromium --profile-directory=Default
   2300  2100  1000 /home/op/.local/bin/claude --chrome
   2400  2300  1000 node /home/op/.local/bin/claude-chrome-native-host
   3100  2100  1000 ${FIXTURE}
   3101  3200  1000 ${FIXTURE}
   3200   150  1000 node /tree/node_modules/vitest/dist/workers/forks.js
   3400     1  1000 ${FIXTURE}
   3500  2101  1001 ${FIXTURE}
   2101     1  1001 /usr/lib/systemd/systemd --user
   3600  2100  1000 node /tree/test/fixtures-other/x.mjs
`;
  // the mini: launchd is 1, there is no user manager.
  const MAC = `
      1     0     0 /sbin/launchd
    900     1   501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
    901   900   501 claude --chrome
   3100     1   501 ${FIXTURE}
   3101  3200   501 ${FIXTURE}
   3200   150   501 node /tree/node_modules/vitest/dist/workers/forks.js
`;

  it("Linux: a stand-in under the same user's systemd --user is a stray, as is one under 1; the owner's own claude and Chrome under it are not", () => {
    const found = strays(parseProcesses(LINUX), where).map((p) => p.pid);
    expect(found).toEqual([3100, 3400]);
    for (const pid of [2200, 2300, 2400, 3101, 3200, 3600]) expect(found).not.toContain(pid);
  });

  it("Linux: the owner's real claude under systemd --user stays even when it is the only thing there, and the stand-in's own path decides (not a bare program name)", () => {
    const list = parseProcesses("2100 1 1000 /usr/lib/systemd/systemd --user\n2300 2100 1000 /home/op/.local/bin/claude --chrome\n2301 2100 1000 claude -p --input-format stream-json");
    expect(strays(list, where)).toEqual([]);
  });

  it("Linux: another user's systemd --user does not make an orphan of anything of this one's (the uid is the runner's own)", () => {
    expect(strays(parseProcesses(LINUX), where).map((p) => p.pid)).not.toContain(3500);
    expect(strays(parseProcesses(LINUX), { ...where, uid: 1001 }).map((p) => p.pid)).toContain(3500);
  });

  it("Linux: the user's manager after a daemon-reexec may carry more arguments after --user; arguments before it, or a longer flag, are not it", () => {
    const FIX = "node /tree/test/fixtures/seats/fake-seat-claude.mjs -p --chrome";
    const list = (manager: string) => parseProcesses(`2102 1 1000 ${manager}\n3700 2102 1000 ${FIX}`);
    expect(strays(list("/usr/lib/systemd/systemd --user --deserialize 38"), where).map((p) => p.pid)).toEqual([3700]);
    expect(strays(list("systemd --user --deserialize 38 --switched-root"), where).map((p) => p.pid)).toEqual([3700]);
    expect(strays(list("/usr/lib/systemd/systemd --system --user"), where)).toEqual([]);
    expect(strays(list("/usr/lib/systemd/systemd --userspace"), where)).toEqual([]);
  });

  it("macOS: as before: parent 1 is gone, a live parent is not; nothing needs a user manager", () => {
    expect(strays(parseProcesses(MAC), { ...where, uid: 501 }).map((p) => p.pid)).toEqual([3100]);
    expect(strays(parseProcesses(MAC), { parent: "/tmp/obt-x", fixtures: "/tree/test/fixtures", self: 150, selfParent: 140 }).map((p) => p.pid)).toEqual([3100]);
  });

  it("without a uid (the old call) only 1 counts", () => {
    expect(orphaned({ pid: 3100, ppid: 2100, uid: 1000, args: FIXTURE }, parseProcesses(LINUX))).toBe(false);
    expect(orphaned({ pid: 3100, ppid: 2100, uid: 1000, args: FIXTURE }, parseProcesses(LINUX), 1000)).toBe(true);
  });

  it("the stand-in leaves when its parent has changed, whatever it has become (1, or a systemd --user), and not before", () => {
    expect(parentGone(500, 500)).toBe(false);
    expect(parentGone(500, 1)).toBe(true);
    expect(parentGone(500, 2100)).toBe(true);
  });
});

describe("the reaper, on one real stand-in", () => {
  it("ends a process left running from the run's folder, by pid, and returns it", async () => {
    const parent = mkdtempSync(join(tmpdir(), "strays-"));
    made.push(parent);
    mkdirSync(join(parent, "x"));
    const script = join(parent, "x", "hang.mjs");
    writeFileSync(script, "setInterval(() => {}, 1000);\n");
    const child = spawn(process.execPath, [script], { detached: true, stdio: "ignore" });
    child.unref();
    const pid = child.pid!;
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    // the real parent folder is this test's own: the selection names it, so it is found
    const ended = reapStrays({ parent, fixtures: join(parent, "no-fixtures") });
    expect(ended.map((p) => p.pid)).toContain(pid);
    await gone;
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
