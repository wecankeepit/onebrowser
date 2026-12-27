/** A seat request's selection (card s1, plan 8bcfd5c): the labels to click and the effort, or a refusal; never a substitute. */
import { describe, expect, it } from "vitest";
import { catalogFrom, type LevelTable, type OpenRouterRow, type Reading } from "../src/seats/catalog.ts";
import { resolve } from "../src/seats/resolve.ts";
import { seatErrorKind } from "../src/seats/turn.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { twoModes } from "./fixtures/seats/twomodes.ts";

const AT = "2026-11-10T23:45:00Z";
// Fixture ids only: no real OpenRouter id is invented.
const TABLE: OpenRouterRow[] = [
  { site: "claude.ai", names: "Opus 4.8", openrouter: "test/claude-opus-4.8" },
  { site: "claude.ai", names: "Haiku 5.5", openrouter: "test/claude-haiku-5.5" },
  { site: "chatgpt.com", names: "GPT-6.1 Sol", openrouter: "test/gpt-6.1-sol" },
  { site: "gemini.google.com", names: "4 Carbon", openrouter: "test/gemini-4-carbon" },
  { site: "gemini.google.com", names: "3.8 Flash", openrouter: "test/gemini-3.8-flash" },
];
const LEVELS: LevelTable = {
  "claude.ai": { 1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" }, 4: { mode: "code", modelLabel: "Opus 5.5", effort: "High" }, 5: { mode: "chat", modelLabel: "Fable 5.2", effort: null } },
};
const catalog = (site: string) => catalogFrom(fromSecondReading(answer(`second-${site}`)), AT, { openrouter: TABLE, levels: LEVELS })!.catalog;
const claude = catalog("claude.ai");
// Card G1: chatgpt.com is one mode in the table now; the resolver's tests of two modes on a site take the old two, made by the fixture helper.
const chatgpt = twoModes(fromSecondReading(answer("second-chatgpt.com")), AT, { openrouter: TABLE, levels: LEVELS });
const gemini = catalog("gemini.google.com");

describe("a seat request resolved", () => {
  it("by an OpenRouter id, through the table: the mode, the submenu and the model to click, the effort and tools asked", () => {
    expect(resolve({ site: "claude.ai", mode: "chat", model: "test/claude-opus-4.8", effort: "Extra", tools: ["Research"] }, claude, TABLE, LEVELS)).toEqual({
      ok: true,
      selection: {
        site: "claude.ai",
        mode: "chat",
        clicks: ["Chat", "More models", "Opus 4.8"],
        effort: "Extra",
        tools: ["Research"],
        by: { site: "claude.ai", mode: "chat", modelLabel: "Opus 4.8", names: "Opus 4.8", effort: "Extra", tools: ["Research"] },
      },
    });
  });

  it("by a level, through the site's table: the level's mode, model and effort; none named leaves the control as found", () => {
    const one = resolve({ site: "claude.ai", mode: "chat", level: 1 }, claude, TABLE, LEVELS);
    expect(one).toMatchObject({ ok: true, selection: { clicks: ["Chat", "Haiku 5.5"], effort: "Low", by: { modelLabel: "Haiku 5.5", effort: "Low" } } });
    expect(resolve({ site: "claude.ai", mode: "code", level: 4 }, claude, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { clicks: ["Code", "Opus 5.5"], effort: "High" } });
    expect(resolve({ site: "claude.ai", mode: "chat", level: 5 }, claude, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { effort: null } });
  });

  it("by the catalog's label, for an entry no id names (ChatGPT's Default); effort omitted is left as found", () => {
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default" }, chatgpt, TABLE, LEVELS)).toMatchObject({
      ok: true,
      selection: { clicks: ["ChatGPT", "Work", "Default"], effort: null, tools: [], by: { modelLabel: "Default", names: null } },
    });
  });
});

describe("a mode behind two switches (card s2)", () => {
  it("clicks every switch position reaching the mode, outermost first", () => {
    const third = twoModes(answer("third-chatgpt.com") as unknown as Reading, AT, { openrouter: TABLE });
    expect(resolve({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-6" }, third, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { clicks: ["ChatGPT", "Chat", "GPT-6"] } });
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "test/gpt-6.1-sol" }, third, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { clicks: ["ChatGPT", "Work", "GPT-6.1 Sol"] } });
    // Card n3: Codex left chatgpt.com (17:24Z, 23 November) and its table; a request naming it has no mode.
    expect(resolve({ site: "chatgpt.com", mode: "codex", modelLabel: "GPT-6 Astra" }, third, TABLE, LEVELS)).toMatchObject({ ok: false, refusal: "unavailable" });
    // Card s3: Work's ladder stop by its whole label, with the router "Default" only.
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "GPT-6.1 Sol Medium" }, third, TABLE, LEVELS)).toMatchObject({
      ok: true,
      selection: { clicks: ["ChatGPT", "Work", "Default"], effort: "GPT-6.1 Sol Medium", by: { modelLabel: "Default", names: null, effort: "GPT-6.1 Sol Medium" } },
    });
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Astra", effort: "GPT-6 Astra Medium" }, third, TABLE, LEVELS)).toEqual({
      ok: false,
      refusal: "unavailable",
      readAt: AT,
      why: `"GPT-6 Astra Medium" is a stop of chatgpt.com's work Power ladder, chosen with "Default", not "GPT-6 Astra"`,
    });
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "Medium" }, third, TABLE, LEVELS)).toMatchObject({ refusal: "unavailable" });
    // Chat lacks GPT-6.1 Sol; Work holds it (Codex did until card n3): named, never switched to.
    expect(resolve({ site: "chatgpt.com", mode: "chat", model: "test/gpt-6.1-sol" }, third, TABLE, LEVELS)).toMatchObject({ refusal: "unavailable", why: "test/gpt-6.1-sol is not in chatgpt.com's chat mode; work holds it" });
  });
});

