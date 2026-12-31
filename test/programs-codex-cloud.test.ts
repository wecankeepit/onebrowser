/**
 * Card C1 (contract program-seats §23, 16 December 2026): codex's audio goes to Codex Cloud through a private GitHub repo. Fixtures only:
 * a fake `git` and a fake `codex` behind one runner (no network, no GitHub, no ChatGPT, no cloud thread), a fake ffmpeg and ffprobe.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { programsSchema } from "../src/config/schema.ts";
import { buildCatalog, CODEX_CLOUD_TAKES_NOTE, PROGRAM_TAKES_NOTE } from "../src/programs/catalog.ts";
import { ARTIFACT_MAX_BYTES, PROGRAM_MEDIA_MAX_BYTES, programFileCap } from "../src/programs/folder.ts";
import { cloudFailure, cloudThreadId, codexCloudRoute, codexCloudTurn, type CloudDeps } from "../src/programs/codex-cloud.ts";
import type { AudioToolDeps } from "../src/programs/hermes-api.ts";
import { Kept } from "../src/programs/keep.ts";
import { ProgramService } from "../src/programs/service.ts";
import { NO_STT_LINE, type AudioRunContext, type ProgramRequest } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `c1-${name}-`));
const THREAD = "6b22bbf4-6f7c-83e8-898b-ad69f49fe0d0";
const STDERR_OK = `Reading additional input from stdin. Close stdin to start the turn.\nthread id: ${THREAD}\ncodex\nlistening\ncodex\nThe recording says hello.\n`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Call {
  bin: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  /** The files under turns/ in the clone when the call ran (git add, push and codex). */
  turnFiles: string[];
}
interface Fake {
  calls: Call[];
  run: NonNullable<CloudDeps["run"]>;
  /** What `codex exec --cloud` answers; may be changed per test. */
  codex: { code: number; stdout: string; stderr: string; delay?: number };
  /** Which git subcommand fails, and how. */
  failGit: { sub?: string; times?: number; stderr: string };
  pushes: string[];
}

function fake(): Fake {
  const state: Fake = { calls: [], codex: { code: 0, stdout: "The recording says hello.\n", stderr: STDERR_OK }, failGit: { stderr: "" }, pushes: [], run: async () => ({ code: 0, stdout: "", stderr: "", stopped: null, truncated: false }) };
  state.run = async (bin, args, options) => {
    const turns = join(options.cwd, "turns");
    const turnFiles = existsSync(turns) ? readdirSync(turns, { recursive: true }).map(String) : [];
    state.calls.push({ bin, args, cwd: options.cwd, env: options.env, turnFiles });
    const done = (code = 0, stdout = "", stderr = "") => ({ code, stdout, stderr, stopped: null as null, truncated: false });
    if (bin === "git") {
      const sub = args.filter((a) => !a.startsWith("-c") && !/^user\./.test(a))[0]!;
      if (state.failGit.sub === sub && (state.failGit.times ?? 1) > 0) {
        state.failGit.times = (state.failGit.times ?? 1) - 1;
        return done(128, "", state.failGit.stderr);
      }
      if (sub === "clone") mkdirSync(String(args.at(-1)), { recursive: true });
      if (args.includes("push")) state.pushes.push(args.join(" "));
      return done();
    }
    // codex
    if (state.codex.delay) {
      const wait = state.codex.delay;
      const gone = await Promise.race([sleep(wait).then(() => false), new Promise<boolean>((resolve) => options.signal.addEventListener("abort", () => resolve(true), { once: true }))]);
      if (gone) return { code: null, stdout: "", stderr: "", stopped: "aborted", truncated: false };
    }
    return done(state.codex.code, state.codex.stdout, state.codex.stderr);
  };
  return state;
}

