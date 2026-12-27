/**
 * Card PU5, small form: OpenCode has no round; the file the daemon runs is looked at and checked once when its version changes. Stand-ins only: no program is started, nothing is fetched.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileStamp, makeOpenCodeWatch, NO_VERSION_LOOKS, OPENCODE_NO_ROUND, versionOfChecked, type WatchDeps } from "../src/programs/opencode-watch.ts";
import { HERMES_NO_ROUND_ON_MAC, startUpdateRounds, type RuntimeOptions } from "../src/programs/update-runtime.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const NOON = Date.parse("2026-12-24T14:00:00Z");

function rig(over: Partial<WatchDeps> = {}) {
  const state = { stamp: "100:1", version: "2.4.3", checkedBefore: null as string | null, turns: 0, now: NOON, check: { ok: true } as { ok: boolean; unchecked?: boolean; stage?: string; detail?: string }, checked: [] as string[], forgot: 0 };
  const events: { level: string; type: string; msg: string }[] = [];
  const notices: string[] = [];
  const watch = makeOpenCodeWatch({
    file: () => "/stand-in/opencode-cli",
    stamp: () => state.stamp,
    version: async () => state.version,
    lastVersionChecked: () => state.checkedBefore,
    turnsRunning: () => state.turns,
    check: async (_f, v) => (state.checked.push(v), state.check),
    forget: () => void (state.forgot += 1),
    record: (e) => events.push(e),
    notify: (_k, text) => void notices.push(text),
    now: () => state.now,
    startedAt: NOON - 3600_000,
    ...over,
  });
  return { state, events, notices, watch };
}

describe("the look at the app's opencode-cli (card PU5, small form)", () => {
  it("with nothing ever checked, the first look takes the version it finds as the baseline, says so once, and runs no check", async () => {
    const h = rig();
    expect(await h.watch()).toEqual({ did: "first", version: "2.4.3" });
    expect(h.state.checked).toEqual([]);
    expect(h.events).toEqual([{ level: "info", type: "program.checked", msg: expect.stringContaining("opencode 2.4.3: first look") }]);
    expect(versionOfChecked(h.events[0]!.msg)).toBe("2.4.3");
  });

  it("the first look runs nothing where the version is the one last checked", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    expect(await h.watch()).toEqual({ did: "nothing", why: "same" });
    expect(h.state.checked).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("the first look checks a version that changed during a stop, and says old and new in one event, whatever the catalog said at its own first read", async () => {
    // The catalog's first build said `opencode 2.4.2 -> 2.4.3` before this look; only program.checked is the baseline.
    const h = rig();
    h.state.checkedBefore = "2.4.2";
    expect(await h.watch()).toEqual({ did: "checked", from: "2.4.2", version: "2.4.3" });
    expect(h.state.checked).toEqual(["2.4.3"]);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ level: "info", type: "program.checked", msg: expect.stringContaining("2.4.2 -> 2.4.3") });
    expect(h.notices).toEqual([]);
    expect(h.state.forgot).toBe(1);
  });

  it("the first look waits for a running turn and for the quiet window like any later check, and is not lost by waiting", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.2";
    h.state.turns = 1;
    expect(await h.watch()).toEqual({ did: "nothing", why: "busy" });
    h.state.turns = 0;
    h.state.now = Date.parse("2026-12-24T22:40:00Z");
    expect(await h.watch()).toEqual({ did: "nothing", why: "quiet-window" });
    h.state.now = NOON;
    expect(await h.watch()).toEqual({ did: "checked", from: "2.4.2", version: "2.4.3" });
    expect(h.state.checked).toEqual(["2.4.3"]);
  });

  it("a file replaced is looked at once more before it is run (it may be mid-write), then checked once, and never again for the same stamp", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.stamp = "200:2";
    h.state.version = "2.4.4";
    expect(await h.watch()).toEqual({ did: "nothing", why: "waiting" });
    expect(h.state.checked).toEqual([]);
    expect(await h.watch()).toEqual({ did: "checked", from: "2.4.3", version: "2.4.4" });
    expect(await h.watch()).toEqual({ did: "nothing", why: "same" });
    expect(h.state.checked).toEqual(["2.4.4"]);
    expect(h.events.map((e) => e.msg)).toEqual([expect.stringContaining("2.4.3 -> 2.4.4")]);
  });

  it("a file touched with the same version is not checked", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.stamp = "300:3";
    await h.watch();
    expect(await h.watch()).toEqual({ did: "nothing", why: "same" });
    expect(h.state.checked).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("waits while a turn of the surface runs, and in the quiet window, and is not lost by waiting", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.stamp = "400:4";
    h.state.version = "2.5.0";
    await h.watch();
    h.state.turns = 1;
    expect(await h.watch()).toEqual({ did: "nothing", why: "busy" });
    h.state.turns = 0;
    h.state.now = Date.parse("2026-12-24T22:40:00Z");
    expect(await h.watch()).toEqual({ did: "nothing", why: "quiet-window" });
    h.state.now = NOON;
    expect(await h.watch()).toMatchObject({ did: "checked", version: "2.5.0" });
  });

  it("a failed check is one warn event and one notice, with the stage; the file is not touched", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.stamp = "500:5";
    h.state.version = "2.6.0";
    h.state.check = { ok: false, stage: "question", detail: "it answered nothing" };
    await h.watch();
    expect(await h.watch()).toMatchObject({ did: "failed", stage: "question" });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ level: "warn", type: "program.checked", msg: expect.stringContaining("failed at question") });
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("2.4.3 -> 2.6.0");
    expect(await h.watch()).toEqual({ did: "nothing", why: "same" }); // not checked again for the same file
  });

  it("a limit or a missing sign-in is no verdict: one event at the first refusal, the next try after an hour, then six, then once a day; 24 hours of ticks make three checks", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.stamp = "600:6";
    h.state.version = "2.7.0";
    h.state.check = { ok: false, unchecked: true, detail: "a limit" };
    await h.watch(); // the file is looked at once more first
    const start = h.state.now;
    for (let t = 0; t <= 24 * 3600_000; t += 5 * 60_000) {
      h.state.now = start + t;
      await h.watch();
    }
    expect(h.state.checked).toEqual(["2.7.0", "2.7.0", "2.7.0"]);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ level: "warn", type: "program.update_unchecked", msg: expect.stringContaining("after an hour, then after six, then once a day") });
    expect(h.notices).toEqual([]);
    // The tries were at 0, 1 h and 7 h; the next is a day after the third.
    h.state.now = start + 7 * 3600_000 + 23 * 3600_000;
    await h.watch();
    expect(h.state.checked).toHaveLength(3);
    h.state.now = start + 7 * 3600_000 + 24 * 3600_000 + 60_000;
    h.state.check = { ok: true };
    expect(await h.watch()).toMatchObject({ did: "checked", version: "2.7.0" });
    expect(h.state.checked).toHaveLength(4);
  });

  it("a new file after a refusal is asked at once again (its own count), and a refusal is said once for it", async () => {
    const h = rig();
    h.state.checkedBefore = "2.4.3";
    await h.watch();
    h.state.check = { ok: false, unchecked: true, detail: "a limit" };
    h.state.stamp = "700:7";
    h.state.version = "2.8.0";
    await h.watch();
    await h.watch();
    h.state.stamp = "800:8";
    h.state.version = "2.8.1";
    await h.watch();
    await h.watch();
    expect(h.state.checked).toEqual(["2.8.0", "2.8.1"]);
    expect(h.events.map((e) => e.type)).toEqual(["program.update_unchecked", "program.update_unchecked"]);
  });

  it("a file that is gone is nothing and not a failure", async () => {
    const gone = rig({ stamp: () => null });
    expect(await gone.watch()).toEqual({ did: "nothing", why: "no-file" });
  });

  it("a settled file that says no version at three looks in a row fails at stage `starts`: one event, one notice, and the program is not started again until the file changes", async () => {
    let asked = 0;
    let n = 0;
    const h = rig({ version: async () => (asked++, ++n > 0 && h.state.stamp === "100:1" ? null : "2.4.4") });
    h.state.checkedBefore = "2.4.2";
    for (let i = 1; i < NO_VERSION_LOOKS; i++) expect(await h.watch()).toEqual({ did: "nothing", why: "unreadable" });
    expect(h.events).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(await h.watch()).toMatchObject({ did: "no-start", looks: NO_VERSION_LOOKS });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ level: "warn", type: "program.checked", msg: expect.stringContaining("failed at starts") });
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("does not start");
    const before = asked;
    for (let i = 0; i < 10; i++) expect(await h.watch()).toEqual({ did: "nothing", why: "same" });
    expect(asked).toBe(before);
    expect(h.events).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
    // The file is replaced by one that starts: it is looked at again, once more before it is run, and checked.
    h.state.stamp = "200:2";
    h.state.version = "2.4.4";
    // (no look ever read a version, so this is still the first look after the start: the file is taken as it is)
    expect(await h.watch()).toMatchObject({ did: "checked", from: "2.4.2", version: "2.4.4" });
  });

  it("the first look after a start that finds a file that does not start names the version last checked, and does not say the file changed", async () => {
    const h = rig({ version: async () => null });
    h.state.checkedBefore = "2.4.3";
    for (let i = 1; i < NO_VERSION_LOOKS; i++) await h.watch();
    expect(await h.watch()).toMatchObject({ did: "no-start" });
    expect(h.events[0]!.msg).toContain("opencode 2.4.3: the file does not start");
    expect(h.events[0]!.msg).not.toContain("changed");
    expect(h.notices.join(" ")).toContain("opencode 2.4.3: the file does not start");
    expect(h.notices.join(" ")).not.toMatch(/program changed|file changed/);
    expect(versionOfChecked(h.events[0]!.msg)).toBe("2.4.3");
    const none = rig({ version: async () => null });
    for (let i = 1; i < NO_VERSION_LOOKS; i++) await none.watch();
    await none.watch();
    expect(none.events[0]!.msg).toContain("no version has been checked before");
    expect(none.events[0]!.msg).not.toContain("? -> ?");
  });

  it("a file that starts at the third look is not a failure, and the looks of one stamp are not counted for the next", async () => {
    let n = 0;
    const h = rig({ version: async () => (++n < 3 ? null : "2.4.3") });
    h.state.checkedBefore = "2.4.2";
    expect(await h.watch()).toEqual({ did: "nothing", why: "unreadable" });
    expect(await h.watch()).toEqual({ did: "nothing", why: "unreadable" });
    expect(await h.watch()).toMatchObject({ did: "checked", version: "2.4.3" });
    expect(h.events.map((e) => e.msg).join("")).not.toContain("failed at starts");
    expect(h.notices).toEqual([]);
  });

  it("the gates come before `--version`: a running turn, the quiet window, the first ten minutes after a start, and a refused check's waiting time never start the program", async () => {
    let asked = 0;
    const h = rig({ version: async () => (asked++, "2.4.4"), startedAt: NOON - 5 * 60_000 });
    h.state.checkedBefore = "2.4.3";
    expect(await h.watch()).toEqual({ did: "nothing", why: "recent-start" });
    h.state.now = NOON + 10 * 60_000;
    h.state.turns = 1;
    expect(await h.watch()).toEqual({ did: "nothing", why: "busy" });
    h.state.turns = 0;
    h.state.now = Date.parse("2026-12-24T22:40:00Z");
    expect(await h.watch()).toEqual({ did: "nothing", why: "quiet-window" });
    expect(asked).toBe(0);
    h.state.now = NOON + 10 * 60_000;
    h.state.check = { ok: false, unchecked: true, detail: "a limit" };
    expect(await h.watch()).toMatchObject({ did: "unchecked" });
    expect(asked).toBe(1);
    for (let i = 0; i < 6; i++) {
      h.state.now += 5 * 60_000;
      expect(await h.watch()).toEqual({ did: "nothing", why: "later" });
    }
    expect(asked, "a waiting `unchecked` started the program every five minutes").toBe(1);
  });

  it("reads a file's stamp from its size and time, and null where there is none", () => {
    const dir = mkdtempSync(join(tmpdir(), "pu5-"));
    made.push(dir);
    const file = join(dir, "opencode-cli");
    writeFileSync(file, "abc");
    expect(fileStamp(file)).toMatch(/^3:\d+$/);
    expect(fileStamp(join(dir, "nope"))).toBeNull();
  });

  it("reads the version of a program.checked event's words, not of any other opencode line", () => {
    expect(versionOfChecked("opencode 2.4.3 -> 2.4.4: the file changed; ...")).toBe("2.4.4");
    expect(versionOfChecked("opencode 2.4.3: first look at the opencode program's file; taken as the baseline, not checked")).toBe("2.4.3");
    expect(versionOfChecked("opencode 2.4.3 -> 2.6.7+abc: the file changed")).toBe("2.6.7+abc");
    expect(versionOfChecked("opencode 2.4.3 -> ?: the file changed and the check failed at starts")).toBe("2.4.3");
    expect(versionOfChecked("opencode 2.4.3: the file does not start; the check failed at starts")).toBe("2.4.3");
    expect(versionOfChecked("opencode: the file does not start (no version has been checked before)")).toBeNull();
    expect(versionOfChecked("opencode ? -> ?: x")).toBeNull();
    expect(versionOfChecked("opencode: the look stopped on an error")).toBeNull();
  });
});

describe("opencode in the update rounds' timer (card PU5, small form)", () => {
  function runtime(over: Partial<RuntimeOptions> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "pu5rt-"));
    made.push(dir);
    const events: { level: string; type: string; msg: string }[] = [];
    const checks: string[] = [];
    const state = { version: "2.4.3", stamp: "1:1" };
    const options = {
      surfaces: () => ["opencode"],
      configBinary: () => undefined,
      programs: {
        checkProgram: async (_s: string, _f: string, v: string) => (checks.push(v), { ok: true }),
        running: () => 0,
        forgetVersion: () => undefined,
        binary: () => "/stand-in/opencode-cli",
      },
      restartSafe: () => true,
      programsDir: join(dir, "programs"),
      version: async () => state.version,
      env: () => ({ PATH: process.env["PATH"], HOME: dir }),
      workDir: join(dir, "work"),
      record: (e) => events.push(e),
      newestEvent: () => null,
      sendNotice: async () => undefined,
      startedAt: NOON - 3600_000,
      now: () => NOON,
      operatorFile: () => join(dir, "none"),
      freeBytes: () => 80 * 1024 ** 3,
      httpGet: async () => null,
      git: async () => ({ ok: false, stdout: "", detail: "stand-in" }),
      installer: async () => ({ ok: false, stdout: "", detail: "stand-in" }),
      watchOpenCode: () => true,
      watchStamp: () => state.stamp,
      ...over,
    } as RuntimeOptions;
    return { options, events, checks, state };
  }

  it("refuses opencode in programs.update_rounds with its reason, once, and does nothing for it", async () => {
    const h = runtime();
    const run = startUpdateRounds(h.options);
    expect(await run.tick()).toBeNull();
    expect(await run.tick()).toBeNull();
    run.stop();
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ type: "program.update_rounds", msg: OPENCODE_NO_ROUND });
    expect(OPENCODE_NO_ROUND).toMatch(/61106/);
    expect(OPENCODE_NO_ROUND).toMatch(/keeps no copy/);
  });

  it("watches the file where its surface is on: a changed version is checked once, with one event, though no round is named", async () => {
    const h = runtime({ surfaces: () => [] });
    const run = startUpdateRounds(h.options);
    expect(await run.watch()).toMatchObject({ did: "first" });
    h.events.length = 0;
    h.state.stamp = "2:2";
    h.state.version = "2.4.4";
    await run.watch();
    expect(await run.watch()).toMatchObject({ did: "checked", from: "2.4.3", version: "2.4.4" });
    run.stop();
    expect(h.checks).toEqual(["2.4.4"]);
    expect(h.events.map((e) => e.type)).toEqual(["program.checked"]);
  });

  it("refuses hermes in programs.update_rounds on a Mac, once, as for opencode, and still runs it elsewhere (the platform is given in, both ways)", async () => {
    const mac = runtime({ surfaces: () => ["hermes"], platform: "darwin" });
    const run = startUpdateRounds(mac.options);
    expect(await run.tick()).toBeNull();
    expect(await run.tick()).toBeNull();
    run.stop();
    expect(mac.events).toEqual([{ level: "info", type: "program.update_rounds", msg: HERMES_NO_ROUND_ON_MAC }]);
    const linux = runtime({ surfaces: () => ["hermes"], platform: "linux" });
    const other = startUpdateRounds(linux.options);
    const outcome = await other.tick();
    other.stop();
    expect(linux.events.map((e) => e.msg)).not.toContain(HERMES_NO_ROUND_ON_MAC);
    expect(outcome, "a hermes round was made on linux").not.toBeNull();
  });

  it("a file that does not start, a restart, then repaired: with a new version it is checked once; with the old one nothing; and the phone is not told twice for the same file", async () => {
    const events: { level: string; type: string; msg: string }[] = [];
    const told: string[] = [];
    const like = (pattern: string, msg: string) => msg.startsWith(pattern.replace(/%$/, ""));
    const make = (state: { version: string | null; stamp: string }) =>
      runtime({
        surfaces: () => [],
        record: (e: { level: string; type: string; msg: string }) => void events.push(e),
        newestEvent: (type: string, pattern?: string) => {
          const found = [...events].reverse().find((e) => e.type === type && (!pattern || like(pattern, e.msg)));
          return found ? { at: new Date(NOON).toISOString(), msg: found.msg } : null;
        },
        sendNotice: async (_title: string, body: string) => void told.push(body),
        version: async () => state.version,
        watchStamp: () => state.stamp,
        programs: { checkProgram: async (_s: string, _f: string, v: string) => (checked.push(v), { ok: true }), running: () => 0, forgetVersion: () => undefined, binary: () => "/stand-in/opencode-cli" },
      } as never);
    const checked: string[] = [];
    // The daemon has checked 2.4.3 before.
    events.push({ level: "info", type: "program.checked", msg: "opencode 2.4.3: the file changed; it starts, says the version, answers one question, and its model list was read again" });
    // Run 1: the file does not start (three looks): said once, with the version last checked.
    const broken = { version: null as string | null, stamp: "9:9" };
    const one = make(broken);
    const run1 = startUpdateRounds(one.options);
    for (let i = 0; i < 3; i++) await run1.watch();
    run1.stop();
    expect(events.filter((e) => e.msg.includes("does not start"))).toHaveLength(1);
    await new Promise((done) => setTimeout(done, 20));
    expect(told).toHaveLength(1);
    // Restart 1, the same file: nothing new is said to the phone.
    const two = make(broken);
    const run2 = startUpdateRounds(two.options);
    for (let i = 0; i < 3; i++) await run2.watch();
    run2.stop();
    await new Promise((done) => setTimeout(done, 20));
    expect(told, "the same file is told a second time after a restart").toHaveLength(1);
    // Restart 2, repaired with the old version: nothing is checked.
    const old = make({ version: "2.4.3", stamp: "10:10" });
    const run3 = startUpdateRounds(old.options);
    expect(await run3.watch()).toMatchObject({ did: "nothing", why: "same" });
    run3.stop();
    expect(checked).toEqual([]);
    // Restart 3, repaired with a new version: checked once.
    const fresh = make({ version: "2.4.5", stamp: "11:11" });
    const run4 = startUpdateRounds(fresh.options);
    expect(await run4.watch()).toMatchObject({ did: "checked", from: "2.4.3", version: "2.4.5" });
    run4.stop();
    expect(checked).toEqual(["2.4.5"]);
  });

  it("does not look where the surface is off or the program's file is not known", async () => {
    const off = startUpdateRounds(runtime({ watchOpenCode: () => false }).options);
    expect(await off.watch()).toBeNull();
    off.stop();
    const h = runtime();
    delete (h.options.programs as { binary?: unknown }).binary;
    const unknown = startUpdateRounds(h.options);
    expect(await unknown.watch()).toBeNull();
    unknown.stop();
  });
});
