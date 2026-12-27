/**
 * Card H1 (15 December 2026): hermes's gateway and its model ids. Fixtures and fakes only: no hermes, no gateway, no portal. The gateway
 * facts are read from hermes's own source (src/programs/hermes-gateway.ts); a process is a row in a table here, a signal a log line.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { hermesAdapter, hermesModelListed, hermesModelProblem } from "../src/programs/hermes.ts";
import { commandOf, gatewayLockDir, gatewayRecords, isGatewayCommand, sameHome, settleGateway, type GatewayOps } from "../src/programs/hermes-gateway.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const GATEWAY_CMD = "/usr/bin/python3 -m hermes_cli.main --profile default gateway run --quiet --idle-exit";
const MODEL = "moonshotai/kimi-k2.6";
const ANSWER = "UNIQUE-H1-ANSWER-5521";

/** A table of processes: what is alive, what each one's arguments are, and the signals sent. A SIGTERM ends a gateway unless it is `stubborn`. */
function table() {
  const procs = new Map<number, { command: string; stubborn?: boolean }>();
  const signals: [number, string][] = [];
  const ops: GatewayOps = {
    alive: (pid) => procs.has(pid),
    command: async (pid) => procs.get(pid)?.command ?? null,
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (!procs.get(pid)?.stubborn) procs.delete(pid);
    },
    sleep: async () => undefined,
  };
  return { procs, signals, ops };
}

function lockDirWith(record: Record<string, unknown> | null): string {
  const dir = join(mkdtempSync(join(tmpdir(), "h1-locks-")), "hermes", "gateway-locks");
  mkdirSync(dir, { recursive: true });
  if (record) writeFileSync(join(dir, "host-gateway.json"), JSON.stringify({ role: "gateway", ...record }));
  return dir;
}

