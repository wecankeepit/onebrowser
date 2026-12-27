/**
 * Card PS1 (24 December 2026): a program on this machine that has said "signed out" for three days, or has had no good answer for three days though it was asked at least three times in
 * them, is in the same block as the web seats' and is said once. Each machine's own; not while the line is out; an allowance that is out, a busy program, a stopped turn and a request
 * refused for its own fault are no failure; a program nobody asked and that is signed in never is.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { loadEngines } from "../src/engines/index.ts";
import { Failing } from "../src/failing/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { Notification } from "../src/notify/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NINE = Date.UTC(2026, 11, 24, 14, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(() => loadEngines());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NINE);
});
afterEach(() => vi.useRealTimers());

interface Look { surface: string; looked: boolean; out: number | null }

function machine(options: { programs?: () => Look[]; lineDown?: (from: number, to: number) => boolean } = {}) {
  const config = parseConfig(yaml(baseConfig() as any)) as ResolvedConfig;
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  vi.spyOn(registry, "notify").mockImplementation(async (_profile, notification) => {
    sent.push(notification);
    return "sent";
  });
  const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: NINE - 9 * DAY, ...(options.programs ? { programs: options.programs } : {}), ...(options.lineDown ? { lineDown: options.lineDown } : {}) });
  registry.failing = failing;
  return {
    registry, store: registry.store, failing, sent,
    tick: async (at: number) => {
      vi.setSystemTime(at);
      await failing.tick(at);
    },
    look: (at: number) => {
      vi.setSystemTime(at);
      return failing.look(at);
    },
  };
}
type Machine = ReturnType<typeof machine>;

const turn = (m: Machine, surface: string, at: number, outcome: "ok" | "failed", error: string | null = null) => {
  const id = m.store.startProgramTurn({ requestId: null, surface, model: null, effort: null, tools: [], permission: null, inputChars: 1, filesIn: 0 }, new Date(at));
  m.store.finishProgramTurn(id, { outcome, finish: null, error, kind: error === "crash" || error === "allowance" ? error : null, exitCode: null, waitedMs: 0, model: null, effort: null, replyChars: null, artifacts: null, usage: null, trace: [], env: null } as never, new Date(at + 1000));
};
const flag = (m: Machine, surface: string, signedOut: boolean, at: number) => m.store.setProgramSurface({ surface, allowanceOut: false, allowanceUntil: null, allowanceAt: null, signedOut }, new Date(at));
const lines = (m: Machine) => m.failing.items.filter((i) => i.kind === "program");
const said = (m: Machine) => m.sent.flatMap((n) => n.body.split("\n"));

describe("a program that is signed out", () => {
  it("not before three days of it, then by its plain name and the day it began, said once; a look that says otherwise ends it", async () => {
    const out = { v: NINE - 5 * HOUR };
    const m = machine({ programs: () => [{ surface: "codex", looked: true, out: out.v }] });
    flag(m, "codex", true, NINE - 4 * DAY);
    // Looked at every hour: the day it began is the first look that saw it out.
    m.look(NINE - 4 * DAY);
    expect(lines(m)).toEqual([]);
    for (let h = 1; h < 4 * 24; h++) {
      out.v = NINE - 4 * DAY + h * HOUR;
      m.look(NINE - 4 * DAY + h * HOUR);
    }
    expect(lines(m).map((i) => [i.name, i.why])).toEqual([["codex", "signed out"]]);
    out.v = NINE - HOUR;
    await m.tick(NINE);
    expect(said(m)).toEqual(["Codex on this machine has been signed out since 20 December."]);
    await m.tick(NINE + DAY);
    expect(m.sent).toHaveLength(1);
    // Signed in again: over.
    flag(m, "codex", false, NINE + DAY + HOUR);
    m.look(NINE + DAY + 2 * HOUR);
    expect(lines(m)).toEqual([]);
  });

  it("one whose latest look is old is not asked about: the flag may be stale", () => {
    const m = machine({ programs: () => [{ surface: "opencode", looked: true, out: NINE - 2 * DAY }] });
    flag(m, "opencode", true, NINE - 4 * DAY);
    for (let h = 0; h < 4 * 24; h++) m.look(NINE - 4 * DAY + h * HOUR);
    // The stored flag is four days old, its latest look two days: unknown, nothing is said.
    expect(lines(m)).toEqual([]);
  });

  it("a stretch ends where looks stop for more than six hours (every day needs a look), but not where there is no verdict yet (a start, a failed look)", () => {
    const state = { out: NINE - 5 * DAY as number | null };
    const m = machine({ programs: () => [{ surface: "opencode", looked: true, out: state.out }] });
    flag(m, "opencode", true, NINE - 5 * DAY);
    // Four days of looks, one an hour.
    for (let h = 0; h < 4 * 24; h++) {
      state.out = NINE - 5 * DAY + h * HOUR;
      m.look(NINE - 5 * DAY + h * HOUR);
    }
    expect(lines(m)).toHaveLength(1);
    // No verdict (a restart, a failed look): not known, nothing shown for the while, and the count stays where it was.
    state.out = null;
    expect(m.look(NINE - 20 * HOUR)).toEqual([]);
    const first = () => m.store.lastGood().find((r) => r.kind === "program" && r.name === "opencode:signed-out")?.first_at;
    expect(first()).toBe(iso(NINE - 5 * DAY));
    state.out = NINE - 19 * HOUR;
    expect(m.look(NINE - 19 * HOUR)).toHaveLength(1);
    // The latest look is a day old: the count ends, and a new one begins with the next look that says so.
    state.out = NINE - 2 * DAY;
    expect(m.look(NINE)).toEqual([]);
    state.out = NINE;
    expect(m.look(NINE + HOUR)).toEqual([]);
    expect(first()).toBe(iso(NINE + HOUR));
  });

  it("not while the line is out: a look in that hour is unknown and its days are not counted", () => {
    const down = { v: false };
    const m = machine({ programs: () => [{ surface: "opencode", looked: true, out: NINE - HOUR }], lineDown: () => down.v });
    flag(m, "opencode", true, NINE - 5 * DAY);
    for (let h = 0; h < 5 * 24; h++) m.look(NINE - 5 * DAY + h * HOUR);
    expect(lines(m)).toHaveLength(1);
    down.v = true;
    expect(m.look(NINE)).toEqual([]);
    down.v = false;
    expect(m.look(NINE + HOUR)).toHaveLength(1);
  });

  it("a program with no look of its own is out by its turn's word, and it counts from the first look that saw the flag", () => {
    const m = machine({ programs: () => [{ surface: "hermes", looked: false, out: null }] });
    flag(m, "hermes", true, NINE - 5 * DAY);
    for (let h = 0; h < 5 * 24; h++) m.look(NINE - 5 * DAY + h * HOUR);
    expect(lines(m).map((i) => i.name)).toEqual(["hermes"]);
  });
});

describe("a program with no good answer", () => {
  const programs = () => [{ surface: "hermes", looked: false, out: null }];
  it("three failed since its last good answer, the first of them three days ago: by name and the day it was first asked", async () => {
    const m = machine({ programs });
    turn(m, "hermes", NINE - 10 * DAY, "ok");
    for (const d of [5, 4]) turn(m, "hermes", NINE - d * DAY, "failed", "crash");
    turn(m, "hermes", NINE - 3 * HOUR, "failed", "crash");
    m.look(NINE);
    expect(lines(m).map((i) => [i.name, i.why])).toEqual([["hermes", "no good answer"]]);
    await m.tick(NINE);
    expect(said(m)).toEqual(["Hermes: asked since 19 December, no good answer."]);
  });

  it("a program last used on 17 December that crashes three times within an hour is not named: its trouble has not lasted three days", () => {
    const m = machine({ programs });
    turn(m, "hermes", NINE - 7 * DAY, "ok");
    for (const h of [3, 2, 1]) turn(m, "hermes", NINE - h * HOUR, "failed", "crash");
    expect(m.look(NINE)).toEqual([]);
    // Three days after the first of them it is, and not before.
    expect(m.look(NINE + 3 * DAY - 3 * HOUR - HOUR)).toEqual([]);
    m.look(NINE + 3 * DAY - 3 * HOUR + HOUR);
    expect(lines(m).map((i) => i.name)).toEqual(["hermes"]);
  });

  it("two failed are not enough; none asked and signed in is not failing, however old its last good answer is", () => {
    const m = machine({ programs });
    turn(m, "hermes", NINE - 17 * DAY, "ok");
    expect(m.look(NINE)).toEqual([]);
    turn(m, "hermes", NINE - 5 * DAY, "failed", "crash");
    turn(m, "hermes", NINE - 4 * DAY, "failed", "crash");
    expect(m.look(NINE)).toEqual([]);
    turn(m, "hermes", NINE - 3 * HOUR, "failed", "crash");
    expect(m.look(NINE)).toHaveLength(1);
  });

  it("it ends only with a good answer: not when nobody asks for three days, and not said to be good again until it is", async () => {
    const m = machine({ programs });
    turn(m, "hermes", NINE - 10 * DAY, "ok");
    for (const d of [5, 4, 3]) turn(m, "hermes", NINE - d * DAY, "failed", "crash");
    await m.tick(NINE);
    expect(lines(m)).toHaveLength(1);
    // Ten more days, nobody asks: still there, nothing said again, no "good again".
    for (let d = 1; d <= 10; d++) await m.tick(NINE + d * DAY);
    expect(lines(m)).toHaveLength(1);
    expect(m.sent).toHaveLength(1);
    expect(m.registry.store.recentEvents(500).filter((e) => e.type === "failing.over")).toEqual([]);
    turn(m, "hermes", NINE + 10 * DAY + HOUR, "ok");
    m.look(NINE + 10 * DAY + 2 * HOUR);
    expect(lines(m)).toEqual([]);
    expect(m.registry.store.recentEvents(500).filter((e) => e.type === "failing.over")).toHaveLength(1);
  });

  it("an allowance that is out, a request refused for its own fault, a stopped turn and a turn a stopped daemon left are no failure", () => {
    const m = machine({ programs });
    turn(m, "hermes", NINE - 9 * DAY, "ok");
    for (const [error, h] of [["allowance", 140], ["invalid", 130], ["off_plan", 120], ["cancelled", 110], ["the daemon stopped during the turn", 100], ["file_fetch", 90], ["mcp_missing", 80]] as const) turn(m, "hermes", NINE - h * HOUR, "failed", error);
    expect(m.look(NINE)).toEqual([]);
  });

  it("opencode's last turn on 17 December and nothing asked since is no failure on its own", () => {
    const m = machine({ programs: () => [{ surface: "opencode", looked: true, out: null }] });
    turn(m, "opencode", Date.UTC(2026, 11, 17, 2, 11), "ok");
    turn(m, "opencode", Date.UTC(2026, 11, 15, 13, 6), "failed", "allowance");
    expect(m.look(NINE)).toEqual([]);
  });

  it("while it is marked signed out that line is the only one: the failed turns come back when it is signed in again", () => {
    const state = { out: NINE as number | null };
    const m = machine({ programs: () => [{ surface: "codex", looked: true, out: state.out }] });
    turn(m, "codex", NINE - 20 * DAY, "ok");
    for (const d of [8, 7, 6]) turn(m, "codex", NINE - d * DAY, "failed", "auth_required");
    flag(m, "codex", true, NINE - 6 * DAY);
    for (let h = 0; h < 5 * 24; h++) {
      state.out = NINE - 5 * DAY + h * HOUR;
      m.look(NINE - 5 * DAY + h * HOUR);
    }
    expect(lines(m).map((i) => [i.name, i.why, i.first_at])).toEqual([["codex", "signed out", iso(NINE - 5 * DAY)]]);
    flag(m, "codex", false, NINE);
    m.look(NINE + HOUR);
    expect(lines(m).map((i) => [i.name, i.why])).toEqual([["codex", "no good answer"]]);
  });
});

describe("each machine's own, and where the block puts it", () => {
  it("a program is never told to another machine, and it stands after the web seats and before the page's sources", async () => {
    const m = machine({ programs: () => [{ surface: "codex", looked: false, out: null }] });
    flag(m, "codex", true, NINE - 5 * DAY);
    for (let h = 0; h < 5 * 24; h++) m.look(NINE - 5 * DAY + h * HOUR);
    expect(m.failing.exported("codex")).toEqual([]);
    expect(m.failing.take("codex", [{ kind: "program", name: "codex", good: NINE, first: NINE, began: null, said: null }], NINE)).toBe(0);
    expect(m.store.lastGood().find((r) => r.kind === "program" && r.name === "codex")?.good_at ?? null).toBeNull();
  });
});
