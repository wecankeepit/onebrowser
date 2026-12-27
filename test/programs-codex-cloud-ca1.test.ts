/**
 * Card CA1 (24 December 2026): two nodes push their recordings to the one private repository's main. The real git against a bare repository in a
 * temporary folder; codex, ffmpeg and ffprobe are fakes. No network, no GitHub, no cloud thread.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runTool } from "../src/media/tools.ts";
import { codexCloudTurn, PUSH_TRIES, type CloudDeps } from "../src/programs/codex-cloud.ts";
import type { AudioToolDeps } from "../src/programs/hermes-api.ts";
import type { AudioRunContext } from "../src/programs/types.ts";
import { lookForMacTools } from "../src/spawn-guard.ts";

// The route's own git is the real one, which a Mac starts only once it is known to have it.
beforeAll(lookForMacTools);

type Run = NonNullable<CloudDeps["run"]>;
const URL = "https://github.com/somebody/onebrowser-audio.git";
const said = (code: number | null, stdout = "", stderr = "", stopped: "aborted" | "timeout" | null = null) => ({ code, stdout, stderr, stopped, truncated: false });

/** A bare repository with one commit on main, and what the test does to it as the other node. */
function origin() {
  const root = mkdtempSync(join(tmpdir(), "ca1-"));
  const bare = join(root, "audio.git");
  const home = join(root, "home");
  mkdirSync(home);
  // No identity in the home folder's git settings: the commits carry the route's own.
  const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const as = ["-c", "user.name=other", "-c", "user.email=other@example.com"];
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const other = join(root, "other");
  git(root, "clone", "--quiet", bare, other);
  git(other, "checkout", "--quiet", "-B", "main");
  writeFileSync(join(other, "README"), "audio\n");
  git(other, "add", "README");
  git(other, ...as, "commit", "--quiet", "-m", "first");
  git(other, "push", "--quiet", "origin", "main");
  let n = 0;
  return {
    root, bare, home, env,
    /** The other node's push: a file of its own, on top of what is there. */
    push: () => {
      const name = `turns/other-${++n}/f1-p1.mp3`;
      git(other, "pull", "--quiet", "--rebase", "origin", "main");
      mkdirSync(join(other, `turns/other-${n}`), { recursive: true });
      writeFileSync(join(other, name), "x");
      git(other, "add", "--", name);
      git(other, ...as, "commit", "--quiet", "-m", `other ${n}`);
      git(other, "push", "--quiet", "origin", "main");
    },
    files: () => git(bare, "ls-tree", "-r", "--name-only", "main").split("\n"),
    log: () => git(bare, "log", "--reverse", "--format=%s|%an|%cn", "main").split("\n"),
  };
}

const sub = (args: readonly string[]) => args.find((a, i) => a !== "-c" && args[i - 1] !== "-c")!;
/** The route's runner: the real git, its clone address turned to the bare repository, and a codex that answers. `before` runs ahead of each git step. */
function runner(o: ReturnType<typeof origin>, hooks: { before?: (name: string, count: number) => void; after?: (name: string, count: number, got: Awaited<ReturnType<Run>>) => Awaited<ReturnType<Run>> | void; codex?: () => void } = {}) {
  const counts = new Map<string, number>();
  const calls: string[][] = [];
  const run: Run = async (bin, args, options) => {
    if (bin !== "git") {
      hooks.codex?.();
      return said(0, "The recording says hello.\n", "thread id: 6b22bbf4-6f7c-83e8-898b-ad69f49fe0d0\n");
    }
    const name = sub(args);
    const count = (counts.get(name) ?? 0) + 1;
    counts.set(name, count);
    calls.push([...args]);
    hooks.before?.(name, count);
    // The guard (card SG) lets git reach an address only as an explicit local path: the clone address, and the remote's name in `push` and `pull`, become the bare repository's `file://` address
    // (the clone's `origin` is that same folder, so the same commits are pushed and pulled; `pull --rebase <address> main` rebases onto the fetched main as `origin main` did).
    const address = `file://${o.bare}`;
    const named = name === "push" || name === "pull";
    const got = await runTool(bin, args.map((a) => (a === URL || (named && a === "origin") ? address : a)), { ...options, env: { ...options.env, GIT_CONFIG_NOSYSTEM: "1" } });
    return hooks.after?.(name, count, got) ?? got;
  };
  return { run, counts, calls };
}
const tools: AudioToolDeps = {
  ffmpeg: "ffmpeg",
  ffprobe: "ffprobe",
  run: async (bin, args) => {
    if (bin === "ffmpeg") writeFileSync(String(args.at(-1)).replace(/%0?\d*d/, "000"), Buffer.alloc(100, 1));
    return said(0, bin === "ffmpeg" ? "" : JSON.stringify({ format: { duration: "6" } }));
  },
};
let id = 0;
function turn(o: ReturnType<typeof origin>, run: Run, events: string[] = []) {
  const dir = mkdtempSync(join(o.root, "work-"));
  writeFileSync(join(dir, "talk.m4a"), "x");
  const context = { requestId: `req-${++id}`, input: "user: what is said?", files: [{ n: 1, full: join(dir, "talk.m4a"), name: "talk.m4a", mime: "audio/mp4", bytes: 1 }], model: null, workDir: dir, deadlineAt: Date.now() + 60_000 } as unknown as AudioRunContext;
  return codexCloudTurn(
    { config: () => ({ repo: "somebody/onebrowser-audio" }), root: () => join(o.root, "cloud"), binary: () => "/fake/codex", env: () => o.env, home: o.home, platform: "linux", run, tools, record: (e) => events.push(e.msg) },
    context,
  );
}

