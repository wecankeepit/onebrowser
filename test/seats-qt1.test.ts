/**
 * Card QT1 (24 December 2026): a row a reading held and no longer does, or one that looks like a model and is not read, is named in one warning, once, and stands
 * on the dashboard until it is back or 14 days have passed. The case is gemini's of 17 and 19 December (a catalog of 7 models, then 3), which only a count said.
 */
import { describe, expect, it } from "vitest";
import { catalogFrom, type DroppedRow, type ReadingEntry, type SeatCatalog } from "../src/seats/catalog.ts";
import { judgeRows, looksLikeModel, namedWords, parseRows, rowsEvent, rowsStanding, rowsSince, rowsWarning, type PastRoster, type RosterDoc } from "../src/seats/rows.ts";
import { Store } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const e = (label: string, over: Partial<ReadingEntry> = {}): ReadingEntry => ({ label, description: null, path: [], state: null, ...over });
const GEM = "gemini.google.com" as const;
const DAY = 86_400_000;
const at = (d: string) => new Date(`2026-12-${d}T09:20:00Z`);

/** A gemini reading with the rows given for chat and task, as the second-reading fixture holds its other parts. */
function gemini(chat: ReadingEntry[], task: ReadingEntry[], tools: string[] = ["Search Google", "Create images", "Canvas"]) {
  const reading = fromSecondReading(answer("second-gemini.google.com"));
  const chatMode = reading.modes.find((m) => m.mode === "Chat")!;
  const taskMode = reading.modes.find((m) => m.mode === "Task")!;
  chatMode.models = chat;
  chatMode.tools = tools.map((t) => e(t));
  taskMode.models = task;
  taskMode.tools = [];
  return catalogFrom(reading, "2026-12-17T09:19:25Z")!;
}
// 17 December: the page as it was read (the numbers there); 19 December: the lines under two rows no longer name a model.
const SEVENTEENTH = gemini(
  [e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen" }), e("Deeper analysis", { description: "4 Neon" }), e("Code & complex work", { description: "4 Carbon", state: "locked" })],
  [e("Everyday help", { description: "4 Hydrogen" }), e("Deeper analysis", { description: "4 Neon" }), e("Code & complex work", { description: "4 Carbon", state: "locked" })],
);
const NINETEENTH = gemini(
  [e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen" }), e("Deeper analysis", { description: "Our deepest thinking" }), e("Code & complex work", { description: "Built for code" })],
  [e("Everyday help", { description: "4 Hydrogen" }), e("Deeper analysis", { description: "Our deepest thinking" }), e("Code & complex work", { description: "Built for code" })],
);
const rosterAt = (c: { catalog: SeatCatalog; droppedRows: DroppedRow[] }, history: PastRoster[], when: Date) => judgeRows(GEM, c.catalog, c.droppedRows, history, when);

describe("gemini's 17 and 19 December (the case)", () => {
  it("the 17 December reading names nothing (it is the first); the 19th gives exactly one warning naming Deeper analysis and Code & complex work", () => {
    const first = rosterAt(SEVENTEENTH, [], at("17"));
    expect(first.fresh).toEqual([]);
    expect(first.doc.models).toHaveLength(7);
    const second = rosterAt(NINETEENTH, [{ at: at("17").toISOString(), doc: first.doc }], at("19"));
    expect(second.doc.models).toHaveLength(3);
    expect(rowsWarning(GEM, second.fresh)).toBe(`${GEM}: 'Deeper analysis' in chat and task is no longer read (name line); 'Code & complex work' in chat and task is no longer read (name line)`);
    expect(rowsStanding(GEM, second.doc)).toMatch(/^gemini\.google\.com: 'Deeper analysis' in chat and task is no longer read \(name line\); 'Code & complex work'.*a changed row is not used until someone has looked$/);
  });

  it("said once: the readings of the 20th to the 22nd name the same rows and warn of none; they stand", () => {
    const first = rosterAt(SEVENTEENTH, [], at("17"));
    let past: PastRoster[] = [{ at: at("17").toISOString(), doc: first.doc }];
    for (const day of ["19", "20", "21", "22"]) {
      const r = rosterAt(NINETEENTH, past, at(day));
      expect(r.fresh.length > 0, day).toBe(day === "19");
      expect(r.doc.named.map((n) => n.label).sort(), day).toEqual(["Code & complex work", "Code & complex work", "Deeper analysis", "Deeper analysis"]);
      past = [{ at: at(day).toISOString(), doc: r.doc }, ...past];
    }
  });

  it("stands until the row is back, and ends 14 days after the last reading that held it", () => {
    const first = rosterAt(SEVENTEENTH, [], at("17"));
    const gone = rosterAt(NINETEENTH, [{ at: at("17").toISOString(), doc: first.doc }], at("19"));
    // Back: nothing is named, and nothing is said.
    const back = rosterAt(SEVENTEENTH, [{ at: at("19").toISOString(), doc: gone.doc }, { at: at("17").toISOString(), doc: first.doc }], at("20"));
    expect(back.doc.named).toEqual([]);
    expect(back.fresh).toEqual([]);
    expect(rowsStanding(GEM, back.doc)).toBeNull();
    // 14 days on: the 17th is no longer in the history the reader asks for (`rowsSince`), so the rows are not named; the readings in between have none of them.
    expect(rowsSince(at("31"))).toBe("2026-12-17T09:20:00.000Z");
    const late = rosterAt(NINETEENTH, [{ at: at("30").toISOString(), doc: gone.doc }], at("31"));
    // Nothing is gone from them any more; what the reading still does not read is named as that (still dropped by the line), and is not said again.
    expect(late.doc.named.every((n) => n.why === "unread")).toBe(true);
    expect(late.fresh).toEqual([]);
  });
});

describe("what is not said", () => {
  const base: RosterDoc = { models: ["chat: Auto", "chat: Everyday help"], tools: ["chat: Search Google", "chat: Canvas"], named: [] };
  const past = (doc: RosterDoc, d = "17"): PastRoster => ({ at: at(d).toISOString(), doc });

  it("order alone and notes: the same rows in another order, or a changed note, say nothing", () => {
    const c = gemini([e("Everyday help", { description: "4 Hydrogen" }), e("Auto", { description: "Adapts to your needs" })], [], ["Canvas", "Search Google"]);
    expect(judgeRows(GEM, c.catalog, c.droppedRows, [past({ ...base, models: ["chat: Auto", "chat: Everyday help"] })], at("19")).fresh).toEqual([]);
  });

  it("a tool counts as gone only after two readings without it; a retry hours later is not the second", () => {
    const c = gemini([e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen" })], [], ["Search Google"]);
    // First reading without Canvas: not yet.
    expect(judgeRows(GEM, c.catalog, c.droppedRows, [past(base, "19")], at("20")).fresh).toEqual([]);
    // A retry two hours later is the same reading.
    expect(judgeRows(GEM, c.catalog, c.droppedRows, [{ at: new Date(at("20").getTime() - 2 * 3_600_000).toISOString(), doc: { ...base, tools: ["chat: Search Google"] } }, past(base, "19")], at("20")).fresh).toEqual([]);
    // Without it in the reading before too: gone, once.
    const next = judgeRows(GEM, c.catalog, c.droppedRows, [{ at: at("20").toISOString(), doc: { ...base, tools: ["chat: Search Google"] } }, past(base, "19")], at("21"));
    expect(next.fresh.map((n) => [n.kind, n.label, n.check])).toEqual([["tool", "Canvas", "not listed"]]);
    expect(namedWords(next.fresh)).toBe("'Canvas' in chat is gone (not listed in the last two readings)");
  });

  it("a tool or a model the table leaves out on purpose was never in the roster, so it is never gone; a tool dropped by the table is no model", () => {
    const c = gemini([e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen" })], [], ["Search Google", "Canvas", "Personal Intelligence", "Some Tool"]);
    const r = judgeRows(GEM, c.catalog, c.droppedRows, [past(base, "19")], at("20"));
    expect(c.droppedRows.some((d) => d.kind === "tool")).toBe(true);
    expect(r.fresh).toEqual([]);
  });
});

describe("a row that looks like a model and was never kept", () => {
  const dropped = (label: string, check: string, kind: "model" | "tool" = "model"): DroppedRow => ({ kind, mode: "chat", label, check });
  it("claude.ai: a new family or a suffix; chatgpt.com: a new shape of name. Not 'Older models', not a submenu, not a repeat, not a tool", () => {
    expect(looksLikeModel("claude.ai", dropped("Mythos 5", "label shape"))).toBe(true);
    expect(looksLikeModel("claude.ai", dropped("Opus 5.6 Extended", "label shape"))).toBe(true);
    expect(looksLikeModel("chatgpt.com", dropped("GPT-6 Luna Pro", "label shape"))).toBe(true);
    expect(looksLikeModel("chatgpt.com", dropped("Older models", "label shape"))).toBe(false);
    expect(looksLikeModel("chatgpt.com", dropped("GPT-6", "submenu"))).toBe(false);
    expect(looksLikeModel("chatgpt.com", dropped("GPT-6", "duplicate"))).toBe(false);
    expect(looksLikeModel("claude.ai", dropped("#41", "label shape"))).toBe(false);
    expect(looksLikeModel("claude.ai", dropped("Mythos 5", "not in the table", "tool"))).toBe(false);
    // Gemini's labels are tasks: any row whose line named no model.
    expect(looksLikeModel(GEM, dropped("Sorting hat", "name line"))).toBe(true);
    expect(looksLikeModel(GEM, dropped("Bad Label", "label shape"))).toBe(false);
  });
  it("is named while the reading has it, once, with the check, though it was never in the catalog", () => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    const chat = reading.modes.find((m) => m.mode === "Claude" || m.mode === "Chat")!;
    chat.models = [...chat.models, e("Mythos 5", { description: null })];
    const made = catalogFrom(reading, "2026-12-24T09:20:00Z")!;
    expect(made.droppedRows.map((d) => [d.label, d.check])).toContainEqual(["Mythos 5", "label shape"]);
    const one = judgeRows("claude.ai", made.catalog, made.droppedRows, [], at("24"));
    expect(one.fresh.map((n) => [n.label, n.why])).toEqual([["Mythos 5", "unread"]]);
    expect(rowsWarning("claude.ai", one.fresh)).toBe("claude.ai: 'Mythos 5' in chat looks like a model and is not read (label shape)");
    const two = judgeRows("claude.ai", made.catalog, made.droppedRows, [{ at: at("24").toISOString(), doc: one.doc }], at("25"));
    expect(two.fresh).toEqual([]);
    expect(two.doc.named).toHaveLength(1);
    expect(JSON.stringify(one.doc)).not.toMatch(/https?:|@/);
  });
});

describe("the roster events: the memory between readings", () => {
  it("round-trips through the event's words; words of another site or a damaged one read as none", () => {
    const doc: RosterDoc = { models: ["chat: Auto"], tools: [], named: [{ mode: "chat", kind: "model", label: "Deeper analysis", check: "name line", why: "lost" }] };
    expect(parseRows(GEM, rowsEvent(GEM, doc))).toEqual(doc);
    expect(parseRows("claude.ai", rowsEvent(GEM, doc))).toBeNull();
    expect(parseRows(GEM, `${GEM}: rows {"models":1}`)).toBeNull();
    expect(parseRows(GEM, `${GEM}: rows not json`)).toBeNull();
  });
  it("the store gives a site's rosters of the last 14 days, newest first, and no other site's", () => {
    const store = new Store(":memory:");
    const doc = (n: string): RosterDoc => ({ models: [`chat: ${n}`], tools: [], named: [] });
    for (const [site, n, d] of [[GEM, "A", 1], [GEM, "B", 5], ["claude.ai", "C", 5], [GEM, "D", 20]] as const) store.appendEvent({ at: new Date(Date.parse("2026-12-24T00:00:00Z") - d * DAY).toISOString(), level: "info", type: "seat.rows", msg: rowsEvent(site, doc(n)) });
    const got = store.eventsOfType("seat.rows", { since: rowsSince(new Date("2026-12-24T00:00:00Z")), like: `${GEM}: rows %` });
    expect(got.map((g) => parseRows(GEM, g.msg)!.models[0])).toEqual(["chat: A", "chat: B"]);
  });
});
