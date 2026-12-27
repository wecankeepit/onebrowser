/**
 * Card ML1 (contract program-seats §30), the web seats: a level follows its line. A claude.ai level on "Opus 5.5" runs on "Opus 5.6" where the mode lists it, unlocked, and every living
 * machine lists it; a chatgpt.com level on the stop "6.2 Astra Light" runs on "6.3 Astra Light" where that stop is the mode's. The row says `movedFrom` and `newer`; a turn resolves on the same.
 */
import { describe, expect, it } from "vitest";
import { publishedLevels, type LevelChoice, type LevelTable, type SeatCatalog, type SeatLevelLines } from "../src/seats/catalog.ts";
import { resolve } from "../src/seats/resolve.ts";
import { peerModesFrom, peerSeatModes, SeatLines, type PeerMode } from "../src/seats/lines.ts";

const model = (label: string, state: "locked" | null = null) => ({ label, path: [], names: null, openrouter: null, state });
const claude = (labels: Array<string | [string, "locked"]>, efforts = ["Low", "High"]) =>
  ({
    site: "claude.ai",
    readAt: "2026-12-24T00:00:00Z",
    levels: {},
    modes: [{ id: "chat", label: "Chat", via: ["Chat"], address: null, models: labels.map((l) => (typeof l === "string" ? model(l) : model(l[0], l[1]))), effort: { kind: "menu", values: efforts }, tools: [] }],
  }) as unknown as SeatCatalog;
const chatgpt = (stops: string[]) =>
  ({
    site: "chatgpt.com",
    readAt: "2026-12-24T00:00:00Z",
    levels: {},
    modes: [{ id: "work", label: "Work", via: ["ChatGPT", "Work"], address: null, models: [model("Default")], effort: { kind: "ladder", values: stops }, tools: [] }],
  }) as unknown as SeatCatalog;

const events: { level: string; type: string; msg: string }[] = [];
const lines = (peers?: (site: string) => Promise<readonly (readonly PeerMode[])[] | null>) => {
  events.length = 0;
  let at = 1_800_000_000_000;
  const l = new SeatLines({ ...(peers ? { peers } : {}), record: (e) => void events.push(e), now: () => at });
  return { l, tick: (ms: number) => void (at += ms) };
};
const settle = () => new Promise((done) => setTimeout(done, 10));
const C: LevelChoice = { mode: "chat", modelLabel: "Opus 5.5", effort: "High" };

describe("a web level follows its model's line (card ML1)", () => {
  it("moves to the newest unlocked version of the label's line on the same mode, with movedFrom; the floor and a different line stay", () => {
    const { l } = lines();
    const cat = claude(["Opus 5.4", "Opus 5.5", "Opus 5.6", "Sonnet 5.7", "Haiku 5.5"]);
    expect(l.follow(cat, C)).toEqual({ ...C, modelLabel: "Opus 5.6", movedFrom: "Opus 5.5" });
    expect(l.follow(cat, { ...C, modelLabel: "Opus 5.6" })).toEqual({ ...C, modelLabel: "Opus 5.6" });
    expect(l.follow(cat, { ...C, modelLabel: "Haiku 5.5" })).toEqual({ ...C, modelLabel: "Haiku 5.5" });
  });

  it("never takes an older version than the floor, and not a locked one (the plan does not list it: nothing is flagged)", () => {
    const { l } = lines();
    expect(l.follow(claude(["Opus 5.4", "Opus 5.5", ["Opus 5.6", "locked"]]), C)).toEqual(C);
    expect(l.follow(claude(["Opus 5.4"]), C)).toEqual(C);
  });

  it("holds a newer version where the level's effort is not a value of the mode, flagged `effort`", () => {
    const { l } = lines();
    expect(l.follow(claude(["Opus 5.5", "Opus 5.6"], ["Low"]), C)).toEqual({ ...C, newer: { model: "Opus 5.6", why: "effort" } });
  });

  it("leaves a label with no version, a level with an unknown mode and a catalog without the label as configured", () => {
    const { l } = lines();
    expect(l.follow(claude(["Opus", "Opus 5.6"]), { ...C, modelLabel: "Opus" })).toEqual({ ...C, modelLabel: "Opus" });
    expect(l.follow(claude(["Opus 5.5", "Opus 5.6"]), { ...C, mode: "code" })).toEqual({ ...C, mode: "code" });
  });
});

describe("a stop named with its model follows the model's line (card ML1)", () => {
  const K: LevelChoice = { mode: "work", modelLabel: "Default", effort: "6.2 Astra Light" };
  it("moves to the newest version of the same stop on the same model row, and not to another model's or another effort's", () => {
    const { l } = lines();
    const cat = chatgpt(["6.1 Astra Light", "6.2 Astra Light", "6.3 Astra Light", "6.4 Astra Medium", "6.5 Sol Light"]);
    expect(l.follow(cat, K)).toEqual({ ...K, effort: "6.3 Astra Light", movedFrom: "6.2 Astra Light" });
  });
  it("stays where the stop is the newest of its line", () => {
    const { l } = lines();
    expect(l.follow(chatgpt(["6.2 Astra Light", "6.1 Astra Light"]), K)).toEqual(K);
  });
});

