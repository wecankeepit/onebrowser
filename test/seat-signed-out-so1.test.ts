/**
 * Card SO1 (24 December 2026): a web seat's site that has signed the owner out is confirmed by a second look, then one row and one notice (all the sites of a round in one), and it
 * closes with the next good reading or turn. Today's three outcomes (09:16Z chatgpt.com and 09:19Z claude.ai at the sign-in page, gemini.google.com answering without `task`) are the rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { parseConfig } from "../src/config/load.ts";
import { Failing } from "../src/failing/index.ts";
import { Registry } from "../src/registry/index.ts";
import { catalogFrom, type Reading, type SeatCatalog } from "../src/seats/catalog.ts";
import { SeatReader } from "../src/seats/read.ts";
import { geminiSight, ROUND_MS, SECOND_LOOK_MS, SignedOutWatch, type Sight } from "../src/seats/signed-out.ts";
import { Store } from "../src/store/index.ts";
import type { Notification } from "../src/notify/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { answer } from "./fixtures/seats/legacy.ts";
import { legacyChatgpt } from "./fixtures/seats/legacy-table.ts";
import { seatsSchema } from "../src/config/schema.ts";

legacyChatgpt();

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 9, 16, 0);
let clock = T0;
beforeEach(() => {
  clock = T0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());
const at = (ms: number) => {
  clock = T0 + ms;
  vi.setSystemTime(clock);
};

function watch(options: { givenAway?: boolean; store?: Store; node?: string; mine?: boolean; quiet?: boolean; send?: "sent" | "failed" } = {}) {
  const store = options.store ?? new Store(":memory:");
  const state = { givenAway: options.givenAway ?? false, mine: options.mine ?? true, quiet: options.quiet ?? false, send: options.send ?? "sent" };
  const rows = new Map<string, string>();
  const looks: string[] = [];
  const sent: Notification[] = [];
  const events: { type: string; msg: string }[] = [];
  const w = new SignedOutWatch({
    node: options.node ?? "mini",
    store,
    record: (event) => {
      events.push(event);
      store.appendEvent({ ...event, at: new Date(clock).toISOString() } as never);
    },
    note: (site, row) => (row ? rows.set(site, row.detail) : rows.delete(site)),
    askReading: (site) => (looks.push(site), true),
    givenAway: () => state.givenAway,
    mine: () => state.mine,
    quiet: async () => state.quiet,
    send: async (notice) => {
      if (state.send === "sent") sent.push(notice);
      return state.send;
    },
    url: () => "<dashboard>",
    now: () => clock,
  });
  return { w, store, state, rows, looks, sent, events };
}

describe("today's two sign-in pages: confirmed by a second look, then one notice for both", () => {
  it("S1: 09:16 and 09:19 sightings; second looks 15 minutes after; one row each and one notice naming both, once", async () => {
    const m = watch();
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(3 * MIN);
    m.w.sight("claude.ai", "signed_out", "reading");
    // Nothing is said on a first sighting.
    await m.w.tick();
    expect([m.rows.size, m.sent.length, m.looks.length]).toEqual([0, 0, 0]);
    // The second looks: one reading each, once.
    at(SECOND_LOOK_MS + MIN);
    await m.w.tick();
    expect(m.looks).toEqual(["chatgpt.com"]);
    at(SECOND_LOOK_MS + 4 * MIN);
    await m.w.tick();
    expect(m.looks).toEqual(["chatgpt.com", "claude.ai"]);
    // They agree: confirmed, a row each, still no notice until the round is over.
    m.w.sight("chatgpt.com", "signed_out", "reading");
    expect(m.rows.has("chatgpt.com")).toBe(true);
    await m.w.tick();
    expect(m.sent).toEqual([]);
    at(SECOND_LOOK_MS + 5 * MIN);
    m.w.sight("claude.ai", "signed_out", "reading");
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toEqual({ title: "ChatGPT and Claude are signed out", body: "In Chrome on mini. Please sign in there again. Until then, questions to them can't be answered on that machine.", url: "<dashboard>" });
    expect(m.rows.get("claude.ai")).toMatch(/^Claude is signed out\. In Chrome on mini, since December 24 [^.]*\. Please sign in there again\. Until then, questions to it can't be answered on that machine\. This closes by itself once it works again\.$/);
    // Not again, at any later tick, and not by further sightings.
    at(10 * 60 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "reading");
    await m.w.tick();
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect([...m.rows.keys()].sort()).toEqual(["chatgpt.com", "claude.ai"]);
    expect(m.events.filter((e) => e.type === "seat.signed_out_told")).toHaveLength(2);
  });

  it("S2: a reading and a turn that agree confirm at once, with no second look", async () => {
    const m = watch();
    m.w.sight("claude.ai", "signed_out", "reading");
    at(2 * MIN);
    m.w.sight("claude.ai", "signed_out", "turn");
    expect(m.rows.has("claude.ai")).toBe(true);
    at(ROUND_MS + 3 * MIN);
    await m.w.tick();
    expect(m.looks).toEqual([]);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "Claude is signed out", body: "In Chrome on mini. Please sign in there again. Until then, questions to it can't be answered on that machine." });
  });

  it("S2b (card TH1): look() is null until a sign-out is confirmed, then when it began and when the newest sighting said so; null again once a good sight closes it", () => {
    const m = watch();
    m.w.sight("claude.ai", "signed_out", "reading");
    expect(m.w.look("claude.ai")).toBeNull();
    const began = clock;
    at(2 * MIN);
    m.w.sight("claude.ai", "signed_out", "turn");
    expect(m.w.look("claude.ai")).toEqual({ since: began, lastAt: clock });
    at(3 * 60 * MIN);
    m.w.sight("claude.ai", "signed_out", "reading");
    expect(m.w.look("claude.ai")).toEqual({ since: began, lastAt: clock });
    expect(m.w.look("chatgpt.com")).toBeNull();
    m.w.sight("claude.ai", "good", "reading");
    expect(m.w.look("claude.ai")).toBeNull();
  });

  it("S3: a second look that ends otherwise (no sight) is not a second sighting; at most one look a day a site, and no notice or row", async () => {
    const m = watch();
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(SECOND_LOOK_MS + MIN);
    await m.w.tick();
    expect(m.looks).toEqual(["chatgpt.com"]);
    at(SECOND_LOOK_MS + 20 * MIN);
    await m.w.tick();
    at(8 * 60 * MIN);
    await m.w.tick();
    expect(m.looks).toEqual(["chatgpt.com"]);
    at(25 * 60 * MIN);
    await m.w.tick();
    expect(m.looks).toEqual(["chatgpt.com", "chatgpt.com"]);
    expect([m.rows.size, m.sent.length]).toEqual([0, 0]);
  });

  it("S4: a good reading before the second look ends it quietly; one after the notice closes the row, and a later sign-out is a new notice", async () => {
    const m = watch();
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(5 * MIN);
    m.w.sight("chatgpt.com", "good", "reading");
    at(SECOND_LOOK_MS + 5 * MIN);
    await m.w.tick();
    expect([m.looks, m.sent, m.rows.size]).toEqual([[], [], 0]);
    // A real one.
    m.w.sight("chatgpt.com", "signed_out", "turn");
    at(SECOND_LOOK_MS + 10 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(SECOND_LOOK_MS + 10 * MIN + ROUND_MS);
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
    m.w.sight("chatgpt.com", "good", "turn");
    expect(m.rows.size).toBe(0);
    expect(m.events.at(-1)).toMatchObject({ type: "seat.signed_out_over" });
    at(2 * 24 * 60 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "turn");
    at(2 * 24 * 60 * MIN + 2 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(2 * 24 * 60 * MIN + ROUND_MS + 3 * MIN);
    await m.w.tick();
    expect(m.sent).toHaveLength(2);
  });

  it("S5: quiet hours keep the notice back and it goes after; a failed send is tried again an hour later, not at once", async () => {
    const m = watch({ quiet: true });
    m.w.sight("chatgpt.com", "signed_out", "turn");
    at(2 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(ROUND_MS + 3 * MIN);
    await m.w.tick();
    expect(m.sent).toEqual([]);
    m.state.quiet = false;
    m.state.send = "failed";
    await m.w.tick();
    await m.w.tick();
    expect(m.sent).toEqual([]);
    m.state.send = "sent";
    at(ROUND_MS + 3 * MIN + 61 * MIN);
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
  });

  it("S6: a restart forgets nothing: the open episode, its confirmation and the notice that was sent", async () => {
    const first = watch();
    first.w.sight("claude.ai", "signed_out", "turn");
    at(2 * MIN);
    first.w.sight("claude.ai", "signed_out", "reading");
    at(ROUND_MS + 3 * MIN);
    await first.w.tick();
    expect(first.sent).toHaveLength(1);
    const again = watch({ store: first.store });
    // The row is back, from the events.
    expect(again.rows.size).toBe(1);
    expect(again.w.signedOut("claude.ai")).toBe(true);
    await again.w.tick();
    expect(again.sent).toEqual([]);
  });

  it("S8: where the machine has given the seat away for the sign-in page, one turn's sighting is enough, and it speaks though it holds nothing", async () => {
    const m = watch({ mine: false, givenAway: true });
    m.w.sight("chatgpt.com", "signed_out", "turn");
    expect(m.rows.has("chatgpt.com")).toBe(true);
    expect(m.events.map((e) => e.type)).toEqual(["seat.signed_out", "seat.signed_out_confirmed"]);
    at(ROUND_MS + MIN);
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "ChatGPT is signed out" });
    // The hold that gives the seat away can come after the turn's own sighting: the tick confirms.
    const late = watch({ mine: false, givenAway: false });
    late.w.sight("claude.ai", "signed_out", "turn");
    expect(late.rows.size).toBe(0);
    late.state.givenAway = true;
    at(2 * MIN);
    await late.w.tick();
    expect(late.rows.has("claude.ai")).toBe(true);
    // A reading's sighting is never enough alone, nor is a turn's where the seat is still held here.
    const reading = watch({ givenAway: true });
    reading.w.sight("claude.ai", "signed_out", "reading");
    const held = watch({ givenAway: false });
    held.w.sight("claude.ai", "signed_out", "turn");
    expect([reading.rows.size, held.rows.size]).toEqual([0, 0]);
  });

  it("S9: confirmed because the seat was given away, this machine speaks for the episode after the hold is over: quiet hours longer than the hold, then exactly one notice", async () => {
    const m = watch({ mine: false, givenAway: true, quiet: true });
    m.w.sight("chatgpt.com", "signed_out", "turn");
    at(ROUND_MS + MIN);
    await m.w.tick();
    expect(m.sent).toEqual([]);
    // The hour of the hold is over, the other machine has the seat: this one holds nothing and the hold says nothing.
    m.state.givenAway = false;
    m.state.quiet = false;
    at(3 * 60 * MIN);
    await m.w.tick();
    await m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "ChatGPT is signed out" });
  });

  it("S10: the same with a restart in between: it is read back from the confirmation's own words", async () => {
    const first = watch({ mine: false, givenAway: true, quiet: true });
    first.w.sight("claude.ai", "signed_out", "turn");
    at(ROUND_MS + MIN);
    await first.w.tick();
    expect(first.sent).toEqual([]);
    expect(first.events.find((e) => e.type === "seat.signed_out_confirmed")!.msg).toContain("the seat was given away for it");
    const again = watch({ store: first.store, mine: false, givenAway: false });
    expect(again.rows.has("claude.ai")).toBe(true);
    at(3 * 60 * MIN);
    await again.w.tick();
    await again.w.tick();
    expect(again.sent).toHaveLength(1);
    // A machine that had only two sightings and holds nothing stays quiet after a restart, as before.
    const other = watch({ mine: false });
    other.w.sight("chatgpt.com", "signed_out", "turn");
    at(3 * 60 * MIN + 2 * MIN);
    other.w.sight("chatgpt.com", "signed_out", "reading");
    const restarted = watch({ store: other.store, mine: false });
    at(3 * 60 * MIN + ROUND_MS + 5 * MIN);
    await restarted.w.tick();
    expect(restarted.sent).toEqual([]);
  });

  it("S7: a machine that does not hold the site looks and says nothing", async () => {
    const m = watch({ mine: false });
    m.w.sight("chatgpt.com", "signed_out", "turn");
    at(2 * MIN);
    m.w.sight("chatgpt.com", "signed_out", "reading");
    at(ROUND_MS + 3 * MIN);
    await m.w.tick();
    expect([m.looks, m.sent]).toEqual([[], []]);
  });
});

describe("Gemini signed out still answers, without `task`", () => {
  const catalogOf = (modes: string[]): SeatCatalog => ({ site: "gemini.google.com", readAt: "2026-12-24T09:00:00Z", plan: null, temporaryChat: null, memory: null, modes: modes.map((id) => ({ id })) as never, levels: {} });
  const row = (prior: string[] | null, made: string[], shown: boolean | null | undefined): Sight | null => geminiSight(prior ? catalogOf(prior) : null, catalogOf(made), { signInShown: shown });

  it.each([
    ["task is there: good", ["chat", "task"], ["chat", "task"], undefined, "good"],
    ["task gone, the button seen: signed out", ["chat", "task"], ["chat"], true, "signed_out"],
    ["task gone, no button: nothing is said", ["chat", "task"], ["chat"], false, null],
    ["task gone, the field absent: no guess", ["chat", "task"], ["chat"], undefined, null],
    ["task gone, not looked at: no guess", ["chat", "task"], ["chat"], null, null],
    ["the stored one had none: as before, good", ["chat"], ["chat"], undefined, "good"],
    ["a first reading: good", null, ["chat"], undefined, "good"],
  ] as const)("%s", (_name, prior, made, shown, want) => {
    expect(row(prior as never, made as never, shown)).toBe(want);
  });
});

describe("the readings' own ends reach the watch", () => {
  const CONFIG = seatsSchema.parse({});
  const READING = (() => {
    const third = answer("third-chatgpt.com") as { modes: ({ mode: string; via: string[] } & Record<string, unknown>)[] };
    return { ...third, modes: third.modes.filter((m) => m.mode !== "Codex").map((m) => ({ ...m, via: m.via.slice(-1) })) } as unknown as Reading;
  })();
  const outcome = (answerOf: unknown): BrowseOutcome =>
    ({ ok: true, failure: null, answer: answerOf, pages: [], actions: [], steps: 60, usage: null, modelUsage: null, webSearches: null, model: "claude-sonnet-5-5", terminalReason: "completed", permissionDenials: [] }) as unknown as BrowseOutcome;

  it("R1: a reading that reached the sign-in page is a signed-out sighting; a failed call is none; the prompt asks for the button", async () => {
    const seen: [string, Sight][] = [];
    const asked: BrowseRequest[] = [];
    const reader = (answerOf: unknown, ok = true) =>
      new SeatReader({
        store: new Store(":memory:"),
        config: () => CONFIG,
        browse: (request) => {
          asked.push(request);
          return Promise.resolve(ok ? outcome(answerOf) : ({ ...outcome(null), ok: false, failure: "host: navigate outside the hosts given" } as BrowseOutcome));
        },
        makeRunning: () => false,
        record: () => undefined,
        sawSignIn: (site, sight) => seen.push([site, sight]),
        snippetName: () => "__s_test0001",
      });
    await reader({ ...READING, reached: "sign-in" }).read("chatgpt.com");
    await reader({ ...READING, reached: "verification" }).read("chatgpt.com");
    await reader(null, false).read("claude.ai");
    expect(seen).toEqual([["chatgpt.com", "signed_out"]]);
    for (const reached of ["Sign in", "signin", "LOGIN", "Log in"]) await reader({ ...READING, reached }).read("claude.ai");
    expect(seen.map((row) => row[1])).toEqual(Array(5).fill("signed_out"));
    expect(asked[0]!.prompt).toMatch(/signInShown/);
  });
});

describe("QF1 does not say the same thing a second time", () => {
  it("Q1: the seat's answers and the list of its models are left out of QF1's list and notice while the site is signed out here, and are back when it is not", async () => {
    const doc = baseConfig() as any;
    const config = { ...parseConfig(yaml(doc)), seats: { levels: {}, scheduled_readings: false, read_every_days: 7, daily_test: true } as never };
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const sent: Notification[] = [];
    vi.spyOn(registry, "notify").mockImplementation(async (_p, n) => (sent.push(n), "sent"));
    let signedOut = true;
    const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: T0 - 5 * 86_400_000, signedOut: () => signedOut });
    registry.failing = failing;
    const day = 86_400_000;
    const noon = Date.UTC(2026, 11, 24, 14, 0, 0);
    vi.setSystemTime(noon - 6 * day);
    registry.record({ level: "info", type: "seat.daily_test", msg: "claude.ai: passed (turn 380)" });
    vi.setSystemTime(noon - 2 * 3_600_000);
    registry.record({ level: "warn", type: "seat.daily_test", msg: "claude.ai: failed (turn 412); not answered (unavailable)" });
    vi.setSystemTime(noon);
    failing.look(noon);
    expect(failing.items).toEqual([]);
    await failing.tick(noon);
    expect(sent).toEqual([]);
    signedOut = false;
    failing.look(noon + 2 * 3_600_000);
    expect(failing.items.map((item) => `${item.kind} ${item.name}`)).toEqual(["seat claude.ai"]);
  });
});

// Keep the catalogFrom import honest for the reader fixtures above.
void catalogFrom;
