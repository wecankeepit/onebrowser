/**
 * Card H1 parts 2-4 (contract proposals/home-fetch.md §§8 and 9): the pacing channel on fd 3, the child supervisor, and the `home_job` route.
 * The child is a fixture script (test/fixtures/home-archive/lib/archive/main.js) that speaks the protocol; nothing here reaches the Archive.
 */
import { scriptEnv } from "./script-env.ts";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { ChildSupervisor, KILL_AFTER_MS, SEMI_SPACE_FLAG, cleanReport, parseChildMessage, type ChildOutcome, type ChildSettings, type SupervisorDeps } from "../src/home-archive/supervisor.ts";
import { homeJobBudgetMs, homeJobRequestFrom, makeHomeJobRoute, DEATHS_FAILED } from "../src/home-archive/job.ts";
import { memoryFloor, parseFreePercentage } from "../src/home-archive/memory.ts";
import type { AskReply, ArchiveAnswer, ArchiveKind } from "../src/home-archive/index.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";

const SCRIPT = join(process.cwd(), "test/fixtures/home-archive/lib/archive/main.js");
const SECRET = "s3cr3t-xxxxe-for-the-test";

class StubArchive {
  asks: ArchiveKind[] = [];
  told_: Array<[ArchiveAnswer, ArchiveKind | undefined]> = [];
  pause = 0;
  deny: AskReply | null = null;
  pausedUntil() { return this.pause; }
  pauseReason() { return this.pause ? "stopped" : null; }
  async ask(kind: ArchiveKind): Promise<AskReply> {
    this.asks.push(kind);
    return this.deny ?? { go: true };
  }
  told(status: ArchiveAnswer, kind?: ArchiveKind) { this.told_.push([status, kind]); return null; }
}

function build(mode: string, over: Partial<SupervisorDeps> = {}, settings: Partial<ChildSettings> = {}) {
  const archive = new StubArchive();
  const lines: string[] = [];
  const events: Array<{ type: string; msg: string }> = [];
  const log = pino({ level: "debug" }, { write: (chunk: string) => void lines.push(chunk) });
  const deps: SupervisorDeps = {
    archive,
    settings: () => ({ script: SCRIPT, heapMb: 128, env: ["ARCHIVE_TEST_MODE", "ARCHIVE_TEST_SECRET"], ocrCommand: null, claimTimeoutMs: 20_000, ...settings }),
    // The child is a fixture script of the repository: its environment carries the test mark (the spawn guard refuses a script with one that does not).
    baseEnv: () => Object.fromEntries(Object.entries(scriptEnv()).filter((e): e is [string, string] => e[1] !== undefined)),
    secrets: async (names) => Object.fromEntries(names.map((n) => [n, n === "ARCHIVE_TEST_MODE" ? mode : SECRET])),
    memory: async () => ({ pressure: 1, availablePercent: 60 }),
    quietUntil: () => 0,
    record: (event) => void events.push(event),
    log,
    ...over,
  };
  return { supervisor: new ChildSupervisor(deps), archive, lines, events };
}
const run = (supervisor: ChildSupervisor) => supervisor.runOne(new AbortController().signal);

describe("what the child says on fd 3", () => {
  it("understands ask, told and end, and calls anything else bad", () => {
    expect(parseChildMessage('{"ask":"archive","kind":"cdx"}')).toEqual({ type: "ask", kind: "cdx" });
    expect(parseChildMessage('{"told":"archive","status":429}')).toEqual({ type: "told", status: 429 });
    expect(parseChildMessage('{"told":"archive","status":"refused","kind":"replay"}')).toEqual({ type: "told", status: "refused", kind: "replay" });
    expect(parseChildMessage('{"end":"waiting","until":"2026-12-22T00:00:00Z","why":"leased","report":{"parts":2,"x y":1,"neg":-1,"f":1.5}}')).toEqual({ type: "end", end: "waiting", until: Date.parse("2026-12-22T00:00:00Z"), why: "leased", report: { parts: 2 } });
    for (const line of ["", "nope", "[]", '{"ask":"archive"}', '{"ask":"archive","kind":"other"}', '{"told":"archive"}', '{"told":"archive","status":42}', '{"end":"maybe"}', "{}"]) expect(parseChildMessage(line).type, line).toBe("bad");
  });

  it("keeps only plain counts in a report", () => {
    expect(cleanReport({ a: 1, b_2: 0, "c d": 3, e: "9", f: -1, g: 2.5, h: null, i: 1e13 })).toEqual({ a: 1, b_2: 0 });
    expect(cleanReport([1, 2])).toEqual({});
    expect(cleanReport(null)).toEqual({});
  });
});

