/**
 * The seat catalog's reading job and its routes (card r1, commit 5; plan 75fd8b2). The browse call is a fake that
 * answers with worker two's third chatgpt.com reading and hands the runner's `check` snippet a result, as the stream
 * would under that exact code. Pinned: the prompt carries the check code verbatim and worker two's two notes; a
 * reading stored with its catalog, dropped counts and check; a reading that failed, or did not reach the home, stored
 * nothing and said so; the schedule's slot and window in America/New_York; refusals during a make and while reading;
 * the routes' 503, 202, 409, 400 and the catalog document, sent as a client sends them.
 */
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { seatsSchema, type SeatsConfig } from "../src/config/schema.ts";
import { resolve } from "../src/seats/resolve.ts";
import { catalogFrom, limitsConfigured, type Reading, type SeatSite } from "../src/seats/catalog.ts";
import { Store } from "../src/store/index.ts";
import { parseRows, rowsEvent } from "../src/seats/rows.ts";
import { drivable, notDrivable, openRouterCache, openRouterFile, openRouterTable, parseOpenRouter, ROWS_FILE_MAX, pickedBack, unreadPickWords, READ_AGAIN, readingPrompt, readModes, SeatReader, selectorsHold, type SeatReaderDeps, codedToolsOn, codedToolsRead, toolsMoved, worseThan, stopsRead, effortTail, ladderName, stopLines, buttonStop, type StopRead } from "../src/seats/read.ts";
import { readFileSync } from "node:fs";
import { READING_FNS, snippetsFor } from "../src/seats/snippets.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { registerSeatRoutes } from "../src/api/seats.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { PICKERS, pickRead, type PickerState } from "./fixtures/seats/pickers.ts";
import { legacyChatgpt } from "./fixtures/seats/legacy-table.ts";

// Card G1: these tests are about how two modes on a site are read (a ladder under one router, a plain scale under the other); they run on chatgpt.com's old
// two-mode table, and the one-mode table has its own tests (test/seats-g1.test.ts).
legacyChatgpt();

const CONFIG: SeatsConfig = seatsSchema.parse({ openrouter_table: "/table.json", levels: { "chatgpt.com": { "3": { mode: "chat", model_label: "GPT-6", effort: "High" } } } });
const TABLE = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "GPT-6", openrouter: "openai/gpt-6" }] });
const THIRD = answer("third-chatgpt.com") as { modes: ({ mode: string; via: string[] } & Record<string, unknown>)[] };
// Card n3 (17:24Z, 23 November): chatgpt.com has no Codex any more; the third reading as the site is now, and as read
// by its one Chat/Work switch.
const READING = { ...THIRD, modes: THIRD.modes.filter((m) => m.mode !== "Codex").map((m) => ({ ...m, via: m.via.slice(-1) })) } as unknown as Reading;
/** The page code's name a reading is given in these tests (card b1). */
const NAME = "__s_test0001";
/**
 * Card au-a's audit, Q3 (card au-c): each mode's picker as the site draws it (test/fixtures/seats/pickers.ts), read by our
 * own pick code in jsdom: chatgpt.com's Work at "Default" with its five-stop slider and its switch on "Work", Chat at
 * GPT-6 on a three-stop slider; gemini's chat with its thinking level among the checked items; claude.ai's radios
 * "Claude" and "Code".
 */
const AS_FOUND: Record<SeatSite, Record<string, PickerState>> = {
  "chatgpt.com": { chat: { mode: "chat", model: "GPT-6", effort: 1 }, work: { mode: "work", model: "Default", effort: 2 } },
  "gemini.google.com": { chat: { mode: "chat", model: "Everyday help", effort: "Low" }, task: { mode: "task", model: "Everyday help", effort: null } },
  "claude.ai": { chat: { mode: "chat", model: "Sonnet 5.5", effort: null }, code: { mode: "code", model: "Sonnet 5.5", effort: null } },
};
/** Every picker state these tests read, each read once by our pick code in jsdom (the code is async on a page). */
const STATES: [SeatSite, PickerState][] = [
  ...(Object.keys(AS_FOUND) as SeatSite[]).flatMap((site) => Object.values(AS_FOUND[site]).map((state) => [site, state] as [SeatSite, PickerState])),
  ["chatgpt.com", { mode: "work", model: "Default", effort: 0 }],
  ["chatgpt.com", { mode: "work", model: "GPT-6 Luna", effort: 0 }],
  ["chatgpt.com", { mode: "work", model: "GPT-6 Luna", effort: 2 }],
  ["chatgpt.com", { mode: "chat", model: "GPT-6", effort: 2 }],
  ["gemini.google.com", { mode: "chat", model: "Everyday help", effort: "Medium" }],
  ["gemini.google.com", { mode: "chat", model: "Everyday help", effort: "High" }],
  ["gemini.google.com", { mode: "chat", model: "Everyday help", effort: null }],
];
const key = (site: SeatSite, s: PickerState) => `${site} ${s.mode} ${s.model} ${s.effort}`;
const READ = new Map<string, string>();
for (const [site, state] of STATES) READ.set(key(site, state), await pickRead(site, NAME, state.mode, PICKERS[site](state)));
/** Our pick code's answer for a picker state, as the stream hands it on. */
const real = (site: SeatSite, state: PickerState): string => {
  const text = READ.get(key(site, state));
  if (text === undefined) throw new Error(`no read for ${key(site, state)}: add it to STATES`);
  return text;
};
/** The same, parsed, for pickedBack. */
const realPick = (site: SeatSite, state: PickerState) => JSON.parse(real(site, state)) as Parameters<typeof pickedBack>[0][number];
/**
 * Card w3c: our pick code's two equal reads of each mode a reading walks, as a reading that put everything back gives
 * them: found in the site's first chat mode, read there first and last (w3b: it finishes in the mode it was found in).
 */
function picksBack(request: BrowseRequest, site: SeatSite = "chatgpt.com"): void {
  const ids = readModes(site).map((m) => m.id);
  const [found, ...others] = ids;
  for (const mode of [found!, ...others, ...others, found!]) request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS[site], NAME, READING_FNS).pick(mode), real(site, AS_FOUND[site][mode]!), false);
}
/** A claude.ai reading's shape for card w3b's path tests: chatgpt.com's third reading, its site and one mode renamed. */
const fromSecondReadingLike = () => {
  const r = answer("third-chatgpt.com") as unknown as { site: string; modes: { mode: string; via: string[]; models: unknown[] }[] };
  return { ...r, site: "claude.ai", modes: r.modes.slice(0, 1).map((m) => ({ ...m, models: [] })) };
};

function outcome(over: Partial<BrowseOutcome> = {}): BrowseOutcome {
  return { ok: true, failure: null, answer: READING, pages: [], actions: [], steps: 60, usage: null, modelUsage: null, webSearches: null, model: "claude-sonnet-5-5", terminalReason: "completed", permissionDenials: [], tabsLeftOpen: [], device: "d", listed: [], effort: 2, ms: 1, ...over };
}

/** A reader's deps on a given store, answering with `answer` (the third chatgpt.com reading by default). */
function readerDeps(store: Store, events: { level: string; type: string; msg: string }[], answer: unknown = READING): SeatReaderDeps {
  return {
    store,
    config: () => CONFIG,
    browse: (request) => {
      request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
      picksBack(request);
      return Promise.resolve(outcome({ answer }));
    },
    makeRunning: () => false,
    record: (event) => events.push(event),
    now: () => new Date("2026-11-12T09:20:00Z"),
    readTable: () => TABLE,
    snippetName: () => NAME,
  };
}

function setup(opts: { config?: SeatsConfig | null; make?: boolean; check?: string | null; modes?: Record<string, string>; result?: BrowseOutcome; now?: Date; picks?: false } = {}) {
  const store = new Store(":memory:");
  const events: { level: string; type: string; msg: string }[] = [];
  const asked: BrowseRequest[] = [];
  const noted: [string, string | null][] = [];
  let make = opts.make ?? false;
  const reader = new SeatReader({
    store,
    config: () => (opts.config === undefined ? CONFIG : opts.config),
    browse: (request) => {
      asked.push(request);
      const code = snippetsFor(SITE_DRIVERS["chatgpt.com"]).check;
      if (opts.check !== null) request.rules!.snippets!.onResult(code, opts.check ?? '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}\n\nTab Context:\n- Executed on tabId: 1', false);
      for (const [mode, text] of Object.entries(opts.modes ?? {})) request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"]).checkIn(mode), text, false);
      if (opts.picks !== false && (opts.result?.ok ?? true)) picksBack(request);
      return Promise.resolve(opts.result ?? outcome());
    },
    makeRunning: () => make,
    snippetName: () => NAME,
    record: (event) => {
      events.push(event);
      // The daemon's events are the store's: a reading's roster is read back from them (card QT1).
      if (event.type === "seat.rows") store.appendEvent({ ...event, at: (opts.now ?? new Date("2026-11-12T09:20:00Z")).toISOString() });
    },
    noteRows: (scope, words) => noted.push([scope, words]),
    now: () => opts.now ?? new Date("2026-11-12T09:20:00Z"),
    readTable: () => TABLE,
  });
  return { store, events, asked, noted, reader, setMake: (v: boolean) => (make = v) };
}

describe("a site's reading", () => {
  it("asks for READING_SCHEMA on the site alone, with the check snippet as the only javascript_tool code", async () => {
    const { reader, asked } = setup();
    await reader.read("chatgpt.com");
    const request = asked[0]!;
    expect(request).toMatchObject({ effort: 2, hosts: ["chatgpt.com"], maxSteps: 190 });
    const s = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS);
    expect(request.prompt).toContain(`which sets up the page's code (the setup code): ${s.boot}`);
    expect(request.prompt).toContain(s.check);
    // The check waits for the box, and runs again in each chat-kind mode (card x6 step b).
    expect(request.prompt).toContain("Wait until the page shows its prompt box");
    // Every mode it reads has its own code, the long ones too (card b1-1), and a code is never edited to fit one.
    expect(request.prompt).toContain(`in Work, ${s.checkIn("work")}; in Chat, ${s.checkIn("chat")}.`);
    expect(request.prompt).not.toContain("Codex");
    expect(request.prompt).toContain("Never change a code to fit a mode");
    expect([...request.rules!.snippets!.allowed()]).toEqual([s.boot, s.check, s.checkIn("work"), s.checkIn("chat"), s.menu, s.labels, s.pick("work"), s.pick("chat"), s.stop("work"), s.stop("chat"), s.tools("work"), s.tools("chat")]);
    // Card st2: the slider's stops named by our code, open and shut, in each mode.
    expect(request.prompt).toContain(`run that mode's stop code with the picker open; then close the picker with Escape, run the same stop code again, and open the picker again before the next stop: in Work, ${s.stop("work")}; in Chat, ${s.stop("chat")}.`);
    // Card w3: the picker's put-back read by our code, mode by mode, as found and at the end.
    expect(request.prompt).toContain(`before you change anything in it, run its own pick code with the picker open: in Work, ${s.pick("work")}; in Chat, ${s.pick("chat")}.`);
    // Card n4: the labels outside an open menu by a code of ours, a null said in couldNot by step and mode only.
    expect(request.prompt).toContain(`run this code: ${s.labels} A null there is a label the page does not show`);
    expect(request.prompt).toContain("give it in couldNot as the step's number (1 to 5) and the mode's word (or null), no other words");
    // Card n3: a mode not on the page is left out; no code is ever written to look for anything.
    expect(request.prompt).toContain("A mode whose switch is not on the page is left out of modes, and the reading goes on with the rest. Never write a code to look for anything");
    // The open menu's entries by the runner's own code (card F4): two readings wrote their own for it.
    expect(request.prompt).toContain(`To read an open menu's entries and which are checked (a picker, the tools menu), run this code while it is open: ${s.menu}`);
    expect(readModes("gemini.google.com").map((m) => m.id)).toEqual(["chat", "task"]);
    expect(readModes("claude.ai").map((m) => m.id)).toEqual(["chat", "code"]);
    expect(request.prompt).toContain('If a code answers {"seat":"missing"}');
    // Worker two's two notes: `via` holds positions only; the picker's whole list, its router included.
    expect(readingPrompt("chatgpt.com", NAME)).toContain('Chat (via ["Chat"])');
    expect(readingPrompt("chatgpt.com", NAME)).toContain("never a button's own label");
    // The mode's word is via's last (card F9: "Chat" reached via ["Claude"] was dropped).
    expect(readingPrompt("claude.ai", NAME)).toContain("`mode` is the same word as `via`'s last position, as the page shows it");
    expect(readingPrompt("chatgpt.com", NAME)).toContain("the selected router");
    // The tools on by default, by kind (card x7, c3's toolsOn).
    expect(readingPrompt("claude.ai", NAME)).toContain("give toolsOn, the kinds of tool shown on by default, each one of search, research, image, canvas, browser (a browser or Chrome connector), connector, other; by kind, never by label");
  });

  it("stores the catalog with its dropped counts and the check, and says what it read", async () => {
    const { reader, store, events } = setup();
    const out = await reader.read("chatgpt.com");
    expect(out.ok).toBe(true);
    const stored = store.seatCatalog("chatgpt.com")!;
    expect(stored.readAt).toBe("2026-11-12T09:20:00.000Z");
    expect(stored.check).toEqual({ box: true, send: true, modelButton: true, temporaryOn: false });
    expect(stored.catalog.modes.map((m) => m.id).sort()).toEqual(["chat", "work"]);
    expect(selectorsHold(stored)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "seat.read", level: "info" });
    expect(events.at(-1)!.msg).toMatch(/^chatgpt\.com: 2 mode\(s\), \d+ model\(s\); selectors found; dropped /);
    // Card GM1: what a reading dropped is named by label and check, in the event, beside the counts.
    expect(events.at(-1)!.msg).toMatch(/; rows dropped: (?:model|tool) "[^"]+" in \w+ \([a-z ]+\)/);
  });

  it("card QT1: a reading leaves its roster; a model an earlier reading of the last 14 days held and this one lacks is one warning, and stands for the dashboard", async () => {
    const { reader, store, events, noted } = setup();
    // The reading before (10 November): a model the page no longer has, and the ones it has.
    const first = await reader.read("chatgpt.com");
    expect(first.ok).toBe(true);
    const roster = events.find((e) => e.type === "seat.rows")!;
    expect(roster.msg).toMatch(/^chatgpt\.com: rows \{"models":\[/);
    expect(events.filter((e) => e.type === "seat.rows_lost")).toHaveLength(0);
    expect(noted.at(-1)).toEqual(["chatgpt.com", null]);
    const doc = parseRows("chatgpt.com", roster.msg)!;
    store.appendEvent({ at: "2026-11-10T09:20:00.000Z", level: "info", type: "seat.rows", msg: rowsEvent("chatgpt.com", { ...doc, models: [...doc.models, "chat: GPT-9 Nova"] }) });
    events.length = 0;
    await reader.read("chatgpt.com");
    const warns = events.filter((e) => e.type === "seat.rows_lost");
    expect(warns.map((w) => [w.level, w.msg])).toEqual([["warn", "chatgpt.com: 'GPT-9 Nova' in chat is no longer read (not listed)"]]);
    expect(noted.at(-1)![1]).toMatch(/^chatgpt\.com: 'GPT-9 Nova' in chat is no longer read \(not listed\)/);
    // The next reading names it again for the dashboard and says nothing.
    events.length = 0;
    await reader.read("chatgpt.com");
    expect(events.filter((e) => e.type === "seat.rows_lost")).toHaveLength(0);
    expect(noted.at(-1)![1]).toContain("GPT-9 Nova");
  });

  it("stores a reading whose check found no box, and the site is not drivable; nor is one whose check did not run", async () => {
    const missing = setup({ check: '{"seat":"check","box":false,"send":true,"modelButton":true,"temporaryOn":false}' });
    await missing.reader.read("chatgpt.com");
    expect(selectorsHold(missing.store.seatCatalog("chatgpt.com"))).toBe(false);
    expect(missing.events.at(-1)).toMatchObject({ level: "warn", type: "seat.read" });
    expect(missing.events.at(-1)!.msg).toContain("selectors not found: box");
    const none = setup({ check: null });
    await none.reader.read("chatgpt.com");
    expect(none.store.seatCatalog("chatgpt.com")!.check).toBeNull();
    expect(selectorsHold(none.store.seatCatalog("chatgpt.com"))).toBe(false);
  });

  it("stores nothing for a reading of another site, and goes on to the next site", async () => {
    const { reader, store, events } = setup();
    const run = reader.start(["gemini.google.com", "chatgpt.com"]) as { started: Promise<{ site: string; ok: boolean }[]> };
    expect((await run.started).map((o) => [o.site, o.ok])).toEqual([["gemini.google.com", false], ["chatgpt.com", true]]);
    expect(store.seatCatalog("gemini.google.com")).toBeNull();
    expect(events.find((e) => e.type === "seat.read_failed")!.msg).toBe("gemini.google.com: the reading was of chatgpt.com, not gemini.google.com");
  });

  it("stores nothing for a call that failed, or a reading that met a sign-in page, and says why", async () => {
    const failed = setup({ result: outcome({ ok: false, failure: "host: navigate to accounts.example/, outside the hosts given", answer: null }) });
    expect(await failed.reader.read("chatgpt.com")).toEqual({ site: "chatgpt.com", ok: false, why: "host: navigate to accounts.example/, outside the hosts given" });
    expect(failed.store.seatCatalog("chatgpt.com")).toBeNull();
    expect(failed.events.at(-1)).toMatchObject({ type: "seat.read_failed", level: "warn" });
    const signin = setup({ result: outcome({ answer: { ...READING, reached: "sign-in" } }) });
    expect(await signin.reader.read("chatgpt.com")).toMatchObject({ ok: false, why: "the reading did not reach chatgpt.com's home (sign-in)" });
    expect(signin.store.seatCatalog("chatgpt.com")).toBeNull();
  });
});

