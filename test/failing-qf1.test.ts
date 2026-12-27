/**
 * Card QF1 (23 December 2026): a thing with no good result for longer than its own rhythm allows stands on the dashboard while it lasts and is said once; only the machine that holds it
 * speaks, and what it knew goes to the next holder.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { engineIds, loadEngines } from "../src/engines/index.ts";
import { decodeFailing, FAILING_KEY } from "../src/failing/carried.ts";
import { Failing, failingNotice } from "../src/failing/index.ts";
import { engineLabel, NO_REASON, passLabel, plainWhy, signInLabel } from "../src/failing/names.ts";
import { decodeHold, EMPTY_STATE, encodeHold } from "../src/holds/document.ts";
import type { JobAdapter } from "../src/holds/job-state.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import type { Notification } from "../src/notify/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The day's look. */
const NINE = Date.UTC(2026, 11, 23, 14, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(() => loadEngines());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NINE);
});
afterEach(() => vi.useRealTimers());

const block = (sources: string[]): ResolvedConfig["front_page"] =>
  ({ enabled: true, hour: 5, timezone: "America/New_York", sources: sources.map((id) => ({ id, label: id === "youtube" ? "YouTube" : id.toUpperCase(), profile: "anon", url: `https://${id}.example.test/` })) }) as never;

function machine(options: { holds?: (identity: string) => boolean; mutate?: (doc: any) => void; config?: Partial<ResolvedConfig>; startedAt?: number; programLevels?: () => { surface: string; level: string; lacks: "list" | "model" | "effort" | "unknown" | null }[]; programs?: () => { surface: string; looked: boolean; out: number | null }[]; lineDown?: (from: number, to: number) => boolean } = {}) {
  const doc = baseConfig() as any;
  doc.maintenance = { engine_probes: true };
  options.mutate?.(doc);
  let config = { ...parseConfig(yaml(doc)), ...options.config } as ResolvedConfig;
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  let answer: "sent" | "failed" | "suppressed" = "sent";
  vi.spyOn(registry, "notify").mockImplementation(async (_profile, notification) => {
    if (answer === "sent") sent.push(notification);
    return answer;
  });
  const held = { by: options.holds ?? (() => true) };
  const failing = new Failing({ registry, config: () => config, mine: (identity) => held.by(identity), startedAt: options.startedAt ?? NINE - 5 * DAY, ...(options.programLevels ? { programLevels: options.programLevels } : {}), ...(options.programs ? { programs: options.programs } : {}), ...(options.lineDown ? { lineDown: options.lineDown } : {}) });
  registry.failing = failing;
  return {
    registry, store: registry.store, failing, sent, held,
    say: (what: typeof answer) => (answer = what),
    configure: (change: Partial<ResolvedConfig>) => (config = { ...config, ...change }),
    tick: async (at: number) => {
      vi.setSystemTime(at);
      await failing.tick(at);
    },
    events: (type: string) => registry.store.recentEvents(200).filter((e) => e.type === type),
  };
}
type Machine = ReturnType<typeof machine>;

const ran = (m: Machine, source: string, at: number, state: string, reason: string | null = null) => {
  const id = m.store.startFrontPageRun(source, iso(at).slice(0, 10), iso(at), null);
  m.store.finishFrontPageRun(id, { state, reason, woke: false, finished_at: iso(at) } as never);
};
const FIVE_AM = NINE - 4 * HOUR;
const turn = (m: Machine, site: string, at: number, ok: boolean, error: string | null = null) => {
  const id = m.store.startSeatTurn({ requestId: null, site: site as never, mode: "chat", inputChars: 1, inputFnv: 1, method: "paste", pieces: 1 }, new Date(at));
  m.store.finishSeatTurn(id, { outcome: ok ? "ok" : "failed", error, by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: null, steps: null, tokens: null, restored: null }, new Date(at));
};
const names = (m: Machine) => m.failing.items.map((item) => `${item.kind} ${item.name}`);
const event = (m: Machine, at: number, type: string, msg: string, profile: string | null = null) => {
  vi.setSystemTime(at);
  m.registry.record({ level: "info", profile, type, msg });
  vi.setSystemTime(NINE);
};
const SEATS = { levels: {}, scheduled_readings: false, read_every_days: 7, daily_test: true } as never;

