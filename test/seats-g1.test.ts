/**
 * Card G1 (17 December 2026): chatgpt.com's top "Switch mode" now holds two products, ChatGPT and Codex, and the page opens in the one last
 * used. In Codex the model button has no label and the composer is another, so turn 389 found "no model button". The catalog holds one mode,
 * `chat` (the old Work's picker under ChatGPT); a reading and a turn switch to ChatGPT through the switch only where the page is not in it,
 * and put the product back as found, our own code reading it as found and as left. Codex is never in the catalog.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { seatsSchema } from "../src/config/schema.ts";
import { catalogFrom, SITE_RULES, type Reading } from "../src/seats/catalog.ts";
import { readingPrompt, readingSnippets, SeatReader } from "../src/seats/read.ts";
import { productHomeOf } from "../src/seats/product.ts";
import { parseSnippet, snippetsFor, TURN_FNS } from "../src/seats/snippets.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { Store } from "../src/store/index.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { innerTextOf } from "./fixtures/seats/pickers.ts";

const AT = "2026-12-17T03:00:00Z";
const NAME = "__s_g1test01";
const chatgpt = SITE_DRIVERS["chatgpt.com"];

/** The old Work's reading as the one ChatGPT mode, as the site's reading gives it now. */
const reading = (): Reading => {
  const old = fromSecondReading(answer("second-chatgpt.com"));
  const work = old.modes.find((m) => m.via.at(-1) === "Work")!;
  return { ...old, foundMode: "ChatGPT", modes: [{ ...work, mode: "ChatGPT", via: ["ChatGPT"] }] };
};

describe("the table: one mode (card G1)", () => {
  it("holds chatgpt.com's mode `chat` through the ChatGPT product, with Work's old picker and ladder; no work, no codex", () => {
    expect(SITE_RULES["chatgpt.com"].modes.map((m) => [m.id, m.via, m.temporary, m.effortModels])).toEqual([["chat", [["ChatGPT"]], true, ["Default"]]]);
    expect(chatgpt.chatModes).toEqual([{ id: "chat", label: "ChatGPT" }]);
    expect(chatgpt.otherModes).toEqual([]);
    expect(chatgpt.ordinaryOpensIn).toBeNull();
    expect(chatgpt.product).toEqual({ button: 'button[aria-label^="Switch mode"]', wanted: "ChatGPT" });
    expect(SITE_DRIVERS["claude.ai"].product).toBeUndefined();
    expect(SITE_DRIVERS["gemini.google.com"].product).toBeUndefined();
  });

  it("makes the catalog from a ChatGPT-mode reading, the router's ladder kept, and drops Work and Codex counted", () => {
    const { catalog, dropped } = catalogFrom(reading(), AT)!;
    expect(catalog.modes.map((m) => [m.id, m.label, m.via, m.temporary])).toEqual([["chat", "ChatGPT", ["ChatGPT"], true]]);
    expect(catalog.modes[0]!.models.map((m) => m.label)).toContain("Default");
    expect(catalog.modes[0]!.effort).toMatchObject({ label: "Power", models: ["Default"] });
    expect(dropped.modes).toBe(0);
    const asOld = { ...reading(), modes: [...reading().modes, { ...reading().modes[0]!, mode: "Work", via: ["Work"] }, { ...reading().modes[0]!, mode: "Codex", via: ["Codex"] }] };
    const out = catalogFrom(asOld, AT)!;
    expect(out.catalog.modes.map((m) => m.id)).toEqual(["chat"]);
    expect(out.dropped.modes).toBe(2);
  });

  it("takes a reading made before G1, the old Chat's two paths, as `chat`", () => {
    const old = fromSecondReading(answer("second-chatgpt.com"));
    const chat = old.modes.find((m) => m.via.at(-1) === "Chat")!;
    for (const via of [["Chat"], ["ChatGPT", "Chat"]]) expect(catalogFrom({ ...old, modes: [{ ...chat, via }] }, AT)!.catalog.modes.map((m) => m.id)).toEqual(["chat"]);
  });

  it("holds an agentic id the table has and refuses `work` strictly; a level naming work only drops out", () => {
    expect(seatsSchema.safeParse({ agentic: { "chatgpt.com": "chat" } }).success).toBe(true);
    expect(seatsSchema.safeParse({ agentic: { "chatgpt.com": "work" } }).success).toBe(false);
    // Levels name a mode as a free string: the config takes it, and the catalog holds the level only where its mode is in the table.
    const levels = { "chatgpt.com": { 4: { mode: "work", modelLabel: "Default", effort: "GPT-6.1 Sol Medium" }, 3: { mode: "chat", modelLabel: "Default", effort: "GPT-6.1 Sol Medium" } } };
    expect(seatsSchema.safeParse({ levels: { "chatgpt.com": { "4": { mode: "work", model_label: "Default", effort: "High" } } } }).success).toBe(true);
    const held = catalogFrom(reading(), AT, { levels })!.catalog.levels;
    expect(Object.keys(held)).not.toContain("4");
  });
});