describe("a reading the driver itself refused (plan 0f0eabd)", () => {
  function reading(result: BrowseOutcome) {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const said: string[] = [];
    const reader = new SeatReader({
      ...readerDeps(store, events),
      browse: () => Promise.resolve(result),
      driverSaid: (text) => (said.push(text), /Please run \/login/.test(text) ? { why: "signed_out" } : null),
    });
    return { reader, said, events, store };
  }

  it("hands the CLI's own error result to the driver's state, and keeps its words in the reason", async () => {
    const r = reading(outcome({ ok: false, failure: "the call failed: error", answer: "Not logged in \u00b7 Please run /login" }));
    expect(await r.reader.read("chatgpt.com")).toEqual({ site: "chatgpt.com", ok: false, why: 'the call failed: error; the driver CLI said "Not logged in \u00b7 Please run /login"' });
    expect(r.said).toEqual(["Not logged in \u00b7 Please run /login"]);
    expect(r.store.seatCatalog("chatgpt.com")).toBeNull();
    // The CLI exiting non-zero on its error result is the same case.
    const exited = reading(outcome({ ok: false, failure: "claude exited 1", answer: "Not logged in \u00b7 Please run /login" }));
    expect(await exited.reader.read("chatgpt.com")).toMatchObject({ ok: false, why: 'claude exited 1; the driver CLI said "Not logged in \u00b7 Please run /login"' });
  });

  it("leaves the reason as it was when the CLI's words are not a refusal, and never reads an answer the call broke a rule in", async () => {
    const other = reading(outcome({ ok: false, failure: "the call failed: error", answer: "something else went wrong" }));
    expect(await other.reader.read("chatgpt.com")).toEqual({ site: "chatgpt.com", ok: false, why: "the call failed: error" });
    expect(other.said).toEqual(["something else went wrong"]);
    const ruled = reading(outcome({ ok: false, failure: "host: navigate to accounts.example/, outside the hosts given", answer: "Please run /login" }));
    expect(await ruled.reader.read("chatgpt.com")).toMatchObject({ ok: false, why: "host: navigate to accounts.example/, outside the hosts given" });
    expect(ruled.said).toEqual([]);
    const timed = reading(outcome({ ok: false, failure: "the time limit passed", answer: null }));
    await timed.reader.read("chatgpt.com");
    expect(timed.said).toEqual([]);
  });
});

describe("a reading that ends on a refused code (card F8)", () => {
  const refused = outcome({ ok: false, failure: 'snippet: javascript_tool ran code that is not one of the runner\'s snippets (217 characters; nearest the "boot" snippet, parting at character 6)', answer: null });
  function retrying(results: BrowseOutcome[]) {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const asked: BrowseRequest[] = [];
    const reader = new SeatReader({ ...readerDeps(store, events), browse: (request) => {
      asked.push(request);
      request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
      const next = results.shift() ?? outcome();
      if (next.ok) picksBack(request);
      return Promise.resolve(next);
    } });
    return { store, events, asked, reader };
  }

  it("reads once more in a fresh session, told a switch may have been left moved, and stores what that reading made", async () => {
    const r = retrying([refused, outcome()]);
    expect((await r.reader.read("chatgpt.com")).ok).toBe(true);
    expect(r.asked).toHaveLength(2);
    expect(r.asked[0]!.prompt).not.toContain(READ_AGAIN);
    expect(r.asked[1]!.prompt).toContain(READ_AGAIN);
    expect(r.events.find((e) => e.type === "seat.read_retried")!.msg).toMatch(/^chatgpt\.com: snippet: .*; read once more in a fresh session$/);
    expect(r.events.at(-1)).toMatchObject({ type: "seat.read" });
    expect(r.events.at(-1)!.msg).toContain("read once more after a refused code");
    expect(r.store.seatCatalog("chatgpt.com")).not.toBeNull();
  });

  it("tries once more only once, and only after a refused code", async () => {
    const twice = retrying([refused, refused]);
    expect((await twice.reader.read("chatgpt.com")).ok).toBe(false);
    expect(twice.asked).toHaveLength(2);
    const other = retrying([outcome({ ok: false, failure: "host: navigate to example.com/, outside the hosts given", answer: null })]);
    expect((await other.reader.read("chatgpt.com")).ok).toBe(false);
    expect(other.asked).toHaveLength(1);
    expect(other.events.some((e) => e.type === "seat.read_retried")).toBe(false);
  });
});