describe("what counts as failing", () => {
  it("a page source: two bad mornings aren't, the fourth is, with its last good day and the reason in plain words", () => {
    const m = machine({ config: { front_page: block(["youtube", "bbc"]) } });
    for (let d = 0; d < 3; d += 1) ran(m, "bbc", FIVE_AM - (2 - d) * DAY, "ok");
    ran(m, "youtube", FIVE_AM - 2 * DAY, "ok");
    ran(m, "youtube", FIVE_AM - DAY, "failed", "login_required: the page asks to sign in");
    ran(m, "youtube", FIVE_AM, "failed", "login_required: the page asks to sign in");
    expect(m.failing.look(NINE)).toEqual([]);
    ran(m, "youtube", FIVE_AM + DAY, "failed", "login_required: the page asks to sign in");
    ran(m, "bbc", FIVE_AM + DAY, "ok");
    const [item, ...others] = m.failing.look(NINE + DAY);
    expect(others).toEqual([]);
    expect(item).toMatchObject({ kind: "page-source", name: "front:youtube", label: "YouTube on the front page", good_at: iso(FIVE_AM - 2 * DAY), began_at: iso(NINE + DAY), said_at: null, why: "signed out" });
    expect(m.events("failing.began").map((e) => e.msg)).toEqual(["YouTube on the front page: last good 21 December, signed out"]);
    // A second look says it once.
    m.failing.look(NINE + DAY + HOUR);
    expect(m.events("failing.began")).toHaveLength(1);
  });

  it("a source that refuses this machine (card NR1) is no item, with a good day five days old and nothing since; the same source unmarked is", () => {
    const withMark = (refuses: boolean): ResolvedConfig["front_page"] => {
      const base = block(["nytimes", "bbc"])!;
      return { ...base, sources: base.sources.map((source) => (source.id === "nytimes" && refuses ? { ...source, refuses_here: true } : source)) } as never;
    };
    for (const refuses of [false, true]) {
      const m = machine({ config: { front_page: withMark(refuses) } });
      for (const source of ["nytimes", "bbc"]) ran(m, source, FIVE_AM - 5 * DAY, "ok");
      // bbc goes on well; nytimes has no run here since (the mini is off, the site refuses this machine).
      for (let d = 4; d >= 0; d -= 1) ran(m, "bbc", FIVE_AM - d * DAY, "ok");
      m.failing.look(NINE);
      expect(names(m)).toEqual(refuses ? [] : ["page-source front:nytimes"]);
    }
  });

  it("a day the other machine read well is a good one; a day it failed there is not", () => {
    const m = machine({ config: { front_page: block(["youtube", "bbc"]) } });
    for (const source of ["youtube", "bbc"]) ran(m, source, FIVE_AM - 9 * DAY, "ok");
    ran(m, "bbc", FIVE_AM, "skipped", `ran on mini: ok at ${iso(FIVE_AM)}`);
    ran(m, "youtube", FIVE_AM, "skipped", `ran on mini: failed at ${iso(FIVE_AM)}`);
    m.failing.look(NINE);
    expect(names(m)).toEqual(["page-source front:youtube"]);
    expect(m.failing.items[0]!.why).toBe("it failed on the other machine");
  });

  it("the line names an open card only where the card is about it", () => {
    const m = machine({ config: { front_page: block(["youtube", "bbc"]) } });
    for (const source of ["youtube", "bbc"]) {
      ran(m, source, FIVE_AM - 9 * DAY, "ok");
      ran(m, source, FIVE_AM, "failed", "captcha");
    }
    const wall = { profile: "anon", kind: "captcha", detected_at: iso(NINE - DAY), detected_during: "session", resolved_at: null, resolution: null, acknowledged_at: null, title: "A check", handler: "notify", session_id: null, resolve_seconds: null, url: "https://www.bbc.example.test/news" };
    m.store.insertChallenge({ id: "chl_1", ...wall } as never);
    m.failing.look(NINE);
    expect(m.failing.items.map((item) => [item.name, item.challenge])).toEqual([["front:bbc", "chl_1"], ["front:youtube", null]]);
  });

  it("something never good counts from its first try and says so", () => {
    const m = machine({ config: { front_page: block(["youtube"]) } });
    ran(m, "youtube", FIVE_AM - 4 * DAY, "failed", "the site answered 403");
    ran(m, "youtube", FIVE_AM, "failed", "the site answered 403");
    m.failing.look(NINE);
    expect(m.failing.items[0]).toMatchObject({ good_at: null, first_at: iso(FIVE_AM - 4 * DAY), why: "the site refused (403)" });
    expect(failingNotice(m.failing.items, "u").body).toBe("YouTube on the front page: never good since 19 December, the site refused (403).");
  });

  it("a source taken out of the page is forgotten, and counts afresh when it comes back", () => {
    const m = machine({ config: { front_page: block(["youtube"]) } });
    ran(m, "youtube", FIVE_AM - 9 * DAY, "ok");
    ran(m, "youtube", FIVE_AM, "failed", "x");
    expect(m.failing.look(NINE)).toHaveLength(1);
    m.configure({ front_page: block(["bbc"]) });
    expect(m.failing.look(NINE)).toEqual([]);
    expect(m.store.lastGood().filter((row) => row.name === "front:youtube")).toEqual([]);
  });

  it("a web seat is good by a passed daily test or by a real answer, the later of the two; one nobody asked says nothing", () => {
    const m = machine({ config: { seats: SEATS } });
    for (const site of ["chatgpt.com", "gemini.google.com", "claude.ai"]) event(m, NINE - 6 * DAY, "seat.daily_test", `${site}: passed; level 1 answered`);
    for (const site of ["chatgpt.com", "gemini.google.com"]) event(m, NINE - 5 * HOUR, "seat.daily_test", `${site}: failed; the slider wasn't found`);
    event(m, NINE - 4 * HOUR, "seat.daily_test", "claude.ai: skipped; a turn was running");
    turn(m, "gemini.google.com", NINE - 6 * HOUR, true);
    m.failing.look(NINE);
    expect(names(m)).toEqual(["seat chatgpt.com"]);
    expect(m.failing.items[0]).toMatchObject({ label: "ChatGPT's answers", why: "the slider wasn't found", good_at: iso(NINE - 6 * DAY) });
    // Its old row gives way.
    m.registry.noteDailyTest("chatgpt.com", "the slider wasn't found");
    expect(m.registry.status().attention.filter((row) => row.id === "seat:daily:chatgpt.com")).toEqual([]);
    expect(m.registry.status().not_working.map((row) => row.name)).toEqual(["chatgpt.com"]);
    turn(m, "chatgpt.com", NINE + HOUR, true);
    m.failing.look(NINE + 2 * HOUR);
    expect(m.registry.status().not_working).toEqual([]);
  });

  it("a sign-in that can't be confirmed says that, not that it is signed out; its good visit is found in the events; one never signed in here is left out", () => {
    const m = machine();
    const visit = (at: number, last_result: string) => m.store.setKeepalive({ profile: "nytimes", mode: "visit", last_at: iso(at), last_result, next_at: null, expires_at: null } as never);
    m.store.noteFirstSignIn("nytimes", "worked", new Date(NINE - 60 * DAY));
    event(m, NINE - 6 * DAY, "keepalive.completed", "ok in 2288ms: signed in; the marker is there", "nytimes");
    event(m, NINE - DAY, "keepalive.completed", "unknown in 1200ms: the marker isn't there", "nytimes");
    visit(NINE - DAY, "unknown");
    // Every 3 days: twice that and a day.
    expect(m.failing.look(NINE)).toEqual([]);
    const [item] = m.failing.look(NINE + 2 * DAY);
    expect(item).toMatchObject({ kind: "sign-in", unconfirmed: true, good_at: iso(NINE - 6 * DAY) });
    expect(failingNotice([item!], "u").body).toBe("The sign-in to The New York Times on mini: not confirmed since 17 December, the page did not show whether it is signed in.");
    visit(NINE + 2 * DAY, "login_required");
    expect(m.failing.look(NINE + 2 * DAY)[0]).toMatchObject({ unconfirmed: false, why: "signed out" });
    m.registry.firstSignInWaits = () => true;
    expect(m.failing.look(NINE + 2 * DAY)).toEqual([]);
  });

  it("an engine: a broken weekly check eight days after the last good one, unless a client had a good answer since; one no queue may ask for is off", () => {
    const m = machine();
    m.configure({ consumers: { googlong: { enabled: true, engines: ["quodb", "tapesearch"] } } as never });
    for (const engine of ["quodb", "tapesearch", "ia_scholar"]) m.store.setEngineHealth({ engine, checked_at: iso(NINE - 10 * DAY), ok: true, detail: "10 results", broken_since: null, links: null });
    expect(m.failing.look(NINE - 9 * DAY)).toEqual([]);
    for (const engine of ["quodb", "tapesearch", "ia_scholar"]) m.store.setEngineHealth({ engine, checked_at: iso(NINE - 3 * DAY), ok: false, detail: "no results found on the page", broken_since: iso(NINE - 3 * DAY), links: null });
    event(m, NINE - 2 * DAY, "consumer.answered", "googlong engine tapesearch on anon abc123: ok in 900ms");
    m.failing.look(NINE);
    // The time of the last good check was kept, though the row now holds the broken one only.
    expect(m.failing.items).toMatchObject([{ kind: "engine", name: "quodb", good_at: iso(NINE - 10 * DAY) }]);
    expect(m.registry.status().attention.filter((row) => row.type === "engine").map((row) => row.id).sort()).toEqual(["engine:ia_scholar", "engine:tapesearch"]);
  });

  it("payments: a provider by its name; nothing to give, and a page held for a key on it, aren't failing", () => {
    const m = machine({ config: { payments: { subscriptions: [], pages: true } as never } });
    const account = (id: string, provider: string) => m.store.insertPaygAccount({ id, provider, label: "private words", fingerprint: `zz${id}`, shared: false, capPerDayUsd: null, kind: "inference" } as never, new Date(NINE - 30 * DAY));
    const read = (accountId: string, at: number, ok: boolean, code: string | null) =>
      m.store.addPaygReading({ accountId, at: iso(at), balanceUsd: ok ? 1 : null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ok, code });
    account("fireworks-c3e97ed0", "fireworks");
    account("google-11111111", "google");
    read("fireworks-c3e97ed0", NINE - 9 * DAY, true, null);
    read("fireworks-c3e97ed0", NINE - DAY, false, "network");
    read("google-11111111", NINE - 9 * DAY, false, "no_cost_api");
    read("google-11111111", NINE - DAY, false, "no_cost_api");
    m.store.notePaygPageVisit("brave:dashboard", iso(NINE - 9 * DAY), "key_on_page", "keys on the page");
    m.store.notePaygPageVisit("openai:chatgpt-usage", iso(NINE - 9 * DAY), "not_on_page", null);
    m.store.notePaygPageVisit("fireworks:billing", iso(NINE - 4 * DAY), "signed_out", null);
    m.failing.look(NINE);
    expect(m.failing.items).toMatchObject([
      { kind: "account", label: "The account at Fireworks AI", good_at: iso(NINE - 9 * DAY), why: "it could not be reached" },
      { kind: "account-page", label: "The page Fireworks billing", good_at: null, why: "signed out" },
    ]);
    expect(m.failing.items[0]!.name).toBe("fireworks");
    const words = JSON.stringify([failingNotice(m.failing.items, "u"), m.registry.status().not_working, m.events("failing.began")]);
    for (const secret of ["c3e97ed0", "private words"]) expect(words).not.toContain(secret);
  });

  it("the store's copy: no row at all is what an absent drive leaves", () => {
    const m = machine();
    event(m, NINE - 5 * DAY, "store.backed_up", "onebrowser-2026-12-18.sqlite: 40 MB in 900 ms, checked");
    m.failing.look(NINE);
    expect(m.failing.items).toMatchObject([{ kind: "backup", why: "not tried since" }]);
    expect(machine().failing.look(NINE)).toEqual([]);
  });

  it("card SO1: a line that is one machine's own (the daily copy, a sign-in) names the machine, so two notices on one morning are not mistaken for each other", () => {
    const named = (node: string) => {
      const m = machine({ mutate: (doc) => (doc.node = node) });
      event(m, NINE - 5 * DAY, "store.backed_up", "onebrowser-2026-12-18.sqlite: 40 MB in 900 ms, checked");
      m.failing.look(NINE);
      return m.failing.items.map((item) => item.label);
    };
    expect(named("omarchy")).toEqual(["The daily copy of onebrowser's data on omarchy"]);
    expect(named("mini")).toEqual(["The daily copy of onebrowser's data on mini"]);
  });

  it("an engine whose row knows only when it broke is broken since then, never \"never good\", and its line says its name once, in plain words", () => {
    const m = machine();
    m.configure({ consumers: { googlong: { enabled: true, engines: ["ia_scholar"] } } as never });
    m.store.setEngineHealth({ engine: "ia_scholar", checked_at: iso(NINE - 3 * DAY), ok: false, detail: "ia_scholar: the results container was not there", broken_since: iso(NINE - 90 * DAY), links: null });
    m.failing.look(NINE);
    expect(failingNotice(m.failing.items, "u").body).toBe("The Internet Archive's search of papers: broken since 24 September, the results container was not there.");
    expect(m.events("failing.began").map((e) => e.msg)).toEqual(["The Internet Archive's search of papers: broken since 24 September, the results container was not there"]);
  });

  it("card B3: an engine resting on a bot check after the weekly check is not named by this block; one that was broken before it is, once, as a bot check", () => {
    const m = machine();
    m.configure({ consumers: { googlong: { enabled: true, engines: ["ia_scholar"] } } as never });
    // Resting: the check answered "not checked: challenge" and kept the engine's state (ok), so nothing is broken and nothing is named.
    m.store.setEngineHealth({ engine: "ia_scholar", checked_at: iso(NINE - 3 * DAY), ok: true, detail: "ia_scholar: not checked: challenge", broken_since: null, links: null });
    expect(m.failing.look(NINE)).toEqual([]);
    // Broken before it (the parse fault that began in November), then resting: one line, in plain words, no event a second time.
    const b = machine();
    b.configure({ consumers: { googlong: { enabled: true, engines: ["ia_scholar"] } } as never });
    b.store.setEngineHealth({ engine: "ia_scholar", checked_at: iso(NINE - DAY), ok: false, detail: "ia_scholar: not checked: challenge", broken_since: iso(NINE - 30 * DAY), links: null });
    b.failing.look(NINE);
    expect(failingNotice(b.failing.items, "u").body).toBe("The Internet Archive's search of papers: broken since 23 November, the site shows a bot check.");
    b.failing.look(NINE + HOUR);
    expect(b.events("failing.began")).toHaveLength(1);
  });

  it("a source read here with no model key is neither good nor bad; one nobody read for its days is failing", () => {
    const m = machine({ config: { front_page: block(["wired", "bbc"]) } });
    for (const source of ["wired", "bbc"]) ran(m, source, FIVE_AM - 6 * DAY, "ok");
    for (let d = 5; d >= 0; d -= 1) ran(m, "wired", FIVE_AM - d * DAY, "skipped", "the model's key is not available; read and indexed here, nothing was sent to a model");
    m.failing.look(NINE);
    expect(m.failing.items).toMatchObject([{ name: "front:bbc", why: "not tried since" }]);
    // It isn't good either: its last good day stays what it was, and a failure after it counts from the last read.
    expect(m.store.lastGood().find((row) => row.name === "front:wired")).toMatchObject({ good_at: iso(FIVE_AM - 6 * DAY), began_at: null });
    for (let d = 1; d <= 4; d += 1) ran(m, "wired", FIVE_AM + d * DAY, "failed", "the site answered 403");
    expect(m.failing.look(NINE + 2 * DAY).map((item) => item.name)).toEqual(["front:bbc"]);
    expect(m.failing.look(NINE + 4 * DAY).find((item) => item.name === "front:wired")).toMatchObject({ good_at: iso(FIVE_AM - 6 * DAY), why: "the site refused (403)" });
  });
});