describe("two nodes on the one main (card CA1)", () => {
  it("the other node pushes between the clone and the push, and again before the clean-up: both go on top, nothing of the other's is lost", async () => {
    const o = origin();
    let during: string[] = [];
    const r = runner(o, { before: (name, count) => { if (name === "push" && (count === 1 || count === 3)) o.push(); }, codex: () => { during = o.files(); } });
    const out = await turn(o, r.run);
    expect(out).toMatchObject({ ok: true, text: "The recording says hello." });
    expect(during).toEqual(["README", "turns/other-1/f1-p1.mp3", expect.stringMatching(/^turns\/req-\d+\/f1-p1\.mp3$/)]);
    expect(o.files()).toEqual(["README", "turns/other-1/f1-p1.mp3", "turns/other-2/f1-p1.mp3"]);
    expect(o.log()).toEqual(["first|other|other", "other 1|other|other", expect.stringMatching(/^turn req-\d+: audio\|onebrowser\|onebrowser$/), "other 2|other|other", expect.stringMatching(/^turn req-\d+: remove its audio\|onebrowser\|onebrowser$/)]);
    expect(out.trace.find((t) => t.name === "cleanup")).toMatchObject({ ok: true });
    expect(r.calls.flat().filter((a) => /^(-f|--force.*|\+.*)$/.test(a))).toEqual([]);
  }, 30_000);

  it("the other pushes ahead of every try: given up after the last, by name, with no cloud turn and nothing left behind", async () => {
    const o = origin();
    let asked = 0;
    const r = runner(o, { before: (name) => { if (name === "push") o.push(); }, codex: () => { asked++; } });
    const out = await turn(o, r.run);
    expect(out).toMatchObject({ ok: false, kind: "crash", detail: expect.stringMatching(/^git push failed: .*fetch first/s) });
    expect([asked, r.counts.get("push"), r.counts.get("pull")]).toEqual([0, PUSH_TRIES, PUSH_TRIES - 1]);
    expect(o.files().some((f) => f.includes("req-"))).toBe(false);
  }, 30_000);

  it("another refusal is not tried again, and a pull that fails is the turn's failure", async () => {
    const o = origin();
    const denied = runner(o, { after: (name) => (name === "push" ? said(1, "", "! [remote rejected] main -> main (protected branch hook declined)") : undefined) });
    expect(await turn(o, denied.run)).toMatchObject({ ok: false, detail: expect.stringContaining("protected branch hook declined") });
    expect([denied.counts.get("push"), denied.counts.get("pull")]).toEqual([1, undefined]);
    const gone = runner(o, { before: (name) => { if (name === "push") o.push(); }, after: (name) => (name === "pull" ? said(1, "", "fatal: unable to access") : undefined) });
    expect(await turn(o, gone.run)).toMatchObject({ ok: false, detail: expect.stringContaining("unable to access") });
    expect(gone.counts.get("push")).toBe(1);
  }, 30_000);

  it("a push cut off after it landed: the turn fails, and its files are taken out again", async () => {
    const o = origin();
    const r = runner(o, { after: (name, count) => (name === "push" && count === 1 ? said(null, "", "", "timeout") : undefined) });
    const out = await turn(o, r.run);
    expect(out).toMatchObject({ ok: false, detail: expect.stringContaining("did not finish in time") });
    expect(o.files()).toEqual(["README"]);
    expect(o.log()).toHaveLength(3);
  }, 30_000);
});