describe("the gateway a hermes turn leaves (card H1)", () => {
  const own = mkdtempSync(join(tmpdir(), "h1-own-"));

  it("finds the host record's folder as hermes does, and reads only a pid and a home from a record", () => {
    expect(gatewayLockDir({}, "/Users/x")).toBe("/Users/x/.local/state/hermes/gateway-locks");
    expect(gatewayLockDir({ XDG_STATE_HOME: "/s" }, "/Users/x")).toBe("/s/hermes/gateway-locks");
    expect(gatewayLockDir({ HERMES_GATEWAY_LOCK_DIR: "/l" }, "/Users/x")).toBe("/l");
    const dir = lockDirWith({ pid: 7001, home: own, createTime: 1.5, tokenFingerprint: "x" });
    writeFileSync(join(own, "gateway.lock"), JSON.stringify({ pid: 7001, kind: "hermes-gateway", hermes_home: own }));
    expect(gatewayRecords(dir, own)).toEqual([{ pid: 7001, home: own }]);
    expect(gatewayRecords(lockDirWith(null), mkdtempSync(join(tmpdir(), "h1-none-")))).toEqual([]);
  });

  it("knows a hermes gateway run by its arguments, and nothing else", () => {
    expect(isGatewayCommand(GATEWAY_CMD)).toBe(true);
    expect(isGatewayCommand("/x/python /Volumes/a/hermes-agent/hermes_cli/main.py gateway run --quiet --idle-exit")).toBe(true);
    expect(isGatewayCommand("/usr/bin/python3 -m hermes_cli.main chat -q")).toBe(false);
    expect(isGatewayCommand("/usr/sbin/cron")).toBe(false);
  });

  it("reads a process's arguments, and takes a list of processes that never comes for none", async () => {
    expect(await commandOf(process.pid)).toContain("node");
    expect(await commandOf(2 ** 30)).toBeNull();
    const stuck = join(mkdtempSync(join(tmpdir(), "h1-ps-")), "ps");
    writeFileSync(stuck, "#!/bin/sh\nexec sleep 8\n", { mode: 0o755 });
    const lost = vi.spyOn(ChildProcess.prototype, "kill").mockReturnValue(true);
    try {
      expect(await commandOf(7001, stuck, 200)).toBeNull();
    } finally {
      lost.mockRestore();
    }
  });

  it("stops the daemon's own home's gateway (waited for), by SIGTERM, and names a stuck one", async () => {
    const t = table();
    t.procs.set(7001, { command: GATEWAY_CMD });
    const dir = lockDirWith({ pid: 7001, home: own });
    expect(await settleGateway({ lockDir: dir, ownHome: own, ops: t.ops })).toEqual({ state: "stopped", pid: 7001 });
    expect(t.signals).toEqual([[7001, "SIGTERM"]]);
    t.procs.set(7002, { command: GATEWAY_CMD, stubborn: true });
    expect(await settleGateway({ lockDir: lockDirWith({ pid: 7002, home: own }), ownHome: own, ops: t.ops, stopMs: 5 })).toEqual({ state: "stuck", pid: 7002 });
  });

  it("takes a symlinked path of the daemon's home as the daemon's home", async () => {
    const link = join(mkdtempSync(join(tmpdir(), "h1-link-")), "hermes-home");
    symlinkSync(own, link);
    expect(sameHome(link, own)).toBe(true);
    const t = table();
    t.procs.set(7003, { command: GATEWAY_CMD });
    expect(await settleGateway({ lockDir: lockDirWith({ pid: 7003, home: link }), ownHome: own, ops: t.ops })).toMatchObject({ state: "stopped" });
  });

  it("names another home's gateway and never signals it, and leaves a recycled pid and a dead one alone", async () => {
    const t = table();
    t.procs.set(7004, { command: GATEWAY_CMD });
    expect(await settleGateway({ lockDir: lockDirWith({ pid: 7004, home: "/Users/x/.hermes" }), ownHome: own, ops: t.ops })).toEqual({ state: "foreign", pid: 7004, home: "/Users/x/.hermes" });
    t.procs.set(7005, { command: "/Applications/Safari.app/Contents/MacOS/Safari" });
    expect(await settleGateway({ lockDir: lockDirWith({ pid: 7005, home: own }), ownHome: own, ops: t.ops })).toEqual({ state: "none" });
    expect(await settleGateway({ lockDir: lockDirWith({ pid: 7006, home: own }), ownHome: own, ops: t.ops })).toEqual({ state: "none" });
    expect(t.signals).toEqual([]);
  });
});