describe("a reading that would make the catalog worse (card c1)", () => {
  it("card SO1: a reading that reached the home says the site is signed in, stored or refused as worse; one at the sign-in page says it is not", async () => {
    const { store, events } = setup();
    const seen: string[] = [];
    const sawSignIn = (_site: string, sight: string) => seen.push(sight);
    expect((await new SeatReader({ ...readerDeps(store, events), sawSignIn }).read("chatgpt.com")).ok).toBe(true);
    const lacking = { ...READING, modes: (READING.modes as { via: string[] }[]).filter((m) => m.via.at(-1) !== "Chat") };
    expect((await new SeatReader({ ...readerDeps(store, events, lacking), sawSignIn }).read("chatgpt.com")).ok).toBe(false);
    await new SeatReader({ ...readerDeps(store, events, { ...READING, reached: "Sign in" }), sawSignIn }).read("chatgpt.com");
    expect(seen).toEqual(["good", "good", "signed_out"]);
  });

  it("is kept beside the stored catalog, with a row, until the manager accepts it or a reading agrees", async () => {
    const { reader, store, events } = setup();
    const notes: [string, string | null][] = [];
    const pushed: string[] = [];
    const noted = new SeatReader({ ...readerDeps(store, events), noteReading: (site, why) => notes.push([site, why]), onStored: (stored) => pushed.push(stored.readAt) });
    expect((await noted.read("chatgpt.com")).ok).toBe(true);
    // A stored reading goes to the bridge's catalog document (card t1, commit 3).
    expect(pushed).toEqual([store.seatCatalog("chatgpt.com")!.readAt]);
    const held = store.seatCatalog("chatgpt.com")!;
    // A reading that lacks Chat: refused, the stored catalog stays.
    const lacking = { ...READING, modes: (READING.modes as { via: string[] }[]).filter((m) => m.via.at(-1) !== "Chat") };
    const worse = new SeatReader({ ...readerDeps(store, events, lacking), noteReading: (site, why) => notes.push([site, why]), onStored: (stored) => pushed.push(stored.readAt) });
    expect(await worse.read("chatgpt.com")).toMatchObject({ ok: false, why: "it lacks chat, which the stored catalog holds" });
    // A refused one does not.
    expect(pushed).toHaveLength(1);
    expect(store.seatCatalog("chatgpt.com")).toMatchObject({ readAt: held.readAt, refused: { why: "it lacks chat, which the stored catalog holds" } });
    expect(events.at(-1)).toMatchObject({ type: "seat.read_refused", level: "warn" });
    expect(notes.at(-1)).toEqual(["chatgpt.com", "it lacks chat, which the stored catalog holds"]);
    // A reading that agrees replaces it and clears the row.
    expect((await noted.read("chatgpt.com")).ok).toBe(true);
    expect(store.seatCatalog("chatgpt.com")!.refused).toBeNull();
    expect(notes.at(-1)).toEqual(["chatgpt.com", null]);
    void reader;
  });

  // Card G0 (17 December): a reading that reached the site and found none of the stored modes marks each not drivable, keeping the models.
  it("marks every mode it lacks not drivable when it reached the site and found none, and a good reading clears it (card G0)", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const pushed: string[] = [];
    await new SeatReader(readerDeps(store, events)).read("chatgpt.com");
    const held = store.seatCatalog("chatgpt.com")!;
    expect(drivable(held, "chat")).toBe(true);
    const none = { ...READING, modes: [] };
    // Card CT1: where the models came from another machine, they stay said to be its; only the marks and this machine's own reading are new.
    const other = new Store(":memory:");
    await new SeatReader(readerDeps(other, [])).read("chatgpt.com");
    const taken = { by: "mini", readAt: "2026-11-13T08:00:00.000Z", catalog: "{}" };
    other.takeSeatCatalog("chatgpt.com", { ...held.catalog, readAt: taken.readAt }, taken);
    await new SeatReader({ ...readerDeps(other, [], none), now: () => new Date("2026-11-13T09:20:00Z") }).read("chatgpt.com");
    expect([other.seatCatalog("chatgpt.com")!.taken, other.seatCatalog("chatgpt.com")!.readAt, drivable(other.seatCatalog("chatgpt.com"))]).toEqual([taken, "2026-11-13T09:20:00.000Z", false]);
    const later = new SeatReader({ ...readerDeps(store, events, none), now: () => new Date("2026-11-13T09:20:00Z"), onStored: (stored) => pushed.push(stored.readAt) });
    expect(await later.read("chatgpt.com")).toMatchObject({ ok: false, why: expect.stringContaining("it lacks work, chat") });
    const marked = store.seatCatalog("chatgpt.com")!;
    // The models and levels stand; each mode is marked, in our sentence; the reading's own is kept beside it.
    expect(marked.readAt).toBe("2026-11-13T09:20:00.000Z");
    expect(marked.catalog.modes.map((m) => [m.id, m.models.length])).toEqual(held.catalog.modes.map((m) => [m.id, m.models.length]));
    expect(marked.catalog.levels).toEqual(held.catalog.levels);
    for (const m of marked.catalog.modes) expect(m.refusing).toEqual({ kind: "not_drivable", message: `The controls of chatgpt.com's ${m.id} mode were not found at the last reading; trying again will not help until a reading finds them.` });
    expect(marked.refused).toMatchObject({ why: expect.stringContaining("it lacks work, chat") });
    expect(pushed).toEqual(["2026-11-13T09:20:00.000Z"]);
    expect(events.at(-1)).toMatchObject({ type: "seat.read_refused" });
    expect(events.at(-1)!.msg).toContain("marked not drivable");
    // Drivable and its reason follow the mark, whatever the check found.
    expect(drivable(marked)).toBe(false);
    expect(drivable(marked, "chat")).toBe(false);
    expect(notDrivable(marked, "chat")).toContain("were not found at the last reading");
    expect(notDrivable(marked)).toContain("were not found at the last reading");
    // A later good reading replaces the catalog, and so clears it.
    expect((await new SeatReader(readerDeps(store, events)).read("chatgpt.com")).ok).toBe(true);
    const cleared = store.seatCatalog("chatgpt.com")!;
    expect(cleared.catalog.modes.every((m) => m.refusing === undefined)).toBe(true);
    expect(drivable(cleared, "chat")).toBe(true);
    expect(cleared.refused).toBeNull();
  });

  // Card n3 (17:24Z, 23 November): chatgpt.com's Codex left the site and its table; a catalog that held it is not made
  // worse by a reading without it, while a mode the table holds is still lost.
  it("counts a lost mode only where the site's table still holds it (card n3)", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    await new SeatReader(readerDeps(store, events)).read("chatgpt.com");
    const held = store.seatCatalog("chatgpt.com")!;
    const codex = { id: "codex", label: "Codex", via: ["Codex"], long: true as const, temporary: false, address: null, effort: null, tools: [], models: [] };
    store.putSeatCatalog({ ...held, catalog: { ...held.catalog, modes: [...held.catalog.modes, codex] } });
    const later = { ...READING, couldNot: [{ step: 2, mode: null }, { step: 4, mode: "Work" }, { step: 4, mode: "work" }, { step: 9, mode: null }, { step: 3, mode: "Codex" }, "words of the model's"] };
    expect(await new SeatReader(readerDeps(store, events, later)).read("chatgpt.com")).toMatchObject({ ok: true });
    expect(store.seatCatalog("chatgpt.com")!.catalog.modes.map((m) => m.id).sort()).toEqual(["chat", "work"]);
    // Card n4: counted by step and mode, the model's words never kept; anything else dropped and counted.
    expect(events.at(-1)!.msg).toContain("; couldNot: step 2 ×1, step 4 in work ×2; 3 couldNot entries dropped");
    expect(events.at(-1)!.msg).not.toContain("words");
    expect(worseThan({ ...held.catalog, modes: [...held.catalog.modes, codex] }, held.catalog, { modes: 0 })).toBeNull();
    expect(worseThan(held.catalog, { ...held.catalog, modes: held.catalog.modes.filter((m) => m.id !== "work") }, { modes: 0 })).toBe("it lacks work, which the stored catalog holds");
    // 17 November's reading as recorded: Chat and Work by the two-switch path are still taken; Codex is dropped, counted.
    const old = catalogFrom(THIRD as unknown as Reading, "2026-11-17T19:13:19.386Z")!;
    expect(old.catalog.modes.map((m) => [m.id, m.via])).toEqual([["work", ["ChatGPT", "Work"]], ["chat", ["ChatGPT", "Chat"]]]);
    expect(old.dropped.modes).toBe(1);
  });

  // Card w3 (20:55Z, 23 November): Work was found on GPT-6 Luna at High after a reading said it had put Work back. The
  // put-back is read by our pick code, as found and at the end, mode by mode.
  it("refuses a reading whose picker our code read otherwise at the end, and says where it could not read it", async () => {
    const pick = (mode: string, checked: string[], now: number) => real("chatgpt.com", { mode, model: checked[0]!, effort: now });
    const deps = (picks: [string, string][]) => {
      const base = readerDeps(store, events);
      return {
        ...base,
        browse: (request: BrowseRequest) => {
          request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
          for (const [mode, text] of picks) request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS).pick(mode), text, false);
          return Promise.resolve(outcome());
        },
      } as SeatReaderDeps;
    };
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    // Card au-c: found in Chat, as the picks of a page give it (each mode's own switch), so read in Chat first and last.
    const moved = await new SeatReader(deps([["chat", pick("chat", ["GPT-6"], 1)], ["work", pick("work", ["Default"], 0)], ["work", pick("work", ["GPT-6 Luna"], 2)], ["chat", pick("chat", ["GPT-6"], 1)]])).read("chatgpt.com");
    expect(moved).toMatchObject({ ok: false, why: "our code read work's model and effort otherwise at the end than as found" });
    expect(store.seatCatalog("chatgpt.com")).toBeNull();
    // Card w3c: a mode whose picker the reading read but our code did not read twice is refused, not noted.
    const unread = await new SeatReader(deps([["work", pick("work", ["Default"], 0)], ["work", pick("work", ["Default"], 0)]])).read("chatgpt.com");
    expect(unread).toMatchObject({ ok: false, why: "our code did not read chat's picker both before and after its walk (chat: 0 picks), so its put-back was not read" });
    expect(store.seatCatalog("chatgpt.com")).toBeNull();
    const back = await new SeatReader(deps([["chat", pick("chat", ["GPT-6"], 1)], ["work", pick("work", ["Default"], 0)], ["work", pick("work", ["Default"], 0)], ["chat", pick("chat", ["GPT-6"], 1)]])).read("chatgpt.com");
    expect(back).toMatchObject({ ok: true });
  });

  // Card w3b: which of model, effort and the mode switch our code read otherwise, the catalog's words only.
  it("names the model, the effort and the mode switch apart", () => {
    // Card au-c: each pick as our pick code reads a page (test/fixtures/seats/pickers.ts), its switch the mode's own.
    const c = (mode: "work" | "chat", model: string, effort: number) => realPick("chatgpt.com", { mode, model, effort });
    const MODES = [
      { id: "work", effort: { values: ["Light", "Medium", "High", "Extra High", "Max"] } },
      { id: "chat", effort: { values: ["Instant", "Medium", "High"] } },
    ];
    // Work's effort alone (its slider), Chat's too; found in Chat and read there last, so the switch did not move.
    const out = pickedBack([c("chat", "GPT-6", 1), c("work", "Default", 0), c("work", "Default", 2), c("chat", "GPT-6", 2)], MODES);
    expect(out).toEqual({ moved: [{ mode: "work", parts: ["effort"] }, { mode: "chat", parts: ["effort"] }], switched: false, unchecked: [] });
    // Left in Work: the switch moved, nothing else.
    expect(pickedBack([c("chat", "GPT-6", 1), c("work", "Default", 0), c("chat", "GPT-6", 1), c("work", "Default", 0)], MODES)).toEqual({ moved: [], switched: true, unchecked: [] });
    expect(pickedBack([c("work", "Default", 0), c("work", "GPT-6 Luna", 0)], MODES)).toEqual({ moved: [{ mode: "work", parts: ["model"] }], switched: false, unchecked: ["chat"] });
    // gemini's chat effort as a checked item of its own list.
    const GEMINI = [{ id: "chat", effort: { values: ["Low", "Medium", "High"] } }];
    const g = (effort: string) => realPick("gemini.google.com", { mode: "chat", model: "Everyday help", effort });
    expect(pickedBack([g("Low"), g("Medium")], GEMINI, null, true)).toEqual({ moved: [{ mode: "chat", parts: ["effort"] }], switched: false, unchecked: [] });
  });

  // Card w3d (1): gemini's thinking level is a list inside the picker; a pick read without it open is not a read.
  it("takes a pick as a read of a picker whose effort is a list only when that list was open", () => {
    // Card au-c: as our pick code reads gemini's picker, the level list open (a level given) or not (none given).
    const p = (mode: string, checked: string[]) => realPick("gemini.google.com", { mode, model: checked[0]!, effort: checked[1] ?? null });
    const MODES = [
      { id: "chat", effort: { values: ["Low", "Medium", "High"] } },
      { id: "task", effort: null },
    ];
    // The list shown both times: read, and the same.
    // Found in Chat and read there last (card au-c: each pick's switch the mode's own).
    expect(pickedBack([p("chat", ["Everyday help", "Medium"]), p("task", ["Everyday help"]), p("task", ["Everyday help"]), p("chat", ["Everyday help", "Medium"])], MODES, null, true)).toEqual({ moved: [], switched: false, unchecked: [] });
    // Once without the list: chat was not read twice, so it is unchecked (and a reading listing its models is refused);
    // a mode with no effort needs no list.
    expect(pickedBack([p("chat", ["Everyday help"]), p("task", ["Everyday help"]), p("task", ["Everyday help"]), p("chat", ["Everyday help", "Medium"])], MODES, null, true).unchecked).toEqual(["chat"]);
    // An earlier session's first pick read without the list is no base: two of this session's own are needed.
    const base = { modes: { chat: p("chat", ["Everyday help"]) }, switch: ["Chat"] };
    expect(pickedBack([p("chat", ["Everyday help", "High"])], MODES, base, true).unchecked).toEqual(["chat", "task"]);
    // Elsewhere (no list in the picker) as before.
    expect(pickedBack([p("chat", ["Everyday help"]), p("chat", ["Everyday help"])], MODES).unchecked).toEqual(["task"]);
    // The pick code says how many menus were shown beside its reading.
    expect(snippetsFor(SITE_DRIVERS["gemini.google.com"], NAME, READING_FNS).boot).toContain('const n=[...document.querySelectorAll(\'[role="menu"]\')].filter(shown).length;');
  });

  // Card G6: a refusal for unread pickers says by count how many picks there were and how many showed a thinking level.
  it("counts a mode's picks and those with a thinking level in the refusal for unread pickers (card G6)", () => {
    const p = (checked: string[]) => realPick("gemini.google.com", { mode: "chat", model: checked[0]!, effort: checked[1] ?? null });
    const MODES = [{ id: "chat", effort: { values: ["Low", "Medium", "High"] } }];
    const gemini = SITE_DRIVERS["gemini.google.com"];
    expect(unreadPickWords(gemini, ["chat"], [p(["Everyday help"]), p(["Everyday help"]), p(["Everyday help", "Low"])], MODES)).toBe(" (chat: 3 picks, 1 with a thinking level)");
    expect(unreadPickWords(gemini, ["chat"], [], MODES)).toBe(" (chat: 0 picks, 0 with a thinking level)");
    expect(unreadPickWords(SITE_DRIVERS["chatgpt.com"], ["work"], [], MODES)).toBe(" (work: 0 picks)");
    expect(unreadPickWords(gemini, [], [], MODES)).toBe("");
  });

  // Card w3d (5): the tools menu's on/off states read by our code at each mode's start and end; a reading only looks.
  // Card t1b: gemini has two short modes once Task is a turn mode; each mode's tools by its own tagged reads.
  it("reads each short mode's tools from its own tagged reads where a site has two short modes (card t1b)", () => {
    const t = (items: [string, string | null, string, string][]) => ({ seat: "tools" as const, mode: "chat", items, steady: true });
    const reads = [t([["menuitemcheckbox", "true", "Deep research", ""], ["menuitem", null, "Upload files", ""], ["menuitem", null, "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]])];
    expect(codedToolsOn("gemini.google.com", reads)).toBeNull();
    expect(codedToolsOn("gemini.google.com", reads, true)).toEqual(["research"]);
  });

  // Card MT1: gemini's "+" menu on the visits where it keeps Deep research, Guided learning and Personal Intelligence in "More tools".
  it("reads gemini's tools on from its top menu and its \"More tools\" together, and tells nothing where that list was not read", () => {
    const t = (items: [string, string | null, string, string][]) => ({ seat: "tools" as const, mode: "chat", items, steady: true });
    const top = (canvas: string): [string, string | null, string, string][] => [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", canvas, "Canvas", ""], ["menuitem", null, "More tools", ""]];
    const open = (canvas: string, deep: string): [string, string | null, string, string][] => [...top(canvas), ["menuitemcheckbox", deep, "Deep research", ""], ["menuitemcheckbox", "false", "Guided learning", ""], ["menuitemcheckbox", "true", "Personal Intelligence", "Labs"]];
    const on = (canvas: string, deep: string) => codedToolsOn("gemini.google.com", [t(top(canvas)), t(open(canvas, deep)), t(top(canvas)), t(open(canvas, deep))], true);
    expect(on("false", "false")).toEqual([]);
    expect(on("false", "true")).toEqual(["research"]);
    expect(on("true", "true")!.sort()).toEqual(["canvas", "research"]);
    expect(codedToolsOn("gemini.google.com", [t(top("false")), t(top("false"))], true)).toBeNull();
    expect(codedToolsOn("gemini.google.com", [t([["menuitemcheckbox", "false", "Guided learning", ""], ...top("false")])], true)).toBeNull();
  });

  it("compares a mode's tools states, first against last, by role and label, and names the mode only", () => {
    const t = (mode: string, items: [string, string | null, string, string][]) => ({ seat: "tools" as const, mode, items, steady: true });
    const off = t("chat", [["menuitemcheckbox", "false", "Web search", ""], ["menuitem", null, "Upload files", ""], ["switch", "true", "Memory", ""]]);
    const on = t("chat", [["menuitemcheckbox", "true", "Web search", ""], ["menuitem", null, "Upload files", ""], ["switch", "true", "Memory", ""]]);
    const sub = t("chat", [["switch", "false", "A connector", ""]]);
    expect(toolsMoved([off, sub, off, sub], ["chat"])).toEqual({ moved: [], unread: [] });
    expect(toolsMoved([off, sub, on, sub], ["chat", "work"])).toEqual({ moved: ["chat"], unread: ["work"] });
    // A picker's choice is no tool's state.
    expect(toolsMoved([t("chat", [["menuitemradio", "true", "GPT-6", ""]]), t("chat", [["menuitemradio", "false", "GPT-6", ""]])], ["chat"]).moved).toEqual([]);
  });

  // Card au-b (6, audit finding 12): the stop names are the driver's; a count that does not fit the slider is refused.
  it("refuses a reading whose effort stops do not count the slider our pick code read", async () => {
    const s = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS);
    const pick = (mode: string, max: number) => JSON.stringify({ seat: "pick", mode, checked: [mode === "work" ? "Default" : "GPT-6"], slider: [1, max] });
    const deps = (max: number) => {
      const base = readerDeps(store, events);
      return {
        ...base,
        browse: (request: BrowseRequest) => {
          request.rules!.snippets!.onResult(s.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
          for (const m of ["work", "chat", "work", "chat"]) request.rules!.snippets!.onResult(s.pick(m), pick(m, m === "work" ? max : 2), false);
          return Promise.resolve(outcome());
        },
      } as SeatReaderDeps;
    };
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const work = new SeatReader(deps(4)).read("chatgpt.com");
    const workStops = (await work).ok ? store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!.effort?.values.length : null;
    // The reading's own Work stops: whatever they number, a slider of another count is refused.
    const store2 = new Store(":memory:");
    const other = await new SeatReader({ ...deps(workStops === 3 ? 4 : 2), store: store2 } as SeatReaderDeps).read("chatgpt.com");
    expect(other).toMatchObject({ ok: false });
    expect(other.ok ? "" : other.why).toContain("in work the effort's stops it named do not count the slider's our code read");
  });

  it("refuses a reading whose tools code read a state otherwise at a mode's end, and notes a mode not read twice", async () => {
    const pick = (mode: string) => real("chatgpt.com", AS_FOUND["chatgpt.com"][mode]!);
    const tools = (mode: string, state: string) => JSON.stringify({ seat: "tools", mode, items: [["menuitemcheckbox", state, "Web search", ""]], steady: true });
    const s = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS);
    const deps = (results: [string, string][]) => {
      const base = readerDeps(store, events);
      return {
        ...base,
        browse: (request: BrowseRequest) => {
          request.rules!.snippets!.onResult(s.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
          for (const [code, text] of results) request.rules!.snippets!.onResult(code, text, false);
          return Promise.resolve(outcome());
        },
      } as SeatReaderDeps;
    };
    // Found in Chat, read there first and last (card au-c).
    const picks: [string, string][] = ["chat", "work", "work", "chat"].map((m) => [s.pick(m), pick(m)]);
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const moved = await new SeatReader(deps([...picks, [s.tools("work"), tools("work", "false")], [s.tools("work"), tools("work", "true")], [s.tools("chat"), tools("chat", "false")], [s.tools("chat"), tools("chat", "false")]])).read("chatgpt.com");
    expect(moved).toMatchObject({ ok: false, why: "our code read a tool's state in work otherwise at the end than as found" });
    expect(moved.ok ? "" : moved.why).not.toContain("Web search");
    expect(store.seatCatalog("chatgpt.com")).toBeNull();
    const once = await new SeatReader(deps([...picks, [s.tools("work"), tools("work", "false")], [s.tools("work"), tools("work", "false")], [s.tools("chat"), tools("chat", "false")]])).read("chatgpt.com");
    expect(once).toMatchObject({ ok: true });
    expect(events.at(-1)!.msg).toContain("; no tools state read twice by our code in chat");
    // The reading is told to run each mode's tools code first and after step 5, never the menu code, for the tools menu.
    expect(readingPrompt("chatgpt.com", NAME)).toContain(`in Work, ${s.tools("work")}`);
    expect(s.tools("work")).toBe(`await (window.${NAME}?${NAME}.tools("work"):JSON.stringify({seat:"missing"}))`);
  });

  // Card w3b: claude.ai's reading of 20:56Z dropped its chat mode, and nothing said how it was read.
  it("says how a dropped mode was read, by the table's own words and lengths, and takes claude.ai's chat as Claude or Chat", () => {
    const claude = fromSecondReadingLike();
    const made = catalogFrom({ ...claude, modes: [{ ...claude.modes[0]!, mode: "Cowork", via: ["Claude", "Cowork"] }, { ...claude.modes[0]!, mode: "Claude", via: ["Claude"] }] } as unknown as Reading, "2026-11-23T21:45:00Z")!;
    expect(made.droppedVia).toEqual([{ mode: "Cowork", via: ["Claude", "Cowork"] }]);
    expect(made.catalog.modes.map((m) => [m.id, m.via])).toEqual([["chat", ["Claude"]]]);
    const odd = catalogFrom({ ...claude, modes: [{ ...claude.modes[0]!, mode: "Something else", via: ["Something else"] }] } as unknown as Reading, "2026-11-23T21:45:00Z")!;
    expect(odd.droppedVia).toEqual([{ mode: "#14", via: ["#14"] }]);
    // The former path is still taken.
    expect(catalogFrom({ ...claude, modes: [{ ...claude.modes[0]!, mode: "Chat", via: ["Chat"] }] } as unknown as Reading, "2026-11-23T21:45:00Z")!.catalog.modes.map((m) => m.id)).toEqual(["chat"]);
  });

  // Card w3c: a reading that ends early after its first pick leaves those picks as the page as found.
  describe("a reading that ends early (card w3c)", () => {
    // Card au-c: as our pick code reads the page; found in Work, so each session reads Work first and, when whole, last.
    const pickOf = (mode: string, checked: string[], now: number) => real("chatgpt.com", { mode, model: checked[0]!, effort: now });
    const failing = (failure: string) => outcome({ ok: false, failure, answer: null });
    function early(sessions: { picks: [string, string][]; result: BrowseOutcome }[]) {
      const store = new Store(":memory:");
      const events: { level: string; type: string; msg: string }[] = [];
      const rows: unknown[] = [];
      const asked: BrowseRequest[] = [];
      const reader = new SeatReader({
        ...readerDeps(store, events),
        noteRestore: (site, left) => rows.push([site, left]),
        browse: (request) => {
          asked.push(request);
          const s = sessions.shift()!;
          request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
          for (const [mode, text] of s.picks) request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS).pick(mode), text, false);
          return Promise.resolve(s.result);
        },
      });
      return { store, events, rows, asked, reader };
    }
    const refused = 'snippet: javascript_tool ran code that is not one of the runner\'s snippets (217 characters; nearest the "boot" snippet, parting at character 6)';

    it("tells the retry to put each mode back to the first session's first picks, and judges it against them", async () => {
      const h = early([
        { picks: [["work", pickOf("work", ["Default"], 0)], ["chat", pickOf("chat", ["GPT-6"], 1)], ["work", pickOf("work", ["GPT-6 Luna"], 2)]], result: failing(refused) },
        // The retry found Work where the first left it, and leaves it there: judged against the first session's picks.
        { picks: [["work", pickOf("work", ["GPT-6 Luna"], 2)], ["chat", pickOf("chat", ["GPT-6"], 1)], ["chat", pickOf("chat", ["GPT-6"], 1)], ["work", pickOf("work", ["GPT-6 Luna"], 2)]], result: outcome() },
      ]);
      expect(await h.reader.read("chatgpt.com")).toMatchObject({ ok: false, why: "our code read work's model and effort otherwise at the end than as found" });
      expect(h.asked[1]!.prompt).toContain('Before anything else, put each mode back to how our code read it before that reading changed anything: in Work, the model picker with "Default" checked, its effort slider at stop 0 of 4; in Chat, the model picker with "GPT-6" checked, its effort slider at stop 1 of 2; and the mode switch on "Work".');
      // The retry that puts it back stores.
      const ok = early([
        { picks: [["work", pickOf("work", ["Default"], 0)], ["chat", pickOf("chat", ["GPT-6"], 1)]], result: failing(refused) },
        { picks: [["work", pickOf("work", ["Default"], 0)], ["chat", pickOf("chat", ["GPT-6"], 1)], ["chat", pickOf("chat", ["GPT-6"], 1)], ["work", pickOf("work", ["Default"], 0)]], result: outcome() },
      ]);
      expect(await ok.reader.read("chatgpt.com")).toMatchObject({ ok: true });
    });

    it("puts the page back by its own session where no retry follows, and says so; else the owner's restore row", async () => {
      const back = early([
        { picks: [["work", pickOf("work", ["Default"], 0)], ["work", pickOf("work", ["GPT-6 Luna"], 2)]], result: failing("the call ran out of time") },
        { picks: [["work", pickOf("work", ["Default"], 0)]], result: outcome({ answer: "DONE" }) },
      ]);
      expect(await back.reader.read("chatgpt.com")).toMatchObject({ ok: false });
      expect(back.asked).toHaveLength(2);
      expect(back.asked[1]!.prompt).toContain("Put chatgpt.com's model pickers back as an earlier reading found them");
      expect(back.events.find((e) => e.type === "seat.read_put_back")!.msg).toBe("chatgpt.com: a reading ended early; our own put-back read every mode back as the first session found it");
      expect(back.rows).toEqual([["chatgpt.com", null]]);
      const stuck = early([
        { picks: [["work", pickOf("work", ["Default"], 0)], ["work", pickOf("work", ["GPT-6 Luna"], 2)]], result: failing("the call ran out of time") },
        { picks: [["work", pickOf("work", ["GPT-6 Luna"], 2)]], result: outcome({ answer: "DONE" }) },
      ]);
      await stuck.reader.read("chatgpt.com");
      expect(stuck.events.find((e) => e.type === "seat.read_put_back")!.msg).toBe("chatgpt.com: a reading ended early; our own put-back could not put back work's model and effort");
      expect(stuck.rows).toEqual([["chatgpt.com", { found: 'after a reading that ended early, work: "Default" checked, its effort slider at stop 0 of 4', left: 'work: "GPT-6 Luna" checked, its effort slider at stop 2 of 4' }]]);
      // A session that ended before its first pick leaves nothing to put back.
      const none = early([{ picks: [], result: failing("the call ran out of time") }]);
      await none.reader.read("chatgpt.com");
      expect(none.asked).toHaveLength(1);
    });
  });

  // Card au-c: gemini's and claude.ai's readings with their pickers as our pick code reads a page: gemini's chat with its
  // level among the checked items, Task without one; claude.ai's radios "Claude" and "Code".
  it("stores gemini's and claude.ai's readings whose pickers our pick code read the same before and after", async () => {
    for (const site of ["gemini.google.com", "claude.ai"] as const) {
      const store = new Store(":memory:");
      const events: { level: string; type: string; msg: string }[] = [];
      const reading = fromSecondReading(answer(`second-${site}`));
      const reader = new SeatReader({
        ...readerDeps(store, events, reading),
        browse: (request) => {
          request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS[site]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":true}', false);
          picksBack(request, site);
          return Promise.resolve(outcome({ answer: reading }));
        },
      });
      const done = await reader.read(site);
      expect([site, done.ok ? "stored" : done.why]).toEqual([site, "stored"]);
      expect(events.at(-1)!.msg).not.toContain("picker put-back not read by our code");
    }
  });

  // Card CN1, the seam between the menu code's read and the catalog: a stored reading's refusing names the connector our code found on, by our own table's name.
  it("stores claude.ai's refusing with the connector our menu code found on, named from the table, and another one as another connector", async () => {
    const run = async (rows: string[][]) => {
      const store = new Store(":memory:");
      const events: { level: string; type: string; msg: string }[] = [];
      const reading = fromSecondReading(answer("second-claude.ai"));
      const s = snippetsFor(SITE_DRIVERS["claude.ai"], NAME, READING_FNS);
      const items = [["menuitemcheckbox", "true", "Claude in Chrome", ""], ...rows.map(([label]) => ["switch", "true", label, ""])];
      const tools = JSON.stringify({ seat: "tools", mode: "chat", items, steady: true });
      const reader = new SeatReader({
        ...readerDeps(store, events, reading),
        browse: (request) => {
          request.rules!.snippets!.onResult(snippetsFor(SITE_DRIVERS["claude.ai"]).check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":true}', false);
          picksBack(request, "claude.ai");
          for (let n = 0; n < 2; n++) request.rules!.snippets!.onResult(s.tools("chat"), tools, false);
          return Promise.resolve(outcome({ answer: reading }));
        },
      });
      const done = await reader.read("claude.ai");
      expect([done.ok ? "stored" : done.why]).toEqual(["stored"]);
      return store.seatCatalog("claude.ai")!.catalog.modes.find((m) => m.id === "chat")!.refusing ?? null;
    };
    const ours = await run([["Personal Finance"], ["Plaid"]]);
    expect(ours).toMatchObject({ kind: "tools", unless: "acting" });
    expect(ours!.message).toContain("(connector: Personal Finance)");
    const other = await run([["Jane's Bank Link"], ["Personal Finance"]]);
    expect(other!.message).toContain("(connector: Personal Finance, another connector)");
    expect(JSON.stringify(other)).not.toContain("Jane");
    // Nothing on but the switched browser and the tolerated Plaid: nothing refuses.
    expect(await run([["Plaid"]])).toBeNull();
  });

  // Card n3: a turn's tools marks go with the catalog they were set on; a refused reading leaves them.
  it("clears the site's turn marks when a reading is stored, and not when it is refused", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    await new SeatReader(readerDeps(store, events)).read("chatgpt.com");
    store.setSeatToolMark("chatgpt.com", "chat", ["connector"], new Date("2026-11-23T16:36:51Z"));
    const lacking = { ...READING, modes: (READING.modes as unknown as { via: string[] }[]).filter((m) => m.via.at(-1) !== "Chat") };
    expect((await new SeatReader(readerDeps(store, events, lacking)).read("chatgpt.com")).ok).toBe(false);
    expect(store.seatToolMark("chatgpt.com", "chat")).not.toBeNull();
    expect((await new SeatReader(readerDeps(store, events)).read("chatgpt.com")).ok).toBe(true);
    expect(store.seatToolMark("chatgpt.com", "chat")).toBeNull();
  });

  it("refuses a reading that empties a short mode of its models, where the stored catalog holds some (card F7)", async () => {
    // gemini, 12 November: every picker label read as "Quick answers 3.5 Flash-Lite" and dropped by the allowlist.
    const { store, events } = setup();
    const notes: [string, string | null][] = [];
    expect((await new SeatReader(readerDeps(store, events)).read("chatgpt.com")).ok).toBe(true);
    const held = store.seatCatalog("chatgpt.com")!;
    expect(held.catalog.modes.find((m) => m.id === "chat")!.models.length).toBeGreaterThan(0);
    const joined = { ...READING, modes: (READING.modes as { via: string[]; models: { label: string }[] }[]).map((m) => (m.via.at(-1) === "Chat" ? { ...m, models: m.models.map((x) => ({ ...x, label: `${x.label} 3.5 Flash-Lite` })) } : m)) };
    const out = await new SeatReader({ ...readerDeps(store, events, joined), noteReading: (site, why) => notes.push([site, why]) }).read("chatgpt.com");
    expect(out).toMatchObject({ ok: false, why: "it holds no models in chat, where the stored catalog holds some" });
    expect(store.seatCatalog("chatgpt.com")).toMatchObject({ readAt: held.readAt, refused: { why: "it holds no models in chat, where the stored catalog holds some" } });
    expect(store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "chat")!.models.length).toBe(held.catalog.modes.find((m) => m.id === "chat")!.models.length);
  });

  it("refuses a reading that did not put a picker or an effort back as it found it, stored or not (card s4's found)", async () => {
    const modes = READING.modes as { mode: string; modelFound: string | null; modelCurrent: string | null }[];
    const moved = { ...READING, modes: modes.map((m, i) => (i === 0 ? { ...m, modelCurrent: "GPT-6 Astra" } : m)) };
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const notes: [string, string | null][] = [];
    const first = new SeatReader({ ...readerDeps(store, events, moved), noteReading: (site, why) => notes.push([site, why]) });
    expect(await first.read("chatgpt.com")).toMatchObject({ ok: false, why: `it did not put back ${modes[0]!.mode} as it found it` });
    expect(store.seatCatalog("chatgpt.com")).toBeNull();
    expect(events.at(-1)).toMatchObject({ type: "seat.read_refused" });
    expect(notes.at(-1)![1]).toContain("did not put back");
    await new SeatReader(readerDeps(store, events)).read("chatgpt.com");
    await first.read("chatgpt.com");
    expect(store.seatCatalog("chatgpt.com")!.refused!.why).toBe(`it did not put back ${modes[0]!.mode} as it found it`);
  });

  it("is made the catalog by the manager's word, POST /api/seats/accept, and the row goes", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    await new SeatReader(readerDeps(store, events)).read("chatgpt.com");
    const lacking = { ...READING, modes: (READING.modes as { via: string[] }[]).filter((m) => m.via.at(-1) !== "Chat") };
    await new SeatReader(readerDeps(store, events, lacking)).read("chatgpt.com");
    const notes: [string, string | null][] = [];
    const fastify = Fastify();
    const pushed: string[][] = [];
    registerSeatRoutes(fastify, { reader: new SeatReader(readerDeps(store, events)), store, noteReading: (site, why) => notes.push([site, why]), onStored: (stored) => pushed.push(stored.catalog.modes.map((m) => m.id)) });
    await fastify.ready();
    const doc = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { site: string; refused: { why: string } | null }[] };
    expect(doc.sites[0]!.refused).toMatchObject({ why: "it lacks chat, which the stored catalog holds" });
    const accepted = await fastify.inject({ method: "POST", url: "/api/seats/accept", headers: { "content-type": "application/json" }, payload: '{"site":"chatgpt.com"}' });
    expect(accepted.statusCode).toBe(200);
    expect(store.seatCatalog("chatgpt.com")!.catalog.modes.map((m) => m.id)).not.toContain("chat");
    expect(notes).toEqual([["chatgpt.com", null]]);
    // The accepted catalog goes to the bridge's catalog document; a 404 sends nothing.
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).not.toContain("chat");
    expect((await fastify.inject({ method: "POST", url: "/api/seats/accept", headers: { "content-type": "application/json" }, payload: '{"site":"chatgpt.com"}' })).statusCode).toBe(404);
    expect(pushed).toHaveLength(1);
  });

  it("is drivable on the box and the model button, send aside, and only with a mode that does not run long", async () => {
    const { reader, store } = setup({ check: '{"seat":"check","box":true,"send":false,"modelButton":true,"temporaryOn":false}' });
    await reader.read("chatgpt.com");
    expect(drivable(store.seatCatalog("chatgpt.com"))).toBe(true);
    const stored = store.seatCatalog("chatgpt.com")!;
    expect(drivable({ ...stored, catalog: { ...stored.catalog, modes: stored.catalog.modes.filter((m) => m.long) } })).toBe(false);
  });

  describe("a check per mode (card x6 step b)", () => {
    const yes = '{"seat":"check","mode":"MODE","box":true,"send":false,"modelButton":true,"temporaryOn":false}';
    const noBox = '{"seat":"check","mode":"MODE","box":false,"send":false,"modelButton":true,"temporaryOn":false}';
    const as = (text: string, mode: string) => text.replace("MODE", mode);

    it("stores each mode's check beside the home check, and a mode found there is drivable though the home check was early", async () => {
      const { reader, store, events } = setup({ check: '{"seat":"check","box":false,"send":false,"modelButton":true,"temporaryOn":false}', modes: { work: as(yes, "work"), chat: as(yes, "chat") } });
      await reader.read("chatgpt.com");
      const stored = store.seatCatalog("chatgpt.com")!;
      expect(stored.check).toEqual({ box: false, send: false, modelButton: true, temporaryOn: false, modes: { work: { box: true, send: false, modelButton: true }, chat: { box: true, send: false, modelButton: true } } });
      expect([drivable(stored), drivable(stored, "work"), drivable(stored, "chat"), drivable(stored, "codex")]).toEqual([true, true, true, false]);
      expect(notDrivable(stored)).toBeNull();
      // Card n3: chatgpt.com's Codex left the site and its table.
      expect(notDrivable(stored, "codex")).toBe("its catalog holds no codex mode");
      expect(events.at(-1)!.msg).toContain("; by mode: work found, chat found;");
    });

    it("judges a mode on its own check, and says which mode lacked what", async () => {
      const { reader, store } = setup({ modes: { work: as(yes, "work"), chat: as(noBox, "chat") } });
      await reader.read("chatgpt.com");
      const stored = store.seatCatalog("chatgpt.com")!;
      expect([drivable(stored), drivable(stored, "work"), drivable(stored, "chat")]).toEqual([true, true, false]);
      expect(notDrivable(stored, "chat")).toBe("the check found no prompt box in chat");
      expect(notDrivable(stored, "nowhere")).toBe("its catalog holds no nowhere mode");
      const none = { ...stored, check: { ...stored.check!, modes: { work: { box: false, send: false, modelButton: true }, chat: { box: false, send: false, modelButton: false } } } };
      expect(drivable(none)).toBe(false);
      expect(notDrivable(none)).toBe("the check found no prompt box in work; the check found no prompt box and no model button in chat");
    });

    it("takes a mode's check alone when the home check did not run", async () => {
      const { reader, store } = setup({ check: null, modes: { chat: as(yes, "chat") } });
      await reader.read("chatgpt.com");
      const stored = store.seatCatalog("chatgpt.com")!;
      expect(stored.check).toMatchObject({ box: true, modelButton: true, modes: { chat: { box: true } } });
      expect([drivable(stored, "chat"), drivable(stored, "work")]).toEqual([true, true]);
    });
  });

  it("says why a site is not drivable, for the owner's page (plan 0756351)", async () => {
    const { reader, store } = setup({ check: '{"seat":"check","box":true,"send":false,"modelButton":true,"temporaryOn":false}' });
    await reader.read("chatgpt.com");
    const stored = store.seatCatalog("chatgpt.com")!;
    expect(notDrivable(stored)).toBeNull();
    expect(notDrivable(null)).toBe("not read yet");
    expect(notDrivable({ ...stored, check: null })).toBe("the reading's check did not run");
    expect(notDrivable({ ...stored, check: { ...stored.check!, box: false } })).toBe("the check found no prompt box");
    expect(notDrivable({ ...stored, check: { ...stored.check!, box: false, modelButton: false } })).toBe("the check found no prompt box and no model button");
    expect(notDrivable({ ...stored, catalog: { ...stored.catalog, modes: stored.catalog.modes.filter((m) => m.long) } })).toBe("every mode it read runs long");
  });

  it("tells the reading each site's modes, its temporary-chat control and what it calls memory", () => {
    expect(readingPrompt("chatgpt.com", NAME)).toContain('two modes on one switch: the Chat/Work switch at the top');
    expect(readingPrompt("chatgpt.com", NAME)).not.toContain("Switch mode");
    expect(readingPrompt("gemini.google.com", NAME)).toContain("hover it to read the tooltip");
    // Card G2: "Personal Intelligence" is a tool row of gemini's one-list "+" menu now, read there; the memory is said not to be shown apart.
    expect(readingPrompt("gemini.google.com", NAME)).toContain("memory is not shown apart in a new chat's menus");
    expect(readingPrompt("claude.ai", NAME)).toContain('the page may label it "Claude"');
  });
});

