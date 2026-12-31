/**
 * Migration 045 and the seat store (card r1, commit 4; plan 75fd8b2): a site's catalog stored and replaced by each
 * reading, with its dropped counts and selector check; a seat turn's row by sizes and checksums, never the input's or
 * the reply's text; a turn a stopped daemon left running marked failed at boot.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import type { SeatCatalog } from "../src/seats/catalog.ts";

const catalog = (site: SeatCatalog["site"], readAt: string): SeatCatalog => ({
  site,
  readAt,
  plan: "Pro",
  temporaryChat: { label: "Turn on temporary chat" },
  memory: null,
  modes: [],
  levels: {},
});
const DROPPED = { modes: 0, models: 2, effort: 0, tools: 3, plan: 0, temporaryChat: 0 };
const CHECK = { box: true, send: true, modelButton: true, temporaryOn: false };

describe("migration 045", () => {
  it("keeps a switch's mark until cleared, one a site and switch, oldest first (card k5)", () => {
    const store = new Store(":memory:");
    expect(store.seatSwitchMarks()).toEqual([]);
    store.markSeatSwitch("claude.ai", "Claude in Chrome", new Date("2026-11-12T21:00:00Z"));
    store.markSeatSwitch("claude.ai", "Claude in Chrome", new Date("2026-11-12T21:01:00Z"));
    expect(store.seatSwitchMarks()).toEqual([{ site: "claude.ai", name: "Claude in Chrome", found: "on", markedAt: "2026-11-12T21:01:00.000Z" }]);
    store.clearSeatSwitch("claude.ai", "Claude in Chrome");
    expect(store.seatSwitchMarks()).toEqual([]);
    store.close();
  });

  it("creates the two tables, and seat_turns has no column for the input's or the reply's text", () => {
    const dir = mkdtempSync(join(tmpdir(), "seat-store-"));
    try {
      const file = join(dir, "store.sqlite");
      new Store(file).close();
      const db = new DatabaseSync(file, { readOnly: true });
      // 047 (card k5) added the switch marks; 048 (start-and-check) the long runs; 049 (card r2) their stops; 050
      // (card p1) the put-backs owed.
      // 051 (card b2): why a run ended, where its state alone does not say.
      // 052 (card n3): a turn's tools mark, its age kept apart from the published catalog.
      // 053 (card lb2): the mode a put-back is owed in, beside its label.
      // 054 (card L1): the wall ladder's columns on challenges.
      // 055 (program seats): program_turns and program_surfaces.
      // 069 (front-door card F3): seat_site_holds, and the group and passed-over columns on seat_turns.
      // 067 (front-door card F2): placement_groups, and the group and passed-over columns on program_turns.
      // 068 (card P1): payg_reading_voids.
      // 076 (card R1): hold_standby_use.
      // 077 (card W1c): front_page_index_source_day; 078 (card H1): home_archive_pause; 079 (card H2): home_primary_pause and home_primary_robots; 080 (card SP1c): ia_save_memory; 081 (card AB1d): iarchive_loans.
      expect((db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number }).v).toBe(102);
      // 101 (contract program-seats §37): the turns whose leavings are still to be removed, with no column for a word of them.
      expect((db.prepare("PRAGMA table_info(program_turns_unkept)").all() as { name: string }[]).map((c) => c.name)).toEqual(["turn_id", "way", "session"]);
      expect((db.prepare("PRAGMA table_info(seat_tool_marks)").all() as { name: string }[]).map((c) => c.name)).toEqual(["site", "mode", "kinds", "set_at", "tested_at"]);
      expect((db.prepare("PRAGMA table_info(seat_runs)").all() as { name: string }[]).map((c) => c.name).at(-1)).toBe("ended_why");
      expect((db.prepare("PRAGMA table_info(seat_restores)").all() as { name: string }[]).map((c) => c.name)).toEqual(["site", "found", "owed_since", "turn_id", "tries", "mode"]);
      expect((db.prepare("PRAGMA table_info(seat_long_stops)").all() as { name: string }[]).map((c) => c.name)).toEqual(["site", "stopped_at"]);
      expect((db.prepare("PRAGMA table_info(seat_runs)").all() as { name: string }[]).map((c) => c.name)).toEqual(["id", "site", "mode", "caller", "request_id", "start_turn", "input_chars", "input_fnv", "gate_len", "gate_fnv", "by", "address", "started_at", "next_check_at", "checks", "state", "finished_at", "report_chars", "report_fnv", "ended_why"]);
      expect((db.prepare("PRAGMA table_info(seat_switch_marks)").all() as { name: string }[]).map((c) => c.name)).toEqual(["site", "switch", "found", "marked_at"]);
      const columns = (db.prepare("PRAGMA table_info(seat_turns)").all() as { name: string }[]).map((c) => c.name);
      expect(columns).toEqual(["id", "request_id", "started_at", "finished_at", "site", "mode", "by", "input_chars", "input_fnv", "method", "pieces", "gate", "raw_differs", "reply_chars", "reply_fnv", "timings", "steps", "tokens", "outcome", "error", "restored", "group_id", "passed_over"]);
      expect((db.prepare("PRAGMA table_info(seat_catalogs)").all() as { name: string }[]).map((c) => c.name)).toEqual(["site", "read_at", "catalog", "dropped", "check", "refused", "taken"]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a site's stored catalog", () => {
  it("is stored with its dropped counts and check, read back, and replaced by the next reading", () => {
    const store = new Store(":memory:");
    expect(store.seatCatalog("gemini.google.com")).toBeNull();
    store.putSeatCatalog({ site: "gemini.google.com", readAt: "2026-11-11T09:15:00.000Z", catalog: catalog("gemini.google.com", "2026-11-11T09:15:00.000Z"), dropped: DROPPED, check: CHECK });
    expect(store.seatCatalog("gemini.google.com")).toEqual({ site: "gemini.google.com", readAt: "2026-11-11T09:15:00.000Z", catalog: catalog("gemini.google.com", "2026-11-11T09:15:00.000Z"), dropped: DROPPED, check: CHECK, refused: null });
    store.putSeatCatalog({ site: "gemini.google.com", readAt: "2026-11-12T09:15:00.000Z", catalog: catalog("gemini.google.com", "2026-11-12T09:15:00.000Z"), dropped: DROPPED, check: null });
    expect(store.seatCatalog("gemini.google.com")).toMatchObject({ readAt: "2026-11-12T09:15:00.000Z", check: null });
    store.putSeatCatalog({ site: "claude.ai", readAt: "2026-11-12T09:16:00.000Z", catalog: catalog("claude.ai", "2026-11-12T09:16:00.000Z"), dropped: DROPPED, check: CHECK });
    expect(store.seatCatalogs().map((c) => c.site)).toEqual(["claude.ai", "gemini.google.com"]);
  });

  it("refuses another site's catalog, and a site that is not a seat site", () => {
    const store = new Store(":memory:");
    expect(() => store.putSeatCatalog({ site: "claude.ai", readAt: "x", catalog: catalog("chatgpt.com", "x"), dropped: DROPPED, check: null })).toThrow("a catalog of chatgpt.com stored as claude.ai's");
    expect(() => store.putSeatCatalog({ site: "example.com" as never, readAt: "x", catalog: { ...catalog("chatgpt.com", "x"), site: "example.com" as never }, dropped: DROPPED, check: null })).toThrow();
  });
});

describe("a seat turn's row", () => {
  it("starts running by sizes and checksums, and ends with what the page showed, never a text", () => {
    const store = new Store(":memory:");
    const id = store.startSeatTurn({ requestId: "bw-7f3a", site: "claude.ai", mode: "chat", inputChars: 5894, inputFnv: 1138944713, method: "paste", pieces: 2 }, new Date("2026-11-11T15:05:00Z"));
    expect(store.seatTurns()[0]).toMatchObject({ id, outcome: "running", inputChars: 5894, inputFnv: 1138944713, method: "paste", pieces: 2, finishedAt: null });
    store.finishSeatTurn(
      id,
      {
        outcome: "ok",
        error: null,
        by: { site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", names: "Claude Haiku 5.5", effort: "Low", tools: [] },
        gate: "passed",
        rawDiffers: false,
        replyChars: 62,
        replyFnv: 3735928559,
        timings: { open: 30_000, input: 9_000, finished: 17_266, read: 1_200 },
        steps: 45,
        tokens: { output: 2_100, cacheRead: 1_190_048 },
        restored: true,
      },
      new Date("2026-11-11T15:07:00Z"),
    );
    const row = store.seatTurns()[0]!;
    expect(row).toMatchObject({ requestId: "bw-7f3a", rawDiffers: false, outcome: "ok", gate: "passed", replyChars: 62, replyFnv: 3735928559, restored: true, steps: 45, finishedAt: "2026-11-11T15:07:00.000Z" });
    expect(row.by).toMatchObject({ modelLabel: "Haiku 5.5", effort: "Low" });
    expect(row.timings).toEqual({ open: 30_000, input: 9_000, finished: 17_266, read: 1_200 });
    expect(Object.keys(row).some((key) => /^(input|reply|text|prompt)$/i.test(key))).toBe(false);
  });

  it("refuses a size that is not a whole number", () => {
    const store = new Store(":memory:");
    expect(() => store.startSeatTurn({ requestId: null, site: "claude.ai", mode: "chat", inputChars: -1, inputFnv: 1, method: null, pieces: null })).toThrow();
    expect(() => store.startSeatTurn({ requestId: null, site: "claude.ai", mode: "chat", inputChars: 10, inputFnv: 1.5, method: null, pieces: null })).toThrow();
  });

  it("marks a turn a stopped daemon left running as failed, and leaves finished turns alone", () => {
    const store = new Store(":memory:");
    const done = store.startSeatTurn({ requestId: null, site: "chatgpt.com", mode: "chat", inputChars: 10, inputFnv: 1, method: "type", pieces: 1 });
    store.finishSeatTurn(done, { outcome: "ok", error: null, by: null, gate: "passed", rawDiffers: false, replyChars: 1, replyFnv: 1, timings: null, steps: 9, tokens: null, restored: true });
    const left = store.startSeatTurn({ requestId: null, site: "chatgpt.com", mode: "chat", inputChars: 10, inputFnv: 1, method: "type", pieces: 1 });
    expect(store.failRunningSeatTurns()).toBe(1);
    expect(store.seatTurns().find((t) => t.id === left)).toMatchObject({ outcome: "failed", error: "the daemon stopped during the turn" });
    expect(store.seatTurns().find((t) => t.id === done)).toMatchObject({ outcome: "ok" });
  });
});
