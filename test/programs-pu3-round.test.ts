/**
 * Card PU3: one round of keeping a program current (src/programs/update-round.ts), over fake steps. Nothing real is run: a temp folder, a fake updater, a fake check.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { currentVersion, failedAt, goodVersions, lastSwitched, switchCurrent, versionsOf } from "../src/programs/current.ts";
import { inQuietWindow, ROOM_BYTES, runRound, UPDATER_WEEK_MS, updaterDue, type CheckResult, type RoundDeps, type RoundSurface } from "../src/programs/update-round.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

const NOON = Date.parse("2026-12-24T14:00:00Z");
const GB = 1024 ** 3;

function build(over: { surface?: RoundSurface; operatorVersion?: string | null; check?: CheckResult; updaterOk?: boolean; safe?: boolean; running?: number; now?: number; free?: number; configBinary?: string; lastRound?: number | null; lastUpdater?: number | null; startedAt?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pu3r-"));
  made.push(dir);
  const operator = join(dir, "operator-claude");
  writeFileSync(operator, "program");
  const state = { operatorVersion: over.operatorVersion === undefined ? "2.1.355" : over.operatorVersion, afterUpdater: undefined as string | undefined, clock: over.now ?? NOON, check: over.check ?? ({ ok: true } as CheckResult), safe: over.safe ?? true, running: over.running ?? 0 };
  const events: { type: string; msg: string }[] = [];
  const notices: { key: string; text: string }[] = [];
  const calls = { updater: 0, checked: [] as string[] };
  const gateway = { lives: false };
  const now = over.now ?? NOON;
  const deps: RoundDeps = {
    now: () => state.clock,
    startedAt: over.startedAt ?? NOON - 3600_000,
    programsDir: join(dir, "programs"),
    configBinary: () => over.configBinary,
    freeBytes: () => over.free ?? 80 * GB,
    lastRoundAt: () => over.lastRound ?? null,
    lastUpdaterAt: () => over.lastUpdater ?? null,
    restartSafe: () => state.safe,
    turnsRunning: () => state.running,
    gatewayLives: () => gateway.lives,
    operator: {
      path: () => operator,
      updater: async () => {
        calls.updater++;
        if (state.afterUpdater !== undefined) state.operatorVersion = state.afterUpdater;
        return over.updaterOk === false ? { ok: false, detail: "the updater exited 1" } : { ok: true, detail: "updated" };
      },
      version: async () => state.operatorVersion,
    },
    check: async (_s, file, v) => {
      calls.checked.push(`${v}:${file}`);
      return state.check;
    },
    record: (e) => events.push(e),
    notify: (key, text) => notices.push({ key, text }),
  };
  return { deps, state, events, notices, calls, gateway, dir, surface: over.surface ?? ("claude-code" as RoundSurface) };
}
const round = (h: ReturnType<typeof build>) => runRound(h.surface, h.deps);

describe("the gates (card PU3)", () => {
  it("knows the evening's window, and agy's week", () => {
    expect(inQuietWindow(Date.parse("2026-12-24T22:29:00Z"))).toBe(false);
    expect(inQuietWindow(Date.parse("2026-12-24T22:30:00Z"))).toBe(true);
    expect(inQuietWindow(Date.parse("2026-12-24T23:44:00Z"))).toBe(true);
    expect(inQuietWindow(Date.parse("2026-12-24T23:45:00Z"))).toBe(false);
    expect(updaterDue("claude-code", NOON - 1000, NOON)).toBe(true);
    expect(updaterDue("antigravity", null, NOON)).toBe(true);
    expect(updaterDue("antigravity", NOON - UPDATER_WEEK_MS + 1000, NOON)).toBe(false);
    expect(updaterDue("antigravity", NOON - UPDATER_WEEK_MS, NOON)).toBe(true);
  });

  it("runs nothing, and says so once where it matters: a `binary` in the config, the quiet window, a start, an hour, too little room", async () => {
    const cases: [string, Parameters<typeof build>[0], string, boolean][] = [
      ["config_binary", { configBinary: "/opt/own/claude" }, "config_binary", true],
      ["quiet_window", { now: Date.parse("2026-12-24T23:00:00Z"), startedAt: Date.parse("2026-12-24T12:00:00Z") }, "quiet_window", false],
      ["recent_start", { startedAt: NOON - 5 * 60_000 }, "recent_start", false],
      ["hour", { lastRound: NOON - 30 * 60_000 }, "hour", false],
      ["room", { free: ROOM_BYTES - 1 }, "room", true],
    ];
    for (const [name, over, why, noticed] of cases) {
      const h = build(over);
      const out = await round(h);
      expect(out, name).toMatchObject({ did: "skipped", why });
      expect(h.notices.length, name).toBe(noticed ? 1 : 0);
      expect(h.calls.updater, name).toBe(0);
      expect(currentVersion(h.deps.programsDir, h.surface), name).toBeNull();
    }
  });
});

describe("a round (card PU3)", () => {
  it("seeds first: the version that works today is copied, checked and switched to, and the vendor's updater has not run", async () => {
    const h = build();
    const out = await round(h);
    expect(out).toEqual({ did: "adopted", version: "2.1.355", from: null, by: "seed" });
    expect(h.calls.updater).toBe(0);
    expect(h.calls.checked).toEqual([`2.1.355:${join(h.deps.programsDir, "claude-code", "2.1.355", "claude")}`]);
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBe("2.1.355");
    expect(h.events.map((e) => e.type)).toEqual(["program.updated"]);
    expect(h.events[0]!.msg).toMatch(/first checked folder/);
  });

  it("does not take the surface out when the seed's check fails: nothing is switched, and the daemon goes on running the owner's program at its own path", async () => {
    const h = build({ check: { ok: false, stage: "starts", detail: "exit 1" } });
    expect(await round(h)).toMatchObject({ did: "failed", step: "check", linkStays: null });
    expect(h.calls.updater).toBe(0);
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBeNull();
    expect(h.notices[0]!.text).toMatch(/goes on running the owner's own program at its own path/);
  });

  it("then runs the updater, and says nothing where the owner's program stays the version we run", async () => {
    const h = build();
    await round(h);
    expect(await round(h)).toEqual({ did: "unchanged", version: "2.1.355" });
    expect(h.calls.updater).toBe(1);
    expect(h.calls.checked).toHaveLength(1);
  });

  it("takes a version found on his program as found when he updated by hand between rounds, and does not run the updater or tell it as the updater's", async () => {
    const h = build();
    await round(h);
    h.state.operatorVersion = "2.1.360"; // by hand, or the owner's system
    const out = await round(h);
    expect(out).toEqual({ did: "updated", version: "2.1.360", from: "2.1.355", by: "found" });
    expect(h.calls.updater).toBe(0); // neither the seed round nor the round that found the owner's version ran it
    expect(h.events.at(-1)!.msg).toMatch(/found on the owner's own program, not put there by our updater/);
  });

  it("tells a version the updater put there as the updater's, keeps two, and says what moved", async () => {
    const h = build();
    await round(h);
    h.state.afterUpdater = "2.1.360";
    expect(await round(h)).toEqual({ did: "updated", version: "2.1.360", from: "2.1.355", by: "updater" });
    expect(h.events.at(-1)!.msg).toMatch(/put on the owner's own program by its updater/);
    h.state.afterUpdater = "2.1.370";
    await round(h);
    expect(versionsOf(h.deps.programsDir, "claude-code")).toEqual(["2.1.360", "2.1.370"]);
    expect(h.events.at(-1)!.msg).toMatch(/removed 2\.1\.355/);
  });

  it("leaves our link where it was when the check fails, does not turn the owner's program back, and names his version in the one notice", async () => {
    const h = build();
    await round(h);
    h.state.afterUpdater = "2.1.360";
    h.state.check = { ok: false, stage: "question", detail: "no answer" };
    const out = await round(h);
    expect(out).toMatchObject({ did: "failed", step: "check", operatorVersion: "2.1.360", linkStays: "2.1.355" });
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBe("2.1.355");
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.text).toContain("2.1.360");
    expect(h.notices[0]!.text).toContain("was not turned back");
  });

  it("an updater without network, before any link, takes nothing out: the seed has already been made", async () => {
    const h = build({ updaterOk: false });
    await round(h); // the seed: no updater
    expect(await round(h)).toMatchObject({ did: "failed", step: "updater", linkStays: "2.1.355" });
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBe("2.1.355");
  });

  it("marks a version that failed as failed, never counts it as the way back, and does not try it again every hour: only a newer one at once, the same one after a day", async () => {
    const h = build();
    await round(h);
    h.state.afterUpdater = "2.1.360";
    h.state.check = { ok: false, stage: "starts", detail: "exit 1" };
    await round(h);
    expect(failedAt(h.deps.programsDir, "claude-code", "2.1.360")).toBe(NOON);
    expect(goodVersions(h.deps.programsDir, "claude-code")).toEqual(["2.1.355"]);
    h.state.clock = NOON + 61 * 60_000; // an hour later, the same version, nothing newer: held
    expect(await round(h)).toEqual({ did: "held", version: "2.1.360", failedAt: NOON, byHand: false });
    expect(h.calls.checked).toHaveLength(2);
    expect(h.notices).toHaveLength(1);
    h.state.afterUpdater = undefined;
    h.state.operatorVersion = "2.1.361"; // a newer one is tried at once
    h.state.check = { ok: true };
    expect(await round(h)).toMatchObject({ did: "updated", version: "2.1.361", from: "2.1.355", by: "found" });
    // 355 good, 360 failed, 361 good: the way back is 355.
    expect(goodVersions(h.deps.programsDir, "claude-code")).toEqual(["2.1.355", "2.1.361"]);
    h.state.clock = NOON + 25 * 3600_000; // the same failed version after a day: tried afresh
    h.state.operatorVersion = "2.1.360";
    h.state.check = { ok: false, stage: "starts", detail: "exit 1 again" };
    expect(await round(h)).toMatchObject({ did: "failed", step: "check" });
  });

  it("keeps the last good version as the way back when a failed one sits between: 355 good, 360 failed, 370 good keeps 355 and 370", async () => {
    const h = build();
    await round(h);
    h.state.operatorVersion = "2.1.360";
    h.state.check = { ok: false, stage: "starts", detail: "x" };
    await round(h);
    h.state.operatorVersion = "2.1.370";
    h.state.check = { ok: true };
    h.state.clock = NOON + 2 * 3600_000;
    await round(h);
    expect(versionsOf(h.deps.programsDir, "claude-code").filter((v) => failedAt(h.deps.programsDir, "claude-code", v) === null)).toEqual(["2.1.355", "2.1.370"]);
  });

  it("does not switch forward again over a version a person moved current back from by hand: it is held until the vendor has a newer one", async () => {
    const h = build();
    await round(h);
    h.state.operatorVersion = "2.1.360";
    await round(h); // switched forward to 360
    expect(lastSwitched(h.deps.programsDir, "claude-code")).toBe("2.1.360");
    switchCurrent(h.deps.programsDir, "claude-code", "2.1.355"); // by hand: back (this writes round-link too, so write it as the person would: a plain link change)
    // A person's `ln` does not write `.round-link`; put it as the round left it.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(h.deps.programsDir, "claude-code", ".round-link"), "2.1.360\n");
    h.state.clock = NOON + 2 * 3600_000;
    expect(await round(h)).toEqual({ did: "held", version: "2.1.360", failedAt: NOON + 2 * 3600_000, byHand: true });
    h.state.clock = NOON + 30 * 3600_000; // a day and more later, still held: only a newer version moves it
    expect(await round(h)).toMatchObject({ did: "held", byHand: true });
    h.state.operatorVersion = "2.1.361";
    expect(await round(h)).toMatchObject({ did: "updated", version: "2.1.361" });
  });

  it("does not call a check a limit refused a failure: not switched to, and the next round switches once it is answered", async () => {
    const h = build({ check: { ok: false, unchecked: true, detail: "the plan's limit" } });
    expect(await round(h)).toMatchObject({ did: "unchecked", version: "2.1.355" });
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBeNull();
    expect(h.notices).toHaveLength(0);
    h.state.check = { ok: true };
    expect(await round(h)).toMatchObject({ did: "adopted", version: "2.1.355", by: "seed" });
    expect(h.calls.checked).toHaveLength(2);
    expect(existsSync(join(h.deps.programsDir, "claude-code", "2.1.355", "claude"))).toBe(true);
  });

  it("switches nothing while restart-safety says no or a turn runs, keeps the checked folder, and switches at the next round", async () => {
    const h = build({ safe: false });
    expect(await round(h)).toMatchObject({ did: "skipped", why: "not_safe" });
    h.state.safe = true;
    h.state.running = 1;
    expect(await round(h)).toMatchObject({ did: "skipped", why: "busy" });
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBeNull();
    h.state.running = 0;
    expect(await round(h)).toMatchObject({ did: "adopted" });
  });

  it("looks at the quiet window again right before the switch: begun at 22:29Z, not switched at 22:50Z", async () => {
    const h = build({ now: Date.parse("2026-12-24T22:29:00Z"), startedAt: Date.parse("2026-12-24T12:00:00Z") });
    h.deps.check = async () => {
      h.state.clock = Date.parse("2026-12-24T22:50:00Z"); // the check took twenty minutes
      return { ok: true };
    };
    expect(await round(h)).toMatchObject({ did: "skipped", why: "quiet_window" });
    expect(currentVersion(h.deps.programsDir, "claude-code")).toBeNull();
    expect(versionsOf(h.deps.programsDir, "claude-code")).toEqual(["2.1.355"]); // the checked folder waits
  });

  it("prunes only while no turn of the surface runs and no gateway lives, and the next round does it", async () => {
    const h = build();
    for (const v of ["2.1.355", "2.1.360"]) {
      h.state.operatorVersion = v;
      await round(h);
    }
    expect(versionsOf(h.deps.programsDir, "claude-code")).toEqual(["2.1.355", "2.1.360"]);
    h.state.operatorVersion = "2.1.370";
    h.gateway.lives = true; // a program that loads parts of its folder later is running
    await round(h);
    expect(versionsOf(h.deps.programsDir, "claude-code")).toEqual(["2.1.355", "2.1.360", "2.1.370"]);
    h.gateway.lives = false;
    expect(await round(h)).toEqual({ did: "unchanged", version: "2.1.370" });
    expect(versionsOf(h.deps.programsDir, "claude-code")).toEqual(["2.1.360", "2.1.370"]);
  });

  it("fails by name where the updater fails or the version cannot be read, with the owner's version in the words", async () => {
    const stepped = build({ updaterOk: false });
    await round(stepped); // the seed
    expect(await round(stepped)).toMatchObject({ did: "failed", step: "updater", operatorVersion: "2.1.355" });
    const unread = build({ operatorVersion: null });
    expect(await round(unread)).toMatchObject({ did: "failed", step: "version", operatorVersion: null });
  });

  it("runs agy's updater at most once a week, and still takes a version found on its program", async () => {
    const h = build({ surface: "antigravity", lastUpdater: NOON - 3 * 24 * 3600_000 });
    await round(h); // the seed
    h.state.operatorVersion = "2.1.356";
    expect(await round(h)).toMatchObject({ did: "updated", by: "found" });
    expect(h.calls.updater).toBe(0);
    const due = build({ surface: "antigravity", lastUpdater: NOON - UPDATER_WEEK_MS });
    await round(due);
    await round(due);
    expect(due.calls.updater).toBe(1);
  });

  it("notices once per reason: the same key for the same failure", async () => {
    const h = build({ check: { ok: false, stage: "starts", detail: "x" } });
    await round(h);
    h.state.clock += 2 * 3600_000;
    await round(h);
    expect(new Set(h.notices.map((n) => n.key)).size).toBe(1);
  });

  it("one notice per failing version, not per try: a day later it fails at another step, and the key is the same", async () => {
    const h = build({ check: { ok: false, stage: "starts", detail: "x" } });
    await round(h);
    h.state.clock += 25 * 3600_000;
    h.state.check = { ok: false, stage: "question", detail: "y" };
    await round(h);
    expect(h.notices.map((n) => n.key)).toHaveLength(2); // the round asks twice; the runtime's notify tells a key once
    expect(new Set(h.notices.map((n) => n.key)).size).toBe(1);
  });
});
