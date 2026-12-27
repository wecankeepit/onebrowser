/**
 * Card SE3 (turn 415, 25 December 2026): "the open picker's checked item named the model" was said of a router by `shows`, which lets a router pass on any text, and the
 * record could not say what the checked item was. The judgement and the sentence ask one question (`pickedNames`); the record gets numbers for the checked item, and the same for
 * the picker as found. Card GL3: gemini's "Thinking level" read as a model row. No page, no network.
 */
import { describe, expect, it } from "vitest";
import { catalogFrom, type ReadingEntry } from "../src/seats/catalog.ts";
import { judgeRows, rowsStanding, type PastRoster } from "../src/seats/rows.ts";
import { asFoundNumbers, itemNames, pickedLabel, pickedNames, pickedShows, pickerNumbers, type PickerWho } from "../src/seats/turn.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const five = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
const MODELS = [
  { label: "Default", names: null },
  { label: "GPT-6.3 Astra", names: "GPT-6.3 Astra" },
  { label: "GPT-6.2 Sol", names: "GPT-6.2 Sol" },
  { label: "GPT-6 Luna", names: "GPT-6 Luna" },
];
const who: PickerWho = { modelLabel: "Default", names: null, models: MODELS, siblings: MODELS.slice(1) };
const picker = (checked: string[], over: object = {}) => ({ checked, items: ["Model", "Older models"], slider: { now: 0, max: 2 }, line: "Instant, 1 of 3.", ...over });

describe("the checked item names the model (card SE3)", () => {
  it("S1: a router is named only by its own first line, never by any text; another model by `shows`", () => {
    expect(itemNames("Default\nRecommended set of models", "Default", null)).toBe(true);
    expect(itemNames("default", "Default", null)).toBe(true);
    for (const item of ["Instant", "Instant\nAnswers right away", "Defaults", "GPT-6.2 Sol", ""]) expect(itemNames(item, "Default", null), item).toBe(false);
    expect(itemNames("GPT-6.2 Sol\nThinks longer", "GPT-6.2 Sol", "GPT-6.2 Sol", MODELS.filter((m) => m.label !== "GPT-6.2 Sol"))).toBe(true);
    expect(pickedNames({ checked: ["Instant", "Default"] }, "Default", null)).toBe(true);
    expect(pickedNames({ checked: ["Instant"] }, "Default", null)).toBe(false);
    expect(pickedNames({ checked: [] }, "Default", null)).toBe(false);
  });

  it("S2: the judgement and its sentence ask the same: a router checked item that is not Default is refused and is said not to name the model", () => {
    // What `shows` said (true for any text) and what the judgement says (false): the two are no longer different.
    expect(pickedShows(picker(["Instant"]), "Default", null, "Instant", five)).toBe(false);
    expect(pickedNames(picker(["Instant"]), "Default", null)).toBe(false);
    expect(pickedShows(picker(["Default\nRecommended set of models"]), "Default", null, "Instant", five)).toBe(true);
    expect(pickedNames(picker(["Default\nRecommended set of models"]), "Default", null)).toBe(true);
  });
});

describe("the numbers of the checked item (card SE3)", () => {
  it("S3: Default checked, the 3-stop slider: named once, model 0, no effort value, two lines", () => {
    const numbers = pickerNumbers(picker(["Default\nRecommended set of models"]), "Instant", five, who);
    expect(numbers).toEqual({ pkChecked: 1, pkItems: 2, pkStops: 3, pkValues: 5, pkLine: 1, pkLineN: 1, pkLineM: 3, pkNamed: 1, pkModel: 0, pkAsEffort: 0, pkLines: 2, pkChars: "Default\nRecommended set of models".length });
  });

  it("S4: an effort value checked (the likeliest of turn 415): named none, no catalog model, an effort value", () => {
    expect(pickerNumbers(picker(["Instant\nAnswers right away"]), "Instant", five, who)).toMatchObject({ pkChecked: 1, pkNamed: 0, pkModel: -1, pkAsEffort: 1, pkLines: 2 });
  });

  it("S5: another catalog model checked: named none of the request, the model's place in the list", () => {
    expect(pickerNumbers(picker(["GPT-6.2 Sol\nThinks longer"]), "Instant", five, who)).toMatchObject({ pkNamed: 0, pkModel: 2, pkAsEffort: 0 });
    // A first line equal to a label is that model before any word-run rule (card au-e), the first such line.
    expect(pickerNumbers(picker(["Instant", "GPT-6 Luna", "Default"]), "Instant", five, who)).toMatchObject({ pkNamed: 1, pkModel: 3, pkAsEffort: 1 });
  });

  it("S6: nothing checked, no slider: minus one, never a missing number", () => {
    expect(pickerNumbers({ checked: [], items: [], slider: null, line: null }, "Instant", five, who)).toEqual({ pkChecked: 0, pkItems: 0, pkStops: -1, pkValues: 5, pkLine: -1, pkNamed: 0, pkModel: -1, pkAsEffort: 0, pkLines: -1, pkChars: -1 });
  });

  it("S7: `pkModel` holds exactly where `pickedLabel` finds a model, for the same list; and the numbers hold no word of the page", () => {
    const cases = [["Default"], ["Instant"], ["GPT-6.2 Sol"], ["GPT-6.2 Sol\nx"], ["Something else\nentirely"], ["GPT-6"], [], ["Instant", "GPT-6.3 Astra"]];
    for (const checked of cases) {
      const picked = picker(checked);
      expect(pickerNumbers(picked, "Instant", five, who)["pkModel"]! >= 0, checked.join("|")).toBe(pickedLabel(picked, five, MODELS) !== null);
    }
    expect(JSON.stringify(pickerNumbers(picker(["Default\nRecommended set of models"]), "Instant", five, who))).not.toMatch(/Default|Instant|Recommended|GPT/);
  });

  it("S8: the picker as found has the same numbers under `as…` names", () => {
    const found = asFoundNumbers(pickerNumbers(picker(["Default"], { slider: { now: 0, max: 4 }, line: "Instant, 1 of 5." }), "Instant", five, who));
    expect(found).toMatchObject({ asPkChecked: 1, asPkStops: 5, asPkValues: 5, asPkLine: 1, asPkLineN: 1, asPkLineM: 5, asPkNamed: 1, asPkModel: 0, asPkAsEffort: 0, asPkLines: 1, asPkChars: 7 });
    expect(Object.keys(found).every((key) => /^asPk[A-Z]/.test(key))).toBe(true);
  });

  it("S9: without who the numbers are exactly SE1's (the callers that name no model keep their record)", () => {
    expect(pickerNumbers(picker(["Default"]), "Instant", five)).toEqual({ pkChecked: 1, pkItems: 2, pkStops: 3, pkValues: 5, pkLine: 1, pkLineN: 1, pkLineM: 3 });
  });
});

