/**
 * Card GM1 (23 December 2026): gemini's picker line under "Deeper analysis" lost its version number ("4 Neon" on 15 to 17
 * December, "Neon" since the 19th), the reading dropped the row, levels 3 to 5 were refused and the put-back found no model
 * of the catalog in the checked item. A line is a model's name with or without the number, never a badge or a sentence.
 */
import { describe, expect, it } from "vitest";
import { catalogFrom, levelFailure, levelHolds, type ReadingEntry, type SeatCatalog } from "../src/seats/catalog.ts";
import { catalogItem, pickedLabel, pickedShows, shows } from "../src/seats/turn.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const AT = "2026-12-23T09:20:00Z";
const e = (label: string, over: Partial<ReadingEntry> = {}): ReadingEntry => ({ label, description: null, path: [], state: null, ...over });
const READ = (rows: ReadingEntry[]) => {
  const reading = fromSecondReading(answer("second-gemini.google.com"));
  const mode = reading.modes.find((m) => m.mode === "Chat")!;
  mode.models = rows;
  reading.modes = reading.modes.filter((m) => m.mode === "Chat");
  return reading;
};
// Card GM2: a word with no number counts where the owner's rows file has it with one, as its rows for gemini do.
const FILE = ["4 Hydrogen", "4 Neon", "4 Carbon"].map((names) => ({ site: "gemini.google.com" as const, names, openrouter: `google/${names.toLowerCase().replace(" ", "-")}` }));
const taken = (reading: Parameters<typeof catalogFrom>[0], at: string) => catalogFrom(reading, at, { openrouter: FILE });
const chatOf = (c: SeatCatalog) => c.modes.find((m) => m.id === "chat")!;
// The picker as looked at on 23 December 2026, 01:40Z (new chat, nothing selected or sent).
const PAGE = [
  e("Auto", { description: "Adapts to your needs" }),
  e("Everyday help", { description: "4 Hydrogen" }),
  e("Deeper analysis", { description: "Neon", state: "selected" }),
  e("Code & complex work", { description: "Carbon", state: "locked" }),
];
// The owner's levels 3, 4 and 5 for gemini as the manager gave them: Deeper analysis at Medium, High, High.
const LEVELS = [3, 4, 5].map((n, i) => ({ n, choice: { mode: "chat", modelLabel: "Deeper analysis", effort: ["Medium", "High", "High"][i]! } }));