function ffmpegTools(parts: Record<string, number[]> = { "talk.m4a": [90] }): AudioToolDeps {
  const lengths = new Map<string, number>();
  return {
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
    home: "/home/x",
    run: async (bin, args) => {
      if (bin === "ffmpeg") {
        const input = String(args[args.indexOf("-i") + 1]);
        const pattern = String(args.at(-1));
        (parts[input.split("/").at(-1)!.replace(/^\d+-/, "")] ?? [60]).forEach((len, i) => {
          const path = pattern.replace("%03d", String(i + 1).padStart(3, "0"));
          writeFileSync(path, Buffer.alloc(1_000, i + 1));
          lengths.set(path, len);
        });
        return { code: 0, stdout: "", stderr: "", stopped: null, truncated: false };
      }
      return { code: 0, stdout: JSON.stringify({ format: { duration: String(lengths.get(String(args.at(-1))) ?? 60) } }), stderr: "", stopped: null, truncated: false };
    },
  };
}

const KEY_IN_ENV = "xxxx-not-pass-through-0123456789";
function deps(f: Fake, over: Partial<CloudDeps> = {}): CloudDeps & { root: () => string } {
  const root = tmp("root");
  return {
    config: () => ({ repo: "somebody/onebrowser-audio" }),
    root: () => root,
    binary: () => "/fake/codex",
    env: () => ({ PATH: "/usr/bin", HOME: "/home/x", OPENAI_API_KEY: KEY_IN_ENV, GEMINI_API_KEY: KEY_IN_ENV }),
    home: "/home/x",
    run: f.run,
    tools: ffmpegTools(),
    ...over,
  };
}
const ctx = (over: Partial<AudioRunContext> = {}, names = ["talk.m4a"]): AudioRunContext => {
  const dir = tmp("work");
  return { requestId: "req-1", input: "user: what is said?", files: names.map((name, i) => ({ n: i + 1, full: join(dir, name), name, mime: "audio/mp4", bytes: 10 })), model: null, workDir: dir, deadlineAt: Date.now() + 60_000, ...over };
};

