/**
 * Card a1 (contract 1.3.19-draft, §5.4): the owner's agentic harness marked on the catalog as published, and the owner's
 * levels published from the live table against the stored catalog, with an alert where one does not hold.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { levelFailures, publishedLevels, withLimits, type LevelTable, type SeatCatalog } from "../src/seats/catalog.ts";
import { levelTable } from "../src/seats/read.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { catalogSites } from "../src/consumers/googlong/seat.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const model = (label: string, state: string | null = null) => ({ label, path: [], names: label, openrouter: null, state });
const CATALOG = {
  site: "chatgpt.com",
  readAt: "2026-11-23T20:05:38.551Z",
  plan: null,
  temporaryChat: { label: "Temporary chat" },
  memory: null,
  levels: {},
  modes: [
    { id: "chat", label: "Chat", via: ["Chat"], address: null, tools: [], effort: { label: "Thinking effort", kind: "effort", values: ["Instant", "Medium", "High"], positions: null, notes: {} }, models: [model("GPT-6"), model("GPT-5.6 Sol")] },
    { id: "work", label: "Work", via: ["Work"], address: null, tools: [], effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {} }, models: [model("Default"), model("GPT-6 Luna"), model("GPT-6.2 Sol", "locked")] },
  ],
} as unknown as SeatCatalog;
const LEVELS: LevelTable = {
  "chatgpt.com": {
    1: { mode: "chat", modelLabel: "GPT-6", effort: "Instant" },
    2: { mode: "chat", modelLabel: "GPT-7", effort: "Medium" },
    3: { mode: "chat", modelLabel: "GPT-6", effort: "Ultra" },
    4: { mode: "work", modelLabel: "Default", effort: "Extra High" },
    5: { mode: "work", modelLabel: "GPT-6.2 Sol", effort: "High" },
  },
};

describe("seats.agentic in the config (card a1)", () => {
  it("takes a site's mode id its table holds, and refuses one it does not, naming the site and the id", () => {
    expect(seatsSchema.parse({ agentic: { "chatgpt.com": "chat", "claude.ai": "chat" } }).agentic).toEqual({ "chatgpt.com": "chat", "claude.ai": "chat" });
    expect(seatsSchema.parse({}).agentic).toBeUndefined();
    const bad = seatsSchema.safeParse({ agentic: { "chatgpt.com": "codex" } });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error?.issues)).toContain('chatgpt.com has no mode \\"codex\\" in its table');
    // Card G1: chatgpt.com's table has one mode, chat; the old work is no id of it, so a config naming it is refused (strict, no retired-id allowance).
    const work = seatsSchema.safeParse({ agentic: { "chatgpt.com": "work" } });
    expect(work.success).toBe(false);
    expect(JSON.stringify(work.error?.issues)).toContain('chatgpt.com has no mode \\"work\\" in its table');
    expect(seatsSchema.safeParse({ agentic: { "example.com": "chat" } }).success).toBe(false);
  });
});

describe("the catalog as published: agentic and levels from the live table (card a1)", () => {
  it("marks the one mode the table names, and no other mode carries the field", () => {
    const published = withLimits(CATALOG, null, { agentic: { "chatgpt.com": "work" } });
    expect(published.modes.map((m) => [m.id, (m as { agentic?: true }).agentic])).toEqual([["chat", undefined], ["work", true]]);
    expect("agentic" in published.modes[0]!).toBe(false);
    // Another site's naming, or none, marks nothing here; a stored mark never survives publishing.
    expect(withLimits(CATALOG, null, { agentic: { "claude.ai": "chat" } }).modes.some((m) => "agentic" in m)).toBe(false);
    const stale = { ...CATALOG, modes: CATALOG.modes.map((m) => ({ ...m, agentic: true })) } as unknown as SeatCatalog;
    expect(withLimits(stale, null, {}).modes.some((m) => "agentic" in m)).toBe(false);
    // A mode the catalog does not hold is simply not marked.
    expect(withLimits(CATALOG, null, { agentic: { "chatgpt.com": "codex" } }).modes.some((m) => "agentic" in m)).toBe(false);
  });

  it("publishes the levels that hold against the stored catalog, never waiting for a reading", () => {
    // Front door card F3: each published row also says the model's vendor (GPT-6 is openai's).
    expect(withLimits(CATALOG, null, { levels: LEVELS }).levels).toEqual({ 1: { ...LEVELS["chatgpt.com"]![1], provider: "openai", temporary: null }, 4: { ...LEVELS["chatgpt.com"]![4], provider: "openai" } });
    // Card SE3a: chatgpt.com's chat mode has a temporary chat with a picker of its own, not read: level 1 (chat) is said not offered there; work has no temporary chat and says nothing.
    expect(publishedLevels(CATALOG, undefined)).toEqual({});
    // Without the live table, the levels as the reading stored them.
    const read = { ...CATALOG, levels: { 1: LEVELS["chatgpt.com"]![1] } } as SeatCatalog;
    expect(withLimits(read, null).levels).toEqual({ 1: { ...LEVELS["chatgpt.com"]![1], provider: "openai" } });
  });

  it("says which part of a level does not hold: its model, its effort, its model locked, or its mode", () => {
    expect(levelFailures(CATALOG, LEVELS["chatgpt.com"])).toEqual([
      { level: 2, part: "model" },
      { level: 3, part: "effort" },
      { level: 5, part: "locked" },
    ]);
    expect(levelFailures(CATALOG, { 1: { mode: "codex", modelLabel: "GPT-6", effort: null } })).toEqual([{ level: 1, part: "mode" }]);
  });

  it("is published so wherever the catalog is: googlong's seat_catalog included", () => {
    const stored = { site: "chatgpt.com" as const, readAt: CATALOG.readAt, catalog: CATALOG, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: { box: true, send: true, modelButton: true, temporaryOn: false } };
    const site = catalogSites([stored] as never, true, null, { agentic: { "chatgpt.com": "work" }, levels: LEVELS }).find((s) => s.site === "chatgpt.com")!;
    const catalog = site.catalog as unknown as SeatCatalog;
    expect(catalog.modes.find((m) => m.id === "work")).toMatchObject({ agentic: true });
    expect(Object.keys(catalog.levels)).toEqual(["1", "4"]);
  });

  it("reads the live config's table as the publisher takes it", () => {
    // A level names a mode as a free string (a dropped mode only drops the level at publish); agentic is checked, so it names a mode the table holds.
    const seats = seatsSchema.parse({ levels: { "chatgpt.com": { "4": { mode: "work", model_label: "Default", effort: "Extra High" } } }, agentic: { "chatgpt.com": "chat" } });
    expect(withLimits(CATALOG, null, { agentic: { "chatgpt.com": "work" }, levels: levelTable(seats) })).toMatchObject({ levels: { 4: { mode: "work", modelLabel: "Default", effort: "Extra High" } } });
  });
});

describe("the owner's alert where a configured level does not hold (card a1)", () => {
  const registry = () =>
    new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });

  it("raises one row and one event a change, site, level and part only; clears both when all hold", () => {
    const r = registry();
    r.noteSeatLevels("chatgpt.com", levelFailures(CATALOG, LEVELS["chatgpt.com"]));
    r.noteSeatLevels("chatgpt.com", levelFailures(CATALOG, LEVELS["chatgpt.com"]));
    const row = r.status().attention.find((a) => a.id === "seat:levels:chatgpt.com")!;
    expect(row.detail).toBe("chatgpt.com: levels 2 (model), 3 (effort), 5 (locked) of the owner's table do not hold against its catalog; a request naming them is refused");
    expect(r.events.filter((e) => e.type === "seat.level_unheld")).toHaveLength(1);
    r.noteSeatLevels("chatgpt.com", []);
    expect(r.status().attention.some((a) => a.id === "seat:levels:chatgpt.com")).toBe(false);
    expect(r.events.filter((e) => e.type === "seat.level_held")).toHaveLength(1);
    // Nothing to clear says nothing.
    r.noteSeatLevels("claude.ai", []);
    expect(r.events.filter((e) => e.type === "seat.level_held")).toHaveLength(1);
  });

  // Card C5 (turn 362): an ordinary turn's row had said "a temporary chat".
  it("names the chat the turn used in the tools row, a temporary one where none is given", () => {
    const r = registry();
    const detail = () => r.status().attention.find((a) => a.id === "seat:tools:claude.ai")?.detail;
    r.noteSeatTools("claude.ai", ["Research"]);
    expect(detail()).toMatch(/^a temporary chat on claude\.ai has on: Research; /);
    r.noteSeatTools("claude.ai", ["Research"], "ordinary");
    expect(detail()).toMatch(/^an ordinary chat on claude\.ai has on: Research; /);
    r.noteSeatTools("claude.ai", null, "ordinary");
    expect(detail()).toBeUndefined();
  });

  it("is acknowledged as the other seat rows are", () => {
    const r = registry();
    r.noteSeatLevels("gemini.google.com", [{ level: 3, part: "model" }]);
    expect(r.acknowledgeAttention("seat:levels:gemini.google.com")).toBe(true);
    expect(r.status().attention.some((a) => a.id === "seat:levels:gemini.google.com")).toBe(false);
  });
});