describe("a level of the owner's table that no longer holds", () => {
  const GEMINI = "gemini.google.com";
  const seats = (levels: Record<string, string>) => ({ seats: { scheduled_readings: false, read_every_days: 7, levels: { [GEMINI]: Object.fromEntries(Object.entries(levels).map(([n, model]) => [n, { mode: "chat", model_label: model, effort: null }])) } } as never });
  const FIVE = { 1: "Fast", 2: "Fast", 3: "Deeper analysis", 4: "Deeper analysis", 5: "Deeper analysis" };
  /** What a reading of the site found, and what the daemon makes of it: its own row and event. */
  const read = (m: Machine, at: number, models: string[], levels: Record<string, string>, locked: string[] = []) => {
    vi.setSystemTime(at);
    m.store.putSeatCatalog({ site: GEMINI, readAt: iso(at), catalog: { site: GEMINI, modes: [{ id: "chat", models: models.map((label) => ({ label, state: locked.includes(label) ? "locked" : "open", names: null })), effort: null }] }, dropped: {}, check: {} } as never);
    m.registry.noteSeatLevels(GEMINI, Object.entries(levels).filter(([, model]) => !models.includes(model) || locked.includes(model)).map(([n, model]) => ({ level: Number(n), part: models.includes(model) ? "locked" : "model" })));
    vi.setSystemTime(NINE);
  };

  it("Gemini's 3, 4 and 5 since 19 December: one line and one notice, though its daily test passes at level 1", async () => {
    const m = machine({ config: seats(FIVE) });
    read(m, NINE - 4 * DAY, ["Fast"], FIVE);
    // Every start says it again; the first of them is the day it began.
    m.registry.record({ level: "warn", type: "seat.level_unheld", msg: `${GEMINI}: levels 3 (model), 4 (model), 5 (model) of the owner's table do not hold against its catalog; a request naming them is refused` });
    event(m, NINE - HOUR, "seat.daily_test", `${GEMINI}: passed (turn 4)`);
    await m.tick(NINE);
    expect(m.failing.items).toEqual([{ kind: "level", name: GEMINI, label: "Gemini: levels 3, 4 and 5", good_at: null, first_at: iso(NINE - 4 * DAY), began_at: iso(NINE), said_at: iso(NINE), why: "the model named is no longer found", unconfirmed: false, challenge: null }]);
    expect(m.sent).toMatchObject([{ title: "1 thing stopped working", body: "Gemini: levels 3, 4 and 5 can't be used since 19 December; the model named is no longer found." }]);
    expect(m.events("failing.began").map((e) => e.msg)).toContain("Gemini: level 3 can't be used since 19 December; the model named is no longer found");
    // The older row says the same thing, and gives way.
    expect(m.registry.status().attention.filter((row) => row.id.startsWith("seat:levels:"))).toEqual([]);
    await m.tick(NINE + DAY);
    expect(m.sent).toHaveLength(1);
    // Found again: gone at once, and what breaks later counts from then.
    read(m, NINE + DAY + HOUR, ["Fast", "Deeper analysis"], FIVE);
    m.failing.look(NINE + DAY + 2 * HOUR);
    expect(m.failing.items).toEqual([]);
    read(m, NINE + 2 * DAY, ["Fast"], FIVE);
    m.failing.look(NINE + 4 * DAY);
    expect(m.failing.items).toEqual([]);
    m.failing.look(NINE + 5 * DAY + HOUR);
    expect(m.failing.items).toMatchObject([{ label: "Gemini: levels 3, 4 and 5", first_at: iso(NINE + 2 * DAY) }]);
  });

  it("not before three days; one that stops later is in the same line with its own day, and is said alone", async () => {
    const levels = { 1: "Fast", 3: "Deeper analysis", 5: "Pro" };
    const m = machine({ config: seats(levels) });
    read(m, NINE - 2 * DAY, ["Fast", "Pro"], levels);
    await m.tick(NINE);
    expect(m.failing.items).toEqual([]);
    expect(m.registry.status().attention.filter((row) => row.id.startsWith("seat:levels:"))).toHaveLength(1);
    read(m, NINE + DAY, ["Fast", "Pro"], levels, ["Pro"]);
    await m.tick(NINE + 2 * DAY);
    expect(m.sent.map((n) => n.body)).toEqual(["Gemini: level 3 can't be used since 21 December; the model named is no longer found."]);
    // Level 5 isn't in the block yet, so the older row still says it.
    expect(m.registry.status().attention.filter((row) => row.id.startsWith("seat:levels:"))).toHaveLength(1);
    await m.tick(NINE + 5 * DAY);
    expect(m.sent.at(-1)!.body).toBe("Gemini: level 5 can't be used since 24 December; the model named is locked.");
    expect(m.failing.items).toMatchObject([{ label: "Gemini: levels 3 and 5", first_at: iso(NINE - 2 * DAY), why: "the model named is no longer found (level 5 since 24 December: the model named is locked)" }]);
    // Taken out of the table: forgotten.
    m.configure(seats({ 1: "Fast" }));
    expect(m.failing.look(NINE + 5 * DAY + HOUR)).toEqual([]);
  });

  it("only the seat's holder speaks, and the next one knows the first day and that it was said", async () => {
    const mini = machine({ config: seats(FIVE) });
    const linux = machine({ config: seats(FIVE), holds: () => false });
    read(mini, NINE - 4 * DAY, ["Fast"], FIVE);
    read(linux, NINE - HOUR, ["Fast"], FIVE);
    await mini.tick(NINE);
    await linux.tick(NINE);
    expect([mini.sent.length, linux.sent.length, linux.failing.items.length]).toEqual([1, 0, 0]);
    expect(linux.failing.take("seat-gemini", decodeFailing(JSON.parse(JSON.stringify(mini.failing.exported("seat-gemini")))), NINE)).toBe(3);
    linux.held.by = () => true;
    await linux.tick(NINE + DAY);
    expect(linux.failing.items).toMatchObject([{ label: "Gemini: levels 3, 4 and 5", first_at: iso(NINE - 4 * DAY) }]);
    expect(linux.sent).toEqual([]);
  });

  it("a program's: each machine's own, by the program's name; one with no catalog to ask stays as it was", async () => {
    let lacks: "model" | "effort" | "unknown" | null = "model";
    const m = machine({ holds: () => false, programLevels: () => ["2", "3"].map((level) => ({ surface: "codex", level, lacks: level === "2" ? null : lacks })) });
    event(m, NINE - 6 * DAY, "program.level_unheld", "codex: levels 2,3 of the owner's table do not hold against its catalog (a); they are left out of it");
    event(m, NINE - 5 * DAY, "program.level_unheld", "codex: levels 2 of the owner's table do not hold against its catalog (a); they are left out of it");
    event(m, NINE - 4 * DAY, "program.level_unheld", "codex: levels 3 of the owner's table do not hold against its catalog (a); they are left out of it");
    await m.tick(NINE);
    expect(m.sent.map((n) => n.body)).toEqual(["Codex: level 3 can't be used since 19 December; the model named is no longer found."]);
    lacks = "unknown";
    expect(m.failing.look(NINE + HOUR)).toEqual([]);
    lacks = "model";
    await m.tick(NINE + DAY);
    expect(names(m)).toEqual(["level codex"]);
    expect([m.sent.length, m.events("failing.over").length]).toEqual([1, 0]);
    // The hours it holds are written down twice a day, not at every look.
    lacks = null;
    m.failing.look(NINE + DAY + HOUR);
    const at = () => m.store.lastGood().find((row) => row.name === "codex:3")!.good_at;
    m.failing.look(NINE + DAY + 5 * HOUR);
    expect(at()).toBe(iso(NINE + DAY + HOUR));
    m.failing.look(NINE + DAY + 14 * HOUR);
    expect(at()).toBe(iso(NINE + DAY + 14 * HOUR));
    expect(m.events("failing.over")).toHaveLength(1);
  });
});