describe("the memory floor", () => {
  it("reads memory_pressure's free percentage", () => {
    expect(parseFreePercentage("The system has 17179869184 (4194304 pages with a page size of 4096).\n\nSystem-wide memory free percentage: 43%\n")).toBe(43);
    expect(parseFreePercentage("nothing")).toBeNull();
  });
  it("opens only at normal pressure with at least 25% available, and shuts for anything unread", () => {
    expect(memoryFloor({ pressure: 1, availablePercent: 25 })).toEqual({ ok: true });
    expect(memoryFloor({ pressure: 1, availablePercent: 24 }).ok).toBe(false);
    expect(memoryFloor({ pressure: 2, availablePercent: 80 }).ok).toBe(false);
    expect(memoryFloor({ pressure: 4, availablePercent: 80 }).ok).toBe(false);
    expect(memoryFloor({ pressure: null, availablePercent: 80 }).ok).toBe(false);
    expect(memoryFloor({ pressure: 1, availablePercent: null }).ok).toBe(false);
  });
});

describe("one child, one claim", () => {
  it("asks before each request, reports what came back, and ends claimed with its counts", async () => {
    const { supervisor, archive } = build("claim");
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "claimed", report: { parts: 1, bytesIn: 1234 }, requests: { replay: 2, cdx: 1 } });
    expect(archive.asks).toEqual(["replay", "replay", "cdx"]);
    expect(archive.told_).toEqual([[200, undefined], [200, undefined], [200, "cdx"]]);
  }, 30_000);

  it("a child that finds no job ends none", async () => {
    const { supervisor, archive } = build("none");
    expect(await run(supervisor)).toMatchObject({ end: "none", report: { jobs: 0 } });
    expect(archive.asks).toEqual([]);
  }, 30_000);

  it("a go:false reply makes the child close its claim and give the job back waiting until then; nothing sleeps in place", async () => {
    const { supervisor, archive } = build("claim");
    const until = new Date(Date.now() + 3_600_000).toISOString();
    archive.deny = { go: false, until, why: "paused: a 429" };
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "waiting", why: "paused: a 429" });
    expect((outcome as Extract<ChildOutcome, { end: "waiting" }>).until).toBe(Date.parse(until));
    expect(archive.asks).toEqual(["replay"]);
  }, 30_000);

  it("a child that leaves cleanly after a go:false without saying how its claim ended has still given it back", async () => {
    const { supervisor, archive } = build("giveback");
    const until = new Date(Date.now() + 600_000).toISOString();
    // First ask goes, the 429 is reported, the second ask is denied, the child exits 0 with no end.
    let n = 0;
    archive.ask = async (kind) => {
      archive.asks.push(kind);
      return ++n === 1 ? { go: true } : { go: false, until, why: "paused" };
    };
    const outcome = await run(supervisor);
    expect(archive.told_).toEqual([[429, undefined]]);
    expect(outcome).toMatchObject({ end: "waiting", until: Date.parse(until) });
  }, 30_000);

  it("stdout is the child's log and is never parsed: a line that looks like an end changes nothing, and the secret is scrubbed from it", async () => {
    const { supervisor, lines } = build("claim");
    const outcome = await run(supervisor);
    expect(outcome.end).toBe("claimed");
    const logged = lines.join("");
    expect(logged).toContain("pdf.js says: Warning");
    expect(logged).toContain('{\\"end\\":\\"none\\"}');
    expect(logged).not.toContain(SECRET);
    expect(logged).toContain("debug ");
  }, 30_000);

  it("a line that breaks the protocol ends the child, and that is a death, not an outcome of its own", async () => {
    const { supervisor, events } = build("noise");
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "died" });
    expect((outcome as Extract<ChildOutcome, { end: "died" }>).reason).toMatch(/broke the pacing protocol/);
    expect(events.map((e) => e.type)).toEqual(["home_archive.child_died"]);
  }, 30_000);

  it("a crash is a death with its exit code, said once", async () => {
    const { supervisor, events } = build("crash");
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "died", code: 3 });
    expect(events).toHaveLength(1);
    expect(events[0]!.msg).toMatch(/exited with 3/);
    expect(events[0]!.msg).not.toContain(SECRET);
  }, 30_000);

  it("a child that runs out of heap under its cap is a death that says so, and the daemon is untouched", async () => {
    const { supervisor, events } = build("heap", {}, { heapMb: 64 });
    const before = process.memoryUsage().rss;
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "died" });
    expect((outcome as Extract<ChildOutcome, { end: "died" }>).reason).toBe("ran out of heap");
    expect(events[0]!.msg).toMatch(/ran out of heap/);
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  }, 60_000);

  it("a child that runs past its time is ended", async () => {
    const { supervisor } = build("hang", {}, { claimTimeoutMs: 1_500 });
    const started = Date.now();
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "died" });
    expect((outcome as Extract<ChildOutcome, { end: "died" }>).reason).toMatch(/ran past/);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("the request's cancel ends the child and is an outcome of its own, not a death", async () => {
    const { supervisor, events } = build("hang");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 700);
    expect(await supervisor.runOne(stop.signal)).toMatchObject({ end: "cancelled" });
    expect(events).toEqual([]);
  }, 30_000);

  it("the child gets its names, the OCR command where there is one, and nothing else of the daemon's environment", async () => {
    process.env["ONEBROWSER_TEST_LEAK"] = "leak";
    const seen: Array<Record<string, string>> = [];
    const real = (await import("node:child_process")).spawn;
    const { supervisor } = build("ocr", {
      spawn: ((command: string, args: string[], options: { env: Record<string, string> }) => {
        seen.push(options.env);
        return (real as any)(command, args, options);
      }) as any,
    }, { ocrCommand: "/path/to/scripts/ocr" });
    const outcome = await run(supervisor);
    delete process.env["ONEBROWSER_TEST_LEAK"];
    expect(seen[0]!["ONEBROWSER_OCR_HOME"]).toBeUndefined();
    expect(outcome.end).toBe("claimed");
    const env = seen[0]!;
    expect(Object.keys(env).filter((k) => k.startsWith("ARCHIVE_")).sort()).toEqual(["ARCHIVE_TEST_MODE", "ARCHIVE_TEST_SECRET"]);
    expect(env["ONEBROWSER_OCR"]).toBe("/path/to/scripts/ocr");
    expect(env["ONEBROWSER_TEST_LEAK"]).toBeUndefined();
    expect(Object.keys(env).filter((k) => !k.startsWith("ARCHIVE_") && !k.startsWith("ONEBROWSER_")).every((k) => ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "NODE_OPTIONS"].includes(k))).toBe(true);
  }, 30_000);
});