describe("Codex Cloud's audio route: the push, the run, the cleanup (card C1)", () => {
  it("clones the repository, commits the audio under turns/<id>/, pushes to main, runs `codex exec --cloud` in the clone with the H4 line, and returns stdout", async () => {
    const f = fake();
    const d = deps(f);
    const out = await codexCloudTurn(d, ctx());
    expect(out).toMatchObject({ ok: true, text: "The recording says hello.", finish: "stop", model: null });
    const subs = f.calls.filter((c) => c.bin === "git").map((c) => c.args.filter((a) => !a.startsWith("user.") && a !== "-c")[0]);
    expect(subs).toEqual(["clone", "add", "commit", "push", "rm", "commit", "push"]);
    const clone = f.calls[0]!;
    expect(clone.args).toEqual(expect.arrayContaining(["clone", "--depth", "1", "--single-branch", "--branch", "main", "https://github.com/somebody/onebrowser-audio.git"]));
    expect(f.pushes[0]).toBe("push --quiet origin HEAD:refs/heads/main");
    expect(f.pushes.join(" ")).not.toMatch(/--force|-f\b|\+HEAD/);
    const codex = f.calls.find((c) => c.bin === "/fake/codex")!;
    expect(codex.args.slice(0, 2)).toEqual(["exec", "--cloud"]);
    expect(codex.args).toHaveLength(3);
    expect(codex.args.some((a) => /^-m$|--model|--env|--ephemeral|--ignore-rules|--output-schema|--json/.test(a))).toBe(false);
    expect(codex.cwd).toMatch(/\/req-1\/repo$/);
    expect(codex.turnFiles).toEqual(["req-1", "req-1/f1-p1.mp3"]);
    const prompt = codex.args[2]!;
    expect(prompt.startsWith("Request:\nuser: what is said?")).toBe(true);
    expect(prompt).toContain("turns/req-1/f1-p1.mp3: the recording talk.m4a, 0 s to 90 s");
    expect(prompt.endsWith(NO_STT_LINE)).toBe(true);
    // The clone and the converted audio are gone when the turn ends; the cleanup commit named the turn.
    expect(existsSync(join(d.root(), "req-1"))).toBe(false);
    expect(f.calls.find((c) => c.args.includes("rm"))!.args).toEqual(["rm", "-r", "--quiet", "--", "turns/req-1"]);
    expect(f.calls.filter((c) => c.args.includes("commit")).map((c) => c.args.at(-1))).toEqual(["turn req-1: audio", "turn req-1: remove its audio"]);
  });

  it("records the thread id from the exact stderr line, and each step in the trace", async () => {
    const f = fake();
    const out = await codexCloudTurn(deps(f), ctx());
    if (!out.ok) throw new Error("not ok");
    expect(out.trace.map((t) => t.name)).toEqual(["route", "pushed", "thread", "reply", "cleanup"]);
    expect(out.trace.find((t) => t.name === "thread")!.summary).toBe(`Codex Cloud thread ${THREAD}`);
    expect(out.trace.find((t) => t.name === "cleanup")).toMatchObject({ ok: true, summary: "removed turns/req-1/ by a follow-up commit on main" });
    expect(out.trace.find((t) => t.name === "route")!.summary).toContain("pushed to main");
    expect(cloudThreadId(STDERR_OK)).toBe(THREAD);
    expect(cloudThreadId("thread id: not-a-uuid\nthread id: 6b22bbf4-6f7c-83e8-898b-ad69f49fe0d0 extra")).toBeNull();
    expect(cloudThreadId("")).toBeNull();
  });

  it("gives git and codex the program allowlist, not the daemon's keys, and never lets git ask a terminal", async () => {
    const f = fake();
    await codexCloudTurn(deps(f), ctx());
    for (const call of f.calls) {
      expect(Object.keys(call.env)).not.toEqual(expect.arrayContaining(["OPENAI_API_KEY"]));
      expect(JSON.stringify(call.env)).not.toContain(KEY_IN_ENV);
      expect(call.env["GIT_TERMINAL_PROMPT"]).toBe("0");
      expect(call.env["PATH"]).toMatch(/^\/opt\/homebrew\/bin:/);
      expect(call.env["HOME"]).toBe("/home/x");
    }
  });

  it("card P1d: puts Homebrew's folder on the PATH only on a Mac; elsewhere the child's own PATH stands", async () => {
    const linux = fake();
    await codexCloudTurn(deps(linux, { platform: "linux" }), ctx());
    expect(linux.calls.length).toBeGreaterThan(0);
    for (const call of linux.calls) expect(call.env["PATH"]).not.toContain("/opt/homebrew");
    const mac = fake();
    await codexCloudTurn(deps(mac, { platform: "darwin" }), ctx());
    for (const call of mac.calls) expect(call.env["PATH"]).toMatch(/^\/opt\/homebrew\/bin:/);
  });

  it("cuts a long recording into parts, all pushed together and named in order in the prompt", async () => {
    const f = fake();
    const out = await codexCloudTurn(deps(f, { tools: ffmpegTools({ "long.mp3": [1500, 600] }) }), ctx({}, ["long.mp3"]));
    expect(out.ok).toBe(true);
    const codex = f.calls.find((c) => c.bin === "/fake/codex")!;
    expect(codex.turnFiles).toEqual(["req-1", "req-1/f1-p1.mp3", "req-1/f1-p2.mp3"]);
    expect(codex.args[2]).toContain("turns/req-1/f1-p1.mp3: part 1 of 2 of the recording long.mp3, 0 s to 1500 s");
    expect(codex.args[2]).toContain("turns/req-1/f1-p2.mp3: part 2 of 2 of the recording long.mp3, 1500 s to 2100 s");
  });

  it("pulls and pushes once more where the cleanup push is not a fast-forward, and says so where it still cannot", async () => {
    const f = fake();
    f.failGit = { sub: "push", times: 0, stderr: "" };
    // The second push (the cleanup) is refused once, then the rebase and a third push go through.
    let pushes = 0;
    const inner = f.run;
    f.run = async (bin, args, options) => {
      if (bin === "git" && args.includes("push") && ++pushes === 2) return { code: 1, stdout: "", stderr: "! [rejected] main -> main (fetch first)", stopped: null, truncated: false };
      return inner(bin, args, options);
    };
    const out = await codexCloudTurn(deps(f), ctx());
    if (!out.ok) throw new Error("not ok");
    expect(f.calls.filter((c) => c.args.includes("pull")).map((c) => c.args.join(" "))).toEqual([expect.stringMatching(/^-c user\.name=onebrowser -c user\.email=\S+ pull --quiet --rebase origin main$/)]);
    expect(out.trace.find((t) => t.name === "cleanup")).toMatchObject({ ok: true });
    // Refused for good: the answer stands, the trace says the files remain, and an event is recorded.
    const g = fake();
    const events: string[] = [];
    let n = 0;
    const innerG = g.run;
    g.run = async (bin, args, options) => (bin === "git" && args.includes("push") && ++n >= 2 ? { code: 1, stdout: "", stderr: "denied", stopped: null, truncated: false } : innerG(bin, args, options));
    const kept = await codexCloudTurn(deps(g, { record: (e) => events.push(e.msg) }), ctx({ requestId: "req-2" }));
    expect(kept).toMatchObject({ ok: true, text: "The recording says hello." });
    if (kept.ok) expect(kept.trace.find((t) => t.name === "cleanup")).toMatchObject({ ok: false, summary: expect.stringContaining("could not be pushed; the files remain in somebody/onebrowser-audio") });
    expect(events.join("\n")).toContain("could not be pushed");
  });

  it("removes the turn's files after a failed run too, once they were pushed, and not when nothing was", async () => {
    const f = fake();
    f.codex = { code: 1, stdout: "", stderr: "something broke" };
    const out = await codexCloudTurn(deps(f), ctx());
    expect(out).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("codex exec --cloud exited 1") });
    expect(f.calls.some((c) => c.args.includes("rm"))).toBe(true);
    expect(out.trace.find((t) => t.name === "cleanup")).toMatchObject({ ok: true });
    const g = fake();
    g.failGit = { sub: "push", stderr: "remote: Permission to somebody/onebrowser-audio.git denied" };
    const none = await codexCloudTurn(deps(g), ctx());
    expect(none).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("git push failed: remote: Permission to somebody/onebrowser-audio.git denied") });
    expect(g.calls.some((c) => c.args.includes("rm"))).toBe(false);
    expect(g.calls.some((c) => c.bin === "/fake/codex")).toBe(false);
  });
});

