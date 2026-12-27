/**
 * "Install" and "Sign in" as buttons (src/ask/set-up.ts): only the next step, only by Ask's own lines, only for the person on this computer's own page. Nothing real is started.
 */
import Fastify from "fastify";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerAskRoutes } from "../src/api/ask.ts";
import { Presses } from "../src/api/press.ts";
import { AskService, type AskDeps } from "../src/ask/index.ts";
import { ASK_ORDER } from "../src/ask/order.ts";
import { ProgramSetUp, runStep, type SetUpKind } from "../src/ask/set-up.ts";
import type { SurfaceHeartbeat } from "../src/programs/service.ts";
import type { Surface, TurnResult } from "../src/programs/types.ts";
import { pressWords } from "../src/ui/ask-view.js";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";

const claude = ASK_ORDER.find((row) => row.surface === "claude-code")!;
const settle = () => new Promise((resolve) => setImmediate(resolve));

function made(binary: string | null = "/x/claude") {
  const ran: { file: string; args: readonly string[]; finish: (code: number | null) => void; ended: boolean }[] = [];
  const events: string[] = [];
  const looked: Surface[] = [];
  const setUp = new ProgramSetUp({
    binary: () => binary,
    run: (file, args) => {
      let finish!: (code: number | null) => void;
      const ended = new Promise<number | null>((resolve) => (finish = resolve));
      const one = { file, args, finish, ended: false };
      ran.push(one);
      return { ended, end: () => ((one.ended = true), finish(null)) };
    },
    after: (surface) => looked.push(surface),
    record: (event) => events.push(event.msg),
  });
  return { setUp, ran, events, looked };
}

describe("a step", () => {
  it("runs the lines Ask shows, whose first word is the program's own name", () => {
    for (const row of ASK_ORDER) expect(row.signIn.split(" ")[0]).toBe(row.command);
    const { setUp, ran } = made();
    expect(setUp.start(claude, "install")).toBe(true);
    expect(ran[0]).toMatchObject({ file: "/bin/bash", args: ["-o", "pipefail", "-c", claude.install!.line] });
    const other = made();
    other.setUp.start(claude, "sign_in");
    expect(other.ran[0]).toMatchObject({ file: "/x/claude", args: ["auth", "login"] });
  });

  it("starts nothing for a program with no line of its maker's, or that isn't here", () => {
    expect(made().setUp.start(ASK_ORDER.find((row) => row.surface === "codex")!, "install")).toBe(false);
    expect(made(null).setUp.start(claude, "sign_in")).toBe(false);
  });

  it("has the program looked at again once it ended, and says how", async () => {
    for (const [code, state] of [[0, "done"], [1, "failed"], [null, "failed"]] as const) {
      const { setUp, ran, looked } = made();
      setUp.start(claude, "sign_in");
      expect(setUp.state()).toEqual({ program: "claude-code", kind: "sign_in", state: "running" });
      ran[0]!.finish(code);
      await settle();
      expect(setUp.state()!.state).toBe(state);
      expect(looked).toEqual(["claude-code"]);
    }
  });

  it("is started once while it installs, and anew for a sign-in whose page was closed", async () => {
    const install = made();
    install.setUp.start(claude, "install");
    expect(install.setUp.start(claude, "install")).toBe(true);
    expect(install.setUp.start(claude, "sign_in")).toBe(false);
    expect(install.ran).toHaveLength(1);
    const sign = made();
    sign.setUp.start(claude, "sign_in");
    sign.setUp.start(claude, "sign_in");
    await settle();
    expect(sign.ran.map((r) => r.ended)).toEqual([true, false]);
    expect(sign.setUp.state()!.state).toBe("running");
  });

  it("is run with nothing in, and ended with what it started", async () => {
    const dir = mkdtempSync(join(tmpdir(), "set-up-"));
    try {
      const options = { source: { PATH: process.env["PATH"], DISPLAY: ":7", A_SECRET: "x" }, configDirNames: [], cwd: join(dir, "work") };
      const script = (name: string, text: string) => (writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 }), join(dir, name));
      expect(await runStep(script("ok", 'cat; test "$DISPLAY" = ":7" && test -z "$A_SECRET"'), [], 5_000, options).ended).toBe(0);
      expect(await runStep(script("bad", "exit 3"), [], 5_000, options).ended).toBe(3);
      expect(await runStep(script("slow", "sleep 30"), [], 100, options).ended).toBeNull();
      expect(await runStep(join(dir, "none"), [], 5_000, options).ended).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the button", () => {
  const beat = (why: string): SurfaceHeartbeat => ({ driver: { ok: false, why }, allowance: { out: false } }) as SurfaceHeartbeat;
  function served(why: string) {
    const one = made();
    const programs: AskDeps["programs"] = { surfaces: () => ["claude-code"], heartbeat: () => ({ "claude-code": beat(why) }), hasModel: () => true, turn: async () => ({}) as TurnResult };
    const ask = new AskService({ config: () => ({}), programs, setUp: one.setUp });
    const presses = new Presses({ record: () => undefined, token: "MADEUP-token", owner: async () => false, farEnd: ONE_ACCOUNT, window: { able: async () => true, ask: async () => true } });
    const app = Fastify();
    registerAskRoutes(app, ask, async () => true, (request, question, gone) => presses.press(request, question, gone));
    injectAsOnPort(app);
    const post = (payload: object, headers: object = FROM_THE_PAGE) => app.inject({ method: "POST", url: "/api/ask/set-up", headers: { ...headers, authorization: "Bearer MADEUP-token" }, payload });
    return { ...one, ask, post };
  }

  it("does the step that is next, and tells the page", async () => {
    const { ask, post, ran } = served("missing");
    expect(ask.status().next!.press).toMatchObject({ program: "claude-code", kind: "install", name: "Claude Code", text: expect.stringContaining("paid Claude plan") });
    const answer = await post({ program: "claude-code", kind: "install" });
    expect(answer.statusCode).toBe(202);
    expect(answer.json()).toMatchObject({ set_up: { state: "running" }, next: { command: claude.install!.line } });
    expect(ran).toHaveLength(1);
  });

  it("does no other step, no command of the caller's, and nothing for another page", async () => {
    const { post, ran } = served("signed_out");
    for (const [body, status] of [[{ program: "claude-code", kind: "install" }, 409], [{ program: "codex", kind: "sign_in" }, 409], [{ program: "claude-code", kind: "run" }, 400], [{ program: ["x"], kind: "sign_in" }, 400]] as const) expect((await post(body)).statusCode).toBe(status);
    expect((await post({ program: "claude-code", kind: "sign_in" }, {})).statusCode).toBe(403);
    expect(ran).toEqual([]);
    expect((await post({ program: "claude-code", kind: "sign_in" })).statusCode).toBe(202);
  });

  it("says each state in words", () => {
    const press = (kind: SetUpKind) => ({ program: "claude-code", kind, name: "Claude Code" });
    const said = (["install", "sign_in"] as const).flatMap((kind) => [undefined, "running", "done", "failed"].map((state) => pressWords(press(kind), state ? { program: "claude-code", kind, state: state as "done" } : null)));
    expect(said.map((w) => w.busy)).toEqual([false, true, false, false, false, false, false, false]);
    expect(new Set(said.map((w) => w.say)).size).toBe(6);
  });
});