describe("the OCR page budget (card O2)", () => {
  it("is told to the child as ONEBROWSER_OCR_PAGE_SECONDS beside the OCR command, and only when set", async () => {
    const seen: Array<Record<string, string>> = [];
    const real = (await import("node:child_process")).spawn;
    const spy = ((command: string, args: string[], options: { env: Record<string, string> }) => {
      seen.push(options.env);
      return (real as any)(command, args, options);
    }) as any;
    const ocrCommand = "/path/to/scripts/ocr";
    await run(build("none", { spawn: spy }, { ocrCommand, ocrPageSeconds: 4 }).supervisor);
    await run(build("none", { spawn: spy }, { ocrCommand, ocrPageSeconds: 1.5 }).supervisor);
    await run(build("none", { spawn: spy }, { ocrCommand, ocrPageSeconds: null }).supervisor);
    await run(build("none", { spawn: spy }, { ocrCommand }).supervisor);
    await run(build("none", { spawn: spy }, { ocrCommand: null, ocrPageSeconds: 4 }).supervisor);
    expect(seen.map((e) => e["ONEBROWSER_OCR_PAGE_SECONDS"])).toEqual(["4", "1.5", undefined, undefined, undefined]);
    expect(seen[0]!["ONEBROWSER_OCR"]).toBe(ocrCommand);
    expect(seen[4]!["ONEBROWSER_OCR"]).toBeUndefined();
  }, 60_000);

  it("the run's end is told as ONEBROWSER_RUN_ENDS_AT, in ISO, and only when the run has one", async () => {
    const seen: Array<Record<string, string>> = [];
    const real = (await import("node:child_process")).spawn;
    const spy = ((command: string, args: string[], options: { env: Record<string, string> }) => {
      seen.push(options.env);
      return (real as any)(command, args, options);
    }) as any;
    const endsAt = Date.parse("2026-12-23T13:00:00.000Z");
    await build("none", { spawn: spy }).supervisor.runOne(new AbortController().signal, endsAt);
    await run(build("none", { spawn: spy }).supervisor);
    expect(seen.map((e) => e["ONEBROWSER_RUN_ENDS_AT"])).toEqual(["2026-12-23T13:00:00.000Z", undefined]);
  }, 60_000);
});

describe("a Linux node's OCR home", () => {
  it("is told to the child only with the OCR command, and only when the daemon has one set", async () => {
    process.env["ONEBROWSER_OCR_HOME"] = "/srv/ocr-home";
    const seen: Array<Record<string, string>> = [];
    const real = (await import("node:child_process")).spawn;
    const spy = ((command: string, args: string[], options: { env: Record<string, string> }) => {
      seen.push(options.env);
      return (real as any)(command, args, options);
    }) as any;
    try {
      await run(build("none", { spawn: spy }, { ocrCommand: "/path/to/scripts/ocr" }).supervisor);
      await run(build("none", { spawn: spy }, { ocrCommand: null }).supervisor);
    } finally {
      delete process.env["ONEBROWSER_OCR_HOME"];
    }
    expect(seen[0]!["ONEBROWSER_OCR_HOME"]).toBe("/srv/ocr-home");
    expect(seen[1]!["ONEBROWSER_OCR_HOME"]).toBeUndefined();
    expect(seen[1]!["ONEBROWSER_OCR"]).toBeUndefined();
  }, 30_000);
});