describe("a mode the site calls by another label (card s4)", () => {
  it("holds a request's mode id, its clicks the label as read", () => {
    const read = fromSecondReading(answer("second-claude.ai"));
    const renamed = catalogFrom({ ...read, modes: [{ ...read.modes[0]!, mode: "Claude", via: ["Claude"] }, read.modes[1]!] }, AT, { openrouter: TABLE })!.catalog;
    expect(resolve({ site: "claude.ai", mode: "chat", model: "test/claude-opus-4.8" }, renamed, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { mode: "chat", clicks: ["Claude", "More models", "Opus 4.8"] } });
  });
});

describe("a request naming none of model, level and modelLabel is as found (contract §16)", () => {
  it("selects the mode by its switch only: no model click, no effort, and says so in `by`", () => {
    expect(resolve({ site: "claude.ai", mode: "chat" }, claude, TABLE, LEVELS)).toEqual({
      ok: true,
      selection: { site: "claude.ai", mode: "chat", clicks: ["Chat"], effort: null, tools: [], asFound: true, by: { site: "claude.ai", mode: "chat", modelLabel: null, names: null, effort: null, tools: [], default: true } },
    });
  });
  it("still refuses a mode or a tool the catalog does not hold, and never answers as found for a named model", () => {
    expect(resolve({ site: "claude.ai", mode: "work" }, claude, TABLE, LEVELS)).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(resolve({ site: "claude.ai", mode: "chat", tools: ["no such tool"] }, claude, TABLE, LEVELS)).toMatchObject({ ok: false, refusal: "unavailable", why: expect.stringContaining('the tool "no such tool"') });
    const named = resolve({ site: "claude.ai", mode: "chat", modelLabel: "Opus 5.5" }, claude, TABLE, LEVELS);
    expect(named).toMatchObject({ ok: true });
    expect(named.ok && named.selection.asFound).toBeUndefined();
    expect(named.ok && named.selection.by.default).toBeUndefined();
  });
});