describe("the OpenRouter table", () => {
  it("reads the rows of the file bloomwinnow writes ({about, readAt, rows, noRow}), and a bare array", () => {
    const real = readFileSync("test/fixtures/seats/openrouter-rows.json", "utf8");
    const record: unknown[] = [];
    const rows = openRouterTable(CONFIG, (e) => record.push(e), () => real);
    expect(rows.length).toBe((JSON.parse(real) as { rows: unknown[] }).rows.length);
    expect(rows[0]).toMatchObject({ site: "chatgpt.com", names: "GPT-6.1 Sol", openrouter: "openai/gpt-6.1-sol" });
    expect(openRouterTable(CONFIG, (e) => record.push(e), () => JSON.stringify([{ site: "claude.ai", names: "Claude Haiku 5.5", openrouter: "anthropic/claude-haiku-5.5" }]))).toHaveLength(1);
    expect(record).toEqual([]);
    expect(openRouterTable(CONFIG, (e) => record.push(e), () => '{"about":"no rows"}')).toEqual([]);
    expect(record).toMatchObject([{ type: "seat.table_unread" }]);
  });

  // Card or1 (contract 1.3.25-draft, §5.4): the file's approximate section and noRow, beside its rows.
  const DOC = {
    about: "x",
    rows: [{ site: "chatgpt.com", names: "GPT-6.2 Sol", openrouter: "openai/gpt-6.2-sol" }],
    approximate: {
      about: "by judgment",
      rows: [
        { site: "chatgpt.com", mode: "chat", names: "GPT-6.2", openrouter: "openai/gpt-6.2-sol", why: "w", settledBy: "s" },
        { site: "chatgpt.com", names: "GPT-6", openrouter: "openai/gpt-6-sol", why: "w", settledBy: "s" },
        { site: "chatgpt.com", mode: 3, names: "GPT-5", openrouter: "openai/gpt-5" },
        { site: "example.com", names: "X", openrouter: "x/x" },
      ],
    },
    noRow: [{ site: "chatgpt.com", names: null, label: "Default", why: "a router" }, { site: "claude.ai", names: "Opus 3", why: "w" }, { site: "chatgpt.com", names: null }, "junk"],
  };
  it("loads the approximate rows marked, a row's mode kept, and noRow by names or label (card or1)", () => {
    const record: unknown[] = [];
    expect(openRouterFile(CONFIG, (e) => record.push(e), () => JSON.stringify(DOC))).toEqual({
      rows: [
        { site: "chatgpt.com", names: "GPT-6.2 Sol", openrouter: "openai/gpt-6.2-sol" },
        { site: "chatgpt.com", names: "GPT-6.2", openrouter: "openai/gpt-6.2-sol", approx: true, mode: "chat" },
        { site: "chatgpt.com", names: "GPT-6", openrouter: "openai/gpt-6-sol", approx: true },
      ],
      noRow: [{ site: "chatgpt.com", names: null, label: "Default" }, { site: "claude.ai", names: "Opus 3" }],
    });
    // Card or2: the two rows dropped (a mode not a word, a site not ours) counted by kind, never named.
    expect(record).toEqual([{ level: "warn", type: "seat.table_unread", msg: "2 rows dropped: 2 not a row" }]);
    expect(openRouterTable(CONFIG, () => undefined, () => JSON.stringify(DOC))).toHaveLength(3);
  });

  it("says a malformed approximate section and ignores it, the exact rows still loaded (card or1)", () => {
    for (const approximate of ["x", { rows: 5 }, null, []]) {
      const record: { type: string; msg: string }[] = [];
      expect(openRouterFile(CONFIG, (e) => record.push(e), () => JSON.stringify({ ...DOC, approximate })).rows).toEqual([{ site: "chatgpt.com", names: "GPT-6.2 Sol", openrouter: "openai/gpt-6.2-sol" }]);
      expect(record).toEqual([{ level: "warn", type: "seat.table_unread", msg: "the OpenRouter table's approximate section is not {rows: [...]}; its rows are ignored, the exact rows kept" }]);
    }
  });

  // Card or2 (worker three's rv11): the file is another repo's; untrusted input.
  it("keeps a row only with the site's vendor's well-shaped id, saying the drops by count and kind, never their text (card or2)", () => {
    const long = `openai/${"x".repeat(1_000_020)}`;
    const parsed = parseOpenRouter(JSON.stringify({ rows: [
      { site: "chatgpt.com", names: "A", openrouter: "anthropic/claude-x" },
      { site: "claude.ai", names: "B", openrouter: "openai/gpt-x" },
      { site: "chatgpt.com", names: "C", openrouter: long },
      { site: "chatgpt.com", names: "D", openrouter: "openai/gpt-6.2-sol" },
      { site: "gemini.google.com", names: "E", openrouter: "google/gemini-4:free" },
      { site: "claude.ai", names: "F", openrouter: "Anthropic/claude-haiku-5.5" },
    ] }));
    expect(parsed.file.rows.map((r) => r.names)).toEqual(["D", "E", "F"]);
    expect(parsed.said).toEqual(["3 rows dropped: 2 another vendor's id, 1 no id shape"]);
    for (const id of ["openai/a b", "openai/", "/gpt", "openai/gpt/6", `openai/${"x".repeat(101)}`]) expect(parseOpenRouter(JSON.stringify({ rows: [{ site: "chatgpt.com", names: "X", openrouter: id }] })).said).toEqual(["1 row dropped: 1 no id shape"]);
    expect(parseOpenRouter(JSON.stringify({ rows: [{ site: "chatgpt.com", names: "X", openrouter: `openai/${"x".repeat(100)}` }] })).said).toEqual([]);
    // Card or3: the vendor is its prefix with the slash, never a longer word beginning with it.
    for (const id of ["openaix/y", "openai-evil/x"]) expect(parseOpenRouter(JSON.stringify({ rows: [{ site: "chatgpt.com", names: "X", openrouter: id }] })).said).toEqual(["1 row dropped: 1 another vendor's id"]);
  });

  // Card s8: bloomwinnow's file also carries the program surfaces' rows (40 exact and 4 approximate on 9 December), which
  // the seats do not read: skipped without a count, so the warning at every start says only what is malformed.
  it("skips a program surface's rows without counting them, and still counts a row that is nothing we know (card s8)", () => {
    const surfaces = ["claude-code", "codex", "opencode", "hermes", "antigravity"];
    const rows = [{ site: "chatgpt.com", names: "A", openrouter: "openai/a" }, ...surfaces.map((site) => ({ site, id: "x", names: "N", openrouter: "anthropic/n" }))];
    const parsed = parseOpenRouter(JSON.stringify({ rows, approximate: { rows: [{ site: "claude-code", names: "N", openrouter: "anthropic/n" }, { site: "claude.ai", names: "B", openrouter: "anthropic/b" }] } }));
    expect(parsed.file.rows.map((r) => r.names)).toEqual(["A", "B"]);
    expect(parsed.said).toEqual([]);
    const odd = parseOpenRouter(JSON.stringify({ rows: [{ site: "chatgpt.com", names: "A", openrouter: "openai/a" }, { site: "somewhere", names: "N", openrouter: "openai/n" }, null, "text", { site: 5, names: "N", openrouter: "x/y" }] }));
    expect(odd.file.rows).toHaveLength(1);
    expect(odd.said).toEqual(["4 rows dropped: 4 not a row"]);
  });

  it("keeps the first row of one kind for one names in one scope, counting the rest (card or2)", () => {
    const parsed = parseOpenRouter(JSON.stringify({
      rows: [{ site: "chatgpt.com", names: "A", openrouter: "openai/first" }, { site: "chatgpt.com", names: "A", openrouter: "openai/second" }],
      approximate: { rows: [
        { site: "chatgpt.com", mode: "chat", names: "A", openrouter: "openai/approx-chat" },
        { site: "chatgpt.com", mode: "chat", names: "A", openrouter: "openai/approx-chat-again" },
        { site: "chatgpt.com", mode: "work", names: "A", openrouter: "openai/approx-work" },
        { site: "chatgpt.com", names: "A", openrouter: "openai/approx-any" },
        { site: "chatgpt.com", names: "A", openrouter: "openai/approx-any-again" },
      ] },
    }));
    expect(parsed.file.rows.map((r) => r.openrouter)).toEqual(["openai/first", "openai/approx-chat", "openai/approx-work", "openai/approx-any"]);
    expect(parsed.said).toEqual(["3 rows dropped: 3 a second row for one names"]);
  });

  it("says a file that is not JSON by its size, never the parser's words; one over 1 MB is not read (card or2)", () => {
    const text = '{"rows": [{"why": "A PRIVATE WORD';
    expect(parseOpenRouter(text)).toEqual({ file: { rows: [], noRow: [] }, said: [`the OpenRouter table is not JSON (${text.length} bytes)`], ok: false });
    const record: { msg: string }[] = [];
    openRouterFile(CONFIG, (e) => record.push(e), () => text);
    expect(JSON.stringify(record)).not.toContain("PRIVATE");
    expect(parseOpenRouter(" ".repeat(ROWS_FILE_MAX + 1))).toMatchObject({ said: [`the OpenRouter table is over 1 MB (${ROWS_FILE_MAX + 1} bytes); it is not read`], ok: false });
  });

  it("reads the file once per path, times and size, says its trouble once, and keeps the last good table over 1 MB (cards or2, or3)", () => {
    const record: { msg: string }[] = [];
    let stat = { mtimeMs: 1, ctimeMs: 1, size: 100 };
    let text = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "A", openrouter: "anthropic/x" }, { site: "chatgpt.com", names: "B", openrouter: "openai/b" }] });
    let reads = 0;
    const rows = openRouterCache((e) => record.push(e), { stat: () => stat, read: () => (reads++, text) }, () => new Date("2026-11-24T20:00:00Z"));
    for (let i = 0; i < 3; i++) expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["B"]);
    expect(reads).toBe(1);
    expect(record.map((e) => e.msg)).toEqual(["1 row dropped: 1 another vendor's id"]);
    stat = { mtimeMs: 2, ctimeMs: 2, size: 100 };
    text = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "C", openrouter: "openai/c" }] });
    expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["C"]);
    expect(reads).toBe(2);
    // Card or3: the same size and modification time with a new change time is read again (no tool sets it).
    stat = { mtimeMs: 2, ctimeMs: 3, size: 100 };
    text = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "D", openrouter: "openai/d" }] });
    expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["D"]);
    expect(reads).toBe(3);
    stat = { mtimeMs: 4, ctimeMs: 4, size: ROWS_FILE_MAX + 1 };
    expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["D"]);
    expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["D"]);
    expect(reads).toBe(3);
    expect(record.map((e) => e.msg).slice(1)).toEqual([`the OpenRouter table is over 1 MB (${ROWS_FILE_MAX + 1} bytes); it is not read; the table read at 2026-11-24T20:00:00.000Z stands`]);
  });

  // Card or3 (the manager's ruling: a `git pull` of the contract clone rewrites the file under us): every failure of a
  // path that once loaded keeps its last good table, said once per change with its kind; empty only where none loaded.
  it("keeps the last good table on every failure of a file that once loaded, said once each, never a failed parse as good (card or3)", () => {
    const record: { msg: string }[] = [];
    let n = 0;
    let stat: { mtimeMs: number; ctimeMs: number; size: number } | null = null;
    let text = "";
    let unreadable = false;
    const rows = openRouterCache((e) => record.push(e), {
      stat: () => {
        if (!stat) throw new Error("ENOENT: no such file");
        return stat;
      },
      read: () => {
        if (unreadable) throw new Error("EACCES: permission denied");
        return text;
      },
    }, () => new Date(`2026-11-24T20:0${n}:00Z`));
    const next = (to: string | null, opts: { size?: number; unreadable?: boolean } = {}) => {
      n++;
      stat = to === null ? null : { mtimeMs: n, ctimeMs: n, size: opts.size ?? to.length };
      text = to ?? "";
      unreadable = opts.unreadable ?? false;
      return rows(CONFIG).rows.map((r) => r.names);
    };
    // Nothing good yet: each failure gives no table.
    expect(next("not json")).toEqual([]);
    expect(record.at(-1)!.msg).toBe("the OpenRouter table is not JSON (8 bytes); no table was read before, so none stands");
    const good = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "A", openrouter: "openai/a" }] });
    expect(next(good)).toEqual(["A"]);
    const at = "the table read at 2026-11-24T20:02:00.000Z stands";
    const said = record.length;
    expect(next("{}")).toEqual(["A"]);
    expect(next("{\"rows\": [")).toEqual(["A"]);
    expect(next(good, { unreadable: true })).toEqual(["A"]);
    expect(next(good, { size: ROWS_FILE_MAX + 1 })).toEqual(["A"]);
    expect(next(null)).toEqual(["A"]);
    // Asked again with nothing changed: nothing said again.
    expect(rows(CONFIG).rows.map((r) => r.names)).toEqual(["A"]);
    expect(record.slice(said).map((e) => e.msg)).toEqual([
      `the OpenRouter table could not be read: not {rows: [...]}; ${at}`,
      `the OpenRouter table is not JSON (10 bytes); ${at}`,
      `the OpenRouter table could not be read: EACCES: permission denied; ${at}`,
      `the OpenRouter table is over 1 MB (${ROWS_FILE_MAX + 1} bytes); it is not read; ${at}`,
      `the OpenRouter table could not be read: ENOENT: no such file; ${at}`,
    ]);
    // A good file again is read and stands in its turn.
    const better = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "B", openrouter: "openai/b" }] });
    expect(next(better)).toEqual(["B"]);
    expect(next("{}")).toEqual(["B"]);
    expect(record.at(-1)!.msg).toBe("the OpenRouter table could not be read: not {rows: [...]}; the table read at 2026-11-24T20:08:00.000Z stands");
  });


  it("writes one seat.unmatched warn at a reading, naming the site, each mode and its labels (card or1)", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const file = JSON.stringify({ rows: [{ site: "chatgpt.com", names: "GPT-6 Sol", openrouter: "openai/gpt-6-sol" }], approximate: { rows: [{ site: "chatgpt.com", mode: "chat", names: "GPT-6", openrouter: "openai/gpt-6-sol" }] }, noRow: [{ site: "chatgpt.com", names: "GPT-5.6 Terra" }, { site: "chatgpt.com", names: null, label: "GPT-5.6 Luna" }] });
    await new SeatReader({ ...readerDeps(store, events), readTable: () => file }).read("chatgpt.com");
    expect(events.filter((e) => e.type === "seat.unmatched")).toEqual([
      { level: "warn", type: "seat.unmatched", msg: "chatgpt.com shows labels with no OpenRouter row and none in the file's noRow: work: GPT-6.1 Sol, GPT-6.1 Terra, GPT-6 Astra, GPT-6 Luna, GPT-5.6 Sol; chat: GPT-5.6 Sol" },
    ]);
    const stored = store.seatCatalog("chatgpt.com")!.catalog;
    expect(stored.modes.find((m) => m.id === "chat")!.models.find((m) => m.label === "GPT-6")).toMatchObject({ openrouter: "openai/gpt-6-sol", openrouterApprox: true });
    // Every label matched or excused: no event.
    const none: typeof events = [];
    const all = JSON.stringify({ rows: ["GPT-6", "GPT-6.1 Sol", "GPT-6.1 Terra", "GPT-6 Astra", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Sol", "GPT-5.6 Terra", "GPT-5.6 Luna"].map((names) => ({ site: "chatgpt.com", names, openrouter: `openai/${names.toLowerCase().replaceAll(" ", "-")}` })) });
    await new SeatReader({ ...readerDeps(new Store(":memory:"), none), readTable: () => all }).read("chatgpt.com");
    expect(none.filter((e) => e.type === "seat.unmatched")).toEqual([]);
    expect(none.some((e) => e.type === "seat.read")).toBe(true);
  });
});