describe("the child's path", () => {
  it("is resolved through a symlinked folder at each spawn: argv[1] and the working folder are the real ones, with the semi-space flag", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ob-home-archive-")));
    try {
      const snapshot = join(root, "snapshot-1");
      mkdirSync(join(snapshot, "lib"), { recursive: true });
      cpSync(join(process.cwd(), "test/fixtures/home-archive/lib"), join(snapshot, "lib"), { recursive: true });
      const link = join(root, "current");
      symlinkSync(snapshot, link);
      const seen: Array<{ args: string[]; cwd: string }> = [];
      const real = (await import("node:child_process")).spawn;
      const spy = ((command: string, args: string[], options: { cwd: string }) => {
        seen.push({ args, cwd: options.cwd });
        return (real as any)(command, args, options);
      }) as any;
      const { supervisor, events } = build("none", { spawn: spy }, { script: join(link, "lib/archive/main.js") });
      expect(await run(supervisor)).toMatchObject({ end: "none" });
      expect(seen[0]!.args).toEqual(["--max-old-space-size=128", SEMI_SPACE_FLAG, join(snapshot, "lib/archive/main.js"), "--once"]);
      expect(seen[0]!.cwd).toBe(snapshot);
      expect(events).toEqual([]);
      // A new install moves the link; the next spawn follows it.
      const second = join(root, "snapshot-2");
      mkdirSync(join(second, "lib"), { recursive: true });
      cpSync(join(snapshot, "lib"), join(second, "lib"), { recursive: true });
      rmSync(link);
      symlinkSync(second, link);
      await run(supervisor);
      expect(seen[1]!.cwd).toBe(second);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("a path that cannot be resolved is a death with that reason, and nothing is spawned", async () => {
    const spawned = vi.fn();
    const { supervisor, events } = build("claim", { spawn: spawned as any }, { script: join(tmpdir(), "ob-no-such-snapshot", "lib/archive/main.js") });
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "died", reason: expect.stringMatching(/path ENOENT/) });
    expect(spawned).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "home_archive.child_died", msg: expect.stringMatching(/no child was spawned/) });
  });
});

/** Card H2 (contract section 10): the child's asks of a primary host. The daemon's answers are scripted here; the real pacing is in home-archive-primary.test.ts. */
class StubPrimary {
  asks: Array<[string, string, readonly string[]]> = [];
  told_: Array<[string, string | undefined, unknown]> = [];
  released = 0;
  open = true;
  end = 0;
  reply: (host: string, kind: string) => AskReply = () => ({ go: true });
  async ask(host: string, kind: string, allowed: readonly string[]): Promise<AskReply> {
    this.asks.push([host, kind, allowed]);
    return this.reply(host, kind);
  }
  told(host: string, kind: string | undefined, status: unknown) {
    this.told_.push([host, kind, status]);
    return null;
  }
  release() { this.released += 1; }
  anyOpen() { return this.open; }
  earliestEnd() { return this.end; }
}
const HOSTS = ["www.accessdata.fda.gov", "www.fda.gov"];
function buildPrimary(mode: string, primary: StubPrimary | undefined, settings: Partial<ChildSettings> = {}, over: Partial<SupervisorDeps> = {}) {
  const made = build(mode, over, { primaryHosts: HOSTS, ...settings });
  (made.archive as any).primary = primary;
  return made;
}