describe("Codex Cloud's errors, by name (card C1)", () => {
  const stderr = (lines: string) => `Reading additional input from stdin. Close stdin to start the turn.\n${lines}\n`;
  it("answers gRPC code 7 / permission denied as `crash`, naming the cause, never as a sign-out", () => {
    const got = cloudFailure(1, stderr("thread/start failed: gRPC failed; … RpcStatus { code: 7 }"), 0);
    expect(got).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("Codex Cloud refused the thread (permission denied, gRPC code 7)") });
    expect(cloudFailure(1, stderr("PermissionDenied: not allowed"), 0)).toMatchObject({ kind: "crash" });
  });
  it("answers the usage-limit words as `allowance`, with the reset time where it says one", () => {
    const got = cloudFailure(1, stderr("You've hit your usage limit. Try again at Dec 17, 2026 2:15 AM"), 0);
    expect(got).toMatchObject({ ok: false, kind: "allowance", until: new Date("Dec 17, 2026 2:15 AM").toISOString() });
    expect(cloudFailure(1, stderr("out of credits; purchase more"), 0)).toMatchObject({ kind: "allowance" });
  });
  it("reads a bare reset time (\"or try again at 3:23 PM.\") against the clock it is given, as the local audio route does", () => {
    const now = new Date(2026, 11, 22, 9, 0).getTime();
    const words = stderr("You've hit your usage limit. Upgrade to Pro, visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:23 PM.");
    expect(cloudFailure(1, words, now)).toMatchObject({ ok: false, kind: "allowance", until: new Date(2026, 11, 22, 15, 23).toISOString() });
    expect(cloudFailure(1, words, new Date(2026, 11, 22, 17, 0).getTime())).toMatchObject({ until: new Date(2026, 11, 23, 15, 23).toISOString() });
    // Passed within the hour: the flat hour, never a day.
    expect(cloudFailure(1, words, new Date(2026, 11, 22, 15, 28).getTime())).not.toHaveProperty("until");
    expect(cloudFailure(1, stderr("You've hit your usage limit; try again at 25:99 PM"), now)).not.toHaveProperty("until");
  });
  it("answers a sign-in sentence as `auth_required`, and anything else as a crash with the exit and the tail", () => {
    expect(cloudFailure(1, stderr("Not logged in. Run `codex login`"), 0)).toMatchObject({ kind: "auth_required" });
    expect(cloudFailure(2, stderr("boom"), 0)).toMatchObject({ kind: "crash", detail: expect.stringContaining("exited 2: ") });
  });
  it("runs it through the turn: a refused thread is the turn's `crash`, an allowance is its allowance", async () => {
    const f = fake();
    f.codex = { code: 1, stdout: "", stderr: stderr("thread/start failed: RpcStatus { code: 7 }") };
    expect(await codexCloudTurn(deps(f), ctx())).toMatchObject({ ok: false, kind: "crash" });
    f.codex = { code: 1, stdout: "", stderr: stderr("You've hit your usage limit.") };
    expect(await codexCloudTurn(deps(f), ctx({ requestId: "r2" }))).toMatchObject({ ok: false, kind: "allowance" });
  });
  it("names a clone, a conversion, and an empty reply", async () => {
    const f = fake();
    f.failGit = { sub: "clone", stderr: "fatal: repository 'https://github.com/somebody/onebrowser-audio.git/' not found" };
    expect(await codexCloudTurn(deps(f), ctx())).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("git clone failed: fatal: repository") });
    const g = fake();
    g.codex = { code: 0, stdout: "  \n", stderr: STDERR_OK };
    expect(await codexCloudTurn(deps(g), ctx())).toMatchObject({ ok: false, kind: "crash", detail: "Codex Cloud answered with no text" });
    const h = fake();
    const bad: AudioToolDeps = { ...ffmpegTools(), run: async () => ({ code: 1, stdout: "", stderr: "Invalid data found", stopped: null, truncated: false }) };
    expect(await codexCloudTurn(deps(h, { tools: bad }), ctx())).toMatchObject({ ok: false, kind: "crash", detail: expect.stringContaining("could not be converted to mp3") });
    expect(h.calls).toHaveLength(0);
  });
  it("says so where the turn's time ran out, and removes what it pushed", async () => {
    const f = fake();
    f.codex = { code: 0, stdout: "late", stderr: STDERR_OK, delay: 5_000 };
    const out = await codexCloudTurn(deps(f), ctx({ deadlineAt: Date.now() + 300 }));
    expect(out).toMatchObject({ ok: false, kind: "crash", detail: "the turn's time ran out before the cloud thread answered" });
    expect(f.calls.some((c) => c.args.includes("rm"))).toBe(true);
  });
});