describe("a seat request refused, never given a substitute", () => {
  const unavailable = (why: string | RegExp) => ({ ok: false, refusal: "unavailable", readAt: AT, why: typeof why === "string" ? why : expect.stringMatching(why) });

  it("is invalid naming two of model, level and modelLabel; another site's catalog; a level out of range; an effort with none", () => {
    expect(resolve({ site: "claude.ai", mode: "chat", effort: "Max" }, claude, TABLE, LEVELS)).toMatchObject({ ok: false, refusal: "invalid", why: expect.stringContaining("with none named the effort is left as found") });
    expect(resolve({ site: "claude.ai", mode: "chat", level: 1, modelLabel: "Opus 5.5" }, claude, TABLE, LEVELS)).toEqual({ ok: false, refusal: "invalid", why: "name only one of model, level or modelLabel" });
    expect(resolve({ site: "claude.ai", mode: "chat", model: "test/claude-opus-4.8", level: 1, modelLabel: "Opus 5.5" }, claude, TABLE, LEVELS)).toMatchObject({ refusal: "invalid" });
    expect(resolve({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-6" }, claude, TABLE, LEVELS)).toMatchObject({ refusal: "invalid" });
    expect(resolve({ site: "claude.ai", mode: "chat", level: 6 }, claude, TABLE, LEVELS)).toEqual({ ok: false, refusal: "invalid", why: "level 6 is not 1 to 5" });
    expect(resolve({ site: "claude.ai", mode: "chat", level: 1, effort: "Max" }, claude, TABLE, LEVELS)).toEqual({ ok: false, refusal: "invalid", why: "level 1 sets the effort (Low); name no other" });
  });

  it("is unavailable, with the reading's time, for a mode, a model, a tool or an effort the catalog does not hold", () => {
    expect(resolve({ site: "claude.ai", mode: "work", modelLabel: "Opus 5.5" }, claude, TABLE, LEVELS)).toEqual(unavailable('claude.ai has no mode "work" (it has chat, code)'));
    expect(resolve({ site: "claude.ai", mode: "chat", model: "test/unknown" }, claude, TABLE, LEVELS)).toEqual(unavailable("no OpenRouter row for test/unknown on claude.ai"));
    // An id another site's row holds is no row of this site's.
    expect(resolve({ site: "claude.ai", mode: "chat", model: "test/gpt-6.1-sol" }, claude, TABLE, LEVELS)).toEqual(unavailable("no OpenRouter row for test/gpt-6.1-sol on claude.ai"));
    expect(resolve({ site: "claude.ai", mode: "chat", modelLabel: "Opus 9" }, claude, TABLE, LEVELS)).toEqual(unavailable(`"Opus 9" is not in claude.ai's chat mode`));
    expect(resolve({ site: "claude.ai", mode: "chat", level: 2 }, claude, TABLE, LEVELS)).toEqual(unavailable("no level 2 on claude.ai"));
    expect(resolve({ site: "claude.ai", mode: "chat", modelLabel: "Opus 5.5", effort: "Turbo" }, claude, TABLE, LEVELS)).toEqual(unavailable(`effort "Turbo" is not one of claude.ai's chat values (Low, Medium, High, Extra, Max)`));
    // ChatGPT's stops are unnamed: no effort can be asked for until a reading names them.
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "Medium" }, chatgpt, TABLE, LEVELS)).toEqual(unavailable(`effort "Medium" is not one of chatgpt.com's work values (none named)`));
    expect(resolve({ site: "claude.ai", mode: "chat", modelLabel: "Opus 5.5", tools: ["Research", "Canvas"] }, claude, TABLE, LEVELS)).toEqual(unavailable(`the tool "Canvas" is not in claude.ai's chat mode`));
  });

  it("names the modes that do hold what the requested mode lacks, and never switches to one", () => {
    expect(resolve({ site: "chatgpt.com", mode: "chat", model: "test/gpt-6.1-sol" }, chatgpt, TABLE, LEVELS)).toEqual(unavailable("test/gpt-6.1-sol is not in chatgpt.com's chat mode; work holds it"));
    expect(resolve({ site: "claude.ai", mode: "chat", modelLabel: "Haiku 4.5" }, claude, TABLE, LEVELS)).toEqual(unavailable(`"Haiku 4.5" is not in claude.ai's chat mode; code holds it`));
    expect(resolve({ site: "chatgpt.com", mode: "work", modelLabel: "Default", tools: ["Deep research"] }, chatgpt, TABLE, LEVELS)).toEqual(unavailable(`the tool "Deep research" is not in chatgpt.com's work mode; chat holds it`));
    expect(resolve({ site: "claude.ai", mode: "chat", level: 4 }, claude, TABLE, LEVELS)).toEqual(unavailable("level 4 on claude.ai is in its code mode, not chat"));
    // Gemini's 3.8 Flash is in both: Task's request takes Task's.
    expect(resolve({ site: "gemini.google.com", mode: "task", model: "test/gemini-3.8-flash" }, gemini, TABLE, LEVELS)).toMatchObject({ ok: true, selection: { clicks: ["Task", "All-around help"] } });
  });

  it("refuses a locked entry, by its id or its label", () => {
    expect(resolve({ site: "gemini.google.com", mode: "chat", model: "test/gemini-4-carbon" }, gemini, TABLE, LEVELS)).toEqual(unavailable(`"Most complex work" is locked on the owner's plan`));
    expect(resolve({ site: "gemini.google.com", mode: "chat", modelLabel: "Most complex work" }, gemini, TABLE, LEVELS)).toMatchObject({ refusal: "unavailable" });
  });
});

// Card st2 (st1's measure, 24 November): chatgpt.com's Work effort is a ladder under "Default" our code reads stop by
// stop; a catalog read before st2 holds five names the page does not use (Light to Max), and a put-back by them set the
// owner's slider wrongly (turn 261). No Work turn on such a catalog, effort or none, until chatgpt.com is read again.
describe("a work effort read before st2 (card st2)", () => {
  const stale = { ...chatgpt, modes: chatgpt.modes.map((m) => (m.id === "work" ? { ...m, effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {}, models: ["Default"] } } : m)) } as typeof chatgpt;
  it("refuses any work request, not_in_catalog, and names the reading to run; chat goes on", () => {
    const why = "chatgpt.com's work effort is not one of the ladders our code reads stop by stop (this catalog holds Light, Medium, High, Extra High, Max, read before card st2); read chatgpt.com again before a work turn";
    for (const request of [{ modelLabel: "Default", effort: "Max" }, { modelLabel: "Default" }, { modelLabel: "GPT-6 Luna", effort: "High" }]) {
      const out = resolve({ site: "chatgpt.com", mode: "work", ...request }, stale, TABLE, LEVELS);
      expect(out).toEqual({ ok: false, refusal: "unavailable", readAt: AT, why });
      expect(seatErrorKind("unavailable", why)).toBe("not_in_catalog");
    }
    expect(resolve({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-6" }, stale, TABLE, LEVELS)).toMatchObject({ ok: true });
  });
});