describe("a primary host's asks (card H2)", () => {
  it("parses ask and told for a primary host: a plain lower-case host, robots or fetch, and a challenge as a status", () => {
    expect(parseChildMessage('{"ask":"primary","host":"www.accessdata.fda.gov","kind":"robots"}')).toEqual({ type: "ask_primary", host: "www.accessdata.fda.gov", kind: "robots" });
    expect(parseChildMessage('{"ask":"primary","host":"WWW.FDA.GOV.","kind":"fetch"}')).toEqual({ type: "ask_primary", host: "www.fda.gov", kind: "fetch" });
    expect(parseChildMessage('{"told":"primary","host":"www.fda.gov","status":"challenge","kind":"fetch"}')).toEqual({ type: "told_primary", host: "www.fda.gov", status: "challenge", kind: "fetch" });
    expect(parseChildMessage('{"told":"primary","host":"www.fda.gov","status":404}')).toEqual({ type: "told_primary", host: "www.fda.gov", status: 404 });
    for (const line of ['{"ask":"primary","kind":"fetch"}', '{"ask":"primary","host":"https://www.fda.gov/x","kind":"fetch"}', '{"ask":"primary","host":"www.fda.gov:443","kind":"fetch"}', '{"ask":"primary","host":"www.fda.gov"}', '{"ask":"primary","host":"www.fda.gov","kind":"cdx"}', '{"told":"primary","host":"www.fda.gov"}', '{"told":"primary","host":"www.fda.gov","status":"blocked"}', '{"told":"primary","status":200}']) expect(parseChildMessage(line).type, line).toBe("bad");
    // An Archive ask or told is still only replay or cdx, and does not take a primary kind.
    expect(parseChildMessage('{"ask":"archive","kind":"robots"}').type).toBe("bad");
  });

  it("asks before each request with the listed hosts, reports what came back, counts the grants by host, and frees its slots at the end", async () => {
    const primary = new StubPrimary();
    primary.reply = (host) => (host === "www.fda.gov" ? { go: false, until: new Date(Date.now() + 5_000).toISOString(), why: "gap" } : { go: true });
    const { supervisor } = buildPrimary("primary", primary);
    const outcome = await run(supervisor);
    expect(primary.asks.map(([h, k]) => `${h} ${k}`)).toEqual(["www.accessdata.fda.gov robots", "www.accessdata.fda.gov fetch", "www.fda.gov fetch", "elsewhere.example.com fetch"]);
    expect(primary.asks.every(([, , allowed]) => allowed === HOSTS || JSON.stringify(allowed) === JSON.stringify(HOSTS))).toBe(true);
    expect(primary.told_).toEqual([["www.accessdata.fda.gov", "robots", 200], ["www.accessdata.fda.gov", "fetch", 200], ["elsewhere.example.com", "fetch", 200]]);
    expect(outcome).toMatchObject({ end: "claimed", report: { granted: 3, refused: 1 }, requests: { replay: 0, cdx: 0, primary: { "www.accessdata.fda.gov": { fetch: 1, robots: 1 }, "elsewhere.example.com": { fetch: 1, robots: 0 } } } });
    expect(primary.released).toBe(1);
  }, 30_000);

  it("a go:false for a primary host is 'send nothing there now', not a give-back: the claim goes on and ends as the child says", async () => {
    const primary = new StubPrimary();
    primary.reply = () => ({ go: false, until: new Date(Date.now() + 86_400_000).toISOString(), why: "host_stopped: 403 on a fetch" });
    const { supervisor } = buildPrimary("primary", primary);
    const outcome = await run(supervisor);
    expect(outcome).toMatchObject({ end: "claimed", report: { granted: 0, refused: 4 }, requests: { primary: {} } });
  }, 30_000);

  it("with no primary hold at all every ask is refused host_not_allowed, and the child lives", async () => {
    const { supervisor } = buildPrimary("primary", undefined, { primaryHosts: [] });
    expect(await run(supervisor)).toMatchObject({ end: "claimed", report: { granted: 0, refused: 4 } });
  }, 30_000);
});

describe("the Archive's stop and the primary hosts (card H2, contract 10.4)", () => {
  it("a child still starts while the Archive is stopped if a listed host is open, and its Archive asks are the Archive's own to refuse", async () => {
    const primary = new StubPrimary();
    const { supervisor, archive } = buildPrimary("primary", primary);
    archive.pause = Date.now() + 3_600_000;
    expect(await run(supervisor)).toMatchObject({ end: "claimed", report: { granted: 4 } });
  }, 30_000);

  it("with every listed host stopped too, or none listed, no child starts and the request is told when the first thing opens", async () => {
    const spawned = vi.fn();
    const primary = new StubPrimary();
    primary.open = false;
    const until = Date.now() + 3_600_000;
    primary.end = Date.now() + 600_000;
    const both = buildPrimary("primary", primary, {}, { spawn: spawned as any });
    both.archive.pause = until;
    expect(await run(both.supervisor)).toMatchObject({ end: "blocked", retryAt: primary.end, why: expect.stringMatching(/paused/) });
    const none = buildPrimary("primary", new StubPrimary(), { primaryHosts: [] }, { spawn: spawned as any });
    none.archive.pause = until;
    expect(await run(none.supervisor)).toMatchObject({ end: "blocked", retryAt: until });
    const bare = buildPrimary("primary", undefined, {}, { spawn: spawned as any });
    bare.archive.pause = until;
    expect(await run(bare.supervisor)).toMatchObject({ end: "blocked", retryAt: until });
    expect(spawned).not.toHaveBeenCalled();
  });
});

describe("what the log says of a spawn (card H2)", () => {
  it("names the child's argv and working folder, and nothing of its environment", async () => {
    process.env["ONEBROWSER_TEST_LEAK2"] = "leak-two";
    const { supervisor, lines } = build("none");
    await run(supervisor);
    delete process.env["ONEBROWSER_TEST_LEAK2"];
    const started = lines.map((l) => JSON.parse(l)).find((l) => l.msg === "home-archive: a worker child started");
    expect(started.args).toEqual(["--max-old-space-size=128", SEMI_SPACE_FLAG, realpathSync(SCRIPT), "--once"]);
    expect(started.cwd).toBe(realpathSync(join(process.cwd(), "test/fixtures/home-archive")));
    expect(lines.join("")).not.toContain(SECRET);
    expect(lines.join("")).not.toContain("leak-two");
  }, 30_000);
});