describe("the page's product, read by our code (card G1)", () => {
  const page = (body: string) => {
    const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: "https://chatgpt.com/", runScripts: "outside-only" });
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return innerTextOf(this); }, configurable: true });
    dom.window.Element.prototype.getClientRects = function (this: Element) {
      return (this.closest('[hidden],[style*="display: none"]') ? [] : [{}]) as unknown as DOMRectList;
    };
    dom.window.eval(snippetsFor(chatgpt, NAME, [...TURN_FNS, "product"]).boot!);
    return (code: string) => parseSnippet(String(dom.window.eval(code)));
  };
  const composer = '<div class="ProseMirror" role="textbox" contenteditable="true" aria-label="Ask ChatGPT"></div><button aria-label="Send"></button>';
  const s = snippetsFor(chatgpt, NAME, [...TURN_FNS, "product"]);

  it("reads the words after \"current mode:\" in the switch's label, cut to 20, and null where the button is not shown", () => {
    expect(page(`<button aria-label="Switch mode, current mode: Codex"></button>${composer}`)(s.found)).toMatchObject({ seat: "found", product: "Codex" });
    expect(page(`<button aria-label="Switch mode, current mode: ChatGPT"></button>${composer}`)(s.found)).toMatchObject({ product: "ChatGPT" });
    expect(page(`<button aria-label="Switch mode, current mode: ${"X".repeat(40)}"></button>`)(s.found)).toMatchObject({ product: "X".repeat(20) });
    expect(page(composer)(s.found)).toMatchObject({ product: null });
    // A model button with no label (Codex's) is no model: found says so, so the head step can tell the page from a broken one.
    expect(page(`<button aria-label="Switch mode, current mode: Codex"></button>${composer}<button aria-haspopup="menu">GPT-6.3 Astra / Light</button>`)(s.found)).toMatchObject({ model: null, product: "Codex" });
  });

  it("has a product code alone for a reading, answering {seat: product}", () => {
    expect(s.product).not.toBeNull();
    expect(page(`<button aria-label="Switch mode, current mode: Codex"></button>`)(s.product!)).toEqual({ seat: "product", product: "Codex" });
    expect(page(composer)(s.product!)).toEqual({ seat: "product", product: null });
  });

  it("is on chatgpt.com's snippets only: no other site's found carries a product, and none has a product code", () => {
    for (const site of ["claude.ai", "gemini.google.com"] as const) {
      const other = snippetsFor(SITE_DRIVERS[site], NAME, [...TURN_FNS, "product"]);
      expect(other.product).toBeNull();
      expect(other.found).not.toContain("product:");
    }
  });
});