describe("the readings' schedule and refusals", () => {
  it("is due from 04:15 New York time for two hours, once a day, for the sites not read since", () => {
    // 12 November 2026 is EST: 04:15 there is 09:15Z.
    expect(setup({ now: new Date("2026-11-12T09:14:00Z") }).reader.due(new Date("2026-11-12T09:14:00Z"))).toEqual([]);
    const { reader, store } = setup();
    expect(reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    expect(reader.due(new Date("2026-11-12T11:16:00Z"))).toEqual([]);
    store.putSeatCatalog({ site: "claude.ai", readAt: "2026-11-12T09:16:00.000Z", catalog: { site: "claude.ai", readAt: "x", plan: null, temporaryChat: null, memory: null, modes: [], levels: {} }, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: null });
    expect(reader.due(new Date("2026-11-12T09:30:00Z"))).toEqual(["chatgpt.com", "gemini.google.com"]);
  });

  it("reads a site again only when its reading is read_every_days old (card rd1; 7 by default, 1 daily)", () => {
    const stored = (site: "chatgpt.com" | "gemini.google.com" | "claude.ai", readAt: string) => ({ site, readAt, catalog: { site, readAt, plan: null, temporaryChat: null, memory: null, modes: [], levels: {} }, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: null });
    const weekly = setup({ config: seatsSchema.parse({}) });
    expect(seatsSchema.parse({}).read_every_days).toBe(7);
    // The slot of 12 November is 09:15Z; six days back is 6 November 09:15Z.
    weekly.store.putSeatCatalog(stored("chatgpt.com", "2026-11-06T09:15:00.000Z"));
    weekly.store.putSeatCatalog(stored("gemini.google.com", "2026-11-06T09:14:59.000Z"));
    expect(weekly.reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual(["gemini.google.com", "claude.ai"]);
    // Card CT1: a catalog taken from another machine that a turn found otherwise is due at this slot, though this machine's own reading is young.
    const held = weekly.store.seatCatalog("chatgpt.com")!;
    weekly.store.takeSeatCatalog("chatgpt.com", { ...held.catalog, readAt: "2026-11-11T09:20:00.000Z" }, { by: "mini", readAt: "2026-11-11T09:20:00.000Z", catalog: "{}" });
    expect(weekly.reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual(["gemini.google.com", "claude.ai"]);
    weekly.store.noteTakenDiffers("chatgpt.com", "2026-11-11T12:00:00.000Z");
    expect(weekly.reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    const daily = setup({ config: seatsSchema.parse({ read_every_days: 1 }) });
    daily.store.putSeatCatalog(stored("chatgpt.com", "2026-11-11T19:01:50.000Z"));
    expect(daily.reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    expect(() => seatsSchema.parse({ read_every_days: 0 })).toThrow();
  });

  it("reads nothing on its own at the slot when scheduled_readings is false (card L3b; default true, as the mini runs)", () => {
    expect(seatsSchema.parse({}).scheduled_readings).toBe(true);
    const off = setup({ config: seatsSchema.parse({ scheduled_readings: false }) });
    expect(off.reader.due(new Date("2026-11-12T09:15:00Z"))).toEqual([]);
    off.reader.tick(new Date("2026-11-12T09:16:00Z"));
    expect(off.reader.busy).toBe(false);
  });

  // Card c1: the daily test follows a scheduled reading only, never one on demand.
  it("hands a scheduled reading's outcomes to the daily test, and an on-demand reading's to nothing", async () => {
    const store = new Store(":memory:");
    const events: { level: string; type: string; msg: string }[] = [];
    const handed: string[][] = [];
    const reader = new SeatReader({ ...readerDeps(store, events), afterScheduled: (out) => handed.push(out.map((o) => `${o.site} ${o.ok}`)) });
    await reader.read("chatgpt.com");
    expect(handed).toEqual([]);
    reader.tick(new Date("2026-11-12T09:16:00Z"));
    while (reader.busy) await new Promise((go) => setTimeout(go, 1));
    await new Promise((go) => setTimeout(go, 5));
    expect(handed).toHaveLength(1);
    expect(handed[0]!.map((h) => h.split(" ")[0])).toEqual(["gemini.google.com", "claude.ai"]);
  });

  it("tries each site once per slot: a failed reading waits for the next day", async () => {
    const { reader, asked } = setup({ result: outcome({ ok: false, failure: "the owner's Chrome is not open", answer: null }) });
    reader.tick(new Date("2026-11-12T09:16:00Z"));
    while (reader.busy) await new Promise((go) => setTimeout(go, 1));
    expect(asked.map((r) => r.hosts![0])).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    reader.tick(new Date("2026-11-12T09:17:00Z"));
    expect(reader.busy).toBe(false);
    expect(asked).toHaveLength(3);
  });

  it("is refused during a make and while a reading runs, and without the seats block", async () => {
    expect(setup({ make: true }).reader.start()).toEqual({ refused: "make_running" });
    expect(setup({ config: null }).reader.start()).toEqual({ refused: "not_configured" });
    const { reader } = setup();
    const first = reader.start(["chatgpt.com"]);
    expect(reader.start()).toEqual({ refused: "reading" });
    await (first as { started: Promise<unknown> }).started;
    expect(reader.busy).toBe(false);
  });
});

describe("the catalog routes", () => {
  async function app(opts: Parameters<typeof setup>[0] = {}) {
    const s = setup(opts);
    const fastify = Fastify();
    registerSeatRoutes(fastify, { reader: s.reader, store: s.store });
    await fastify.ready();
    return { ...s, fastify };
  }

  it("gives each chat-kind mode's drivable and reason (card x6 step b)", async () => {
    const { fastify, reader } = await app({ modes: { work: '{"seat":"check","mode":"work","box":true,"send":false,"modelButton":true,"temporaryOn":false}', chat: '{"seat":"check","mode":"chat","box":false,"send":false,"modelButton":true,"temporaryOn":false}' } });
    await reader.read("chatgpt.com");
    const doc = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { site: string; drivable: boolean; byMode: unknown[] }[] };
    expect(doc.sites[0]).toMatchObject({ site: "chatgpt.com", drivable: true, byMode: [{ mode: "work", drivable: true, reason: null }, { mode: "chat", drivable: false, reason: "the check found no prompt box in chat" }] });
    expect(doc.sites[1]!.byMode).toEqual([]);
  });

  it("says no seat is drivable while the owner's Chrome is not running (card t1, commit 4)", async () => {
    const s = setup();
    const fastify = Fastify();
    let running = false;
    registerSeatRoutes(fastify, { reader: s.reader, store: s.store, chromeRunning: async () => running });
    await fastify.ready();
    await s.reader.read("chatgpt.com");
    const closed = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { drivable: boolean; reason: string | null; byMode: { drivable: boolean; reason: string | null }[] }[] };
    expect(closed.sites[0]).toMatchObject({ drivable: false, reason: "the owner's Chrome is not running" });
    expect(closed.sites[0]!.byMode.every((m) => !m.drivable && m.reason === "the owner's Chrome is not running")).toBe(true);
    // A site with its own reason keeps it.
    expect(closed.sites[1]).toMatchObject({ drivable: false, reason: "not read yet" });
    running = true;
    const open = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { drivable: boolean; reason: string | null }[] };
    expect(open.sites[0]).toMatchObject({ drivable: true, reason: null });
  });

  it("says of a catalog read on another machine who read it, this machine's own reading, and what a differing page waits for (card CT1)", async () => {
    const s = setup();
    const fastify = Fastify();
    let here = false;
    registerSeatRoutes(fastify, { reader: s.reader, store: s.store, readsHere: () => here });
    await fastify.ready();
    await s.reader.read("chatgpt.com");
    const row = async () => ((await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: Record<string, unknown>[] }).sites[0]!;
    const own = await row();
    expect(["readBy", "ownReadAt", "pageDiffers"].filter((k) => k in own)).toEqual([]);
    const taken = { by: "mini", readAt: "2027-01-02T09:20:00.000Z", catalog: "{}" };
    s.store.takeSeatCatalog("chatgpt.com", { ...s.store.seatCatalog("chatgpt.com")!.catalog, readAt: taken.readAt }, taken);
    const got = await row();
    expect(got).toMatchObject({ readAt: taken.readAt, readBy: "mini", ownReadAt: own["readAt"], drivable: true, check: own["check"] });
    expect("pageDiffers" in got).toBe(false);
    s.store.noteTakenDiffers("chatgpt.com", "2027-01-02T10:00:00.000Z");
    expect((await row())["pageDiffers"]).toEqual({ at: "2027-01-02T10:00:00.000Z", next: "waits: another machine does the readings" });
    here = true;
    expect((await row())["pageDiffers"]).toEqual({ at: "2027-01-02T10:00:00.000Z", next: "read here at the next readings hour" });
  });

  it("publishes the config's limits on each catalog, never stored with it (card e1)", async () => {
    const s = setup();
    const fastify = Fastify();
    let limits = limitsConfigured(seatsSchema.parse({ limits: { "chatgpt.com": { input_chars: 59_800, reply_chars: 40_000, modes: { chat: { input_chars: 9_000 } } } } }).limits);
    registerSeatRoutes(fastify, { reader: s.reader, store: s.store, limits: () => limits });
    await fastify.ready();
    await s.reader.read("chatgpt.com");
    const doc = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { catalog: { limits?: unknown; modes: { id: string; limits?: unknown }[] } | null }[] };
    expect(doc.sites[0]!.catalog!.limits).toEqual({ inputChars: 59_800, replyChars: 40_000 });
    expect(doc.sites[0]!.catalog!.modes.find((m) => m.id === "chat")!.limits).toEqual({ inputChars: 9_000 });
    expect(s.store.seatCatalog("chatgpt.com")!.catalog.limits).toBeUndefined();
    // A changed config shows at once, no reading needed.
    limits = {};
    const after = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { sites: { catalog: { limits?: unknown } | null }[] };
    expect(after.sites[0]!.catalog!.limits).toBeUndefined();
    // The schema takes positive whole numbers only.
    expect(() => seatsSchema.parse({ limits: { "chatgpt.com": { input_chars: -1 } } })).toThrow();
    expect(() => seatsSchema.parse({ limits: { "chatgpt.com": { input: 5 } } })).toThrow();
  });

  it("answers 503 not_configured without a seats block", async () => {
    const { fastify } = await app({ config: null });
    expect((await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).statusCode).toBe(503);
    expect((await fastify.inject({ method: "POST", url: "/api/seats/read" })).json()).toEqual({ error: "not_configured", message: "seats is not configured (no seats block in the config)" });
  });

  it("starts a reading on a POST with no body, as curl -X POST sends it, and one site by a JSON body", async () => {
    const { fastify, asked, reader } = await app();
    const all = await fastify.inject({ method: "POST", url: "/api/seats/read" });
    expect(all.statusCode).toBe(202);
    expect(all.json()).toEqual({ reading: ["chatgpt.com", "gemini.google.com", "claude.ai"] });
    while (reader.busy) await new Promise((go) => setTimeout(go, 1));
    const one = await fastify.inject({ method: "POST", url: "/api/seats/read", headers: { "content-type": "application/json" }, payload: '{"site":"claude.ai"}' });
    expect(one.statusCode).toBe(202);
    while (reader.busy) await new Promise((go) => setTimeout(go, 1));
    expect(asked.map((r) => r.hosts![0])).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai", "claude.ai"]);
    const bad = await fastify.inject({ method: "POST", url: "/api/seats/read", headers: { "content-type": "application/json" }, payload: '{"site":"example.com"}' });
    expect(bad.statusCode).toBe(400);
  });

  it("refuses a reading during a make with 409 rate_limited", async () => {
    const { fastify } = await app({ make: true });
    const refused = await fastify.inject({ method: "POST", url: "/api/seats/read" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "rate_limited" });
  });

  it("gives every site, read or not, with when it was read and whether it can be driven", async () => {
    const { fastify, reader } = await app();
    await reader.read("chatgpt.com");
    const doc = (await fastify.inject({ method: "GET", url: "/api/seats/catalog" })).json() as { reading: boolean; sites: { site: string; readAt: string | null; drivable: boolean; reason: string | null; catalog: unknown }[] };
    expect(doc.reading).toBe(false);
    expect(doc.sites.map((s) => [s.site, s.readAt, s.drivable, s.reason])).toEqual([
      ["chatgpt.com", "2026-11-12T09:20:00.000Z", true, null],
      ["gemini.google.com", null, false, "not read yet"],
      ["claude.ai", null, false, "not read yet"],
    ]);
  });
});

// Card (c2-claude, plan 792d08e): claude.ai's menus as the code read them at 16:25Z, 12 November.
describe("the tools a new chat starts with, by the menu code (card c2-claude)", () => {
  const plus = { items: [["menuitem", null, "Upload or add files", ""], ["menuitem", null, "Connectors", ""], ["menuitemcheckbox", "false", "Research", ""], ["menuitemcheckbox", "true", "Memory", ""]] as [string | null, string | null, string, string][], steady: true };
  const connectors = { steady: true, items: [["menuitem", null, "Add connector", ""], ["menuitem", null, "Manage connectors", ""], ["menuitemcheckbox", "true", "Claude in Chrome", ""], ["menuitem", null, "Tool access", ""]] as [string | null, string | null, string, string][] };
  // Card n1 (16:07Z to 16:14Z, 23 November): "Plugins" in place of Connectors, its first row "Claude in Chrome".
  const plugins = { steady: true, items: [["menuitemcheckbox", "true", "Claude in Chrome", ""], ["menuitem", null, "A further list", ""], ["menuitem", null, "Another list", ""], ["menuitem", null, "A plugin", ""]] as [string | null, string | null, string, string][] };

  it("reads claude.ai's browser connector on from its own checked state, memory and unchecked items left out", () => {
    expect(codedToolsOn("claude.ai", [plus, connectors])).toEqual(["browser"]);
    const off = { steady: true, items: connectors.items.map((i) => (i[2] === "Claude in Chrome" ? (["menuitemcheckbox", "false", i[2], ""] as [string, string, string, string]) : i)) };
    expect(codedToolsOn("claude.ai", [plus, off])).toEqual([]);
  });

  // Card CN1: the connector rows found on, by label (the page's own words), for a refusal that says which; only a comparison with the site's table lets one through.
  it("gives the labels of the connector rows on beside the kinds, the browser (switched) and the tolerated Plaid and memory left out", () => {
    const rows = { steady: true, items: [["menuitemcheckbox", "true", "Claude in Chrome", ""], ["switch", "true", "Plaid", ""], ["switch", "true", "Personal Finance", ""], ["switch", "true", "A Bank Link", ""], ["switch", "false", "Off Row", ""], ["menuitemcheckbox", "true", "Memory", ""]] as [string | null, string | null, string, string][] };
    expect(codedToolsRead("claude.ai", [plus, rows])).toEqual({ kinds: ["browser", "connector"], connectors: ["Personal Finance", "A Bank Link"] });
    expect(codedToolsOn("claude.ai", [plus, rows])).toEqual(["browser", "connector"]);
    expect(codedToolsRead("claude.ai", [plus])).toBeNull();
    const onlyBrowser = { steady: true, items: [["menuitemcheckbox", "true", "Claude in Chrome", ""]] as [string | null, string | null, string, string][] };
    expect(codedToolsRead("claude.ai", [plus, onlyBrowser])).toEqual({ kinds: ["browser"], connectors: [] });
  });

  // Plan 85ddc87: the reading ran the menu code in the model picker too; its checked choice fell to `connector`.
  it("takes no picker choice for a tool: only on/off items count", () => {
    const picker = { steady: true, items: [["menuitemradio", "true", "Sonnet 5.5", ""], ["option", "true", "Medium", ""], ["menuitemradio", "false", "Opus 5.5", ""]] as [string | null, string | null, string, string][] };
    expect(codedToolsOn("claude.ai", [plus, connectors, picker])).toEqual(["browser"]);
  });

  it("cannot tell from a menu not read whole, nor where a site has two short modes", () => {
    expect(codedToolsOn("claude.ai", [plus])).toBeNull();
    expect(codedToolsOn("chatgpt.com", [plus, connectors])).toBeNull();
  });

  it("reads claude.ai's Plugins submenu as it is now, and nothing from a menu still filling (card n1)", () => {
    expect(codedToolsOn("claude.ai", [plus, plugins])).toEqual(["browser"]);
    expect(codedToolsOn("claude.ai", [plus, { ...plugins, steady: false }])).toBeNull();
    expect(codedToolsOn("claude.ai", [{ items: plus.items }, plugins])).toBeNull();
    // Card n2: nor from a reading with a run that saw no visible item.
    expect(codedToolsOn("claude.ai", [plus, plugins, { steady: true, items: [] }])).toBeNull();
  });
});

// Card st2 (st1's measure of 24 November: chatgpt.com's Work slider is a ladder, each stop a model and an effort, its own
// line naming the effort alone; the reading had named five stops the page does not use).
describe("a slider's stops named by our code (card st2)", () => {
  const s = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS);
  const LADDER = [["GPT-6 Luna", "High"], ["GPT-6.1 Sol", "Light"], ["GPT-6.1 Sol", "Medium"], ["GPT-6 Astra", "Light"], ["GPT-6 Astra", "Medium"]];
  const LINES = ["High, 1 of 5.", "Light, 2 of 5.", "Medium, 3 of 5.", "Light, 4 of 5.", "Medium, 5 of 5."];
  const reads = (names: string[][], skip = -1) =>
    names.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, names.length - 1], line: LINES[i], btn: null }), ...(i === skip ? [] : [JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn })])]);
  const reader = (rs: string[], said: unknown = READING, store = new Store(":memory:")) => {
    const events: { level: string; type: string; msg: string }[] = [];
    const base = readerDeps(store, events, said);
    const deps = {
      ...base,
      browse: (request: BrowseRequest) => {
        request.rules!.snippets!.onResult(s.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
        picksBack(request);
        for (const r of rs) request.rules!.snippets!.onResult(s.stop("work"), r, false);
        return Promise.resolve(outcome({ answer: said }));
      },
    } as SeatReaderDeps;
    return { store, events, read: () => new SeatReader(deps).read("chatgpt.com") };
  };

  it("pairs each open read with the next shut one by place, and says a place not read whole", () => {
    const parsed = reads(LADDER).map((r) => JSON.parse(r) as StopRead);
    expect(stopsRead(parsed, "work")).toMatchObject({ names: ["GPT-6 Luna High", "GPT-6.1 Sol Light", "GPT-6.1 Sol Medium", "GPT-6 Astra Light", "GPT-6 Astra Medium"], lines: LINES, missing: [] });
    expect(stopsRead(parsed, "chat")).toBeNull();
    expect(stopsRead(reads(LADDER, 2).map((r) => JSON.parse(r) as StopRead), "work")!.missing).toEqual([2]);
  });

  it("keeps a ladder whose stops the reading named as our code read them, each stop's own line its note", async () => {
    const r = reader(reads(LADDER));
    expect(await r.read()).toMatchObject({ ok: true });
    const work = r.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!;
    expect(work.effort).toMatchObject({ kind: "ladder", values: ["GPT-6 Luna High", "GPT-6.1 Sol Light", "GPT-6.1 Sol Medium", "GPT-6 Astra Light", "GPT-6 Astra Medium"] });
    expect(work.effort!.notes).toMatchObject({ "GPT-6 Luna High": "High, 1 of 5.", "GPT-6 Astra Medium": "Medium, 5 of 5." });
  });

  // Card G1b (the first G1 reading, 17 December 2026): the button shows one line, the model without its "GPT-" and the effort ("6.2 Sol Medium"),
  // and the router's first stop as the effort word alone ("Instant"). Refused by st2j before: no stop of the picker's models.
  it("keeps a ladder whose button shows one line a stop, the model without its \"GPT-\" and the router's first stop an effort word alone (card G1b)", async () => {
    const five = [["Instant"], ["6.2 Sol Medium"], ["6.2 Sol High"], ["6.3 Astra Light"], ["6.3 Astra Medium"]];
    const said = (r: unknown) => ({ ...(r as { modes: { mode: string; models: unknown[] }[] }), modes: (r as { modes: { mode: string; models: unknown[] }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, models: [...m.models, ...["GPT-6.2 Sol", "GPT-6.3 Astra"].map((label) => ({ label, description: null, path: [], state: null }))] } : m)) });
    const r = reader(reads(five), said(READING));
    expect(await r.read()).toMatchObject({ ok: true });
    const work = r.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!;
    expect(work.effort).toMatchObject({ kind: "ladder", values: ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"], models: ["Default"] });
    expect(Object.keys(work.effort!.notes)).toContain("Instant");
    // An effort word alone at any other place is a stray, and so is a second "Instant"; the prior catalog stands.
    for (const bad of [[["Instant"], ["Medium"], ["6.2 Sol High"], ["6.3 Astra Light"], ["6.3 Astra Medium"]], [["Instant"], ["Instant"], ["6.2 Sol High"], ["6.3 Astra Light"], ["6.3 Astra Medium"]], [["6.2 Sol Medium"], ["Instant"], ["6.2 Sol High"], ["6.3 Astra Light"], ["6.3 Astra Medium"]]]) {
      const out = await reader(reads(bad), said(READING)).read();
      expect(out.ok, JSON.stringify(bad)).toBe(false);
    }
  });

  // Card st2b (worker three's review): our names stand whatever the reading said; its own list is said in the event.
  it("keeps our code's stops as a ladder where the reading named others, saying so; refuses only a stop not read whole", async () => {
    const today = [["GPT-6 Luna", "High"], ["GPT-6.2 Sol", "Light"], ["GPT-6.2 Sol", "Medium"], ["GPT-6.2 Astra", "Light"], ["GPT-6.2 Astra", "Medium"]];
    // Today's Work picker lists the GPT-6.2 models (the fixture's reading of 17 November does not).
    const withModels = (said: unknown) => ({ ...(said as { modes: { mode: string; models: unknown[] }[] }), modes: (said as { modes: { mode: string; models: unknown[] }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, models: [...m.models, ...["GPT-6.2 Sol", "GPT-6.2 Astra"].map((label) => ({ label, description: null, path: [], state: null }))] } : m)) });
    const r = reader(reads(today), withModels(READING));
    expect(await r.read()).toMatchObject({ ok: true });
    const work = r.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!;
    expect(work.effort).toMatchObject({ kind: "ladder", values: ["GPT-6 Luna High", "GPT-6.2 Sol Light", "GPT-6.2 Sol Medium", "GPT-6.2 Astra Light", "GPT-6.2 Astra Medium"], models: ["Default"] });
    expect(work.effort!.notes).toMatchObject({ "GPT-6.2 Astra Light": "Light, 4 of 5." });
    expect(r.events.find((e) => e.type === "seat.read")!.msg).toContain("; stops as our code read them, not as the reading named them (1): in work it named 5 stop(s) (GPT-6 Luna High; GPT-6.1 Sol Light; GPT-6.1 Sol Medium; GPT-6 Astra Light; GPT-6 Astra Medium) of ladder kind");
    // The 23 November reading's own way: an effort scale, Light to Max. Our stops stand, as a ladder.
    const scale = { ...READING, modes: (READING as unknown as { modes: { mode: string; effort: unknown }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"].map((label) => ({ label, note: null })), positions: null, found: "Light", current: "Light" } } : m)) };
    const old = reader(reads(today), withModels(scale));
    expect(await old.read()).toMatchObject({ ok: true });
    expect(old.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!.effort).toMatchObject({ kind: "ladder", values: ["GPT-6 Luna High", "GPT-6.2 Sol Light", "GPT-6.2 Sol Medium", "GPT-6.2 Astra Light", "GPT-6.2 Astra Medium"] });
    expect(old.events.find((e) => e.type === "seat.read")!.msg).toContain("in work it named 5 stop(s) (Light; Medium; High; Extra High; Max) of effort kind");
    const partial = await reader(reads(LADDER, 3)).read();
    expect(partial.ok ? "" : partial.why).toContain("in work our code did not read stop(s) 4 of its slider whole");
    // Card st2d (worker three's rv7b): in a mode whose rule gives the effort to its router (Work's ladder), a name that is
    // no stop of its picker's models refuses the mode (a half-drawn button, effort words alone), the prior catalog standing.
    const words = await reader(reads([["Light"], ["Medium"], ["High"], ["Extra High"], ["Max"]])).read();
    expect(words.ok ? "" : words.why).toContain('in work our code read "Medium", "High", "Extra High", "Max", no stop of its picker\'s models');
    // Card G1b: the first stop alone, an effort word with no model, is the router's ("Light" here), so it is not among the strays.
  });

  // Card st2d: two stops of one name (a button read before it updated) refuse the mode; Chat's three filed under Work are
  // refused by the count against our pick code's slider; Chat's own three, read in Chat, are its effort scale.
  it("refuses a stop read twice and Chat's stops filed under Work; keeps Chat's own as an effort scale", async () => {
    const dup = reader(reads([["GPT-6 Luna", "High"], ["GPT-6 Luna", "High"], ["GPT-6.1 Sol", "Medium"], ["GPT-6 Astra", "Light"], ["GPT-6 Astra", "Medium"]]));
    const twice = await dup.read();
    expect(twice.ok ? "" : twice.why).toContain('in work our code read the stop name "GPT-6 Luna High" twice, so a stop was read before its button changed');
    // And a refused reading's event carries the button's lines at each stop, as our code read them.
    expect(dup.events.find((e) => e.type === "seat.read_refused")!.msg).toContain("; the button at each stop: work [GPT-6 Luna|High; GPT-6 Luna|High; GPT-6.1 Sol|Medium; GPT-6 Astra|Light; GPT-6 Astra|Medium]");
    const filed = await reader(reads([["Instant"], ["Medium"], ["High"]])).read();
    expect(filed).toMatchObject({ ok: false });
    expect(filed.ok ? "" : filed.why).toContain("in work the slider our pick code read has 5 stop(s), not the 3 our stop code read");
    // The reading named three stops for Work's five: our five stand (the stop-count check of au-b stands aside for a mode
    // our code read whole; the count that matters is our pick code's slider against our stop read).
    const short = { ...READING, modes: (READING as unknown as { modes: { mode: string; effort: { values: unknown[] } }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, effort: { ...m.effort, values: m.effort.values.slice(0, 3) } } : m)) };
    const three = reader(reads(LADDER), short);
    expect(await three.read()).toMatchObject({ ok: true });
    expect(three.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "work")!.effort!.values).toHaveLength(5);
    const chatReads = ["Instant", "Medium", "High"].flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "chat", slider: [i, 2], line: `${btn}, ${i + 1} of 3.`, btn: null }), JSON.stringify({ seat: "stop", mode: "chat", slider: null, line: null, btn: [btn] })]);
    const chat = reader(chatReads);
    expect(await chat.read()).toMatchObject({ ok: true });
    expect(chat.store.seatCatalog("chatgpt.com")!.catalog.modes.find((m) => m.id === "chat")!.effort).toMatchObject({ kind: "effort", values: ["Instant", "Medium", "High"] });
    // Work with one effort-only name among four stops.
    const one = await reader(reads([["GPT-6 Luna", "High"], ["Light"], ["GPT-6.1 Sol", "Medium"], ["GPT-6 Astra", "Light"], ["GPT-6 Astra", "Medium"]])).read();
    expect(one.ok ? "" : one.why).toContain('in work our code read "Light", no stop of its picker\'s models');
  });

  // Card st2c (worker three's rv6): our own stop read's count against the slider our pick code read stays a refusal.
  it("refuses where the slider our pick code read counts other stops than our stop code read", async () => {
    const three = await reader(reads(LADDER.slice(0, 3))).read();
    expect(three.ok ? "" : three.why).toContain("in work the slider our pick code read has");
    expect(three.ok ? "" : three.why).toContain("not the 3 our stop code read");
  });
});