describe("the words go to a phone", () => {
  it("no address, host, port, path, e-mail, name in quotes or key comes through; what is left says something or isn't said", () => {
    const secrets = ["100.101.102.103", "8443", "private-host", "ts.net", "example.test", "fe80", "abc123DEF456ghi789", "AKq9xZ", "9f8e7d", "me@", "Private", "Disk", "Jane", "s3cr3t", "7d1f"];
    for (const raw of [
      "connect to 100.101.102.103:8443 failed after 3 tries",
      "could not open https://example.test/account/9f8e7d?token=abc for me@example.test",
      "the gate at private-host.example.ts.net:8443 gave no answer",
      "host private-host gave no answer",
      "hostname=private-host is wrong",
      "cannot write /Volumes/My Private Disk/thing.sqlite now",
      "refused with Authorization: Bearer abc123DEF456ghi789 in it",
      "refused with bearer AKq9xZ in it",
      "api_key=s3cr3t was not taken",
      "the token 7d1f9a8b was not taken",
      "the page greets \"Jane Doe\" and shows no list",
      "listening on [fe80::1%lo0]:8443 failed twice",
      "something abc123DEF456ghi789 went wrong",
    ]) {
      const said = plainWhy(raw);
      for (const secret of secrets) expect(said, raw).not.toContain(secret);
      expect(said, raw).not.toMatch(/\d{4}|:\S|[@/\\]/);
      expect(said, raw).not.toBe(NO_REASON);
    }
    expect(plainWhy("could not open https://example.test/account/9f8e7d?token=abc for me@example.test")).toBe("could not open … for");
    for (const raw of ["100.101.102.103:8443", "ECONNABORTED private-host.example.ts.net", "0x1f 7d1f9a8b", "", null]) expect(plainWhy(raw)).toBe(NO_REASON);
  });
  it("the common causes, and a code's own words", () => {
    expect(plainWhy("getaddrinfo ENOTFOUND example.test")).toBe("this machine's line was down");
    expect(plainWhy("connect ETIMEDOUT 100.101.102.103:8443")).toBe("it did not answer in time");
    expect(plainWhy("connect ECONNREFUSED 100.101.102.103:8443")).toBe("it could not be reached");
    expect(plainWhy("the site answered 503")).toBe("the site was out of order (503)");
    expect(plainWhy("selection_not_shown")).toBe("selection not shown");
    expect(plainWhy("the slider wasn't found (3 tries, 900ms)")).toBe("the slider wasn't found (3 tries, 900ms)");
    expect(plainWhy("word ".repeat(100))).toHaveLength(120);
  });
  it("every engine has a plain name, and a sign-in or a pass never goes by its profile's id", () => {
    for (const id of engineIds()) expect(engineLabel(id), id).not.toBe("A search engine");
    const config = { front_page: block(["wired", "somewhere"]) } as never;
    expect(signInLabel("social-linkedin", config)).toBe("The sign-in to LinkedIn");
    expect(signInLabel("gsearch", config)).toBe("The sign-in to the Google search profile");
    expect(signInLabel("theverge", config)).toBe("The sign-in to The Verge");
    expect(signInLabel("somewhere", config)).toBe("The sign-in to SOMEWHERE");
    expect(signInLabel("made-up-id", config)).toBe("A sign-in kept here");
    expect(passLabel("bcpl-wsj", "bcpl", config)).toBe("The Wall Street Journal through the library");
    expect(passLabel("pgcmls-nytimes", "pgcmls", config)).toBe("The New York Times through the library");
    expect(passLabel("another", "made-up-id", config)).toBe("A renewal kept here");
  });
});