describe("no child is started when it should not be", () => {
  it("not under memory pressure or below the floor, not while stopped, not in the quiet window", async () => {
    const spawned = vi.fn();
    const base = { spawn: spawned as any };
    const low = build("claim", { ...base, memory: async () => ({ pressure: 1, availablePercent: 10 }) });
    expect(await run(low.supervisor)).toMatchObject({ end: "blocked", why: expect.stringMatching(/memory/) });
    const warn = build("claim", { ...base, memory: async () => ({ pressure: 2, availablePercent: 90 }) });
    expect(await run(warn.supervisor)).toMatchObject({ end: "blocked" });
    const stopped = build("claim", base);
    const until = Date.now() + 3_600_000;
    stopped.archive.pause = until;
    expect(await run(stopped.supervisor)).toMatchObject({ end: "blocked", retryAt: until, why: expect.stringMatching(/paused/) });
    const quiet = build("claim", { ...base, quietUntil: () => Date.now() + 1_000_000 });
    expect(await run(quiet.supervisor)).toMatchObject({ end: "blocked", why: "the quiet window" });
    expect(spawned).not.toHaveBeenCalled();
  });
});

const doc = (body: Record<string, unknown>, id = "req1"): RequestDocument => ({ id, route: "home_job", body, deadlineAt: new Date(Date.now() + 3_600_000).toISOString() }) as RequestDocument;
const outcome = (o: Partial<ChildOutcome> & { end: ChildOutcome["end"] }): ChildOutcome => ({ report: {}, requests: { replay: 0, cdx: 0, primary: {} }, durationMs: 1, ...o }) as ChildOutcome;