// Card st2e (the manager's ruling, superseding the Chat half of st2d): Chat never refuses a reading and is never a
// ladder; its values are our names' trailing effort words, else the prior catalog's effort stands. Work's picker models
// are this reading's and the prior catalog's.
describe("Chat's effort by our names' effort words; Work's models with the prior catalog's (card st2e)", () => {
  const s = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, READING_FNS);
  const TODAY = [["GPT-6 Luna", "High"], ["GPT-6.2 Sol", "Light"], ["GPT-6.2 Sol", "Medium"], ["GPT-6.2 Astra", "Light"], ["GPT-6.2 Astra", "Medium"]];
  const LINES = ["High, 1 of 5.", "Light, 2 of 5.", "Medium, 3 of 5.", "Light, 4 of 5.", "Medium, 5 of 5."];
  const work = TODAY.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, 4], line: LINES[i], btn: null }), JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn })]);
  const chat = (btns: string[][]) => btns.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "chat", slider: [i, 2], line: `${["Instant", "Medium", "High"][i]}, ${i + 1} of 3.`, btn: null }), JSON.stringify({ seat: "stop", mode: "chat", slider: null, line: null, btn })]);
  const models = (said: unknown, add: string[]) => ({ ...(said as { modes: { mode: string; models: unknown[] }[] }), modes: (said as { modes: { mode: string; models: unknown[] }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, models: [...m.models, ...add.map((label) => ({ label, description: null, path: [], state: null }))] } : m)) });
  const run = async (rs: string[], said: unknown, store = new Store(":memory:"), config: SeatsConfig = CONFIG) => {
    const events: { level: string; type: string; msg: string }[] = [];
    const deps = {
      ...readerDeps(store, events, said),
      config: () => config,
      browse: (request: BrowseRequest) => {
        request.rules!.snippets!.onResult(s.check, '{"seat":"check","box":true,"send":true,"modelButton":true,"temporaryOn":false}', false);
        picksBack(request);
        for (const r of rs) request.rules!.snippets!.onResult(s.stop("work"), r, false);
        return Promise.resolve(outcome({ answer: said }));
      },
    } as SeatReaderDeps;
    const out = await new SeatReader(deps).read("chatgpt.com");
    const mode = (id: string) => store.seatCatalog("chatgpt.com")?.catalog.modes.find((m) => m.id === id);
    return { out, store, events, mode };
  };
  const both = models(READING, ["GPT-6.2 Sol", "GPT-6.2 Astra"]);

  it("takes Chat's effort words from its button in each form it shows, never a ladder", async () => {
    for (const form of [[["Instant"], ["Medium"], ["High"]], [["6.2 Instant"], ["6.2 Medium"], ["6.2 High"]], [["GPT-6.2", "Instant"], ["GPT-6.2", "Medium"], ["GPT-6.2", "High"]]]) {
      const r = await run([...work, ...chat(form)], both);
      expect(r.out).toMatchObject({ ok: true });
      expect(r.mode("chat")!.effort).toMatchObject({ kind: "effort", values: ["Instant", "Medium", "High"] });
      expect(r.mode("chat")!.effort!.notes).toMatchObject({ Medium: "Medium, 2 of 3." });
      expect(r.mode("work")!.effort).toMatchObject({ kind: "ladder", values: TODAY.map((b) => b.join(" ")) });
    }
  });

  // Card st2f (worker three's rv7d, st2e's surviving mutants): two names with one tail, and a word outside the list, keep
  // the prior; a two-word effort is taken before its last word.
  it("keeps the prior Chat effort for two names of one tail or a word outside the list; takes a two-word effort whole", async () => {
    const first = await run([...work, ...chat([["Instant"], ["Medium"], ["High"]])], both);
    for (const btns of [[["Medium"], ["6.2 Medium"], ["High"]], [["Instant"], ["Medium"], ["Turbo"]]]) {
      const again = await run([...work, ...chat(btns)], both, first.store);
      expect(again.out).toMatchObject({ ok: true });
      expect(again.mode("chat")!.effort).toMatchObject({ kind: "effort", values: ["Instant", "Medium", "High"] });
    }
    const two = await run([...work, ...chat([["Extra High"], ["High"], ["Max"]])], both);
    expect(two.mode("chat")!.effort).toMatchObject({ kind: "effort", values: ["Extra High", "High", "Max"] });
  });

  it("keeps the prior Chat effort where a stop gives no effort word, while Work's five store in the same reading", async () => {
    const first = await run([...work, ...chat([["Instant"], ["Medium"], ["High"]])], both);
    expect(first.out).toMatchObject({ ok: true });
    const again = await run([...work, ...chat([["GPT-6.2"], ["Medium"], ["High"]])], both, first.store);
    expect(again.out).toMatchObject({ ok: true });
    expect(again.mode("chat")!.effort).toMatchObject({ kind: "effort", values: ["Instant", "Medium", "High"] });
    expect(again.mode("work")!.effort).toMatchObject({ kind: "ladder", values: TODAY.map((b) => b.join(" ")) });
    expect(again.events.find((e) => e.type === "seat.read")!.msg).toContain("in chat our code's stop names (GPT-6.2; Medium; High) give no effort value each, so the effort read before stands");
    // The button's own lines at each stop, as our code read them, in the event.
    expect(again.events.find((e) => e.type === "seat.read")!.msg).toContain("; the button at each stop: work [GPT-6 Luna|High; GPT-6.2 Sol|Light; GPT-6.2 Sol|Medium; GPT-6.2 Astra|Light; GPT-6.2 Astra|Medium], chat [(7 chars); Medium; High]");
  });

  // Card s8 (9 December, 09:17Z: chatgpt.com's chat step failed, no chat stop was read, and the stored chat effort was
  // lost with it, so levels 1 to 3 were refused and the daily test skipped). The manager's amendment (18:50Z re-read): the
  // prior stands only where the reading reports a step it could not do in that mode; a clean reading that finds no stops
  // leaves none, so a control gone from the page shows in the owner's levels.
  it("keeps the prior Chat effort where the reading could not do a step in Chat and named no effort, said; never where it read Chat cleanly (card s8)", async () => {
    // Each case reads against its own stored prior: a reading replaces the store's catalog.
    const prior = async () => (await run([...work, ...chat([["Instant"], ["Medium"], ["High"]])], both)).store;
    expect((await run([...work, ...chat([["Instant"], ["Medium"], ["High"]])], both)).mode("chat")!.effort).toMatchObject({ values: ["Instant", "Medium", "High"] });
    const withChat = (effort: unknown, couldNot?: unknown[]) => ({ ...both, ...(couldNot ? { couldNot } : {}), modes: (both as unknown as { modes: { mode: string; effort: unknown }[] }).modes.map((m) => (m.mode === "Chat" ? { ...m, effort } : m)) });
    const failed = withChat(null, [{ step: 4, mode: "chat" }]);
    const again = await run(work, failed, await prior());
    expect(again.out).toMatchObject({ ok: true });
    expect(again.mode("chat")!.effort).toMatchObject({ kind: "effort", values: ["Instant", "Medium", "High"] });
    expect(again.events.find((e) => e.type === "seat.read")!.msg).toContain("in chat our code read no stop and the reading named no effort, and the reading could not do a step there, so the effort read before stands");
    // The mode's word as the reading gives it (its label), and the same with the reading's other entries around it.
    expect((await run(work, withChat(null, [{ step: 2, mode: null }, { step: 4, mode: "Chat" }]), await prior())).mode("chat")!.effort).toMatchObject({ values: ["Instant", "Medium", "High"] });
    // The owner's levels 1 to 3 hold against it, as before the failed step.
    const label = (await run(work, both)).mode("chat")!.models[0]!.label;
    const levels = seatsSchema.parse({ openrouter_table: "/table.json", levels: { "chatgpt.com": { "1": { mode: "chat", model_label: label, effort: "Instant" }, "3": { mode: "chat", model_label: label, effort: "High" } } } });
    expect(Object.keys((await run(work, failed, await prior(), levels)).store.seatCatalog("chatgpt.com")!.catalog.levels).sort()).toEqual(["1", "3"]);
    // A reading that read Chat cleanly (no step failed there, whatever failed elsewhere) and found no stops: none stands, and the
    // levels fail truly.
    for (const couldNot of [undefined, [], [{ step: 4, mode: "work" }], [{ step: 2, mode: null }]]) {
      const clean = await run(work, withChat(null, couldNot as unknown[] | undefined), await prior(), levels);
      expect(clean.out).toMatchObject({ ok: true });
      expect(clean.mode("chat")!.effort, JSON.stringify(couldNot)).toBeNull();
      expect(Object.keys(clean.store.seatCatalog("chatgpt.com")!.catalog.levels)).toEqual([]);
    }
    // No prior: none is made up.
    expect((await run(work, failed)).mode("chat")!.effort).toBeNull();
    // An effort the reading named stands over the prior's, failed step or not, and nothing is said of it.
    const named = withChat({ label: "Effort", kind: "effort", values: [{ label: "Low", note: null }, { label: "Medium", note: null }, { label: "High", note: null }], positions: null, found: "Low", current: "Low" }, [{ step: 4, mode: "chat" }]);
    const kept = await run(work, named, await prior());
    expect(kept.mode("chat")!.effort).toMatchObject({ values: ["Low", "Medium", "High"] });
    expect(kept.events.find((e) => e.type === "seat.read")!.msg).not.toContain("our code read no stop and the reading named no effort");
  });

  // Card st2i: the 16:47Z reading's Work button, a third line "None" after the effort.
  it("stores Work's five clean where its shut button gives a line after the effort, and refuses a stop with no effort", async () => {
    const none = TODAY.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, 4], line: LINES[i], btn: null }), JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn: [...btn, "None"] })]);
    const r = await run(none, both);
    expect(r.out).toMatchObject({ ok: true });
    expect(r.mode("work")!.effort).toMatchObject({ kind: "ladder", values: TODAY.map((b) => b.join(" ")) });
    const bare = TODAY.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, 4], line: LINES[i], btn: null }), JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn: i === 2 ? [btn[0]!, "Fast Lane"] : btn })]);
    const refused = await run(bare, both);
    // Two capitalised words after a model are no effort: only the site's effort words are.
    expect(refused.out.ok ? "" : refused.out.why).toContain('in work our code read "GPT-6.2 Sol Fast Lane", no stop of its picker\'s models');
  });

  // Card st2i: the stored row's own levels are made against our names, never the reading's.
  it("makes the stored catalog's levels against our names once they replace the reading's", async () => {
    const levels = seatsSchema.parse({ openrouter_table: "/table.json", levels: { "chatgpt.com": { "4": { mode: "work", model_label: "Default", effort: "GPT-6.2 Astra Light" }, "5": { mode: "work", model_label: "Default", effort: "GPT-6.2 Astra Medium" } } } });
    // The reading named the five right; our code read them with a third line after the effort.
    const said = models({ ...READING, modes: (READING as unknown as { modes: { mode: string; effort: unknown }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, effort: { label: "Power", kind: "ladder", values: TODAY.map((b) => ({ label: b.join(" "), note: null })), positions: null, found: TODAY[0]!.join(" "), current: TODAY[0]!.join(" ") } } : m)) }, ["GPT-6.2 Sol", "GPT-6.2 Astra"]);
    const none = TODAY.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, 4], line: LINES[i], btn: null }), JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn: [...btn, "None"] })]);
    const r = await run(none, said, new Store(":memory:"), levels);
    expect(r.out).toMatchObject({ ok: true });
    expect(Object.keys(r.store.seatCatalog("chatgpt.com")!.catalog.levels).sort()).toEqual(["4", "5"]);
    // Where our names do not hold a level, the stored row does not hold it either.
    const off = TODAY.flatMap((btn, i) => [JSON.stringify({ seat: "stop", mode: "work", slider: [i, 4], line: LINES[i], btn: null }), JSON.stringify({ seat: "stop", mode: "work", slider: null, line: null, btn: i === 4 ? ["GPT-6.2 Astra", "High"] : btn })]);
    const o = await run(off, said, new Store(":memory:"), levels);
    expect(Object.keys(o.store.seatCatalog("chatgpt.com")!.catalog.levels)).toEqual(["4"]);
  });

  // Card st2j (worker three's rv8a): a reading whose driver skipped our stop code keeps Work's prior effort, never the
  // reading model's ladder; with the stale prior, Work stays refused (79c8b5d).
  it("keeps the prior Work effort where our stop code read no stop, though the reading named a right-looking ladder", async () => {
    const first = await run([], both);
    const stored = first.store.seatCatalog("chatgpt.com")!;
    const stale = { ...stored.catalog, modes: stored.catalog.modes.map((m) => (m.id === "work" ? { ...m, effort: { label: "Select effort", kind: "effort" as const, values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {}, models: ["Default"] } } : m)) };
    first.store.putSeatCatalog({ ...stored, catalog: stale });
    // The reading names today's five, right-looking, as a ladder; our stop code ran on nothing.
    const said = models({ ...READING, modes: (READING as unknown as { modes: { mode: string; effort: unknown }[] }).modes.map((m) => (m.mode === "Work" ? { ...m, effort: { label: "Power", kind: "ladder", values: TODAY.map((b) => ({ label: b.join(" "), note: null })), positions: null, found: TODAY[0]!.join(" "), current: TODAY[0]!.join(" ") } } : m)) }, ["GPT-6.2 Sol", "GPT-6.2 Astra"]);
    const again = await run([], said, first.store);
    expect(again.out).toMatchObject({ ok: true });
    expect(again.mode("work")!.effort).toMatchObject({ kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"] });
    expect(again.events.find((e) => e.type === "seat.read")!.msg).toContain("in work our code read no stop, so the effort read before stands");
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "GPT-6.2 Astra Medium" }, again.store.seatCatalog("chatgpt.com")!.catalog, [], {})).toMatchObject({ ok: false, refusal: "unavailable" });
  });

  it("stores Work's five where this reading omits a model the prior catalog's picker holds", async () => {
    const first = await run(work, both);
    expect(first.out).toMatchObject({ ok: true });
    const again = await run(work, models(READING, ["GPT-6.2 Sol"]), first.store);
    expect(again.out).toMatchObject({ ok: true });
    expect(again.mode("work")!.effort).toMatchObject({ kind: "ladder", values: TODAY.map((b) => b.join(" ")) });
  });
});

