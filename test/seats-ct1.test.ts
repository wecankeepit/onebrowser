/**
 * Card CT1 (24 December 2026, contract multi-node §14.4): a web seat's newest good catalog goes with the readings job. The case is gemini's "Deeper analysis", read on
 * the mini on 24 December, while linuxbox's own catalog of the 19th lacks it, so levels 3 to 5 didn't hold there after a take-over.
 */
import { describe, expect, it } from "vitest";
import { catalogSites } from "../src/consumers/googlong/seat.ts";
import { seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { checkState } from "../src/holds/job-state.ts";
import { SeatsReadingGate, shownByCatalog } from "../src/holds/seats-reading-job.ts";
import { CARRIED_AHEAD_MS, CARRIED_MAX_BYTES, carriedOf, takeCarried } from "../src/seats/carried.ts";
import { catalogFrom, levelFailures, withRefusing, type LevelTable, type ReadingEntry, type SeatCatalog, type SeatSite } from "../src/seats/catalog.ts";
import { drivable } from "../src/seats/read.ts";
import { Store, type SeatCheck } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const GEM = "gemini.google.com" as const;
const NOW = Date.parse("2026-12-24T18:00:00Z");
const e = (label: string, description: string | null = null, state: string | null = null): ReadingEntry => ({ label, description, path: [], state });
const FULL = [e("Auto", "Adapts to your needs"), e("Everyday help", "4 Hydrogen"), e("Deeper analysis", "4 Neon"), e("Code & complex work", "4 Carbon", "locked")];
const SHORT = FULL.slice(0, 2);
const LEVELS: LevelTable = {
  [GEM]: { 1: { mode: "chat", modelLabel: "Everyday help", effort: null }, 3: { mode: "chat", modelLabel: "Deeper analysis", effort: null }, 4: { mode: "chat", modelLabel: "Deeper analysis", effort: null }, 5: { mode: "chat", modelLabel: "Deeper analysis", effort: null } },
};
const FOUND: SeatCheck = { box: true, send: true, modelButton: true, temporaryOn: false };

function gemini(readAt: string, models: ReadingEntry[], change: (r: ReturnType<typeof fromSecondReading>) => void = () => undefined) {
  const reading = fromSecondReading(answer("second-gemini.google.com"));
  for (const m of reading.modes) m.models = models;
  change(reading);
  return catalogFrom(reading, readAt, { levels: LEVELS })!;
}
const other = (site: SeatSite, readAt: string) => catalogFrom(fromSecondReading(answer(`second-${site}`)), readAt)!;

function machine(name: string) {
  const store = new Store(":memory:");
  const events: { level: string; type: string; msg: string }[] = [];
  const stored: string[] = [];
  let holdsJob = true;
  const config = { holds: { enabled: true, identities: ["job-seats-reading"] }, seats: { read_every_days: 1 } } as never;
  const gate = new SeatsReadingGate({ node: "mini", config: () => config, gate: () => (holdsJob ? null : "held elsewhere"), holds: () => ({ usable: () => true }), catalogReadAt: (s) => shownByCatalog(store.seatCatalog(s)), pageDiffers: (s) => store.seatCatalog(s)?.taken?.differsAt !== undefined, now: () => NOW });
  const job = seatsReadingAdapter({ store, gate, carry: { node: () => name, store, tables: () => ({ levels: LEVELS }), onStored: (s) => stored.push(s.site), record: (x) => void events.push(x), now: () => NOW } });
  const before = seatsReadingAdapter({ store, gate });
  const put = (made: { catalog: SeatCatalog; dropped: never } | ReturnType<typeof gemini>, check: SeatCheck | null = FOUND) => store.putSeatCatalog({ site: made.catalog.site, readAt: made.catalog.readAt!, catalog: made.catalog, dropped: made.dropped, check });
  return { name, store, events, stored, gate, job, before, put, setJob: (v: boolean) => void (holdsJob = v), gem: () => store.seatCatalog(GEM)! };
}
/** The state as Firestore gives it back: a copy, by its rules. */
const over = (state: Record<string, unknown>) => (expect(checkState(state)).toBeNull(), JSON.parse(JSON.stringify(state)) as Record<string, unknown>);
const labels = (c: SeatCatalog, mode = "chat") => c.modes.find((m) => m.id === mode)?.models.map((m) => m.label);
const failing = (c: SeatCatalog) => levelFailures(c, LEVELS[GEM]).map((f) => f.level);

function pair() {
  const mini = machine("mini");
  const linuxbox = machine("linuxbox");
  mini.put(gemini("2026-12-24T14:00:00.000Z", FULL));
  linuxbox.put(gemini("2026-12-19T09:20:00.000Z", SHORT));
  return { mini, linuxbox };
}
const handOver = (from: ReturnType<typeof machine>, to: ReturnType<typeof machine>) => to.job.import(over(from.job.export()), { node: from.name, updatedAt: NOW });

describe("the newest catalog goes with the job", () => {
  it("Deeper analysis read on the mini: linuxbox, with its older catalog, then holds levels 3 to 5; its own reading and proof stay", () => {
    const { mini, linuxbox } = pair();
    expect([labels(linuxbox.gem().catalog), failing(linuxbox.gem().catalog)]).toEqual([["Auto", "Everyday help"], [3, 4, 5]]);
    expect(handOver(mini, linuxbox).words).toBe("");
    const now = linuxbox.gem();
    expect([labels(now.catalog), failing(now.catalog), Object.keys(now.catalog.levels)]).toEqual([["Auto", "Everyday help", "Deeper analysis", "Code & complex work"], [], ["1", "3", "4", "5"]]);
    expect(now.catalog.modes).toEqual(mini.gem().catalog.modes);
    expect(now).toMatchObject({ readAt: "2026-12-19T09:20:00.000Z", check: FOUND, taken: { by: "mini", readAt: "2026-12-24T14:00:00.000Z" } });
    expect(linuxbox.store.seatControlsFoundAt(GEM)).toBe("2026-12-19T09:20:00.000Z");
    // The levels are judged again and the published copy written; one line, no warning, nothing of rows.
    expect(linuxbox.stored).toEqual([GEM]);
    expect(linuxbox.events).toEqual([{ level: "info", type: "seat.catalog_taken", msg: `${GEM}: works from the catalog mini read 2026-12-24T14:00:00.000Z` }]);
    expect(catalogSites([now], true, null).find((s) => s.site === GEM)).toMatchObject({ readAt: "2026-12-24T14:00:00.000Z", drivable: true });
  });

  it("is passed on unchanged with where and when it was read, and not taken twice; an own later reading replaces it", () => {
    const { mini, linuxbox } = pair();
    handOver(mini, linuxbox);
    const out = linuxbox.job.export()["catalogs"];
    expect(out).toEqual(mini.job.export()["catalogs"]);
    // A restart reads its own state again, and the mini its own catalog back: nothing changes.
    handOver(linuxbox, linuxbox);
    handOver(linuxbox, mini);
    expect([linuxbox.events.length, mini.events.length, mini.gem().taken]).toEqual([1, 0, undefined]);
    linuxbox.put(gemini("2026-12-24T17:00:00.000Z", SHORT));
    expect(linuxbox.gem().taken).toBeUndefined();
    expect((linuxbox.job.export()["catalogs"] as Record<string, { by: string }>)[GEM]!.by).toBe("linuxbox");
  });

  it("chatgpt.com, never read on linuxbox, is not taken and stays closed", () => {
    const { mini, linuxbox } = pair();
    mini.put(other("chatgpt.com", "2026-12-24T14:00:00.000Z"));
    handOver(mini, linuxbox);
    expect([linuxbox.store.seatCatalog("chatgpt.com"), drivable(linuxbox.store.seatCatalog("chatgpt.com"))]).toEqual([null, false]);
    expect(linuxbox.store.seatControlsFoundAt("chatgpt.com")).toBeNull();
    expect(catalogSites(linuxbox.store.seatCatalogs(), true, null).find((s) => s.site === "chatgpt.com")).toMatchObject({ readAt: null, drivable: false, catalog: null });
  });

  it("does not open a seat whose own reading found no controls, nor a mode marked so, nor one this machine has never read", () => {
    const { mini, linuxbox } = pair();
    linuxbox.put(gemini("2026-12-19T09:20:00.000Z", SHORT), { box: false, send: false, modelButton: false, temporaryOn: false });
    handOver(mini, linuxbox);
    expect([linuxbox.gem().taken?.by, drivable(linuxbox.gem())]).toEqual(["mini", false]);
    const marked = machine("linuxbox");
    const own = gemini("2026-12-19T09:20:00.000Z", SHORT);
    marked.put({ ...own, catalog: withRefusing(own.catalog, "chat", { kind: "not_drivable" }) });
    handOver(mini, marked);
    expect([labels(marked.gem().catalog)?.length, drivable(marked.gem(), "chat"), drivable(marked.gem(), "task")]).toEqual([4, false, true]);
    const one = machine("linuxbox");
    one.put(gemini("2026-12-19T09:20:00.000Z", SHORT, (r) => void (r.modes = r.modes.filter((m) => m.mode === "Chat"))));
    handOver(mini, one);
    expect([one.gem().catalog.modes.map((m) => m.id), drivable(one.gem(), "task")]).toEqual([["chat"], false]);
  });
});

describe("what is not taken: the catalog in use stays, and the state's line says why without a label", () => {
  const refused = (made: ReturnType<typeof gemini>, change: (entry: Record<string, unknown>) => void = () => undefined) => {
    const linuxbox = machine("linuxbox");
    linuxbox.put(gemini("2026-12-19T09:20:00.000Z", SHORT));
    const entry = { ...carriedOf({ site: GEM, readAt: made.catalog.readAt!, catalog: made.catalog, dropped: made.dropped, check: FOUND }, "mini") } as Record<string, unknown>;
    change(entry);
    const before = linuxbox.gem();
    const { applied, words } = linuxbox.job.import({ read: {}, catalogs: { [GEM]: entry } }, { node: "mini", updatedAt: NOW });
    expect([linuxbox.gem(), applied, linuxbox.stored, linuxbox.events]).toEqual([before, 0, [], []]);
    expect(words).not.toMatch(/Deeper|Everyday/);
    return words;
  };
  const wire = (entry: Record<string, unknown>, change: (c: any) => void) => {
    const c = JSON.parse(entry["catalog"] as string);
    change(c);
    entry["catalog"] = JSON.stringify(c);
  };
  const LATE = "2026-12-24T14:00:00.000Z";

  it("another plan word, a mode fewer, a mode emptied, an older one", () => {
    expect(refused(gemini(LATE, FULL), (x) => wire(x, (c) => (c.plan = c.plan === "Ultra" ? "Pro" : "Ultra")))).toBe(`${GEM}'s catalog not taken: it is of another plan`);
    expect(refused(gemini(LATE, FULL, (r) => void (r.modes = r.modes.filter((m) => m.mode === "Chat"))))).toMatch(/not taken: it lacks task, which the stored catalog holds/);
    expect(refused(gemini(LATE, []))).toMatch(/not taken: it holds no models in chat/);
    expect(refused(gemini("2026-12-18T09:20:00.000Z", FULL))).toBe("");
  });
  it("a clock ahead: five minutes are allowed, more is not", () => {
    const ahead = (ms: number) => (x: Record<string, unknown>) => void (x["readAt"] = new Date(NOW + ms).toISOString());
    expect(refused(gemini(LATE, FULL), ahead(CARRIED_AHEAD_MS + 1000))).toMatch(/its time is ahead of this machine's clock/);
    const own = gemini("2026-12-19T09:20:00.000Z", SHORT);
    const entry = { ...carriedOf({ site: GEM, readAt: LATE, catalog: gemini(LATE, FULL).catalog, dropped: own.dropped, check: FOUND }, "mini") } as Record<string, unknown>;
    ahead(CARRIED_AHEAD_MS)(entry);
    expect(takeCarried({ site: GEM, readAt: own.catalog.readAt!, catalog: own.catalog, dropped: own.dropped, check: FOUND }, entry, "linuxbox", NOW, {})).toHaveProperty("taken");
  });
  it("a label, a tool, an effort word or a name this machine's table does not hold; a broken text", () => {
    const strange = /this machine's own table does not/;
    expect(refused(gemini(LATE, FULL), (x) => wire(x, (c) => (c.modes[0].models[1].label = "someone@example.com")))).toMatch(strange);
    expect(refused(gemini(LATE, FULL), (x) => wire(x, (c) => (c.modes[0].models[1].names = "Our deepest thinking")))).toMatch(strange);
    expect(refused(gemini(LATE, FULL), (x) => wire(x, (c) => c.modes[0].tools.push({ label: "My private tool" })))).toMatch(strange);
    expect(refused(gemini(LATE, FULL), (x) => wire(x, (c) => (c.modes[0].effort = { label: null, kind: "effort", values: ["see someone@example.com"], positions: null, notes: {} })))).toMatch(strange);
    expect(refused(gemini(LATE, FULL), (x) => void (x["catalog"] = "{"))).toMatch(/could not be read/);
  });
  it("one over 32 KB is neither written, which is said once, nor taken", () => {
    const mini = machine("mini");
    const big = gemini("2026-12-24T14:00:00.000Z", FULL);
    big.catalog.modes[0]!.models = Array.from({ length: 600 }, (_, i) => ({ ...big.catalog.modes[0]!.models[1]!, label: `Everyday help ${i}` }));
    mini.put(big);
    expect([mini.job.export(), mini.job.export()].map((s) => "catalogs" in s)).toEqual([false, false]);
    expect(mini.events).toMatchObject([{ level: "warn", type: "seat.catalog_kept", msg: expect.stringMatching(/larger than 32 KB/) }]);
    expect(refused(gemini(LATE, FULL), (x) => void (x["catalog"] = " ".repeat(CARRIED_MAX_BYTES + 1)))).toMatch(/too large/);
  });
});

describe("an older build", () => {
  it("passes over `catalogs` and writes the state without it; the next holder goes on with its own", () => {
    const { mini, linuxbox } = pair();
    const own = linuxbox.gem();
    // linuxbox runs the build before: it reads the times, and nothing else changes.
    linuxbox.before.import(over(mini.job.export()), { node: "mini", updatedAt: NOW });
    expect([linuxbox.gem(), linuxbox.gate.marks().get(GEM)]).toEqual([own, "2026-12-24T14:00:00.000Z"]);
    const state = over(linuxbox.before.export());
    expect(Object.keys(state)).toEqual(["read"]);
    // Its own reading over a catalog the newer build took leaves the note in the column; it no longer counts.
    const back = pair();
    handOver(back.mini, back.linuxbox);
    const note = back.linuxbox.gem().taken!;
    back.linuxbox.put(gemini("2026-12-24T17:00:00.000Z", SHORT));
    back.linuxbox.store.takeSeatCatalog(GEM, back.linuxbox.gem().catalog, note);
    expect(back.linuxbox.gem().taken).toBeUndefined();
    const mine = mini.gem();
    expect(mini.job.import(state, { node: "linuxbox", updatedAt: NOW }).words).toBe("");
    expect(mini.gem()).toEqual(mine);
  });
});

describe("a turn that finds the page otherwise than a catalog taken over says", () => {
  const due = (m: ReturnType<typeof machine>) => {
    const reader = { due: () => [GEM], start: () => ({ started: Promise.resolve([]) }) };
    m.gate.wrap(reader as never);
    return (reader.due as (at: Date) => string[])(new Date(NOW)).length === 1;
  };
  it("is read here at the next readings hour though the other machine read it today; not where the job is another's", () => {
    const { mini, linuxbox } = pair();
    linuxbox.put(gemini("2026-12-24T09:20:00.000Z", SHORT));
    handOver(mini, linuxbox);
    expect(due(linuxbox)).toBe(false);
    expect(linuxbox.store.noteTakenDiffers(GEM, "2026-12-24T16:00:00.000Z")).toBe(true);
    expect(linuxbox.store.noteTakenDiffers(GEM, "2026-12-24T17:00:00.000Z")).toBe(false);
    expect(linuxbox.gem().taken!.differsAt).toBe("2026-12-24T16:00:00.000Z");
    expect(due(linuxbox)).toBe(true);
    linuxbox.setJob(false);
    expect(due(linuxbox)).toBe(false);
  });
  it("stands until a reading later than it, here or taken; a catalog read here never carries it", () => {
    const { mini, linuxbox } = pair();
    expect(mini.store.noteTakenDiffers(GEM, "2026-12-24T16:00:00.000Z")).toBe(false);
    handOver(mini, linuxbox);
    linuxbox.store.noteTakenDiffers(GEM, "2026-12-24T16:00:00.000Z");
    mini.put(gemini("2026-12-24T15:00:00.000Z", FULL));
    handOver(mini, linuxbox);
    expect(linuxbox.gem().taken).toMatchObject({ readAt: "2026-12-24T15:00:00.000Z", differsAt: "2026-12-24T16:00:00.000Z" });
    mini.put(gemini("2026-12-24T17:00:00.000Z", FULL));
    handOver(mini, linuxbox);
    expect(linuxbox.gem().taken!.differsAt).toBeUndefined();
  });
});

describe("what crosses", () => {
  it.each(["chatgpt.com", GEM, "claude.ai"] as const)("%s's own catalog comes back as it was, and only labels, names, effort words, tools and the plan word go", (site) => {
    const made = other(site, "2026-12-24T14:00:00.000Z");
    const entry = carriedOf({ site, readAt: made.catalog.readAt!, catalog: { ...made.catalog, memory: "on" }, dropped: made.dropped, check: FOUND }, "mini");
    const wire = JSON.parse(entry.catalog);
    expect(Object.keys(wire).sort()).toEqual(["modes", "plan"]);
    expect([...new Set(wire.modes.flatMap(Object.keys))].filter((k) => !["effort", "id", "label", "models", "searchAlwaysOn", "tools", "via"].includes(k as string))).toEqual([]);
    const older = { site, readAt: "2026-12-20T14:00:00.000Z", catalog: { ...made.catalog, readAt: "2026-12-20T14:00:00.000Z" }, dropped: made.dropped, check: FOUND };
    const got = takeCarried(older, entry, "linuxbox", NOW, {});
    expect(got).toHaveProperty("catalog");
    expect((got as { catalog: SeatCatalog }).catalog.modes).toEqual(made.catalog.modes.map((m) => expect.objectContaining({ id: m.id, address: m.address, models: m.models, effort: m.effort, tools: m.tools })));
  });
});