describe("a machine that was off for days", () => {
  it("counts the days from its return, and still shows what was failing before", () => {
    const m = machine({ config: { front_page: block(["youtube", "bbc"]) } });
    ran(m, "youtube", FIVE_AM - 14 * DAY, "ok");
    ran(m, "youtube", FIVE_AM - 6 * DAY, "failed", "the site answered 403");
    ran(m, "bbc", FIVE_AM - 6 * DAY, "ok");
    m.failing.look(NINE - 6 * DAY);
    event(m, NINE - HOUR, "keepalive.back", "back after 140 hours: 4 sign-in(s) are checked here, one by one");
    expect(m.failing.look(NINE).map((item) => item.name)).toEqual(["front:youtube"]);
    ran(m, "bbc", NINE + HOUR, "failed", "the site answered 403");
    expect(m.failing.look(NINE + 2 * DAY).map((item) => item.name)).toEqual(["front:youtube"]);
    expect(m.failing.look(NINE + 3 * DAY).map((item) => item.name)).toEqual(["front:bbc", "front:youtube"]);
  });
});

describe("the notice", () => {
  const failingSince = (m: Machine, sources: string[], days: number) => {
    for (const source of sources) {
      ran(m, source, FIVE_AM - days * DAY, "ok");
      ran(m, source, FIVE_AM, "failed", "the site answered 403");
    }
  };

  it("one at the day's look with everything, once; again only after it was good", async () => {
    const m = machine({ config: { front_page: block(["youtube", "bbc"]) } });
    failingSince(m, ["youtube", "bbc"], 5);
    await m.tick(NINE - HOUR);
    expect(m.failing.items).toHaveLength(2);
    expect(m.sent).toEqual([]);
    await m.tick(NINE);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "2 things stopped working", url: "http://100.101.102.103:7700/ui/" });
    for (let h = 1; h <= 48; h += 1) await m.tick(NINE + h * HOUR);
    expect(m.sent).toHaveLength(1);
    // Good once, then bad for four days.
    ran(m, "bbc", NINE + 49 * HOUR, "ok");
    await m.tick(NINE + 49 * HOUR);
    expect(m.events("failing.over").map((e) => e.msg)).toEqual(["BBC on the front page: good again"]);
    ran(m, "bbc", NINE + 60 * HOUR, "failed", "the site answered 403");
    for (let h = 50; h <= 24 * 8; h += 1) await m.tick(NINE + h * HOUR);
    expect(m.sent.map((n) => n.title)).toEqual(["2 things stopped working", "1 thing stopped working"]);
  });

  it("five by name, the rest counted, and all of them count as said", async () => {
    const m = machine({ config: { front_page: block(["a", "b", "c", "d", "e", "f", "g"]) } });
    failingSince(m, ["a", "b", "c", "d", "e", "f", "g"], 5);
    await m.tick(NINE);
    expect(m.sent[0]!.body.split("\n")).toHaveLength(6);
    expect(m.sent[0]!.body).toMatch(/And 2 more, on the dashboard\.$/);
    expect(m.store.lastGood().every((row) => row.said_at !== null)).toBe(true);
  });

  it("asks the other machines first whether quiet was pressed there (card QM1), and costs no try then", async () => {
    const m = machine({ config: { front_page: block(["youtube"]) } });
    failingSince(m, ["youtube"], 5);
    const asked = vi.spyOn(m.registry, "quietBeforeNotice").mockResolvedValue(true);
    await m.tick(NINE);
    expect(m.registry.notify).not.toHaveBeenCalled();
    asked.mockResolvedValue(false);
    await m.tick(NINE + 60_000);
    expect(m.registry.notify).toHaveBeenCalledTimes(1);
  });

  it("one that waited for quiet goes when quiet ends; one that failed is tried again an hour later", async () => {
    const m = machine({ config: { front_page: block(["youtube"]) } });
    failingSince(m, ["youtube"], 5);
    const quiet = vi.spyOn(m.store, "quietUntil").mockReturnValue(iso(NINE + 2 * HOUR));
    await m.tick(NINE);
    expect(m.registry.notify).not.toHaveBeenCalled();
    quiet.mockReturnValue(null as never);
    m.say("failed");
    await m.tick(NINE + 2 * HOUR);
    await m.tick(NINE + 2 * HOUR + 60_000);
    expect(m.registry.notify).toHaveBeenCalledTimes(1);
    expect(m.failing.items[0]!.said_at).toBeNull();
    m.say("sent");
    await m.tick(NINE + 3 * HOUR);
    expect(m.sent).toHaveLength(1);
    expect(m.failing.items[0]!.said_at).toBe(iso(NINE + 3 * HOUR));
  });

  for (const answer of ["failed", "suppressed"] as const)
    it(`one that can't be sent (${answer}): three tries and one event a day, and a start in between makes no more of them; the dashboard has it all the while`, async () => {
      const send = answer === "failed" ? async () => { throw new Error("no address"); } : async () => undefined;
      const m = machine({ config: { front_page: block(["youtube"]) } });
      failingSince(m, ["youtube"], 5);
      vi.mocked(m.registry.notify).mockRestore();
      const notifier = { name: answer === "failed" ? "ntfy" : "disabled", send: vi.fn(send) };
      m.registry.setNotifier(notifier as never);
      const said = () => m.events(`notify.${answer}`).length;
      for (let day = 0; day < 2; day += 1) {
        for (let minute = 0; minute < 24 * 60; minute += 20) await m.tick(NINE + day * DAY + minute * 60_000);
        expect([notifier.send.mock.calls.length, said()]).toEqual([3 * (day + 1), day + 1]);
        expect(m.failing.items).toMatchObject([{ said_at: null }]);
      }
      await m.tick(NINE + 2 * DAY);
      expect([notifier.send.mock.calls.length, said()]).toEqual([7, 3]);
      const again = new Failing({ registry: m.registry, config: () => ({ ...m.registry.config, front_page: block(["youtube"]) }), mine: () => true, startedAt: NINE });
      for (let h = 1; h < 12; h += 1) {
        vi.setSystemTime(NINE + 2 * DAY + h * HOUR);
        await again.tick(NINE + 2 * DAY + h * HOUR);
      }
      expect([notifier.send.mock.calls.length, said()]).toEqual([7, 3]);
    });

  it("what the owner uses first comes first, within a kind what stopped last; a provider's pages are one thing; what the other machine holds isn't in it", async () => {
    const elsewhere = ["google", "social-linkedin", "social-instagram"];
    const m = machine({
      holds: (identity) => !elsewhere.includes(identity),
      mutate: (doc) => {
        const like = doc.profiles.find((profile: any) => profile.id === "nytimes");
        ["theverge", ...elsewhere].forEach((id, i) => doc.profiles.push({ ...JSON.parse(JSON.stringify(like).replaceAll("nytimes.com", `site${i}.example.test`)), id, cdp_port: 7760 + i }));
      },
      config: { front_page: block(["youtube", "bbc"]), seats: SEATS, payments: { subscriptions: [], pages: true } as never, consumers: { googlong: { enabled: true, engines: ["reverse_image_bing"] } } as never },
    });
    // The mini's own list of 23 December, its dates and kinds.
    m.store.setEngineHealth({ engine: "reverse_image_bing", checked_at: iso(NINE - DAY), ok: false, detail: "no results", broken_since: iso(NINE - 60 * DAY), links: null });
    const visit = (id: string, days: number, last_result: string) => {
      m.store.noteFirstSignIn(id, "worked", new Date(NINE - 90 * DAY));
      if (days) event(m, NINE - days * DAY, "keepalive.completed", "ok in 2288ms: signed in", id);
      m.store.setKeepalive({ profile: id, mode: "visit", last_at: iso(NINE - DAY), last_result, next_at: null, expires_at: null } as never);
    };
    visit("theverge", 33, "unknown");
    for (const id of elsewhere) visit(id, 40, "login_required");
    ran(m, "youtube", FIVE_AM - 30 * DAY, "ok");
    ran(m, "youtube", FIVE_AM, "failed", "login_required");
    ran(m, "bbc", FIVE_AM - 4 * DAY, "ok");
    ran(m, "bbc", FIVE_AM, "failed", "the site answered 403");
    event(m, NINE - 7 * DAY, "seat.daily_test", "chatgpt.com: passed; level 1 answered");
    event(m, NINE - 5 * HOUR, "seat.daily_test", "chatgpt.com: failed; selection_not_shown");
    for (const page of ["fireworks:billing", "fireworks:usage"]) m.store.notePaygPageVisit(page, iso(NINE - 8 * DAY), "signed_out", null);
    await m.tick(NINE);
    expect(m.sent.map((n) => [n.title, ...n.body.split("\n")])).toEqual([[
      "6 things stopped working",
      "ChatGPT's answers: last good 16 December, selection not shown.",
      "BBC on the front page: last good 19 December, the site refused (403).",
      "YouTube on the front page: last good 23 November, signed out.",
      "The sign-in to The Verge on mini: not confirmed since 20 November, the page did not show whether it is signed in.",
      "The pages of Fireworks AI: never good since 15 December, signed out.",
      "And 1 more, on the dashboard.",
    ]]);
    expect(JSON.stringify(m.failing.items)).not.toMatch(/linkedin|instagram|"google"/i);
    expect(m.failing.items).toHaveLength(7);
    expect(m.failing.items.at(-1)).toMatchObject({ kind: "engine", label: "Bing's search by picture" });
    expect(m.failing.items.every((item) => item.said_at !== null)).toBe(true);
    // Held here, they would be in it: it is the hold that keeps them out.
    m.held.by = () => true;
    expect(m.failing.look(NINE + HOUR).filter((item) => item.kind === "sign-in").map((item) => item.label).sort()).toEqual(["The sign-in to Google on mini", "The sign-in to Instagram on mini", "The sign-in to LinkedIn on mini", "The sign-in to The Verge on mini"]);
  });

  it("a start says nothing by itself: what it first finds after the day's look waits for the next", async () => {
    const m = machine({ config: { front_page: block(["youtube"]) }, startedAt: NINE + 2 * HOUR });
    failingSince(m, ["youtube"], 5);
    for (let minute = 0; minute < 180; minute += 5) await m.tick(NINE + 2 * HOUR + minute * 60_000);
    expect(m.failing.items).toHaveLength(1);
    expect(m.sent).toEqual([]);
    // Not in the small hours either.
    await m.tick(NINE + 13 * HOUR);
    expect(m.sent).toEqual([]);
    await m.tick(NINE + DAY);
    expect(m.sent).toHaveLength(1);
  });
});