// Card st2i (the 16:47Z reading after restart sixty-five: Work's shut button gave a third line, "None", and the stored
// stops read "GPT-6 Luna High None" …, levels 4 and 5 unheld): the lines after the effort are not the stop's name, and
// a name whose tail is no effort word is no stop.
describe("a shut button's lines after its effort (card st2i)", () => {
  const LINES = ["High, 1 of 5.", "Light, 2 of 5.", "Medium, 3 of 5.", "Light, 4 of 5.", "Medium, 5 of 5."];
  const TODAY = [["GPT-6 Luna", "High"], ["GPT-6.2 Sol", "Light"], ["GPT-6.2 Sol", "Medium"], ["GPT-6.2 Astra", "Light"], ["GPT-6.2 Astra", "Medium"]];
  const read = (btns: string[][]) => btns.flatMap((btn, i) => [{ seat: "stop" as const, mode: "work", slider: [i, 4] as [number, number], line: LINES[i]!, btn: null }, { seat: "stop" as const, mode: "work", slider: null, line: null, btn }]);
  it("names each stop by the lines up to its effort, leaving a trailing line off", () => {
    expect(stopsRead(read(TODAY.map((b) => [...b, "None"])), "work")!.names).toEqual(["GPT-6 Luna High", "GPT-6.2 Sol Light", "GPT-6.2 Sol Medium", "GPT-6.2 Astra Light", "GPT-6.2 Astra Medium"]);
    expect(stopsRead(read(TODAY), "work")!.names).toEqual(["GPT-6 Luna High", "GPT-6.2 Sol Light", "GPT-6.2 Sol Medium", "GPT-6.2 Astra Light", "GPT-6.2 Astra Medium"]);
    // Chat's forms are as before.
    expect(effortTail("GPT-6.2 Medium")).toBe("Medium");
    // Card st2j: a word after the effort is dropped; a name with no effort word gives none.
    expect(effortTail("High None")).toBe("High");
    expect(effortTail("GPT-6.2 Sol None")).toBeNull();
  });
});

