/**
 * Card PU3: the timer and the real steps under the round (src/programs/update-runtime.ts), with a stand-in for the owner's program in a temp folder and a fake check. No real program
 * is started: the stand-in is a shell script in the temp folder, which the spawn guard lets through.
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { currentVersion } from "../src/programs/current.ts";
import { startUpdateRounds, type RuntimeOptions } from "../src/programs/update-runtime.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

const NOON = Date.parse("2026-12-24T14:00:00Z");

function rig(over: Partial<RuntimeOptions> & { listed?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pu3rt-"));
  made.push(dir);
  const file = join(dir, "operator-claude");
  writeFileSync(file, '#!/bin/sh\necho "updated to the newest"\n');
  chmodSync(file, 0o755);
  const events: { at: string; level: string; type: string; msg: string }[] = [];
  const notices: string[] = [];
  const state = { version: "2.1.355", now: NOON, checked: 0 };
  const options: RuntimeOptions = {
    surfaces: () => over.listed ?? ["claude-code"],
    configBinary: () => undefined,
    programs: { checkProgram: async () => ((state.checked += 1), { ok: true }), running: () => 0 },
    restartSafe: () => true,
    programsDir: join(dir, "programs"),
    version: async () => state.version,
    env: () => ({ PATH: process.env["PATH"], HOME: dir }),
    workDir: join(dir, "work"),
    record: (e) => events.push({ at: new Date(state.now).toISOString(), ...e }),
    newestEvent: (type, like) => {
      const re = like ? new RegExp(`^${like.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`) : null;
      const hit = [...events].reverse().find((e) => e.type === type && (!re || re.test(e.msg)));
      return hit ? { at: hit.at, msg: hit.msg } : null;
    },
    sendNotice: async (_title, body) => void notices.push(body),
    startedAt: NOON - 3600_000,
    now: () => state.now,
    operatorFile: () => file,
    freeBytes: () => 80 * 1024 ** 3,
    // Stand-ins for what hermes' round would reach: nothing answers, nothing starts, no request leaves the machine (a surface that is listed here without them was a real call to github).
    httpGet: async () => null,
    git: async () => ({ ok: false, stdout: "", detail: "a stand-in: no git in a test" }),
    installer: async () => ({ ok: false, stdout: "", detail: "a stand-in: no installer in a test" }),
    ...over,
  } as RuntimeOptions;
  return { options, events, notices, state, dir };
}

describe("the update round's timer and steps (card PU3)", () => {
  it("does nothing, and says nothing, where the config names no surface", async () => {
    const h = rig({ listed: [] });
    const run = startUpdateRounds(h.options);
    expect(await run.tick()).toBeNull();
    run.stop();
    expect(h.events).toEqual([]);
    expect(existsSync(join(h.dir, "programs"))).toBe(false);
  });

  it("says once that a surface it has no round for is named, and does nothing for it", async () => {
    const h = rig({ listed: ["opencode"] }); // never `hermes` here: it has a round now, and a test of this must name a surface that has none
    const run = startUpdateRounds(h.options);
    expect(await run.tick()).toBeNull();
    expect(await run.tick()).toBeNull();
    run.stop();
    expect(h.events.map((e) => e.type)).toEqual(["program.update_rounds"]);
  });

  it("seeds the first folder, records the round, and the next look an hour-gate later does nothing for another program but runs the next one", async () => {
    const h = rig({ listed: ["claude-code"] });
    const run = startUpdateRounds(h.options);
    const first = await run.tick();
    expect(first).toMatchObject({ did: "adopted", by: "seed" });
    expect(currentVersion(h.options.programsDir, "claude-code")).toBe("2.1.355");
    expect(h.events.map((e) => e.type)).toEqual(["program.updated", "program.round"]);
    // Ten minutes on: inside the hour since a round began.
    h.state.now += 10 * 60_000;
    expect(await run.tick()).toMatchObject({ did: "skipped", why: "hour" });
    // An hour on: the updater (the stand-in script) runs on the owner's program, nothing is new.
    h.state.now += 61 * 60_000;
    expect(await run.tick()).toEqual({ did: "unchanged", version: "2.1.355" });
    expect(h.events.some((e) => e.type === "program.updater" && /ran: updated to the newest/.test(e.msg))).toBe(true);
    run.stop();
  });

  it("goes on where the owner's program never ends its update, and says so", async () => {
    const h = rig({ updaterMs: 200 });
    const run = startUpdateRounds(h.options);
    await run.tick();
    writeFileSync(join(h.dir, "operator-claude"), '#!/bin/sh\ntrap "" TERM\necho begun\nexec sleep 8\n');
    h.state.now += 61 * 60_000;
    const from = Date.now();
    await run.tick();
    expect(Date.now() - from).toBeLessThan(6_000);
    expect(h.events.find((e) => e.type === "program.updater")).toMatchObject({ level: "warn", msg: expect.stringContaining("its own updater failed") });
    run.stop();
  }, 15_000);

  it("tells a notice once, across a restart: the key is looked for in the notices already sent", async () => {
    const h = rig();
    h.options.programs.checkProgram = async () => ({ ok: false, stage: "starts", detail: "exit 1" });
    const run = startUpdateRounds(h.options);
    await run.tick();
    await new Promise((done) => setTimeout(done, 10));
    expect(h.notices).toHaveLength(1);
    run.stop();
    const again = startUpdateRounds({ ...h.options });
    h.state.now += 25 * 3600_000;
    await again.tick();
    await new Promise((done) => setTimeout(done, 10));
    expect(h.notices).toHaveLength(1);
    again.stop();
  });
});