describe("a hermes turn and its gateway through the service (card H1)", () => {
  type Opts = { scenarioFor?: (run: number) => object[]; delay?: number; delayFor?: (run: number) => number };
  function rig(opts: Opts = {}) {
    const home = mkdtempSync(join(tmpdir(), "h1-home-"));
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const fake = makeFake("fake-hermes-h1");
    const t = table();
    const root = join(home, "program-work");
    const ownHome = join(dirname(root), "hermes-home");
    const lockDir = gatewayLockDir({}, home);
    mkdirSync(lockDir, { recursive: true });
    const record = (pid: number, hermesHome = ownHome) => writeFileSync(join(lockDir, "host-gateway.json"), JSON.stringify({ role: "gateway", pid, home: hermesHome }));
    const good = [{ type: "system", subtype: "init", model: MODEL }, { type: "result", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } }];
    let runs = 0;
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: ${fake.bin}\n      models:\n        - { id: ${MODEL} }\n        - { id: google/gemini-3.8-flash }\n`).programs;
    // The program, as a turn starts it: a gateway of the daemon's own home comes up (its record written, its process in the table).
    const spawn = ((bin: string, args: string[], o: object) => {
      runs += 1;
      fake.scenario({ lines: opts.scenarioFor ? opts.scenarioFor(runs) : good, ...((opts.delayFor?.(runs) ?? opts.delay) ? { delay: opts.delayFor?.(runs) ?? opts.delay! } : {}) });
      // A live gateway of the home is reused, as hermes's own client does; none, and one starts.
      if (![...t.procs.keys()].some((pid) => pid >= 8000)) {
        t.procs.set(8000 + runs, { command: GATEWAY_CMD });
        record(8000 + runs);
      }
      return nodeSpawn(bin, args, o as never);
    }) as never;
    const svc = new ProgramService({ config: () => config, store, root, env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(e), spawn, gateway: t.ops, pressure: () => 1 });
    const req = (id: string, model = MODEL): ProgramRequest => ({ requestId: id, surface: "hermes", model, tools: [], input: [{ role: "user", content: "x" }], files: [] });
    return { svc, t, events, fake, record, req, ownHome, runs: () => runs };
  }
  const ok = (r: TurnResult) => {
    if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
    return r;
  };
  const gatewayEvents = (r: ReturnType<typeof rig>) => r.events.filter((e) => e.type === "program.gateway").map((e) => e.msg);

  it("stops a stray before the turn, and the gateway the turn started once it has ended, by pid", async () => {
    const r = rig();
    r.t.procs.set(7001, { command: GATEWAY_CMD });
    r.record(7001);
    ok(await r.svc.turn(r.req("a")));
    expect(r.t.signals[0]).toEqual([7001, "SIGTERM"]);
    await vi.waitFor(() => expect(r.t.signals).toEqual([[7001, "SIGTERM"], [8001, "SIGTERM"]]));
    await vi.waitFor(() => expect(gatewayEvents(r)).toHaveLength(2));
    expect(r.t.procs.size).toBe(0);
    expect(gatewayEvents(r)).toEqual([expect.stringContaining("pid 7001) left from an earlier turn"), expect.stringContaining("pid 8001) after the last turn")]);
  });

  it("leaves the gateway alone while another hermes turn is running, and stops it once after the last", async () => {
    // The first turn is slow; the second starts once the first is running, and ends first.
    const r = rig({ scenarioFor: (run) => (run === 1 ? [{ type: "system", subtype: "init", model: MODEL }, { type: "text", text: "" }, { type: "result", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } }] : [{ type: "system", subtype: "init", model: MODEL }, { type: "result", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } }]), delayFor: (run) => (run === 1 ? 700 : 0) });
    const slow = r.svc.turn(r.req("a"));
    await vi.waitFor(() => expect(r.runs()).toBe(1));
    // The first program has read its scenario (the file is shared) before the second's is written over it.
    await new Promise((resolve) => setTimeout(resolve, 400));
    ok(await r.svc.turn(r.req("b")));
    // The second turn ended and the first still runs: nothing was stopped, and the first's gateway is the second's too.
    expect(r.t.signals).toEqual([]);
    expect(r.t.procs.has(8001)).toBe(true);
    ok(await slow);
    await vi.waitFor(() => expect(r.t.signals).toEqual([[8001, "SIGTERM"]]));
    expect(r.runs()).toBe(2);
  });

  it("stops our own stray once when the program says a gateway already owns the host, and runs the turn again", async () => {
    const r = rig({ scenarioFor: (run) => (run === 1 ? [{ type: "result", exit_code: 75, error: "A gateway already owns this host (PID 7777). Take the host over: hermes gateway run --replace" }] : [{ type: "system", subtype: "init", model: MODEL }, { type: "result", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } }]) });
    const answer = ok(await r.svc.turn(r.req("a")));
    expect(answer.text).toBe(ANSWER);
    expect(r.runs()).toBe(2);
    expect(r.t.signals).toContainEqual([8001, "SIGTERM"]);
  });

  it("says by name when another home's gateway owns the host, and never signals it", async () => {
    const r = rig({ scenarioFor: () => [{ type: "result", exit_code: 75, error: "A gateway already owns this host (PID 7004)." }] });
    r.t.procs.set(7004, { command: GATEWAY_CMD });
    r.record(7004, "/Users/x/.hermes");
    const answer = await r.svc.turn(r.req("a"));
    expect(answer).toMatchObject({ ok: false, error: "unavailable" });
    if (answer.ok) return;
    expect(answer.detail).toMatch(/^another hermes gateway owns this host \(pid 7004, home \/Users\/x\/\.hermes\)/);
    expect(r.t.signals.some(([pid]) => pid === 7004)).toBe(false);
    expect(r.runs()).toBe(1);
  });
});

describe("hermes's model ids are the portal's (card H1)", () => {
  it("takes vendor/model and refuses a bare name by name, with the prefix hermes's own list gives it", () => {
    for (const id of ["google/gemini-3.8-flash", "moonshotai/kimi-k2.6", "deepseek/deepseek-v4.1-flash-1017", "thinkingmachines/inkling:free", "x-ai/grok-4.7"]) expect(hermesModelProblem(id)).toBeNull();
    expect(hermesModelProblem("gemini-3.8-flash")).toBe('hermes takes Nous Portal model ids as vendor/model, as its own list gives them (google/gemini-3.8-flash); "gemini-3.8-flash" is not one, and the portal answers a bare name 404: it would be "google/gemini-3.8-flash"');
    expect(hermesModelProblem("unknown-model")).toMatch(/"unknown-model" is not one$/);
    for (const bad of ["", "/x", "a/", "a b/c", "a//b"]) expect(hermesModelProblem(bad)).not.toBeNull();
  });

  it("maps a bare name to the one listed id it stands for, and leaves anything else as given", () => {
    const listed = ["google/gemini-3.8-flash", "moonshotai/kimi-k2.6", "deepseek/deepseek-v4-pro", "other/kimi-k2.6"];
    expect(hermesModelListed("gemini-3.8-flash", listed)).toBe("google/gemini-3.8-flash");
    expect(hermesModelListed("GEMINI-3.8-FLASH", listed)).toBe("google/gemini-3.8-flash");
    expect(hermesModelListed("kimi-k2.6", listed)).toBe("kimi-k2.6");
    expect(hermesModelListed("gemini-9", listed)).toBe("gemini-9");
    expect(hermesModelListed("google/gemini-3.8-flash", listed)).toBe("google/gemini-3.8-flash");
    expect(hermesAdapter.canonicalModel).toBe(hermesModelListed);
    expect(hermesAdapter.checkModel).toBe(hermesModelProblem);
  });

  it("is refused at config load for a bare model or level, and read for vendor/model", () => {
    const cfg = (body: string) => `${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n${body}`;
    expect(() => parseConfig(cfg("      models:\n        - { id: gemini-3.8-flash }\n"))).toThrow(/"gemini-3\.8-flash" is not one, and the portal answers a bare name 404/);
    expect(() => parseConfig(cfg("      models:\n        - { id: google/gemini-3.8-flash }\n      levels:\n        \"2\": { model: gemini-3.8-flash, effort: low }\n"))).toThrow(/would be "google\/gemini-3\.8-flash"/);
    expect(() => parseConfig(cfg("      models:\n        - { id: google/gemini-3.8-flash }\n      levels:\n        \"2\": { model: google/gemini-3.8-flash, effort: low }\n"))).not.toThrow();
  });

  it("runs a request's bare name as the listed id, says so in by.model, and refuses one the catalog does not list by name", async () => {
    const home = mkdtempSync(join(tmpdir(), "h1-model-"));
    const fake = makeFake("fake-hermes-model");
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "google/gemini-3.8-flash" }, { type: "result", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } }] });
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: ${fake.bin}\n      models:\n        - { id: google/gemini-3.8-flash }\n`).programs;
    const t = table();
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, gateway: t.ops, pressure: () => 1 });
    const base = { requestId: "m", surface: "hermes" as const, tools: [], input: [{ role: "user" as const, content: "x" }], files: [] };
    const answer = await svc.turn({ ...base, model: "gemini-3.8-flash" });
    expect(answer).toMatchObject({ ok: true, by: { model: "google/gemini-3.8-flash" } });
    expect(fake.seen().argv.join(" ")).toContain("-m google/gemini-3.8-flash");
    expect(await svc.turn({ ...base, requestId: "m2", model: "gemini-9-flash" })).toMatchObject({ ok: false, error: "invalid", detail: expect.stringContaining('"gemini-9-flash" is not one, and the portal answers a bare name 404') });
  });
});
