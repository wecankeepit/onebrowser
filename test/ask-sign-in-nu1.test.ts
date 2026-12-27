/** Card NU1, the sign-in look: Ask knows before the first question whether somebody is signed in, by a program's exit code alone. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskService, type AskDeps } from "../src/ask/index.ts";
import { exitCode, IN_AGAIN_MS, OUT_AGAIN_MS, SignInLook, UNKNOWN_AGAIN_MS } from "../src/ask/sign-in.ts";
import type { SurfaceHeartbeat } from "../src/programs/service.ts";
import type { Surface, TurnResult } from "../src/programs/types.ts";
import { whoWords } from "../src/ui/ask-view.js";

const OK = { driver: { ok: true }, allowance: { out: false } } as SurfaceHeartbeat;
const MARKED = { driver: { ok: false, why: "signed_out" }, allowance: { out: false } } as SurfaceHeartbeat;
const good = (surface: Surface) => ({ ok: true, text: "yes", finish: "stop", by: { surface, model: "m" }, trace: [], artifacts: [], cleanup: () => undefined }) as unknown as TurnResult;
const NO_SIGN_IN = { ok: false, error: "auth_required", detail: "x", trace: [], by: null } as unknown as TurnResult;

function machine(options: { codes?: Partial<Record<Surface, number | null>>; order?: ("claude-code" | "codex" | "opencode")[]; turn?: (surface: Surface) => TurnResult } = {}) {
  let at = Date.parse("2026-12-26T00:00:00Z");
  const codes: Partial<Record<Surface, number | null>> = { "claude-code": 0, codex: 0, ...options.codes };
  const beats: Partial<Record<Surface, SurfaceHeartbeat>> = { "claude-code": OK, codex: OK };
  const since: Partial<Record<Surface, string>> = {};
  const ran: string[] = [];
  const asked: Surface[] = [];
  let running = 0;
  let most = 0;
  const signIn = new SignInLook({
    binary: (s) => (codes[s] === undefined ? null : `/x/${s}`),
    run: async (_binary, args, s) => {
      most = Math.max(most, ++running);
      ran.push(`${s}: ${args.join(" ")}`);
      await Promise.resolve();
      running--;
      return codes[s]!;
    },
    now: () => at,
  });
  const mark = (s: Surface) => { beats[s] = MARKED; since[s] = new Date(at).toISOString(); };
  const programs: AskDeps["programs"] = {
    surfaces: () => Object.keys(beats) as Surface[],
    heartbeat: () => beats as Record<string, SurfaceHeartbeat>,
    hasModel: () => true,
    logins: () => Object.fromEntries(Object.entries(since).map(([s, when]) => [s, { signedOut: true, since: when }])),
    turn: async ({ surface }) => {
      asked.push(surface);
      const result = options.turn?.(surface) ?? good(surface);
      if (result === NO_SIGN_IN) mark(surface);
      else { beats[surface] = OK; delete since[surface]; }
      return result;
    },
  };
  const ask = new AskService({ config: () => (options.order ? { order: options.order } : {}), programs, signIn, proven: () => true, tried: () => true });
  return { ask, codes, ran, asked, mark, later: (ms: number) => (at += ms), most: () => most };
}

describe("before the first question", () => {
  it("nobody signed in: says so and what to type, without asking anybody; turns to ready by itself", async () => {
    const m = machine({ codes: { "claude-code": 1, codex: 1 } });
    await m.ask.fresh();
    const status = m.ask.status();
    expect(status).toMatchObject({ ready: null, next: { text: "Claude Code is on this computer and isn't signed in. Open a terminal, type the line below and follow it. This page notices when you're done.", command: "claude auth login" } });
    expect(whoWords(status)).toBe("No program on this computer can answer yet. Looked for: Claude Code (not signed in), Codex (not signed in), OpenCode (not switched on).");
    expect(await m.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready", next: { command: "claude auth login" } });
    expect(m.asked).toEqual([]);
    m.codes["claude-code"] = 0;
    m.later(OUT_AGAIN_MS);
    await m.ask.fresh();
    expect(m.ask.status()).toMatchObject({ ready: "Claude Code", next: null });
  });

  it("goes to the next program that somebody is signed in to", async () => {
    const m = machine({ codes: { "claude-code": 1 } });
    expect(await m.ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    expect(m.asked).toEqual(["codex"]);
  });

  it("looks every few seconds while signed out, and not for minutes once signed in; one program at a time", async () => {
    const m = machine({ codes: { codex: 1 } });
    await Promise.all([m.ask.fresh(), m.ask.fresh(), m.ask.ask("x")]);
    expect(m.ran).toEqual(["claude-code: auth status", "codex: login status"]);
    expect(m.most()).toBe(1);
    m.later(OUT_AGAIN_MS);
    await m.ask.fresh();
    expect(m.ran.slice(2)).toEqual(["codex: login status"]);
    m.later(IN_AGAIN_MS);
    await m.ask.fresh();
    expect(m.ran.slice(3)).toEqual(["claude-code: auth status", "codex: login status"]);
  });

  it("a look that says neither changes nothing, and isn't repeated for a while", async () => {
    const m = machine({ codes: { "claude-code": null, codex: 2 } });
    await m.ask.fresh();
    expect(m.ask.status()).toMatchObject({ ready: "Claude Code" });
    m.later(UNKNOWN_AGAIN_MS - 1);
    await m.ask.fresh();
    expect(m.ran).toHaveLength(2);
  });

  it("the page waits for a slow look only a little", async () => {
    vi.useFakeTimers();
    try {
      const ask = new AskService({ config: () => ({}), programs: { surfaces: () => [], heartbeat: () => ({}), hasModel: () => true, turn: vi.fn() } as never, signIn: { state: () => undefined, now: () => new Promise(() => undefined) } });
      const waited = ask.fresh(3_000);
      await vi.advanceTimersByTimeAsync(3_000);
      await waited;
    } finally {
      vi.useRealTimers();
    }
  });

  it("a program the settings leave out isn't looked at, and OpenCode has no such command", async () => {
    const m = machine({ order: ["codex", "opencode"], codes: { opencode: 0 } });
    await m.ask.fresh();
    expect(m.ran).toEqual(["codex: login status"]);
  });
});

describe("a sign-in that has run out", () => {
  it("the next program answers, and the page says to sign in again", async () => {
    const m = machine({ turn: (s) => (s === "claude-code" ? NO_SIGN_IN : good(s)) });
    expect(await m.ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    const status = m.ask.status();
    expect(status.looked[0]).toMatchObject({ state: "signed_out", again: true });
    expect(whoWords(status)).toBe("Codex answers, on this computer. Claude Code needs you to sign in again.");
    m.asked.length = 0;
    await m.ask.ask("x");
    expect(m.asked).toEqual(["codex"]);
  });

  it("with nobody else ready it says what to type, and the next question finds the new sign-in", async () => {
    let signedIn = false;
    const m = machine({ order: ["claude-code"], turn: (s) => (signedIn ? good(s) : NO_SIGN_IN) });
    const next = { text: "Claude Code needs you to sign in again. Open a terminal, type the line below and follow it. Then ask again.", command: "claude auth login" };
    expect(await m.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready", next });
    expect(whoWords(m.ask.status())).toContain("Claude Code (needs you to sign in again)");
    signedIn = true;
    expect(await m.ask.ask("x")).toMatchObject({ ok: true });
    expect(m.ask.status()).toMatchObject({ ready: "Claude Code" });
  });

  it("signed out and in again in the terminal: ready before any question", async () => {
    const m = machine({ order: ["claude-code"], turn: () => NO_SIGN_IN });
    await m.ask.ask("x");
    m.codes["claude-code"] = 1;
    m.later(IN_AGAIN_MS);
    await m.ask.fresh();
    expect(m.ask.status().next!.text).toContain("isn't signed in");
    m.codes["claude-code"] = 0;
    m.later(OUT_AGAIN_MS);
    await m.ask.fresh();
    expect(m.ask.status()).toMatchObject({ ready: "Claude Code", next: null });
  });
});

describe("the look itself", () => {
  let root: string;
  beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "sign-in-"))));
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const program = (text: string) => {
    const file = join(root, "program");
    writeFileSync(file, `#!/bin/sh\n${text}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const run = (file: string, timeoutMs?: number) => exitCode(file, ["auth", "status"], { source: { PATH: process.env["PATH"], HOME: root, SECRET_KEY: "k" }, configDirNames: [], cwd: join(root, "work"), ...(timeoutMs ? { timeoutMs } : {}) });

  it("takes the exit code, with nothing to read from, nobody to print to, no key and no way out", async () => {
    const seen = join(root, "seen");
    expect(await run(program(`{ echo "$@"; [ -t 1 ] || readlink /proc/$$/fd/0 /proc/$$/fd/1; echo "$HTTPS_PROXY$SECRET_KEY"; } > ${seen}; exit 1`))).toBe(1);
    expect(readFileSync(seen, "utf8")).toContain("auth status\n");
    expect(readFileSync(seen, "utf8")).toMatch(/http:\/\/127\.0\.0\.1:9\n$/);
    expect(await run(program("exit 0"))).toBe(0);
  });

  it("ends one that hangs, with what it started, and one that isn't there is no answer", async () => {
    const mark = join(root, "mark");
    expect(await run(program(`(sleep 1; touch ${mark}) & sleep 30`), 200)).toBeNull();
    await new Promise((done) => setTimeout(done, 1_200));
    expect(existsSync(mark)).toBe(false);
    expect(await run(join(root, "none"))).toBeNull();
  });
});
