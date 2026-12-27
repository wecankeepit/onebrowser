/**
 * Card PU7: the daily line about what is stale (src/programs/stale-line.ts), over stand-in readers: no program, no Chrome and no tool is started, nothing is read from disk but the text given.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ageDays, chromeVersionOfPlist, ffmpegVersionOfWords, lastTool, meetsRange, runStaleLine, staleLine, YT_DLP_OLD_DAYS, type StaleDeps } from "../src/programs/stale-line.ts";
import { nodeRangeOfPackage, startRealStaleLine } from "../src/programs/stale-runtime.ts";

const NOW = Date.UTC(2026, 11, 24, 15, 0);

describe("the pieces of the line (card PU7)", () => {
  it("meets `>=N` and says nothing of any other shape", () => {
    expect(meetsRange("26.8.2", ">=24")).toBe(true);
    expect(meetsRange("v24.0.0", ">=24")).toBe(true);
    expect(meetsRange("23.9.0", ">=24")).toBe(false);
    expect(meetsRange("24.1.0", ">=24.2")).toBe(false);
    expect(meetsRange("26.8.2", "^24")).toBeNull();
    expect(meetsRange("26.8.2", null)).toBeNull();
  });
  it("ages a date-shaped version in days, and nothing else", () => {
    expect(ageDays("2026.12.14", NOW)).toBe(10);
    expect(ageDays("2026.9.1.232045", NOW)).toBe(Math.floor((NOW - Date.UTC(2026, 8, 1)) / 86_400_000));
    expect(ageDays("7.1", NOW)).toBeNull();
    expect(ageDays(null, NOW)).toBeNull();
  });
  it("reads Chrome's version and Node's range from their text", () => {
    expect(chromeVersionOfPlist("<dict><key>CFBundleShortVersionString</key>\n\t<string>147.0.7727.55</string>")).toBe("147.0.7727.55");
    expect(chromeVersionOfPlist("<key>CFBundleVersion</key><string>1</string>")).toBeNull();
    expect(chromeVersionOfPlist(null)).toBeNull();
    expect(nodeRangeOfPackage('{"engines":{"node":">=24"}}')).toBe(">=24");
    expect(nodeRangeOfPackage("not json")).toBeNull();
    expect(nodeRangeOfPackage(null)).toBeNull();
  });
});

describe("the line (card PU7)", () => {
  const facts = { retired: [], node: "26.8.2", nodeRange: ">=24", chrome: "147.0.7727.55", tools: [{ name: "yt-dlp", version: "2026.12.14" }, { name: "ffmpeg", version: "7.1" }], now: NOW };

  it("says every finding in the same words for the same facts, and not the age in days (a day passing is no change)", () => {
    expect(staleLine(facts)).toBe("no level is left unlisted; node 26.8.2 (engines >=24); chrome 147.0.7727.55; yt-dlp 2026.12.14; ffmpeg 7.1");
    expect(staleLine({ ...facts, now: NOW + 5 * 86_400_000 })).toBe(staleLine(facts));
  });
  it("flags a level a program no longer lists, Node below its range, an old yt-dlp, and says unread things as not read", () => {
    const line = staleLine({ ...facts, retired: ["opencode level 2 (model)", "claude-code level 1 (effort)"], node: "23.9.0", chrome: null, tools: [{ name: "yt-dlp", version: "2026.01.02" }, { name: "ffmpeg", version: null }] });
    expect(line).toContain("levels a program no longer lists: claude-code level 1 (effort), opencode level 2 (model)");
    expect(line).toContain("node 23.9.0 (engines >=24: BELOW IT)");
    expect(line).toContain("chrome not read");
    expect(line).toContain(`yt-dlp 2026.01.02 (more than ${YT_DLP_OLD_DAYS} days old)`);
    expect(line).toContain("ffmpeg not read");
  });
});

describe("the daily look (card PU7)", () => {
  function deps(over: Partial<StaleDeps> = {}) {
    const events: { level: string; type: string; msg: string }[] = [];
    const made: StaleDeps = {
      now: () => NOW,
      newestEvent: () => (events.length ? { at: new Date(NOW).toISOString(), msg: events.at(-1)!.msg } : null),
      record: (e) => events.push(e),
      retired: () => [],
      nodeVersion: () => "26.8.2",
      nodeRange: () => ">=24",
      chromeVersion: () => "147.0.1",
      toolVersions: async () => [{ name: "yt-dlp", version: "2026.12.14" }],
      ...over,
    };
    return { made, events };
  }

  it("says the first line, then nothing while it is the same, then the new one when a fact changes", async () => {
    const h = deps();
    expect(await runStaleLine(h.made)).toBe("said");
    expect(await runStaleLine(h.made)).toBe("same");
    h.made.chromeVersion = () => "148.0.1";
    expect(await runStaleLine(h.made)).toBe("said");
    expect(h.events.map((e) => e.type)).toEqual(["program.stale", "program.stale"]);
    expect(h.events.every((e) => e.level === "info")).toBe(true);
  });

  it("is a warn where Node is below its range or a tool is old", async () => {
    const h = deps({ nodeVersion: () => "22.1.0" });
    await runStaleLine(h.made);
    expect(h.events[0]).toMatchObject({ level: "warn", msg: expect.stringContaining("BELOW IT") });
  });

  it("never throws: a reader that fails is `failed`, a tool list that fails is read as none", async () => {
    expect(await runStaleLine(deps({ retired: () => { throw new Error("x"); } }).made)).toBe("failed");
    const h = deps({ toolVersions: async () => { throw new Error("no tool"); } });
    expect(await runStaleLine(h.made)).toBe("said");
    expect(h.events[0]!.msg).not.toContain("yt-dlp");
  });
});

describe("the two tools get the tool environment, never the daemon's (card PU7, second reading)", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  it("hands yt-dlp and ffmpeg four names and a made-up key reaches neither", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pu7-env-"));
    made.push(dir);
    const dump = (name: string, words: string) => {
      const file = join(dir, name);
      writeFileSync(file, `#!/bin/sh\nenv | cut -d= -f1 | sort > "${join(dir, name)}.names"\necho "${words}"\n`);
      chmodSync(file, 0o755);
      return file;
    };
    const ytDlp = dump("yt-dlp", "2026.12.14");
    const ffmpeg = dump("ffmpeg", "ffmpeg version n9.1 Copyright (c) 2000-2026 the FFmpeg developers");
    const events: { type: string; msg: string }[] = [];
    const run = startRealStaleLine({
      newestEvent: () => null,
      record: (e) => events.push(e),
      levelStates: () => [],
      cwd: dir,
      env: () => ({ HOME: dir, PATH: "/usr/bin", ONEBROWSER_MADE_UP_KEY: "xxxx-not-pass", SOME_API_KEY: "xxxx-not-pass" }),
      chromeVersion: async () => "147.0.1",
      toolFiles: { ytDlp, ffmpeg },
    });
    try {
      expect(await run.tick()).toBe("said");
    } finally {
      run.stop();
    }
    for (const name of ["yt-dlp", "ffmpeg"]) {
      const seen = readFileSync(join(dir, `${name}.names`), "utf8").split("\n").filter(Boolean);
      expect(seen, name).not.toContain("ONEBROWSER_MADE_UP_KEY");
      expect(seen, name).not.toContain("SOME_API_KEY");
      expect(seen.every((k) => ["PATH", "HOME", "LANG", "LC_ALL", "PWD", "SHLVL", "_", "OLDPWD"].includes(k)), `${name}: ${seen.join(",")}`).toBe(true);
    }
    expect(events[0]!.msg).toContain("yt-dlp 2026.12.14");
    expect(events[0]!.msg).toContain("ffmpeg 9.1");
    expect(events[0]!.msg).toContain("chrome 147.0.1");
  });
});

describe("what is read of ffmpeg, of a list and of a failed read (card PU7, second reading)", () => {
  it("reads ffmpeg's version from the first line of -version: n9.1 is 9.1, not 19.100", () => {
    expect(ffmpegVersionOfWords("ffmpeg version n9.1 Copyright (c) 2000-2026\nbuilt with Apple clang version 19.1.0\nconfiguration: --x=1.9.100")).toBe("9.1");
    expect(ffmpegVersionOfWords("ffmpeg version 7.1.1 Copyright")).toBe("7.1.1");
    expect(ffmpegVersionOfWords("ffmpeg version 2026-12-01-git-abc123 Copyright")).toBe("2026-12-01-git-abc123");
    expect(ffmpegVersionOfWords("something else\nffmpeg version 7.1")).toBeNull();
    expect(ffmpegVersionOfWords(null)).toBeNull();
  });
  it("names a list that could not be read, and does not then say that no level is left unlisted", () => {
    const facts = { retired: [], node: "26.8.2", nodeRange: ">=24", chrome: "147.0.1", tools: [], now: NOW };
    expect(staleLine({ ...facts, unread: ["hermes", "opencode"] })).toContain("list not read: hermes, opencode");
    expect(staleLine({ ...facts, unread: ["hermes"] })).not.toContain("no level is left unlisted");
    expect(staleLine({ ...facts, unread: [] })).toContain("no level is left unlisted");
    const both = staleLine({ ...facts, retired: ["claude-code level 1 (effort)"], unread: ["hermes"] });
    expect(both).toContain("levels a program no longer lists: claude-code level 1 (effort)");
    expect(both).toContain("list not read: hermes");
  });
  it("a failed read is not a change: the last line's Chrome and tool stay, nothing is said; a retired level stays info", async () => {
    const events: { level: string; type: string; msg: string }[] = [];
    const made: StaleDeps = {
      now: () => NOW,
      newestEvent: () => (events.length ? { at: new Date(NOW).toISOString(), msg: events.at(-1)!.msg } : null),
      record: (e) => events.push(e),
      retired: () => ["opencode level 2 (model)"],
      nodeVersion: () => "26.8.2",
      nodeRange: () => ">=24",
      chromeVersion: () => "147.0.1",
      toolVersions: async () => [{ name: "yt-dlp", version: "2026.12.14" }, { name: "ffmpeg", version: "7.1" }],
    };
    expect(await runStaleLine(made)).toBe("said");
    expect(events[0]!.level).toBe("info");
    made.chromeVersion = () => null;
    made.toolVersions = async () => [{ name: "yt-dlp", version: null }, { name: "ffmpeg", version: null }];
    expect(await runStaleLine(made)).toBe("same");
    expect(events).toHaveLength(1);
    made.chromeVersion = () => "148.0.1";
    expect(await runStaleLine(made)).toBe("said");
    expect(events[1]!.msg).toContain("chrome 148.0.1");
    expect(events[1]!.msg).toContain("yt-dlp 2026.12.14");
    expect(events[1]!.msg).toContain("ffmpeg 7.1");
  });
});

describe("the third reading's points for the daily line (card PU7)", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const script = (dir: string, name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  it("6. a last line's tool version survives a slow answer up to the next space or `;`, whatever its shape", () => {
    const line = "no level is left unlisted; node 26.8.2 (engines >=24); chrome 147.0.1; yt-dlp 2026.12.14 (more than 90 days old); ffmpeg 7.1.1-tessus";
    expect(lastTool(line, "ffmpeg")).toBe("7.1.1-tessus");
    expect(lastTool(line, "yt-dlp")).toBe("2026.12.14");
    expect(lastTool("a; ffmpeg 2026-12-01-git-abc; b", "ffmpeg")).toBe("2026-12-01-git-abc");
    expect(lastTool("a; ffmpeg not read", "ffmpeg")).toBeNull();
    expect(lastTool("a; ffmpeg not there", "ffmpeg")).toBeNull();
    expect(lastTool(null, "ffmpeg")).toBeNull();
  });

  it("4. a tool whose file is gone is said `not there`; one that is slow keeps the last line's words; the look makes its own working folder (7)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pu7-gone-"));
    made.push(dir);
    const cwd = join(dir, "does", "not", "exist", "yet");
    const ytDlp = script(dir, "yt-dlp", 'echo "2026.12.14"');
    const ffmpeg = script(dir, "ffmpeg", 'echo "ffmpeg version 7.1.1-tessus Copyright"');
    const events: { type: string; msg: string }[] = [];
    const run = startRealStaleLine({
      newestEvent: () => (events.length ? { at: "x", msg: events.at(-1)!.msg } : null),
      record: (e) => events.push(e),
      levelStates: () => [],
      cwd,
      env: () => ({ HOME: dir }),
      chromeVersion: async () => "147.0.1",
      toolFiles: { ytDlp, ffmpeg },
      toolTimeoutMs: 300,
    });
    try {
      expect(await run.tick()).toBe("said");
      expect(events[0]!.msg).toContain("yt-dlp 2026.12.14");
      expect(events[0]!.msg).toContain("ffmpeg 7.1.1-tessus");
      // ffmpeg is slow (it does not answer in the time): nothing new is said.
      script(dir, "ffmpeg", "sleep 3");
      expect(await run.tick()).toBe("same");
      // yt-dlp's file is removed: said as not there.
      rmSync(ytDlp);
      expect(await run.tick()).toBe("said");
      expect(events[1]!.msg).toContain("yt-dlp not there");
      expect(events[1]!.msg).toContain("ffmpeg 7.1.1-tessus");
    } finally {
      run.stop();
    }
  }, 30_000);

  it("4b. `gone` comes from the start itself (ENOENT), never from looking for the name in the working folder: a bare name found on PATH, a bare name on no PATH, an absolute path that is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pu7-bare-"));
    made.push(dir);
    const started: string[] = [];
    const exec = (found: Set<string>) =>
      ((file: string, _args: string[], _opts: unknown, done: (e: Error | null, out: string, err: string) => void) => {
        started.push(file);
        if (!found.has(file)) return done(Object.assign(new Error(`spawn ${file} ENOENT`), { code: "ENOENT" }), "", "");
        done(null, file.endsWith("ffmpeg") ? "ffmpeg version n7.1 Copyright" : "2026.12.14", "");
      }) as never;
    const look = async (found: string[], files: { ytDlp: string; ffmpeg: string }): Promise<string> => {
      const events: { type: string; msg: string }[] = [];
      const run = startRealStaleLine({ newestEvent: () => null, record: (e) => events.push(e), levelStates: () => [], cwd: join(dir, "work"), env: () => ({ HOME: dir }), chromeVersion: async () => "147.0.1", toolFiles: files, exec: exec(new Set(found)) });
      try {
        await run.tick();
      } finally {
        run.stop();
      }
      return events[0]!.msg;
    };
    // A bare name found on the tool PATH: read, said with its version (the working folder has no file of that name).
    expect(await look(["ffmpeg", "yt-dlp"], { ytDlp: "yt-dlp", ffmpeg: "ffmpeg" })).toMatch(/yt-dlp 2026\.12\.14; ffmpeg 7\.1$/);
    // A bare name on no PATH: not there.
    expect(await look(["yt-dlp"], { ytDlp: "yt-dlp", ffmpeg: "ffmpeg" })).toMatch(/yt-dlp 2026\.12\.14; ffmpeg not there$/);
    expect(started).toContain("ffmpeg");
    // An absolute path that is gone (the real runner, a stand-in folder of the test's own): not there, for both tools.
    const gone = await (async () => {
      const events: { type: string; msg: string }[] = [];
      const run = startRealStaleLine({ newestEvent: () => null, record: (e) => events.push(e), levelStates: () => [], cwd: join(dir, "work2"), env: () => ({ HOME: dir }), chromeVersion: async () => "147.0.1", toolFiles: { ytDlp: join(dir, "no-yt-dlp"), ffmpeg: join(dir, "no-ffmpeg") } });
      try {
        await run.tick();
      } finally {
        run.stop();
      }
      return events[0]!.msg;
    })();
    expect(gone).toMatch(/yt-dlp not there; ffmpeg not there$/);
  });

  it("8. Chrome: the running browser's version only; where none runs the last line's stays, and Info.plist counts only before any line has named one", async () => {
    const events: { level: string; type: string; msg: string }[] = [];
    const made2: StaleDeps = {
      now: () => NOW,
      newestEvent: () => (events.length ? { at: "x", msg: events.at(-1)!.msg } : null),
      record: (e) => events.push(e),
      retired: () => [],
      nodeVersion: () => "26.8.2",
      nodeRange: () => ">=24",
      chromeVersion: () => null,
      chromeFallback: () => "146.0.0",
      toolVersions: async () => [],
    };
    expect(await runStaleLine(made2)).toBe("said");
    expect(events[0]!.msg).toContain("chrome 146.0.0"); // no line yet: the app's file
    made2.chromeFallback = () => "148.0.0"; // the app was updated, the profiles were not restarted
    expect(await runStaleLine(made2)).toBe("same");
    made2.chromeVersion = () => "147.0.1"; // a profile runs: its own version
    expect(await runStaleLine(made2)).toBe("said");
    expect(events[1]!.msg).toContain("chrome 147.0.1");
    made2.chromeVersion = () => null;
    expect(await runStaleLine(made2)).toBe("same");
  });
});

describe("an unread level list is said only at the second daily look that cannot read it (card PU7, third reading, point 5)", () => {
  const HOUR = 3_600_000;
  function rig() {
    const events: { level: string; type: string; msg: string }[] = [];
    const marks = new Map<string, number>();
    const state = { now: NOW, unread: [] as string[], retired: [] as string[] };
    const deps: StaleDeps = {
      now: () => state.now,
      newestEvent: () => (events.length ? { at: "x", msg: events.at(-1)!.msg } : null),
      record: (e) => events.push(e),
      retired: () => state.retired,
      unread: () => state.unread,
      marks: { read: () => marks, note: (s, at) => void (marks.has(s) ? 0 : marks.set(s, at)), forget: (s) => void marks.delete(s) },
      nodeVersion: () => "26.8.2",
      nodeRange: () => ">=24",
      chromeVersion: () => "147.0.1",
      toolVersions: async () => [],
    };
    return { deps, events, marks, state };
  }

  it("a first look with nothing said before says what is true at once", async () => {
    const h = rig();
    h.state.unread = ["codex"];
    expect(await runStaleLine(h.deps)).toBe("said");
    expect(h.events[0]!.msg).toContain("list not read: codex");
  });

  it("unread, a restart after 30 minutes, unread again: no event; the mark is the first miss's own time", async () => {
    const h = rig();
    expect(await runStaleLine(h.deps)).toBe("said"); // everything read: the first line
    h.state.unread = ["codex"];
    h.state.now = NOW + 24 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("same");
    expect([...h.marks.keys()]).toEqual(["stale-list-unread:codex"]);
    h.state.now = NOW + 24 * HOUR + 30 * 60_000; // the daemon restarted and looked ten minutes after its start
    expect(await runStaleLine(h.deps)).toBe("same");
    expect(h.events).toHaveLength(1);
    expect(h.marks.get("stale-list-unread:codex")).toBe(NOW + 24 * HOUR);
  });

  it("unread, 21 hours, unread: one event; then it stays said, with or without the mark; then read: one event and the mark is gone", async () => {
    const h = rig();
    await runStaleLine(h.deps);
    h.state.unread = ["codex"];
    h.state.now = NOW + 24 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("same");
    h.state.now = NOW + 45 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("said");
    expect(h.events.at(-1)!.msg).toContain("list not read: codex");
    h.marks.clear(); // the 60 days went by
    h.state.now = NOW + 90 * 24 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("same");
    expect(h.events).toHaveLength(2);
    h.state.unread = [];
    expect(await runStaleLine(h.deps)).toBe("said");
    expect(h.events.at(-1)!.msg).toContain("no level is left unlisted");
    expect(h.marks.size).toBe(0);
  });

  it("a read in between loses the mark: the next miss counts from its own first", async () => {
    const h = rig();
    await runStaleLine(h.deps);
    h.state.unread = ["codex"];
    h.state.now = NOW + 24 * HOUR;
    await runStaleLine(h.deps);
    h.state.unread = [];
    h.state.now = NOW + 48 * HOUR;
    await runStaleLine(h.deps);
    expect(h.marks.size).toBe(0);
    h.state.unread = ["codex"];
    h.state.now = NOW + 72 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("same");
    expect(h.events.map((e) => e.msg).join("|")).not.toContain("list not read");
  });

  it("a surface with a retired level and an unread list: no event on the first day, its retired level stays in the line, then it is said with the list", async () => {
    const h = rig();
    h.state.retired = ["codex level 2 (model)", "claude-code level 1 (effort)"];
    await runStaleLine(h.deps);
    expect(h.events[0]!.msg).toContain("codex level 2 (model)");
    // codex's list cannot be read today: its retired level is no longer known to the readers, and the first day keeps the last line's words.
    h.state.retired = ["claude-code level 1 (effort)"];
    h.state.unread = ["codex"];
    h.state.now = NOW + 24 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("same");
    expect(h.events).toHaveLength(1);
    h.state.now = NOW + 49 * HOUR;
    expect(await runStaleLine(h.deps)).toBe("said");
    expect(h.events.at(-1)!.msg).toContain("list not read: codex");
    expect(h.events.at(-1)!.msg).toContain("claude-code level 1 (effort)");
    expect(h.events.at(-1)!.msg).not.toContain("codex level 2");
  });
});