// Card st2j (worker three's rv8a): a stop's name the longest model prefix and one effort word; a router-only mode whose
// stops our code did not read keeps the prior effort; the event's button lines bounded by content.
describe("a ladder stop's name, an unread Work, and the event's lines (card st2j)", () => {
  // Card G1b: the five names of the first G1 reading, as the button showed them against the picker's "GPT-" labels.
  it("takes a model with or without its leading GPT-, keeps the button's words, and an effort word alone only as the first stop", () => {
    const models = new Set(["GPT-6.2 Sol", "GPT-6.3 Astra", "GPT-6.1 Terra"]);
    const names = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
    expect(names.map((n, i) => buttonStop([n], models, i === 0))).toEqual(names);
    expect(names.map((n) => buttonStop([n], models))).toEqual([null, ...names.slice(1)]);
    expect(buttonStop(["6.2 Sol", "Medium"], models)).toBe("6.2 Sol Medium");
    expect(buttonStop(["GPT-6.2 Sol", "Medium"], models)).toBe("GPT-6.2 Sol Medium");
    expect(ladderName("6.2 Sol Extra High", models)).toBe("6.2 Sol Extra High");
    expect(ladderName("Instant", models, true)).toBe("Instant");
    for (const bad of ["Extra", "Instant Medium", "Medium Medium", "6.4 Sol Medium", "6.2 Sol", "Banana"]) expect(ladderName(bad, models, true), bad).toBeNull();
    expect(ladderName("Medium", models, false)).toBeNull();
  });

  it("names a stop by its longest model prefix and exactly one effort word, anything after dropped", () => {
    const models = new Set(["GPT-6.2 Astra", "GPT-7", "GPT-7 Max", "GPT-6 Luna"]);
    expect(ladderName("GPT-6.2 Astra Medium Extended", models)).toBe("GPT-6.2 Astra Medium");
    expect(ladderName("GPT-6.2 Astra Light Light", models)).toBe("GPT-6.2 Astra Light");
    expect(ladderName("GPT-7 Max Medium", models)).toBe("GPT-7 Max Medium");
    expect(ladderName("GPT-6 Luna Extra High None", models)).toBe("GPT-6 Luna Extra High");
    expect(ladderName("GPT-6.2 Sol Medium", models)).toBeNull();
    expect(ladderName("GPT-6.2 Astra None", models)).toBeNull();
    expect(effortTail("Extra High")).toBe("Extra High");
    expect(effortTail("Medium Extended")).toBe("Extended");
  });

  it("bounds the button's lines in the event: effort words, a model of the mode, or None; any other as its length", () => {
    const stops: StopRead[] = [
      { seat: "stop", mode: "work", slider: [0, 1], line: "High, 1 of 2.", btn: null },
      { seat: "stop", mode: "work", slider: null, line: null, btn: ["GPT-6 Luna", "High", "None"] },
      { seat: "stop", mode: "work", slider: [1, 1], line: "Light, 2 of 2.", btn: null },
      { seat: "stop", mode: "work", slider: null, line: null, btn: ["A private project", "Extra High"] },
    ];
    expect(stopLines(stops, () => new Set(["GPT-6 Luna"]))).toBe("; the button at each stop: work [GPT-6 Luna|High|None; (17 chars)|Extra High]");
  });
});

// Card st2l (worker three's rv9): the effort from the shut button's second line alone; the hidden list's signature none.
describe("a shut button's stop from its first two lines (card st2l)", () => {
  it("takes the model and the second line's effort, and no stop from the hidden list's signature", () => {
    const models = new Set(["GPT-6.2 Astra", "GPT-6 Luna"]);
    expect(buttonStop(["GPT-6.2 Astra", "Medium", "None"], models)).toBe("GPT-6.2 Astra Medium");
    expect(buttonStop(["GPT-6 Luna", "Extra High", "None"], models)).toBe("GPT-6 Luna Extra High");
    expect(buttonStop(["GPT-6.2 Astra", "None", "Minimal"], models)).toBeNull();
    expect(buttonStop(["GPT-6.2 Astra", "Minimal", "Light"], models)).toBeNull();
    expect(buttonStop(["GPT-6.2 Astra"], models)).toBeNull();
  });

  // Card q1d (the manager's pins on st2l's rule): only "Minimal" before another effort word is the hidden list.
  it("pins the rule: a third line of any other kind leaves the second line's effort, and Extra High names one stop", () => {
    const models = new Set(["GPT-6.2 Astra", "GPT-6 Luna"]);
    expect(buttonStop(["GPT-6.2 Astra", "Medium", "Low"], models)).toBe("GPT-6.2 Astra Medium");
    expect(buttonStop(["GPT-6.2 Astra", "Minimal", "Low Banana"], models)).toBe("GPT-6.2 Astra Minimal");
    expect(buttonStop(["GPT-6.2 Astra", "Extra", "High"], models)).toBeNull();
    expect(buttonStop(["GPT-6.2 Astra", "Extra High"], models)).toBe("GPT-6.2 Astra Extra High");
    expect(buttonStop(["GPT-6.2 Astra", "Extra High", "None"], models)).toBe("GPT-6.2 Astra Extra High");
  });
});

describe("a site that is another node's to use (card V4)", () => {
  it("is not read on a schedule or by the runner's asking, only by hand; the others go on, each asked just before its page", async () => {
    const store = new Store(":memory:");
    const read: string[] = [];
    let away = new Set(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    const reader = new SeatReader({ ...readerDeps(store, []), elsewhere: (site) => away.has(site), browse: (request) => (read.push(request.hosts![0]!), Promise.resolve(outcome({ ok: false, failure: "stop" }))) });
    expect(reader.start()).toEqual({ refused: "elsewhere" });
    expect(reader.start(["claude.ai"])).toEqual({ refused: "elsewhere" });
    away = new Set(["chatgpt.com"]);
    const some = reader.start(["chatgpt.com", "claude.ai"]);
    if (!("started" in some)) throw new Error("not started");
    const out = await some.started;
    expect(out[0]).toEqual({ site: "chatgpt.com", ok: false, why: "another machine uses this site now" });
    expect(new Set(read)).toEqual(new Set(["claude.ai"]));
    const hand = reader.start(["chatgpt.com"], true);
    if (!("started" in hand)) throw new Error("not started");
    await hand.started;
    expect(read).toContain("chatgpt.com");
  });
});