describe("one cloud turn at a time, and the route's gate (card C1)", () => {
  it("serialises overlapping turns: the second clone starts after the first has cleaned up", async () => {
    const f = fake();
    f.codex = { code: 0, stdout: "ok", stderr: STDERR_OK, delay: 150 };
    const route = codexCloudRoute(deps(f));
    const [a, b] = await Promise.all([route.run(ctx({ requestId: "a" })), route.run(ctx({ requestId: "b" }))]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    const order = f.calls.filter((c) => c.bin === "git" && c.args.includes("clone")).map((c) => c.args.at(-1)!.split("/").at(-2));
    expect(order).toEqual(["a", "b"]);
    const lastOfA = f.calls.map((c, i) => [c, i] as const).filter(([c]) => /\/a\/repo$/.test(c.cwd)).map(([, i]) => i).at(-1)!;
    const firstOfB = f.calls.findIndex((c) => /\/b$/.test(c.cwd) || /\/b\/repo$/.test(c.cwd));
    expect(firstOfB).toBeGreaterThan(lastOfA);
  });
  it("is on only where the config names a repository, and takes no model choice", () => {
    const f = fake();
    let on: { repo: string } | null = null;
    const route = codexCloudRoute(deps(f, { config: () => on }));
    expect(route.enabled!()).toBe(false);
    on = { repo: "o/r" };
    expect(route.enabled!()).toBe(true);
    expect(route.modelProblem(undefined)).toBeNull();
    expect(route.modelProblem("gpt-6-luna")).toContain("runs the cloud's own model");
    expect(route.defaultModel).toBeUndefined();
  });
  it("is a config key for codex alone, owner/name", () => {
    const yaml = (surface: string, repo: string) => `programs:\n  enabled: true\n  surfaces:\n    ${surface}:\n      cloud_audio: { repo: "${repo}" }\n`;
    const parse = (text: string) => programsSchema.safeParse((parseConfig(`${configYaml()}\n${text}`) as unknown as { programs: unknown }).programs);
    expect(parse(yaml("codex", "somebody/onebrowser-audio")).success).toBe(true);
    expect(() => parseConfig(`${configYaml()}\n${yaml("codex", "not a repo")}`)).toThrow();
    expect(() => parseConfig(`${configYaml()}\n${yaml("hermes", "somebody/onebrowser-audio")}`)).toThrow(/cloud_audio is for codex only/);
  });
});

describe("codex turns with audio, in the service (card C1)", () => {
  function service(withRepo: boolean) {
    const base = tmp("svc");
    const f = fake();
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    codex:\n      enabled: true\n${withRepo ? "      cloud_audio: { repo: somebody/onebrowser-audio }\n" : ""}`).programs;
    const data = new Map<number, Buffer>();
    const store = new Store(":memory:");
    const svc = new ProgramService({ config: () => config, store, root: join(base, "program-work"), env: () => ({ PATH: "/usr/bin", HOME: base }), home: base, record: () => undefined, pressure: () => 1, executable: () => true, fetchFile: async (_id, c) => data.get(c.n)!, audio: { cloud: { run: f.run, tools: ffmpegTools() } } });
    const claim = (n: number, name: string, mime: string, body: string) => {
      const buf = Buffer.from(body);
      data.set(n, buf);
      return { n, name, mime, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), path: `outbox/${name}` };
    };
    const req = (files: ProgramRequest["files"], over: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: `r-${Math.random().toString(36).slice(2, 8)}`, surface: "codex", tools: [], input: [{ role: "user", content: "what is said?" }], files, ...over });
    return { svc, f, store, claim, req };
  }

  it("runs a codex turn with audio through the cloud route: by.model null, the reply, the thread in the trace, the row in the store", async () => {
    const t = service(true);
    const out = await t.svc.turn(t.req([t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")]));
    expect(out).toMatchObject({ ok: true, text: "The recording says hello.", by: { surface: "codex", model: null, default: true } });
    expect(t.f.calls.some((c) => c.bin !== "git" && c.args[1] === "--cloud")).toBe(true);
    if (out.ok) {
      expect(out.trace.find((x) => x.name === "thread")!.summary).toContain(THREAD);
      out.cleanup();
    }
    expect(t.store.programTurns(5)[0]).toMatchObject({ surface: "codex", outcome: "ok", filesIn: 1 });
  });

  it("keeps codex's audio on the program's own path where no repository is configured, with no git run", async () => {
    const t = service(false);
    // The program is not run here (no binary of ours to start): the turn takes the ordinary path and fails by itself, not through the cloud.
    await t.svc.turn(t.req([t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")])).catch(() => undefined);
    expect(t.f.calls).toHaveLength(0);
  });

  it("refuses a model the catalog does not list as before, and another kind of file by name; starts nothing (a listed model is `unavailable`, kind `model`, by the route's own check above)", async () => {
    const t = service(true);
    expect(await t.svc.turn(t.req([t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")], { model: "gpt-6-luna" }))).toMatchObject({ ok: false, error: "invalid" });
    const pic = await t.svc.turn(t.req([t.claim(1, "talk.m4a", "audio/mp4", "AUDIO"), t.claim(2, "pic.png", "image/png", "PNG")]));
    expect(pic).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining("file 2 is image/png") });
    expect(t.f.calls).toHaveLength(0);
  });

  it("a hermes audio request still goes to hermes's route, not the cloud (the two routes are told apart by surface)", async () => {
    const t = service(true);
    const out = await t.svc.turn(t.req([t.claim(1, "talk.m4a", "audio/mp4", "AUDIO")], { surface: "hermes" }));
    expect(out).toMatchObject({ ok: false });
    expect(t.f.calls).toHaveLength(0);
  });
});

describe("codex publishes audio only while cloud_audio is set (card C2)", () => {
  const at = new Date("2026-12-16T12:00:00Z");
  const catalog = (cloudAudio?: boolean) => buildCatalog("codex", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [], ...(cloudAudio === undefined ? {} : { cloudAudio }) });

  it("without cloud_audio the catalog is as it was: images alone, no audio, no hears", () => {
    for (const doc of [catalog(), catalog(false)]) {
      expect(doc.takes).toEqual({ kinds: ["image"], count: 20, bytes: 20 * 1024 * 1024, mimes: ["image/png", "image/jpeg"], note: PROGRAM_TAKES_NOTE });
    }
  });

  it("with it, takes audio beside the images: the three audio types, 400 MB an audio file, heard, and a note naming the route", () => {
    const takes = catalog(true).takes!;
    expect(takes).toMatchObject({ kinds: ["image", "audio"], count: 20, bytes: 20 * 1024 * 1024, bytesByKind: { audio: PROGRAM_MEDIA_MAX_BYTES }, mimes: ["image/png", "image/jpeg", "audio/mpeg", "audio/mp4", "audio/wav"], hears: ["audio"] });
    expect(takes.bytesByKind).toEqual({ audio: 419_430_400 });
    expect(takes.note).toBe(CODEX_CLOUD_TAKES_NOTE);
    expect(takes.note).toMatch(/Codex Cloud through the owner's private repository/);
    expect(takes.note).toMatch(/the cloud's own model/);
    expect(takes.note).toMatch(/one cloud turn at a time/);
    expect(takes.mimes.some((m) => m.startsWith("video/"))).toBe(false);
    // Another surface's takes are not touched by the flag.
    expect(buildCatalog("claude-code", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [], cloudAudio: true }).takes).toMatchObject({ kinds: ["image"] });
  });

  it("lifts the 20 MB file cap for codex's audio only while it is set; video and images keep it", () => {
    expect(programFileCap("codex", "audio/mpeg")).toBe(ARTIFACT_MAX_BYTES);
    expect(programFileCap("codex", "audio/mpeg", { cloudAudio: false })).toBe(ARTIFACT_MAX_BYTES);
    expect(programFileCap("codex", "audio/mp4", { cloudAudio: true })).toBe(PROGRAM_MEDIA_MAX_BYTES);
    expect(programFileCap("codex", "audio/wav; codecs=1", { cloudAudio: true })).toBe(PROGRAM_MEDIA_MAX_BYTES);
    expect(programFileCap("codex", "video/mp4", { cloudAudio: true })).toBe(ARTIFACT_MAX_BYTES);
    expect(programFileCap("codex", "image/png", { cloudAudio: true })).toBe(ARTIFACT_MAX_BYTES);
    expect(programFileCap("claude-code", "audio/mpeg", { cloudAudio: true })).toBe(ARTIFACT_MAX_BYTES);
  });

  it("reads the config live in the service: the catalog and the file cap follow the key at once, with no restart and no wait for the cache", async () => {
    const base = tmp("live");
    const on = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    codex:\n      enabled: true\n      cloud_audio: { repo: somebody/onebrowser-audio }\n`).programs;
    const off = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    codex:\n      enabled: true\n`).programs;
    let config = off;
    const f = fake();
    const data = new Map<number, Buffer>();
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(base, "program-work"), env: () => ({ PATH: "/usr/bin", HOME: base }), home: base, record: () => undefined, pressure: () => 1, executable: () => true, fetchFile: async (_id, c) => data.get(c.n)!, audio: { cloud: { run: f.run, tools: ffmpegTools() } } });
    expect(svc.catalog("codex")!.takes).toMatchObject({ kinds: ["image"] });
    expect(svc.catalog("codex")!.takes).not.toHaveProperty("hears");
    config = on;
    expect(svc.catalog("codex")!.takes).toMatchObject({ kinds: ["image", "audio"], hears: ["audio"] });
    config = off;
    expect(svc.catalog("codex")!.takes).toMatchObject({ kinds: ["image"] });
    // A 30 MB audio claim: refused by size while the key is absent, and past that check (it fails to match its claim here, since the fixture's body is short) once set.
    const big = { n: 1, name: "long.mp3", mime: "audio/mpeg", bytes: 30 * 1024 * 1024, sha256: "0".repeat(64), path: "outbox/long.mp3" };
    data.set(1, Buffer.from("short"));
    const req = (): ProgramRequest => ({ requestId: `r-${Math.random().toString(36).slice(2, 8)}`, surface: "codex", tools: [], input: [{ role: "user", content: "x" }], files: [big] });
    expect(await svc.turn(req())).toMatchObject({ ok: false, error: "invalid", detail: `file 1 is over ${ARTIFACT_MAX_BYTES} bytes` });
    config = on;
    expect(await svc.turn(req())).toMatchObject({ ok: false, error: "invalid", detail: "file 1 does not match its claim" });
    expect(f.calls).toHaveLength(0);
  });
});

describe("a cloud turn that is to leave nothing (contract program-seats §37)", () => {
  const HISTORY = "the recording, in the history of the GitHub repository it goes to Codex Cloud through";
  const FILE = "the recording's own file, in the GitHub repository it goes to Codex Cloud through";
  const turn = async (f: Fake, ms = 10_000) => {
    const kept = new Kept(ms);
    let again = false;
    const d = deps(f);
    const out = await codexCloudTurn(d, ctx({ keep: { kept, again: () => (again = true) } }));
    return { out, again, d, whats: () => kept.list().map((k) => k.what), words: () => JSON.stringify(kept.list()) };
  };

  it("takes the recording out as ever and names the repository's history, not the repository; nothing where nothing was pushed", async () => {
    const t = await turn(fake());
    expect(t.out).toMatchObject({ ok: true });
    expect(t.whats()).toEqual([HISTORY]);
    expect(t.words()).not.toContain("somebody");
    expect(t.again).toBe(false);
    expect(readdirSync(t.d.root())).toEqual([]);
    const g = fake();
    g.failGit = { sub: "clone", stderr: "no" };
    expect((await turn(g)).whats()).toEqual([]);
  });

  it("names the file too where it couldn't be taken out, or not in time, and gives the answer", async () => {
    const f = fake();
    f.failGit = { sub: "rm", stderr: "no" };
    const refused = await turn(f);
    expect(refused.out).toMatchObject({ ok: true });
    expect(refused.whats()).toEqual([HISTORY, FILE]);
    expect(refused.again).toBe(true);
    const slow = fake();
    const inner = slow.run;
    slow.run = async (bin, args, options) => (args.includes("rm") && (await sleep(400)), inner(bin, args, options));
    const late = await turn(slow, 50);
    expect(late.whats()).toEqual([HISTORY, FILE]);
    // It goes on after the answer, and its clone goes when it is done.
    await vi.waitFor(() => expect(readdirSync(late.d.root())).toEqual([]), 5_000);
  });

  it("after a stop, takes it out of main by a new clone, never pushing what the old one held", async () => {
    const f = fake();
    const d = deps(f);
    mkdirSync(join(d.root(), "req-1", "repo", "turns", "req-1"), { recursive: true });
    const none = new Kept();
    await codexCloudRoute(d).forget!("req-1", none);
    // The new clone has no such folder: it never got there.
    expect(f.pushes).toEqual([]);
    expect(none.list()).toEqual([]);
    const inner = f.run;
    f.run = async (bin, args, options) => {
      const got = await inner(bin, args, options);
      if (args.includes("clone")) mkdirSync(join(String(args.at(-1)), "turns", "req-1"), { recursive: true });
      return got;
    };
    const kept = new Kept();
    await codexCloudRoute({ ...d, run: f.run }).forget!("req-1", kept);
    expect(f.pushes).toHaveLength(1);
    expect(kept.list().map((k) => k.what)).toEqual([HISTORY]);
    expect(readdirSync(d.root())).toEqual([]);
  });
});
