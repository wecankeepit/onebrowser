/**
 * Card CR1 (24 December 2026): a reading of chatgpt.com reads the slider of the model chosen in that Chrome, and stores its stops as the router's.
 * linuxbox's reading of 23 December (16:24Z) gave four stop names of 15, 16, 14 and 20 characters: "6.3 Astra Light", "Medium", "High" and "Extra High",
 * a named model's efforts, not the router's ladder ("Instant", "6.2 Sol Medium", ...). It was refused only because its fifth stop was not read.
 */
import { describe, expect, it } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { seatsSchema } from "../src/config/schema.ts";
import type { Reading } from "../src/seats/catalog.ts";
import { drivable, readingPrompt, readingSnippets, SeatReader } from "../src/seats/read.ts";
import { Store } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const NAME = "__s_cr1test1";
const ROUTER = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
const ASTRA = ["6.3 Astra Light", "6.3 Astra Medium", "6.3 Astra High", "6.3 Astra Extra High", "6.3 Astra Max"];
const reading = (): Reading => {
  const old = fromSecondReading(answer("second-chatgpt.com"));
  const work = old.modes.find((m) => m.via.at(-1) === "Work")!;
  const more = ["GPT-6.2 Sol", "GPT-6.3 Astra"].map((label) => ({ label, description: null, path: [], state: null }));
  return { ...old, foundMode: "ChatGPT", modes: [{ ...work, mode: "ChatGPT", via: ["ChatGPT"], models: [...work.models.filter((m) => !more.some((x) => x.label === m.label)), ...more] }] } as Reading;
};
const level = (effort: string) => ({ mode: "chat", model_label: "Default", effort });

/** What our code reads in one session: the model checked at the first pick, at each stop, and at the end, and the slider of each. */
interface Page {
  found: string;
  /** The model our pick code reads before the stops, where the reading chose one; else no such pick. */
  chosen?: string;
  /** From this stop on, a pick reads another model. */
  then?: [number, string];
  left?: string;
  stops: string[];
  foundStops?: number;
}

const run = async (page: Page, store = new Store(":memory:")) => {
  const events: { level: string; type: string; msg: string }[] = [];
  const said = reading();
  const last = page.stops.length - 1;
  const deps = {
    store,
    config: () => seatsSchema.parse({ openrouter_table: "/table.json", levels: { "chatgpt.com": Object.fromEntries(ROUTER.map((e, i) => [String(i + 1), level(e)])) } }),
    browse: (request: BrowseRequest) => {
      const s = readingSnippets("chatgpt.com", NAME);
      const on = (code: string, value: object) => request.rules!.snippets!.onResult(code, JSON.stringify(value), false);
      const pick = (model: string, max = last) => on(s.pick("chat"), { seat: "pick", mode: "chat", checked: [model], slider: [0, max], switch: ["ChatGPT"], menus: 1 });
      on(s.product!, { seat: "product", product: "ChatGPT" });
      on(s.check, { seat: "check", box: true, send: true, modelButton: true, temporaryOn: false });
      on(s.checkIn("chat"), { seat: "check", mode: "chat", box: true, send: true, modelButton: true, temporaryOn: false });
      pick(page.found, page.foundStops);
      if (page.chosen) pick(page.chosen);
      page.stops.forEach((name, i) => {
        if (page.then?.[0] === i) pick(page.then[1]);
        on(s.stop("chat"), { seat: "stop", mode: "chat", slider: [i, last], line: `Stop, ${i + 1} of ${last + 1}.`, btn: null });
        on(s.stop("chat"), { seat: "stop", mode: "chat", slider: null, line: null, btn: [name] });
      });
      pick(page.left ?? page.found, page.foundStops);
      on(s.product!, { seat: "product", product: "ChatGPT" });
      return Promise.resolve({ ok: true, failure: null, answer: said, pages: [], actions: [], steps: 60, usage: null, modelUsage: null, webSearches: null, model: "m", terminalReason: "completed", permissionDenials: [], tabsLeftOpen: [], device: "d", listed: [], effort: 2, ms: 1 } as unknown as BrowseOutcome);
    },
    makeRunning: () => false,
    record: (event: { level: string; type: string; msg: string }) => events.push(event),
    now: () => new Date("2026-12-24T13:00:00Z"),
    readTable: () => JSON.stringify({ rows: [] }),
    snippetName: () => NAME,
  };
  const out = await new SeatReader(deps as never).read("chatgpt.com");
  const stored = store.seatCatalog("chatgpt.com");
  return { out, stored, store, effort: stored?.catalog.modes[0]?.effort ?? null, levels: Object.keys(stored?.catalog.levels ?? {}), words: events.map((e) => `${e.type}: ${e.msg}`).join("\n") };
};