describe("gemini's picker of 23 December (card GM1)", () => {
  it("keeps Deeper analysis as Neon and Code & complex work as Carbon, locked: never something to choose", () => {
    const { catalog, dropped } = taken(READ(PAGE), AT)!;
    expect(chatOf(catalog).models.map((m) => [m.label, m.names, m.state])).toEqual([["Auto", null, null], ["Everyday help", "4 Hydrogen", null], ["Deeper analysis", "Neon", null], ["Code & complex work", "Carbon", "locked"]]);
    expect(dropped.models).toBe(0);
    expect(levelFailure(catalog, { mode: "chat", modelLabel: "Code & complex work", effort: "High" })).toBe("locked");
  });

  it("still reads the line with its number, as before (15 to 17 December)", () => {
    const rows = [PAGE[0]!, e("Deeper analysis", { description: "4 Neon" }), e("Everyday help", { description: "4 Hydrogen" })];
    expect(chatOf(taken(READ(rows), AT)!.catalog).models.map((m) => m.names)).toEqual([null, "4 Neon", "4 Hydrogen"]);
  });

  it("levels 3, 4 and 5 hold again (Deeper analysis at Medium, High, High), and were refused against the catalog without the model", () => {
    const { catalog } = taken(READ(PAGE), AT)!;
    for (const { choice } of LEVELS) expect(levelHolds(catalog, choice)).toBe(true);
    const lost = taken(READ(PAGE.filter((r) => r.label !== "Deeper analysis")), AT)!.catalog;
    for (const { choice } of LEVELS) expect(levelFailure(lost, choice)).toBe("model");
  });

  it("a line that is no model name still drops the row: a sentence, several lower-case words, or a badge or state word with no number", () => {
    const lines = ["Adapts to your needs", "Fast and efficient", "Our best model yet", "New", "Locked", "Upgrade", "Beta", "Recommended", "Soon", "Preview", "Pro", "new"];
    const rows = [...PAGE, ...lines.map((l, i) => e(`Row ${"abcdefghijkl"[i]}`, { description: l }))];
    const { catalog, dropped } = taken(READ(rows), AT)!;
    expect(chatOf(catalog).models.map((m) => m.label)).toEqual(["Auto", "Everyday help", "Deeper analysis", "Code & complex work"]);
    expect(dropped.models).toBe(lines.length);
    // With a number the same word is a model's name ("5 New" is not a badge).
    expect(chatOf(taken(READ([PAGE[0]!, e("Quick help", { description: "5 Helium" })]), AT)!.catalog).models.map((m) => m.names)).toEqual([null, "5 Helium"]);
  });

  it("a turn on it: the page's button and picker name the model by 'Neon' against a catalog that says Neon, 4 Neon or nothing yet", () => {
    const sibs = [{ label: "Everyday help", names: "4 Hydrogen" }, { label: "Auto", names: null }];
    for (const names of ["Neon", "4 Neon"]) {
      expect(shows("Neon", "Deeper analysis", names, null, sibs)).toBe(true);
      expect(shows("4 Neon", "Deeper analysis", names, null, sibs)).toBe(true);
      expect(shows("Deeper analysis", "Deeper analysis", names, null, sibs)).toBe(true);
      expect(shows("Hydrogen", "Deeper analysis", names, null, sibs)).toBe(false);
      expect(shows("4 Hydrogen", "Deeper analysis", names, null, sibs)).toBe(false);
      const picked = { checked: ["Deeper analysis\nNeon", "Medium\nBalanced depth"], items: ["Auto", "Everyday help", "Deeper analysis", "Code & complex work", "Low", "Medium", "High"], slider: null };
      expect(pickedShows(picked, "Deeper analysis", names, null, ["Low", "Medium", "High"], sibs)).toBe(true);
      expect(pickedShows({ ...picked, checked: ["Everyday help\n4 Hydrogen", "Medium"] }, "Deeper analysis", names, null, ["Low", "Medium", "High"], sibs)).toBe(false);
    }
    const models = chatOf(taken(READ(PAGE), AT)!.catalog).models;
    expect(catalogItem("Deeper analysis", [{ models } as never])).toBe("Deeper analysis\nNeon");
  });

  it("the put-back reads the checked item as Deeper analysis once the catalog holds it, and read nothing before (levelBefore -1, restored false)", () => {
    const models = chatOf(taken(READ(PAGE), AT)!.catalog).models;
    const picked = { checked: ["Deeper analysis\nNeon", "Low\nFast and efficient"], items: ["Auto", "Everyday help", "Deeper analysis", "Code & complex work", "Low", "Medium", "High"], slider: null };
    expect(pickedLabel(picked, ["Low", "Medium", "High"], models)).toBe("Deeper analysis Low");
    expect(pickedLabel(picked, ["Low", "Medium", "High"], models.filter((m) => m.label !== "Deeper analysis"))).toBeNull();
  });

  it("keeps each dropped row by its label and the check, by the label's shape: an odd label is only its length, no page text", () => {
    const odd = "a very long line of the page's own words that no picker row would carry as its label, 1234567890";
    const reading = READ([...PAGE, e("Deeper analysis", { description: "Neon" }), e("Quick reply", { description: "Fast", path: ["Some submenu with 9 words in it that is not plain"] }), e(odd, { description: "Neon" }), e("Bad Label!!", { description: "Neon" })]);
    reading.modes[0]!.tools = [e("Canvas"), e("Canvas"), e("Personal Intelligence"), e("Dive", { path: ["More"] }), e(odd)];
    const { droppedRows, dropped } = taken(reading, AT)!;
    expect(droppedRows.filter((d) => d.kind === "model").map((d) => [d.label, d.check])).toEqual([["Deeper analysis", "duplicate"], ["Quick reply", "name line"], [`#${odd.length}`, "label shape"], ["#11", "label shape"]]);
    expect(droppedRows.filter((d) => d.kind === "tool").map((d) => [d.label, d.check])).toEqual([["Canvas", "duplicate"], ["Personal Intelligence", "not in the table"], ["Dive", "not in the table"], [`#${odd.length}`, "not in the table"]]);
    expect(dropped.models).toBe(4);
    expect(JSON.stringify(droppedRows)).not.toContain("page's own words");
  });
});
