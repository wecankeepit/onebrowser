/**
 * Cards GM2 and SO1 together (24 December 2026): a reading of Gemini refused because a model's name is known nowhere says nothing of the sign-in. Whether Gemini is signed out goes by
 * its own rule (`task` gone and the sign-in button seen), whatever becomes of the list. Model names here are made up.
 */
import { expect, it } from "vitest";
import type { BrowseOutcome } from "../src/browse/run.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { catalogFrom, type NoRow, type OpenRouterRow, type Reading, type ReadingEntry } from "../src/seats/catalog.ts";
import { SeatReader } from "../src/seats/read.ts";
import type { Sight } from "../src/seats/signed-out.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { READING_FNS, snippetsFor } from "../src/seats/snippets.ts";
import { Store } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { PICKERS, pickRead } from "./fixtures/seats/pickers.ts";

const GEM = "gemini.google.com" as const;
const NAME = "__s_test0001";
const PICKS = await Promise.all((["chat", "task"] as const).map(async (mode) => [mode, await pickRead(GEM, NAME, mode, PICKERS[GEM]({ mode, model: "Everyday help", effort: "Low" }))] as const));
const ROWS: OpenRouterRow[] = ["4 Hydrogen", "4 Neon"].map((names) => ({ site: GEM, names, openrouter: `google/${names.toLowerCase().replace(" ", "-")}` }));
const NO_ROW: NoRow[] = [{ site: GEM, names: "Auto" }];
const e = (label: string, description: string): ReadingEntry => ({ label, description, path: [], state: null });
const reading = (deeper: string, modes: string[], signInShown?: boolean): Reading => {
  const made = fromSecondReading(answer(`second-${GEM}`));
  made.modes = made.modes.filter((m) => modes.includes(m.mode));
  for (const m of made.modes) Object.assign(m, { models: [e("Auto", "Adapts to your needs"), e("Everyday help", "4 Hydrogen"), e("Deeper analysis", deeper)], tools: [] });
  return { ...made, ...(signInShown === undefined ? {} : { signInShown }) };
};

it.each([
  ["signed in, a word nobody knows: refused, and a good sighting", "Xenon", ["Chat", "Task"], undefined, false, "good"],
  ["signed out, a word nobody knows: refused, and a signed-out sighting", "Xenon", ["Chat"], true, false, "signed_out"],
  ["signed out, the names known: a signed-out sighting", "4 Neon", ["Chat"], true, false, "signed_out"],
  ["task gone, no button, a word nobody knows: refused, and nothing said of the sign-in", "Xenon", ["Chat"], false, false, null],
  ["signed in, the names known: stored, and a good sighting", "4 Neon", ["Chat", "Task"], undefined, true, "good"],
] as const)("%s", async (_name, deeper, modes, shown, ok, want) => {
  const store = new Store(":memory:");
  const readAt = "2026-12-23T09:20:00Z";
  const prior = catalogFrom(reading("4 Neon", ["Chat", "Task"]), readAt, { openrouter: ROWS, noRow: NO_ROW, levels: {} as never })!;
  expect(prior.catalog.modes.map((m) => m.id)).toEqual(["chat", "task"]);
  store.putSeatCatalog({ site: GEM, readAt, catalog: prior.catalog, dropped: prior.dropped, check: null });
  const seen: Sight[] = [];
  const said: string[] = [];
  const out = await new SeatReader({
    store,
    config: () => seatsSchema.parse({ openrouter_table: "/table.json" }),
    browse: (request) => {
      const code = snippetsFor(SITE_DRIVERS[GEM], NAME, READING_FNS);
      request.rules!.snippets!.onResult(code.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
      // As a reading goes: chat as found, task before and after its walk, and chat again at the end.
      for (const [mode, pick] of [PICKS[0]!, PICKS[1]!, PICKS[1]!, PICKS[0]!]) request.rules!.snippets!.onResult(code.pick(mode), pick, false);
      return Promise.resolve({ ok: true, failure: null, answer: reading(deeper, [...modes], shown), pages: [], actions: [], steps: 60, usage: null, modelUsage: null, webSearches: null, model: "claude-sonnet-5-5", terminalReason: "completed", permissionDenials: [] } as unknown as BrowseOutcome);
    },
    makeRunning: () => false,
    record: () => undefined,
    readTable: () => JSON.stringify({ rows: ROWS, noRow: NO_ROW }),
    snippetName: () => NAME,
    noteReading: (_site, why) => void (why && said.push(why)),
    sawSignIn: (_site, sight) => void seen.push(sight),
  }).read(GEM);
  expect(out).toMatchObject({ ok });
  if (deeper === "Xenon") expect(said.join()).toContain("a model is called Xenon now");
  expect(seen).toEqual(want === null ? [] : [want]);
});