describe("a reading's own product handling (card G1)", () => {
  it("tells the reading to read the product first, switch only where the page is not in ChatGPT, never open Codex, and put it back", () => {
    const prompt = readingPrompt("chatgpt.com", NAME);
    const code = readingSnippets("chatgpt.com", NAME).product!;
    expect(prompt).toContain(`Before anything else run this code, once: ${code}`);
    expect(prompt).toContain('If it is not "ChatGPT", click that button, choose "ChatGPT" in the menu it opens');
    expect(prompt).toContain("never open the other product's page");
    expect(prompt).toContain("run the product code once more as the last code you run");
    expect(prompt).toContain('one mode, reached through the product switch at the top');
    expect(prompt).toContain('Select ChatGPT model');
    expect(prompt).toContain("Older models");
    expect(prompt).toContain("read each stop's name one stop at a time");
    expect(readingSnippets("chatgpt.com", NAME).named.map(([n]) => n)).toContain("product");
    for (const site of ["claude.ai", "gemini.google.com"] as const) {
      expect(readingPrompt(site, NAME)).not.toContain("product switch");
      expect(readingSnippets(site, NAME).named.map(([n]) => n)).not.toContain("product");
    }
  });

  const run = async (products: (string | null)[]) => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const restores: ({ found: string; left: string; words?: string } | null)[] = [];
    const reader = new SeatReader({
      store,
      config: () => seatsSchema.parse({ openrouter_table: "/table.json" }),
      browse: (request: BrowseRequest) => {
        const snippets = readingSnippets("chatgpt.com", NAME);
        for (const product of products) request.rules!.snippets!.onResult(snippets.product!, JSON.stringify({ seat: "product", product }), false);
        return Promise.resolve({ ok: false, failure: "the reading did not answer", answer: null, pages: [], actions: [], steps: 1, usage: null, modelUsage: null, webSearches: null, model: "m", terminalReason: "completed", permissionDenials: [], tabsLeftOpen: [], device: "d", listed: [], effort: 2, ms: 1 } as unknown as BrowseOutcome);
      },
      makeRunning: () => false,
      record: (event) => events.push(event),
      noteRestore: (_site, left) => restores.push(left),
      now: () => new Date(AT),
      readTable: () => JSON.stringify({ rows: [] }),
      snippetName: () => NAME,
    });
    await reader.read("chatgpt.com");
    return { events, restores };
  };

  it("clears the restore row where the product read last is the one read first", async () => {
    const out = await run(["Codex", "Codex"]);
    expect(out.restores).toEqual([null]);
    expect(out.events.filter((e) => e.type === "seat.read_put_back")).toEqual([]);
  });

  it("raises the restore row, naming the product found and left, where the last read is another", async () => {
    const out = await run(["Codex", "ChatGPT"]);
    expect(out.restores).toEqual([{ found: "chatgpt.com's product Codex", left: "its product ChatGPT", words: "the site's product switch was found on Codex and reads ChatGPT after the reading; check chatgpt.com's Switch mode" }]);
    expect(out.events.find((e) => e.type === "seat.read_put_back")).toMatchObject({ level: "warn" });
  });

  it("raises it where the product was found other than ChatGPT and no read followed (a reading that ended early)", async () => {
    const out = await run(["Codex"]);
    expect(out.restores).toEqual([expect.objectContaining({ found: "chatgpt.com's product Codex", left: "its product (not read)" })]);
  });

  it("says nothing where the page opened in ChatGPT and was read once, and where nothing was read", async () => {
    expect((await run(["ChatGPT"])).restores).toEqual([]);
    expect((await run([])).restores).toEqual([]);
    expect((await run([null])).restores).toEqual([]);
  });
});

/**
 * Card G1c (17 December 2026): the first G1 reading's retry session read the page where the first one had left it (ChatGPT), took that for
 * as found, and put nothing back. The product is owed in `seat_product_owed` from the first read of a product other than ChatGPT (before our own
 * switch), the first found kept; a session is told it, never reads it from a page one of ours left; it goes when a put-back reads it back or a
 * session finds the page already on it; and the restore row names the product and the picks, open while either is owed.
 */