describe("whose slider a reading reads (card CR1)", () => {
  it("stores the router's stops where the router is chosen, with every level of the table", async () => {
    const r = await run({ found: "Default", stops: ROUTER });
    expect(r.out.ok).toBe(true);
    expect(r.effort).toMatchObject({ kind: "ladder", values: ROUTER, models: ["Default"] });
    expect(r.levels).toEqual(["1", "2", "3", "4", "5"]);
    expect(drivable(r.stored)).toBe(true);
  });

  it("stores nothing from a named model's slider, and says which model it read", async () => {
    const r = await run({ found: "GPT-6.3 Astra", stops: ASTRA });
    expect(r.out.ok).toBe(false);
    expect(r.stored).toBeNull();
    expect(r.words).toContain('seat.read_refused: chatgpt.com: in chat our code did not read "Default" chosen at each stop of the slider (it read GPT-6.3 Astra), so the stops may be another model\'s; nothing stored');
  });

  it("takes the router's stops where the reading chose it and put the model found back, whatever count of stops that one has", async () => {
    for (const foundStops of [4, 2]) {
      const r = await run({ found: "GPT-6.3 Astra", chosen: "Default", stops: ROUTER, foundStops });
      expect(r.out.ok, String(foundStops)).toBe(true);
      expect(r.effort).toMatchObject({ values: ROUTER });
      expect(r.levels).toHaveLength(5);
    }
  });

  it("refuses where the model found isn't chosen again at the end, or the router isn't chosen at one of the stops", async () => {
    const left = await run({ found: "GPT-6.3 Astra", chosen: "Default", left: "Default", stops: ROUTER });
    expect(left.out.ok).toBe(false);
    expect(left.words).toContain("chat's model otherwise at the end than as found");
    const half = await run({ found: "Default", then: [3, "GPT-6.3 Astra"], stops: ROUTER });
    expect(half.out.ok).toBe(false);
    expect(half.stored).toBeNull();
  });

  it("keeps the effort read before, and its levels, where a later reading read another model's slider", async () => {
    const { store } = await run({ found: "Default", stops: ROUTER });
    const r = await run({ found: "GPT-6.3 Astra", stops: ASTRA }, store);
    expect(r.out.ok).toBe(true);
    expect(r.effort).toMatchObject({ values: ROUTER, models: ["Default"] });
    expect(r.levels).toHaveLength(5);
    expect(r.words).toContain("and the effort read before stands");
  });

  it("a count of the router's own slider that differs from the stops read still refuses", async () => {
    const r = await run({ found: "Default", foundStops: 2, stops: ROUTER });
    expect(r.out.ok).toBe(false);
    expect(r.words).toContain("the slider our pick code read has 3 stop(s), not the 5 our stop code read");
  });

  it("tells the reading to choose the router for the stops and the model found again, on chatgpt.com only", () => {
    const prompt = readingPrompt("chatgpt.com", NAME);
    expect(prompt).toContain("select no model (but for the one step below that says so), change no setting");
    const step = prompt.split("\n").find((line) => line.includes('choose "Default" in the picker (the one model you may choose)'))!;
    expect(step).toContain(readingSnippets("chatgpt.com", NAME).pick("chat"));
    expect(step).toContain("choose the model that was checked at first again and put its slider back");
    for (const site of ["claude.ai", "gemini.google.com"] as const) {
      expect(readingPrompt(site, NAME)).toContain("select no model, change no setting");
      expect(readingPrompt(site, NAME)).not.toContain("the one model you may choose");
    }
  });
});