describe("the home_job request", () => {
  it("takes only kind googlong-archive and an optional max_run_s inside its bounds", () => {
    expect(homeJobRequestFrom({ kind: "googlong-archive" })).toEqual({ kind: "googlong-archive", maxRunMs: 1_800_000 });
    expect(homeJobRequestFrom({ kind: "googlong-archive", max_run_s: 600, cancel: false })).toEqual({ kind: "googlong-archive", maxRunMs: 600_000 });
    for (const body of [{}, { kind: "other" }, { kind: "googlong-archive", max_run_s: 10 }, { kind: "googlong-archive", max_run_s: 99_999 }, { kind: "googlong-archive", max_run_s: 90.5 }, { kind: "googlong-archive", url: "https://web.archive.org/" }]) {
      expect(homeJobRequestFrom(body), JSON.stringify(body)).toMatchObject({ ok: false, error: { code: "bad_request" } });
    }
    expect(homeJobBudgetMs({ body: { kind: "googlong-archive", max_run_s: 600 } })).toBe(690_000);
  });

  function route(outcomes: ChildOutcome[], more: { cancelled?: () => boolean; now?: () => number } = {}) {
    const queue = [...outcomes];
    const calls: number[] = [];
    const events: string[] = [];
    const handle = makeHomeJobRoute({
      supervisor: { runOne: async () => { calls.push(1); return queue.shift() ?? outcome({ end: "none" }); } },
      record: (e) => void events.push(e.type),
      sleep: async () => undefined,
      cancelEveryMs: 20,
      ...(more.now ? { now: more.now } : {}),
    });
    return { handle, calls, events, cancelled: () => more.cancelled?.() ?? false };
  }
  const go = (r: ReturnType<typeof route>, body: Record<string, unknown> = { kind: "googlong-archive" }) => r.handle.handle(doc(body), new AbortController().signal, async () => r.cancelled());

  it("runs a child after a child until the gate has no job, then answers done with the sum of what they did", async () => {
    const r = route([outcome({ end: "claimed", report: { parts: 1, bytesIn: 10 }, requests: { replay: 2, cdx: 1, primary: { "www.fda.gov": { fetch: 2, robots: 1 } } } }), outcome({ end: "claimed", report: { parts: 2 }, requests: { replay: 1, cdx: 0, primary: { "www.fda.gov": { fetch: 1, robots: 0 }, "www.accessdata.fda.gov": { fetch: 4, robots: 1 } } } }), outcome({ end: "none" })]);
    const answer = await go(r);
    expect(answer).toMatchObject({ ok: true, route: "home_job", status: "done" });
    const report = (answer as any).report;
    expect(report).toMatchObject({ claims: 2, children: 3, ended: { claimed: 2, none: 1, waiting: 0, died: 0 }, requests: { replay: 3, cdx: 1, primary: { "www.fda.gov": { fetch: 3, robots: 1 }, "www.accessdata.fda.gov": { fetch: 4, robots: 1 } } }, totals: { parts: 3, bytesIn: 10 }, stop: null });
    expect(r.calls).toHaveLength(3);
  });

  it("a child that gives its claim back for later ends the request waiting, with retryAt", async () => {
    const until = Date.now() + 3_600_000;
    const answer = await go(route([outcome({ end: "claimed" }), outcome({ end: "waiting", until, why: "paused: a 429" })]));
    expect(answer).toMatchObject({ ok: true, status: "waiting", retryAt: new Date(until).toISOString(), why: "paused: a 429" });
  });

  it("a claim given back already due (a claim's own CDX limit) goes straight on to the next", async () => {
    const r = route([outcome({ end: "waiting", until: Date.now() - 1, why: "cdx_per_claim" }), outcome({ end: "none" })]);
    expect(await go(r)).toMatchObject({ status: "done" });
    expect(r.calls).toHaveLength(2);
  });

  it("memory, a stop or the quiet window is waiting until it ends, with no child counted", async () => {
    const retryAt = Date.now() + 300_000;
    const answer: any = await go(route([outcome({ end: "blocked", why: "memory: pressure warning", retryAt, durationMs: 0 })]));
    expect(answer).toMatchObject({ status: "waiting", retryAt: new Date(retryAt).toISOString(), why: "memory: pressure warning" });
    expect(answer.report.children).toBe(0);
  });

  it("a death is tried again after a backoff; three in a row is failed, with the reason", async () => {
    const died = outcome({ end: "died", reason: "ran out of heap", code: null, signal: "SIGABRT" } as any);
    const recovers = route([died, died, outcome({ end: "claimed" }), outcome({ end: "none" })]);
    expect(await go(recovers)).toMatchObject({ status: "done" });
    const fails = route([died, died, died, outcome({ end: "none" })]);
    const answer: any = await go(fails);
    expect(answer).toMatchObject({ ok: false, status: "failed", error: { code: "upstream" } });
    expect(answer.error.message).toContain("ran out of heap");
    expect(answer.report.ended.died).toBe(DEATHS_FAILED);
    expect(fails.calls).toHaveLength(DEATHS_FAILED);
    expect(fails.events).toEqual(["home_archive.job_failed"]);
  });

  it("the client's cancel ends it: seen before a child starts, and seen while one runs", async () => {
    expect(await go(route([outcome({ end: "none" })], { cancelled: () => true }))).toMatchObject({ ok: true, status: "cancelled" });
    let flag = false;
    const slow = makeHomeJobRoute({
      supervisor: { runOne: (signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(outcome({ end: "cancelled" })), { once: true })) },
      record: () => undefined,
      cancelEveryMs: 20,
    });
    setTimeout(() => (flag = true), 60);
    expect(await slow.handle(doc({ kind: "googlong-archive" }), new AbortController().signal, async () => flag)).toMatchObject({ ok: true, status: "cancelled" });
  });

  it("a run that has used its time answers waiting, now", async () => {
    let t = 1_000_000;
    const r = route([outcome({ end: "claimed" }), outcome({ end: "claimed" })], { now: () => (t += 40_000) });
    const answer: any = await go(r, { kind: "googlong-archive", max_run_s: 60 });
    expect(answer).toMatchObject({ ok: true, status: "waiting", why: "this run's time is used" });
  });

  it("every child is told when the run is stopped, 70 s after max_run_s, and one still running then ends the request waiting with its report before the worker's budget", async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      const told: Array<number | undefined> = [];
      const handle = makeHomeJobRoute({
        supervisor: {
          runOne: (signal, endsAt) => {
            told.push(endsAt);
            if (told.length === 1) return Promise.resolve(outcome({ end: "claimed", report: { parts: 1 } }));
            return new Promise((resolve) => signal.addEventListener("abort", () => resolve(outcome({ end: "cancelled", report: { parts: 2 } })), { once: true }));
          },
        },
        record: () => undefined,
      });
      const body = { kind: "googlong-archive", max_run_s: 600 };
      let answer: any = null;
      void handle.handle(doc(body), new AbortController().signal, async () => false).then((a) => (answer = a));
      await vi.advanceTimersByTimeAsync(669_000);
      expect(answer).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(answer).toMatchObject({ ok: true, status: "waiting", why: "this run's time is used", report: { claims: 1, children: 2, totals: { parts: 3 } } });
      expect(told).toEqual([startedAt + 670_000, startedAt + 670_000]);
      // Room for the SIGKILL, 10 s after the SIGTERM, and the answer, inside the worker's budget.
      expect(homeJobBudgetMs({ body }) - 670_000).toBeGreaterThan(KILL_AFTER_MS);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a body it does not take is bad_request and no child starts", async () => {
    const r = route([outcome({ end: "none" })]);
    expect(await go(r, { kind: "something-else" })).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(r.calls).toHaveLength(0);
  });
});