describe("the owed product (card G1c)", () => {
  const SITE = "chatgpt.com" as const;
  it("is kept like the model debt: the first found stays, tries are counted, cleared once", () => {
    const store = new Store(":memory:");
    expect(store.seatProductOwed(SITE)).toBeNull();
    store.oweSeatProduct(SITE, "Codex", 7, new Date("2026-12-17T03:00:00Z"));
    store.oweSeatProduct(SITE, "Other", 8);
    expect(store.seatProductOwed(SITE)).toEqual({ site: SITE, product: "Codex", owedSince: "2026-12-17T03:00:00.000Z", turnId: 7, tries: 0 });
    store.triedSeatProduct(SITE);
    expect(store.seatProductOwed(SITE)!.tries).toBe(1);
    expect(store.clearSeatProduct(SITE)).toBe(true);
    expect(store.clearSeatProduct(SITE)).toBe(false);
    expect(store.seatProductOwed(SITE)).toBeNull();
  });

  it("is set by a first read of another product than ChatGPT, kept where owed and the page shows another, cleared where the page shows it", () => {
    const store = new Store(":memory:");
    // No debt: a page on ChatGPT owes nothing; a page on Codex owes Codex, from this read.
    expect(productHomeOf(store, SITE, "ChatGPT")).toEqual({ home: null, did: "none" });
    expect(store.seatProductOwed(SITE)).toBeNull();
    expect(productHomeOf(store, SITE, "Codex")).toEqual({ home: "Codex", did: "set" });
    expect(store.seatProductOwed(SITE)!.product).toBe("Codex");
    // A later session reads ChatGPT (an earlier session of ours left it there): the debt stands, the product to leave is the owed one, nothing set.
    expect(productHomeOf(store, SITE, "ChatGPT")).toEqual({ home: "Codex", did: "kept" });
    expect(store.seatProductOwed(SITE)!.product).toBe("Codex");
    // A session finds the page already on it (the owner switched back): the debt goes with no click, and that read is a fresh first read.
    expect(productHomeOf(store, SITE, "Codex")).toEqual({ home: "Codex", did: "cleared" });
    expect(store.seatProductOwed(SITE)!.product).toBe("Codex");
    store.clearSeatProduct(SITE);
    expect(productHomeOf(store, SITE, "ChatGPT").did).toBe("none");
    // A site with no switch has none.
    expect(productHomeOf(store, "claude.ai", "Codex")).toEqual({ home: null, did: "none" });
  });

  const outcomeOf = (ok: boolean, failure: string | null) => ({ ok, failure, answer: null, pages: [], actions: [], steps: 1, usage: null, modelUsage: null, webSearches: null, model: "m", terminalReason: "completed", permissionDenials: [], tabsLeftOpen: [], device: "d", listed: [], effort: 2, ms: 1 }) as unknown as BrowseOutcome;
  const PICK = (checked: string) => JSON.stringify({ seat: "pick", mode: "chat", checked: [checked], slider: [0, 4] });

  /** A reader on a store, its browse calls answered in order by `calls`: each gives the product reads (and picks) its session makes, and its outcome. */
  const reader = (calls: { products: (string | null)[]; picks?: string[]; failure?: string }[], store = new Store(":memory:")) => {
    const asked: BrowseRequest[] = [];
    const events: { level: string; type: string; msg: string }[] = [];
    const restores: ({ found: string; left: string; words?: string } | null)[] = [];
    let n = 0;
    const deps = {
      store,
      config: () => seatsSchema.parse({ openrouter_table: "/table.json" }),
      browse: (request: BrowseRequest) => {
        asked.push(request);
        const call = calls[n++]!;
        const snippets = readingSnippets("chatgpt.com", NAME);
        for (const product of call.products) request.rules!.snippets!.onResult(snippets.product!, JSON.stringify({ seat: "product", product }), false);
        for (const pick of call.picks ?? []) request.rules!.snippets!.onResult(snippets.pick("chat"), PICK(pick), false);
        return Promise.resolve(outcomeOf(!call.failure, call.failure ?? null));
      },
      makeRunning: () => false,
      record: (event: { level: string; type: string; msg: string }) => events.push(event),
      noteRestore: (_site: string, left: { found: string; left: string; words?: string } | null) => restores.push(left),
      now: () => new Date(AT),
      readTable: () => JSON.stringify({ rows: [] }),
      snippetName: () => NAME,
    };
    return { store, asked, events, restores, read: () => new SeatReader(deps as never).read("chatgpt.com") };
  };

  it("tells the retry the product the page was found on, and the first session's prompt nothing of the kind", async () => {
    const r = reader([{ products: ["Codex", "ChatGPT"], failure: "snippet: a code of its own" }, { products: ["ChatGPT", "Codex"], failure: "the reading did not answer" }]);
    await r.read();
    expect(r.asked[0]!.prompt).not.toContain("before an earlier reading moved it");
    expect(r.asked[1]!.prompt).toContain("The page was found on Codex before an earlier reading moved it, so Codex is the product to leave it on, whatever the code shows now");
    expect(r.asked[1]!.prompt).toContain('choose "Codex", wait two seconds, and run the product code once more as the last code you run; it must read Codex');
    // The retry put it back and our code read it: the debt is gone, the restore row cleared.
    expect(r.store.seatProductOwed("chatgpt.com")).toBeNull();
    expect(r.restores.at(-1)).toBeNull();
  });

  it("raises the row, keeping the debt, where the retry also leaves it on ChatGPT; and a next reading that reads Codex clears both", async () => {
    const store = new Store(":memory:");
    const bad = reader([{ products: ["Codex", "ChatGPT"], failure: "snippet: a code of its own" }, { products: ["ChatGPT", "ChatGPT"], failure: "the reading did not answer" }], store);
    await bad.read();
    expect(store.seatProductOwed("chatgpt.com")!.product).toBe("Codex");
    expect(bad.restores.at(-1)).toMatchObject({ found: "chatgpt.com's product Codex", left: "its product ChatGPT" });
    // The owner (or the manager) put it back by hand: the next session reads Codex first, so nothing is owed, and it puts it back as found.
    const next = reader([{ products: ["Codex", "Codex"], failure: "the reading did not answer" }], store);
    await next.read();
    expect(store.seatProductOwed("chatgpt.com")).toBeNull();
    expect(next.restores.at(-1)).toBeNull();
    expect(next.events.some((e) => e.msg.includes("the page was found on the owed product"))).toBe(true);
  });

  it("leaves the page on the debt where a reading starts on ChatGPT over a debt: the product to leave is the owed one", async () => {
    const store = new Store(":memory:");
    store.oweSeatProduct("chatgpt.com", "Codex");
    const r = reader([{ products: ["ChatGPT", "Codex"], failure: "the reading did not answer" }], store);
    await r.read();
    expect(r.asked[0]!.prompt).not.toContain("before an earlier reading moved it");
    expect(store.seatProductOwed("chatgpt.com")).toBeNull();
    expect(r.restores.at(-1)).toBeNull();
  });

  it("puts the product back in the early-end put-back too, and names the product and the picks together where both are owed", async () => {
    // Both sessions end early on a refused code; the put-back's own session reads the picks back and the product as left.
    const ok = reader([{ products: ["Codex", "ChatGPT"], picks: ["Default"], failure: "snippet: x" }, { products: ["ChatGPT"], picks: ["Default"], failure: "snippet: y" }, { products: ["Codex"], picks: ["Default"] }]);
    await ok.read();
    expect(ok.asked).toHaveLength(3);
    expect(ok.asked[2]!.prompt).toContain('choose "Codex" in the menu it opens, wait two seconds, and run this code, once, as the last code you run');
    expect(ok.store.seatProductOwed("chatgpt.com")).toBeNull();
    expect(ok.restores.at(-1)).toBeNull();
    // The product still not put back, and a pick moved: one row naming each.
    const both = reader([{ products: ["Codex", "ChatGPT"], picks: ["Default"], failure: "snippet: x" }, { products: ["ChatGPT"], picks: ["Default"], failure: "snippet: y" }, { products: ["ChatGPT"], picks: ["GPT-6"] }]);
    await both.read();
    const row = both.restores.at(-1)!;
    expect(row.words).toContain('it found the model button reading');
    expect(row.words).toContain("the site's product switch was found on Codex and reads ChatGPT after the reading");
    expect(both.store.seatProductOwed("chatgpt.com")!.product).toBe("Codex");
  });
});