describe("two machines", () => {
  const bad = (m: Machine) => {
    ran(m, "youtube", FIVE_AM - 5 * DAY, "ok");
    ran(m, "youtube", FIVE_AM, "failed", "the site answered 403");
  };

  it("one that doesn't hold the thing shows nothing and says nothing, and still keeps when it was good", async () => {
    const m = machine({ config: { front_page: block(["youtube"]) }, holds: () => false });
    bad(m);
    await m.tick(NINE);
    expect(m.failing.items).toEqual([]);
    expect(m.sent).toEqual([]);
    expect(m.events("failing.began")).toEqual([]);
    expect(m.store.lastGood()).toMatchObject([{ good_at: iso(FIVE_AM - 5 * DAY), began_at: null }]);
    m.held.by = (identity) => identity === "job-front-page";
    await m.tick(NINE + HOUR);
    expect(m.failing.items).toHaveLength(1);
  });

  const carry = (from: Machine, to: Machine) => {
    const inner = (): JobAdapter => ({ name: "front-page", staleAfterMs: () => DAY, export: () => ({ runs: {} }), import: () => ({ applied: 2, words: "two" }) });
    const state = JSON.parse(JSON.stringify(from.failing.carriedBy(inner()).export()));
    return to.failing.carriedBy(inner()).import(state, { node: "mini", updatedAt: NINE });
  };

  it("a hold that moves says nothing twice, and a later good result on either ends it for both", async () => {
    const config = { front_page: block(["youtube"]) };
    const mini = machine({ config });
    const linuxbox = machine({ config, holds: () => false });
    bad(mini);
    await mini.tick(NINE);
    expect(mini.sent).toHaveLength(1);
    // The taker has no row of its own of the source, and isn't dropped from what it was told.
    expect(carry(mini, linuxbox)).toEqual({ applied: 3, words: "two" });
    linuxbox.held.by = () => true;
    await linuxbox.tick(NINE + HOUR);
    await linuxbox.tick(NINE + DAY);
    expect(linuxbox.failing.items).toHaveLength(1);
    expect(linuxbox.sent).toEqual([]);
    ran(linuxbox, "youtube", FIVE_AM + 2 * DAY, "ok");
    await linuxbox.tick(NINE + 2 * DAY);
    expect(linuxbox.failing.items).toEqual([]);
    carry(linuxbox, mini);
    await mini.tick(NINE + 2 * DAY + HOUR);
    expect(mini.failing.items).toEqual([]);
    expect(mini.store.lastGood()).toMatchObject([{ good_at: iso(FIVE_AM + 2 * DAY), said_at: null }]);
    // An older word changes nothing.
    expect(carry(mini, linuxbox).applied).toBe(2);
  });

  /** The mini's Instagram on 23 December: signed out there for 40 days, and linuxbox's to use. Each machine has its own browser, so its own sign-in. */
  const signIns = (id: string) => {
    const mutate = (doc: any) => {
      const like = doc.profiles.find((profile: any) => profile.id === "nytimes");
      doc.profiles.push({ ...JSON.parse(JSON.stringify(like).replaceAll("nytimes.com", "site.example.test")), id, cdp_port: 7760 });
    };
    const visit = (m: Machine, at: number, last_result: string) => {
      m.store.noteFirstSignIn(id, "worked", new Date(NINE - 90 * DAY));
      if (last_result === "ok") event(m, at, "keepalive.completed", "ok in 2288ms: signed in", id);
      m.store.setKeepalive({ profile: id, mode: "visit", last_at: iso(at), last_result, next_at: null, expires_at: null } as never);
    };
    const mini = machine({ mutate });
    const linuxbox = machine({ mutate, holds: () => false });
    visit(mini, NINE - 40 * DAY, "ok");
    visit(mini, NINE - DAY, "login_required");
    /** The hold goes over, with all its document says. */
    const goes = (from: Machine, to: Machine, at: number) => {
      const said = new RegistryHoldState({ registry: from.registry }).snapshot(id, at);
      const back = decodeHold({ ...encodeHold({ holder: "mini", holdUntil: at, ...EMPTY_STATE(), ...said }), holdUntil: iso(at) } as never)!;
      new RegistryHoldState({ registry: to.registry }).seed(id, { ...EMPTY_STATE(), ...back, updatedAt: at } as never, at);
      event(to, at, "holds.taken", `${id}: this node holds it (from mini; state seeded; unused for 0 s)`);
      from.held.by = () => false;
      to.held.by = () => true;
    };
    return { mini, linuxbox, visit, goes };
  };

  it("a sign-in lost on the mini is not linuxbox's: once linuxbox has the hold the mini's list is without it, and linuxbox names it only when its own visit finds it signed out", async () => {
    for (const id of ["google", "social-linkedin", "social-instagram"]) {
      const { mini, linuxbox, visit, goes } = signIns(id);
      await mini.tick(NINE);
      expect(names(mini)).toEqual([`sign-in ${id}`]);
      goes(mini, linuxbox, NINE + HOUR);
      // Never visited here yet, then signed in: nothing in either place, on the dashboard or the phone.
      for (const m of [mini, linuxbox]) await m.tick(NINE + 2 * HOUR);
      visit(linuxbox, NINE + 3 * HOUR, "ok");
      for (const m of [mini, linuxbox]) for (const days of [1, 2]) await m.tick(NINE + days * DAY);
      expect([names(mini), names(linuxbox), linuxbox.sent, linuxbox.events("failing.began")]).toEqual([[], [], [], []]);
      expect(mini.sent).toHaveLength(1);
      // Signed out here too, and past its days: linuxbox's now, by its own last good day; still nothing on the mini.
      visit(linuxbox, NINE + 6 * DAY, "login_required");
      for (const m of [mini, linuxbox]) await m.tick(NINE + 9 * DAY);
      expect(names(mini)).toEqual([]);
      expect(linuxbox.failing.items).toMatchObject([{ name: id, good_at: iso(NINE + 3 * HOUR), why: "signed out" }]);
    }
  });

  it("the mini's good sign-in doesn't hide one that linuxbox has lost", async () => {
    const { mini, linuxbox, visit, goes } = signIns("social-instagram");
    visit(mini, NINE - HOUR, "ok");
    await mini.tick(NINE);
    visit(linuxbox, NINE - 10 * DAY, "ok");
    visit(linuxbox, NINE - 5 * DAY, "login_required");
    goes(mini, linuxbox, NINE);
    await linuxbox.tick(NINE + HOUR);
    expect(linuxbox.failing.items).toMatchObject([{ why: "signed out", good_at: iso(NINE - 10 * DAY) }]);
  });

  it("a sign-in that comes back after weeks elsewhere isn't called untried at once; one found signed out before it went is named again", async () => {
    const { mini, linuxbox, visit, goes } = signIns("social-instagram");
    visit(linuxbox, NINE - 30 * DAY, "ok");
    goes(mini, linuxbox, NINE - 2 * DAY);
    await linuxbox.tick(NINE);
    expect(linuxbox.failing.items).toEqual([]);
    // A start of the daemon isn't a coming: the days go on.
    event(linuxbox, NINE + 5 * DAY, "holds.taken", "social-instagram: this node holds it again");
    // Held for longer than its days and not visited once: that is worth saying.
    await linuxbox.tick(NINE + 6 * DAY);
    expect(linuxbox.failing.items).toMatchObject([{ why: "not tried since", good_at: iso(NINE - 30 * DAY) }]);
    goes(linuxbox, mini, NINE + 7 * DAY);
    await mini.tick(NINE + 7 * DAY + HOUR);
    expect(mini.failing.items).toMatchObject([{ why: "signed out", good_at: iso(NINE - 40 * DAY) }]);
  });

  it("what is told is read with care: a wrong shape, an unknown kind, a time to come and another hold's thing are passed over", () => {
    expect(decodeFailing("x")).toEqual([]);
    expect(decodeFailing([null, { kind: "toString", name: "a" }, { kind: "engine" }, { kind: "engine", name: "google", good: "soon", said: 5 }])).toEqual([{ kind: "engine", name: "google", good: null, first: null, began: null, said: 5 }]);
    const m = machine();
    expect(m.failing.take("anon", [{ kind: "engine", name: "quodb", good: NINE + DAY, first: null, began: null, said: null }], NINE)).toBe(1);
    expect(m.store.lastGood()).toMatchObject([{ name: "quodb", good_at: null }]);
    expect(m.failing.take("gsearch", [{ kind: "engine", name: "quodb", good: NINE - DAY, first: null, began: null, said: null }], NINE)).toBe(0);
  });

  it("a profile's goes in its hold document and back, and an older build still reads every count of it", () => {
    const m = machine();
    m.store.putLastGood({ kind: "refresh", name: "nytimes", identity: "nytimes", good_at: iso(NINE - DAY), first_at: null, began_at: null, said_at: null });
    // A sign-in is this browser's own.
    m.store.putLastGood({ kind: "sign-in", name: "nytimes/a", identity: "nytimes", good_at: iso(NINE - DAY), first_at: null, began_at: null, said_at: null });
    const state = new RegistryHoldState({ registry: m.registry }).snapshot("nytimes", NINE);
    expect(state.failing).toEqual([{ kind: "refresh", name: "nytimes", good: NINE - DAY, first: null, began: null, said: null }]);
    const data = encodeHold({ holder: "mini", holdUntil: NINE, ...EMPTY_STATE(), ...state });
    const back = decodeHold({ ...data, holdUntil: iso(NINE) } as never)!;
    expect(back.failing).toEqual(state.failing);
    expect(back.counts[FAILING_KEY]).toBeUndefined();
    // What a build without the key asks of every entry of `counts`: an `hour` list of numbers, or the whole document's counts are taken for unread.
    const entry = (data["counts"] as Record<string, any>)[FAILING_KEY];
    expect(entry.hour).toEqual([]);
    const other = machine();
    new RegistryHoldState({ registry: other.registry }).seed("nytimes", { ...EMPTY_STATE(), ...back, updatedAt: NINE } as never, NINE);
    expect(other.store.lastGood()).toMatchObject([{ kind: "refresh", name: "nytimes", good_at: iso(NINE - DAY) }]);
  });
});