describe("the OCR canary before a spawn (card OC1)", () => {
  const spy = (seen: Array<Record<string, string>>) => (async () => {
    const real = (await import("node:child_process")).spawn;
    return ((command: string, args: string[], options: { env: Record<string, string> }) => {
      seen.push(options.env);
      return (real as any)(command, args, options);
    }) as any;
  })();

  it("tells the child of the OCR command only when the canary says the page reads whole, asking at each spawn", async () => {
    const seen: Array<Record<string, string>> = [];
    const asked: number[] = [];
    let ok = true;
    const { supervisor } = build("none", { spawn: await spy(seen), ocrCheck: async () => (asked.push(1), { ok }) }, { ocrCommand: "/path/to/scripts/ocr" });
    await run(supervisor);
    ok = false;
    await run(supervisor);
    expect(asked.length).toBe(2);
    expect(seen[0]!["ONEBROWSER_OCR"]).toBe("/path/to/scripts/ocr");
    expect(seen[1]!["ONEBROWSER_OCR"]).toBeUndefined();
    expect(seen[1]!["ONEBROWSER_OCR_PAGE_SECONDS"]).toBeUndefined();
  }, 60_000);

  it("a check that throws counts as a no, and the child still starts without OCR", async () => {
    const seen: Array<Record<string, string>> = [];
    const { supervisor } = build("none", { spawn: await spy(seen), ocrCheck: async () => { throw new Error("canary broke"); } }, { ocrCommand: "/path/to/scripts/ocr", ocrPageSeconds: 4 });
    expect((await run(supervisor)).end).toBe("none");
    expect(seen[0]!["ONEBROWSER_OCR"]).toBeUndefined();
    expect(seen[0]!["ONEBROWSER_OCR_PAGE_SECONDS"]).toBeUndefined();
  }, 30_000);

  it("is not asked where the node has no OCR command, and a node without a check behaves as before", async () => {
    const seen: Array<Record<string, string>> = [];
    let asked = 0;
    await run(build("none", { spawn: await spy(seen), ocrCheck: async () => (asked += 1, { ok: true }) }, { ocrCommand: null }).supervisor);
    await run(build("none", { spawn: await spy(seen) }, { ocrCommand: "/path/to/scripts/ocr" }).supervisor);
    expect(asked).toBe(0);
    expect(seen[0]!["ONEBROWSER_OCR"]).toBeUndefined();
    expect(seen[1]!["ONEBROWSER_OCR"]).toBe("/path/to/scripts/ocr");
  }, 30_000);

  it("tells the check how many other runs are in progress, so a cache is never renamed under one", async () => {
    const counts: number[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { supervisor } = build("none", { ocrCheck: async ({ othersRunning }) => { counts.push(othersRunning); if (counts.length === 1) await gate; return { ok: true }; } }, { ocrCommand: "/path/to/scripts/ocr" });
    const first = run(supervisor);
    await new Promise((r) => setTimeout(r, 50));
    const second = run(supervisor);
    await new Promise((r) => setTimeout(r, 50));
    release();
    await Promise.all([first, second]);
    expect(counts).toEqual([0, 1]);
    await run(supervisor);
    expect(counts).toEqual([0, 1, 0]);
  }, 30_000);

  it("a cancel that comes while the canary reads ends the run before any child starts", async () => {
    const seen: Array<Record<string, string>> = [];
    const stop = new AbortController();
    const { supervisor } = build("none", { spawn: await spy(seen), ocrCheck: async () => (stop.abort(), { ok: true }) }, { ocrCommand: "/path/to/scripts/ocr" });
    expect(await supervisor.runOne(stop.signal)).toMatchObject({ end: "cancelled" });
    expect(seen).toEqual([]);
  }, 30_000);
});

describe("what a hand-back of the home address's budget waits for (card R1j)", () => {
  it("the route is busy while a request is being handled, and not before or after, answered or thrown", async () => {
    let finish!: () => void;
    const route = makeHomeJobRoute({
      supervisor: { runOne: () => new Promise((resolve) => (finish = () => resolve(outcome({ end: "none" })))) },
      record: () => undefined,
    });
    expect(route.busy!()).toBe(false);
    const pending = route.handle(doc({ kind: "googlong-archive" }), new AbortController().signal, async () => false);
    await new Promise((done) => setTimeout(done, 20));
    expect(route.busy!()).toBe(true);
    finish();
    await pending;
    expect(route.busy!()).toBe(false);
    // A request that throws is no longer being handled either.
    const failing = makeHomeJobRoute({ supervisor: { runOne: () => Promise.reject(new Error("boom")) }, record: () => undefined });
    await failing.handle(doc({ kind: "googlong-archive" }), new AbortController().signal, async () => false).catch(() => undefined);
    expect(failing.busy!()).toBe(false);
  });
});
