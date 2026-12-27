/**
 * Card GM2 (24 December 2026): a word alone under a gemini label is a model's name only where it is known as one: the owner's rows file has it with a number ("4 Neon"), or the
 * stored catalog has it. Any other is no model and is named in the reading's event; where it stands at a model the stored catalog holds, that catalog and its levels stay, and the
 * reason (on the dashboard, and in the notice of the third day) says the word, so that the missing row is known. Model names here are made up where no page showed them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { Failing } from "../src/failing/index.ts";
import { plainWhy } from "../src/failing/names.ts";
import { Registry } from "../src/registry/index.ts";
import { takeCarried } from "../src/seats/carried.ts";
import { catalogFrom, type LevelTable, type NoRow, type OpenRouterRow, type Reading, type ReadingEntry, type SeatCatalog } from "../src/seats/catalog.ts";
import { readModes, SeatReader, worseThan, type SeatReaderDeps } from "../src/seats/read.ts";
import { looksLikeModel } from "../src/seats/rows.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { READING_FNS, snippetsFor } from "../src/seats/snippets.ts";
import { Store } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { PICKERS, pickRead } from "./fixtures/seats/pickers.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const GEM = "gemini.google.com" as const;
const AT = "2026-12-24T09:20:00Z";
const e = (label: string, description: string | null, state: string | null = null): ReadingEntry => ({ label, description, path: [], state });
const reading = (rows: ReadingEntry[], modes: string[] = ["Chat"]): Reading => {
  const made = fromSecondReading(answer(`second-${GEM}`));
  made.modes = made.modes.filter((m) => modes.includes(m.mode));
  for (const m of made.modes) Object.assign(m, { models: rows, tools: [] });
  return made;
};
const page = (deeper: string, locked = "Carbon"): ReadingEntry[] => [e("Auto", "Adapts to your needs"), e("Everyday help", "4 Hydrogen"), e("Deeper analysis", deeper), e("Code & complex work", locked, "locked")];
// The owner's rows for gemini, as both machines' files had them on 24 December.
const ROWS: OpenRouterRow[] = ["3.5 Flash-Lite", "3.8 Flash", "4 Hydrogen", "4 Neon", "4 Argon", "4 Carbon"].map((names) => ({ site: GEM, names, openrouter: `google/${names.toLowerCase().replaceAll(" ", "-")}` }));
const NO_ROW: NoRow[] = [{ site: GEM, names: "3.1 Pro" }, { site: GEM, names: "Auto" }];
const LEVELS: LevelTable = { [GEM]: { 1: { mode: "chat", modelLabel: "Everyday help", effort: null }, 3: { mode: "chat", modelLabel: "Deeper analysis", effort: null } } } as never;
const FILE = { openrouter: ROWS, noRow: NO_ROW, levels: LEVELS };
const namesOf = (c: SeatCatalog) => c.modes.find((m) => m.id === "chat")!.models.map((m) => [m.label, m.names]);
const nameOf = (c: SeatCatalog, label = "Deeper analysis") => c.modes.find((m) => m.id === "chat")!.models.find((m) => m.label === label)?.names;

describe("a word with no number", () => {
  it("is a model's name where the file has it with one, whatever is stored: linuxbox's catalog never had the row", () => {
    expect(namesOf(catalogFrom(reading(page("Neon")), AT, FILE)!.catalog)).toEqual([["Auto", null], ["Everyday help", "4 Hydrogen"], ["Deeper analysis", "Neon"], ["Code & complex work", "Carbon"]]);
    const linuxbox = catalogFrom(reading(page("4 Neon").slice(0, 2)), AT, FILE)!.catalog;
    expect(nameOf(catalogFrom(reading(page("Neon")), AT, { ...FILE, prior: linuxbox })!.catalog)).toBe("Neon");
  });

  it("is one where only the stored catalog has it, with a number, and then bare on every later reading", () => {
    let prior = catalogFrom(reading(page("5 Xenon")), AT, FILE)!.catalog;
    for (let day = 0; day < 3; day++) {
      prior = catalogFrom(reading(page("Xenon")), AT, { ...FILE, prior })!.catalog;
      expect(nameOf(prior)).toBe("Xenon");
      expect(prior.levels[3]).toMatchObject({ modelLabel: "Deeper analysis" });
    }
  });

  it("is none where neither knows it, though it looks like one: the row is dropped by its own check, with the word", () => {
    const made = catalogFrom(reading(page("Xenon")), AT, FILE)!;
    expect(nameOf(made.catalog)).toBeUndefined();
    expect(made.droppedRows).toEqual([{ kind: "model", mode: "chat", label: "Deeper analysis", check: "unknown name", word: "Xenon" }]);
    const long = `X${"e".repeat(40)}`;
    expect(catalogFrom(reading(page(long)), AT, FILE)!.droppedRows[0]!.word).toBe("#41");
  });

  it.each(["Thinking", "Reasoning", "Latest", "Legacy", "Popular", "Limit", "Off", "Loading"])("%s, a word that read as a name before this card, is none", (word) => {
    const made = catalogFrom(reading([...page("Neon"), e("Another row", word)]), AT, FILE)!;
    expect(namesOf(made.catalog).map(([label]) => label)).toEqual(["Auto", "Everyday help", "Deeper analysis", "Code & complex work"]);
    expect(made.droppedRows).toEqual([{ kind: "model", mode: "chat", label: "Another row", check: "unknown name", word }]);
  });

  it("Auto stays the entry that names no model, with its row in noRow and without: that row makes no family", () => {
    for (const noRow of [NO_ROW, []]) {
      const made = catalogFrom(reading([...page("Neon"), e("Another row", "Auto")]), AT, { ...FILE, noRow })!;
      expect(namesOf(made.catalog)[0]).toEqual(["Auto", null]);
      expect(made.droppedRows).toEqual([{ kind: "model", mode: "chat", label: "Another row", check: "name line" }]);
    }
    // Nor does any other row with no number in it, and "3.1 Pro" makes no "Pro": that word is a badge.
    expect(catalogFrom(reading(page("Xenon")), AT, { ...FILE, noRow: [{ site: GEM, names: "Xenon" }] })!.droppedRows[0]!.check).toBe("unknown name");
    expect(catalogFrom(reading(page("Pro")), AT, FILE)!.droppedRows[0]!.check).toBe("name line");
  });

  it("a row of another site's makes none known here", () => {
    const other = ROWS.map((r) => ({ ...r, site: "claude.ai" as const }));
    expect(catalogFrom(reading(page("Neon")), AT, { ...FILE, openrouter: other })!.droppedRows.map((d) => [d.label, d.word])).toEqual([["Deeper analysis", "Neon"], ["Code & complex work", "Carbon"]]);
  });
});

describe("a really new family without a number", () => {
  const stored = catalogFrom(reading(page("4 Neon"), ["Chat", "Task"]), AT, FILE)!.catalog;
  const against = (rows: ReadingEntry[], prior: SeatCatalog | null = stored) => {
    const made = catalogFrom(reading(rows, ["Chat", "Task"]), AT, { ...FILE, prior })!;
    return worseThan(prior, made.catalog, made.dropped, made.droppedRows);
  };

  it("at a model the stored catalog holds makes the reading worse, once for both modes, with the word", () => {
    expect(against(page("Xenon"))).toBe("a model is called Xenon now (Deeper analysis in chat and task), which no row of the file of model names has");
    // The dashboard's and the notice's words keep it whole.
    expect(plainWhy(against(page("Xenon")))).toBe(against(page("Xenon")));
  });

  it("does not at a locked one, at a row that was not stored, or with nothing stored", () => {
    expect(against(page("Neon", "Xenon"))).toBeNull();
    expect(against([...page("Neon"), e("Another row", "Xenon")])).toBeNull();
    // Such a row is still said as one that looks like a model and is not read (card QT1).
    expect(looksLikeModel(GEM, { kind: "model", mode: "chat", label: "Another row", check: "unknown name", word: "Xenon" })).toBe(true);
    expect(against(page("Xenon"), null)).toBeNull();
  });
});

const NAME = "__s_test0001";
const PICK = await pickRead(GEM, NAME, "chat", PICKERS[GEM]({ mode: "chat", model: "Everyday help", effort: "Low" }));
const outcome = (made: Reading): BrowseOutcome => ({ ok: true, failure: null, answer: made, pages: [], actions: [], steps: 60, usage: null, modelUsage: null, webSearches: null, model: "claude-sonnet-5-5", terminalReason: "completed", permissionDenials: [] }) as never;

const SEATS = seatsSchema.parse({ openrouter_table: "/table.json", scheduled_readings: true, read_every_days: 1, levels: { [GEM]: { "1": { mode: "chat", model_label: "Everyday help" }, "3": { mode: "chat", model_label: "Deeper analysis" } } } });
afterEach(() => vi.useRealTimers());

function reader(registry: Registry, rows: () => ReadingEntry[], notes: (string | null)[]) {
  const deps: SeatReaderDeps = {
    store: registry.store,
    config: () => SEATS,
    browse: (request: BrowseRequest) => {
      const code = snippetsFor(SITE_DRIVERS[GEM], NAME, READING_FNS);
      request.rules!.snippets!.onResult(code.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
      for (let i = 0; i < 2; i++) request.rules!.snippets!.onResult(code.pick("chat"), PICK, false);
      return Promise.resolve(outcome(reading(rows())));
    },
    makeRunning: () => false,
    record: (event) => void registry.record(event),
    now: () => new Date(),
    readTable: () => JSON.stringify({ rows: ROWS, noRow: NO_ROW }),
    snippetName: () => NAME,
    noteReading: (_site, why) => void notes.push(why),
  } as SeatReaderDeps;
  expect(readModes(GEM).map((m) => m.id)).toContain("chat");
  return () => new SeatReader(deps).read(GEM);
}

it("day by day: the good catalog and its levels stay while the page shows a word nobody knows; the dashboard and the third day's notice name it; a row in the file ends it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.parse(AT);
  vi.setSystemTime(start);
  const config = { ...parseConfig(yaml(baseConfig() as never)), seats: SEATS } as ResolvedConfig;
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const { store } = registry;
  const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: start - 9 * 86_400_000 });
  registry.failing = failing;
  const notes: (string | null)[] = [];
  let rows = page("4 Neon");
  const read = reader(registry, () => rows, notes);
  expect(await read()).toMatchObject({ ok: true });
  const good = store.seatCatalog(GEM)!;
  expect(Object.keys(good.catalog.levels)).toEqual(["1", "3"]);
  const SAID = "a model is called Xenon now (Deeper analysis in chat), which no row of the file of model names has";
  const list = () => failing.items.filter((i) => i.kind === "seat-reading").map((i) => [i.name, i.why]);
  rows = page("Xenon");
  for (let day = 1; day <= 4; day++) {
    vi.setSystemTime(start + day * 86_400_000);
    expect(await read()).toMatchObject({ ok: false, why: SAID });
    expect(store.seatCatalog(GEM)).toMatchObject({ readAt: good.readAt, catalog: { levels: good.catalog.levels } });
    failing.look(Date.now());
    if (day === 1) expect(list()).toEqual([]);
  }
  expect(notes.at(-1)).toBe(SAID);
  expect(list()).toEqual([[GEM, SAID]]);
  // The latest of a refused and a failed one is the reason.
  vi.setSystemTime(Date.now() + 1000);
  registry.record({ level: "warn", type: "seat.read_failed", msg: `${GEM}: the reading did not reach the home` });
  failing.look(Date.now());
  expect(list()).toEqual([[GEM, "the reading did not reach the home"]]);
  vi.setSystemTime(Date.now() + 1000);
  await read();
  failing.look(Date.now());
  expect(list()).toEqual([[GEM, SAID]]);
  rows = [...page("Neon"), e("Another row", "Xenon")];
  vi.setSystemTime(start + 5 * 86_400_000);
  expect(await read()).toMatchObject({ ok: true });
  expect(nameOf(store.seatCatalog(GEM)!.catalog)).toBe("Neon");
  failing.look(Date.now());
  expect([notes.at(-1), list()]).toEqual([null, []]);
  expect(store.newestEvent("seat.read", { since: AT })!.msg).toContain('model "Another row" in chat (unknown name "Xenon")');
  // Not in the file, read with its number once: known from the stored catalog.
  for (const name of ["5 Xenon", "Xenon", "Xenon"]) {
    rows = page(name);
    vi.setSystemTime(Date.now() + 86_400_000);
    expect(await read()).toMatchObject({ ok: true });
    expect(nameOf(store.seatCatalog(GEM)!.catalog)).toBe(name);
  }
  registry.store.close();
});

it("the other machine's catalog with a bare name is taken where this one's file knows it, and not where it doesn't", () => {
  const mine = { site: GEM, readAt: AT, catalog: catalogFrom(reading(page("4 Neon").slice(0, 2)), AT, FILE)!.catalog, dropped: {}, check: null } as never;
  const later = "2026-12-24T12:20:00.000Z";
  const theirs = (word: string) => ({ by: "mini", readAt: later, catalog: JSON.stringify(catalogFrom(reading(page(word)), later, { ...FILE, openrouter: [...ROWS, { site: GEM, names: "5 Xenon", openrouter: "google/xenon-5" }] })!.catalog) });
  const take = (word: string) => takeCarried(mine, theirs(word), "linuxbox", Date.parse(later) + 1000, { rows: ROWS, noRow: NO_ROW, levels: LEVELS });
  expect(nameOf((take("Neon") as { catalog: SeatCatalog }).catalog)).toBe("Neon");
  expect(take("Xenon")).toEqual({ why: "it holds something this machine's own table does not" });
});