describe("the other machines' modes (card ML1)", () => {
  const peer = (labels: string[], efforts = ["Low", "High"]): PeerMode[] => [{ id: "chat", labels, efforts }];
  it("moves nothing until the other machines' catalogs have been read, then only to what every living machine lists", async () => {
    let release!: (v: readonly (readonly PeerMode[])[] | null) => void;
    const { l } = lines(() => new Promise((r) => (release = r)));
    const cat = claude(["Opus 5.5", "Opus 5.6"]);
    expect(l.followAll(cat, { 4: C })["4"]).toEqual(C);
    release([peer(["Opus 5.5"])]);
    await settle();
    expect(l.followAll(cat, { 4: C })["4"]).toEqual({ ...C, newer: { model: "Opus 5.6", why: "not_on_every_node" } });
  });

  it("moves where the other machine lists the newer label, and a turn resolves on what was last published, not on a list read since", async () => {
    let lists: readonly (readonly PeerMode[])[] | null = [peer(["Opus 5.5", "Opus 5.6"])];
    const { l, tick } = lines(async () => lists);
    const cat = claude(["Opus 5.5", "Opus 5.6"]);
    l.followAll(cat, { 4: C });
    await settle();
    expect(l.followAll(cat, { 4: C })["4"]).toEqual({ ...C, modelLabel: "Opus 5.6", movedFrom: "Opus 5.5" });
    // The peer now lists only 5.5; its list is read again, but nothing publishes: a turn keeps the published level.
    lists = [peer(["Opus 5.5"])];
    tick(3 * 60_000);
    expect(l.follow(cat, C).modelLabel).toBe("Opus 5.6");
    await settle();
    expect(l.follow(cat, C).modelLabel).toBe("Opus 5.6");
    // The next publish moves it back, flagged.
    l.followAll(cat, { 4: C });
    await settle();
    tick(3 * 60_000);
    expect(l.followAll(cat, { 4: C })["4"]).toMatchObject({ modelLabel: "Opus 5.5", newer: { model: "Opus 5.6", why: "not_on_every_node" } });
  });

  it("keeps what it had where a peer's catalog cannot be read, and counts no machine that is not living", async () => {
    const reads = await peerSeatModes(
      { nodes: async () => [{ node: "a", alive: true }, { node: "b", alive: false }], catalog: async (n) => (n === "a" ? { modes: [{ id: "chat", models: [{ label: "Opus 5.5" }, { label: "Opus 5.6", state: "locked" }], effort: { values: ["Low", 3] } }] } : { modes: [] }) },
      "claude.ai",
    );
    expect(reads).toEqual([[{ id: "chat", labels: ["Opus 5.5"], efforts: ["Low"] }]]);
    expect(await peerSeatModes({ nodes: async () => [{ node: "a", alive: true }], catalog: async () => { throw new Error("x"); } }, "claude.ai")).toBeNull();
    expect(await peerSeatModes({ nodes: async () => [{ node: "a", alive: null }], catalog: async () => null }, "claude.ai")).toBeNull();
    expect(peerModesFrom({})).toBeNull();
  });
});

describe("what is said (card ML1)", () => {
  it("says a move once and a held-back version once per reason; a level back on its floor says so once", async () => {
    const { l } = lines();
    const cat = claude(["Opus 5.5", "Opus 5.6"]);
    for (let i = 0; i < 3; i++) l.followAll(cat, { 4: C });
    expect(events.map((e) => e.type)).toEqual(["level.moved"]);
    expect(events[0]!.msg).toContain("Opus 5.6");
    // A ladder mode takes its stops only on a model that names none: the newer label, naming one, cannot take the level's effort.
    const held = claude(["Opus 5.5", "Opus 5.6"]);
    held.modes[0]!.effort = { kind: "ladder", values: ["High"] } as never;
    held.modes[0]!.models[1]!.names = "Opus 5.6";
    l.followAll(held, { 4: C });
    l.followAll(held, { 4: C });
    expect(events.map((e) => e.type)).toEqual(["level.moved", "level.moved", "level.held_back"]);
    expect(events[1]!.msg).toContain("back on Opus 5.5");
  });
});

describe("publishing and resolving with the lines (card ML1)", () => {
  const LEVELS: LevelTable = { "claude.ai": { 4: C } };
  it("publishes the level as it runs, and a level that does not hold as configured is not offered, moved or not", () => {
    const { l } = lines();
    const cat = claude(["Opus 5.5", "Opus 5.6"]);
    expect(publishedLevels(cat, { 4: C, 3: { ...C, modelLabel: "Gone 1.0" } }, l)).toEqual({ 4: { ...C, modelLabel: "Opus 5.6", movedFrom: "Opus 5.5" } });
    expect(publishedLevels(cat, { 4: C })).toEqual({ 4: C });
  });
  it("resolves a request by level to the model the published row says, and as configured without the lines", () => {
    const { l } = lines();
    const cat = claude(["Opus 5.5", "Opus 5.6"]);
    l.followAll(cat, { 4: C });
    const run = (lines?: SeatLevelLines) => resolve({ site: "claude.ai", mode: "chat", level: 4 }, cat, [], LEVELS, lines);
    expect(run(l)).toMatchObject({ ok: true, selection: { clicks: ["Chat", "Opus 5.6"], effort: "High", by: { modelLabel: "Opus 5.6" } } });
    expect(run()).toMatchObject({ ok: true, selection: { clicks: ["Chat", "Opus 5.5"] } });
  });
});