describe("gemini's effort control is no model row (card GL3)", () => {
  const AT = "2026-12-25T09:22:00Z";
  const e = (label: string, over: Partial<ReadingEntry> = {}): ReadingEntry => ({ label, description: null, path: [], state: null, ...over });
  const read = (rows: ReadingEntry[], effortLabel: string | null = "Thinking level") => {
    const reading = fromSecondReading(answer("second-gemini.google.com"));
    reading.modes = reading.modes.filter((m) => m.mode === "Chat");
    reading.modes[0]!.models = rows;
    reading.modes[0]!.effort!.label = effortLabel;
    return reading;
  };
  const PAGE = [e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen" }), e("Deeper analysis", { description: "4 Neon" })];

  it("G1: a model row labelled as the mode's effort is dropped and counted, whatever its case and spacing; the others stay", () => {
    const { catalog, dropped, droppedRows } = catalogFrom(read([...PAGE, e("Thinking level", { description: "Low" })]), AT)!;
    expect(catalog.modes[0]!.models.map((m) => m.label)).toEqual(["Auto", "Everyday help", "Deeper analysis"]);
    expect(dropped.models).toBe(1);
    expect(droppedRows.filter((d) => d.kind === "model").map((d) => [d.label, d.check])).toEqual([["Thinking level", "effort label"]]);
    const spaced = catalogFrom(read([...PAGE, e(" thinking  LEVEL ", { description: "Low" })]), AT)!;
    expect(spaced.dropped.models).toBe(1);
  });

  it("G1b: a roster kept in the last 14 days that has \"Thinking level\" as a model does not make it a lost model now (no warning, nothing standing); a model really gone still is", () => {
    const { catalog, droppedRows } = catalogFrom(read([...PAGE, e("Thinking level", { description: "Low" })]), AT)!;
    const past = (models: string[]): PastRoster => ({ at: "2026-12-24T09:00:00Z", doc: { models, tools: [], named: [] } });
    const now = new Date("2026-12-25T09:22:00Z");
    const kept = judgeRows("gemini.google.com", catalog, droppedRows, [past(["chat: Auto", "chat: Everyday help", "chat: Deeper analysis", "chat: Thinking level"])], now);
    expect(kept.doc.named).toEqual([]);
    expect(kept.fresh).toEqual([]);
    expect(rowsStanding("gemini.google.com", kept.doc)).toBeNull();
    const gone = judgeRows("gemini.google.com", catalog, droppedRows, [past(["chat: Auto", "chat: Everyday help", "chat: Deeper analysis", "chat: Thinking level", "chat: Pro"])], now);
    expect(gone.doc.named.map((n) => [n.label, n.why, n.check])).toEqual([["Pro", "lost", "not listed"]]);
  });

  it("G2: with no effort label, or another one, a row of that name is judged as before (not dropped for this)", () => {
    for (const label of [null, "Reasoning"]) {
      const { droppedRows } = catalogFrom(read([...PAGE, e("Thinking level", { description: "Low" })], label), AT)!;
      expect(droppedRows.some((d) => d.check === "effort label"), String(label)).toBe(false);
    }
  });
});
