/**
 * Card SE3a (25 December 2026; contract proposals/temporary-picker.md, as it stands for a site whose temporary picker has not been read): chatgpt.com's `chat` mode shows a model picker
 * of its own in a temporary chat (GPT-6.2, GPT-6, GPT-5.6 Luna on three stops; the ordinary chat's are Default and five). Until a reading of it exists a request there that names a model,
 * a level or an effort is refused before a click, and its levels publish `temporary: null`. The daily test, which runs in a temporary chat, names nothing there. Made-up catalogs; no page.
 */
import { describe, expect, it } from "vitest";
import { catalogFrom, publishedLevels, temporaryPickerDiffers, withLimits, type LevelTable, type OpenRouterRow, type SeatCatalog } from "../src/seats/catalog.ts";
import { dailyTest, type DailyTestDeps } from "../src/seats/daily.ts";
import { resolve } from "../src/seats/resolve.ts";
import { operatorMessage, seatErrorKind, type SeatAnswer, type SeatTurnRequest } from "../src/seats/turn.ts";
import { answer, fromSecondReading } from "./fixtures/seats/legacy.ts";

const AT = "2026-12-25T10:21:00Z";
const TABLE: OpenRouterRow[] = [{ site: "chatgpt.com", names: "GPT-6.1 Sol", openrouter: "test/gpt-6.1-sol" }];
const LEVELS: LevelTable = {
  "chatgpt.com": { 1: { mode: "chat", modelLabel: "GPT-6", effort: null } },
  "claude.ai": { 1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" } },
  "gemini.google.com": { 1: { mode: "chat", modelLabel: "Quick answers", effort: null } },
};
const catalog = (site: string): SeatCatalog => catalogFrom(fromSecondReading(answer(`second-${site}`)), AT, { openrouter: TABLE, levels: LEVELS })!.catalog;
const chatgpt = catalog("chatgpt.com");
const claude = catalog("claude.ai");
const gemini = catalog("gemini.google.com");
const chat = chatgpt.modes.find((m) => m.id === "chat")!;
const label = chat.models[0]!.label;
const effort = "Instant";
const why = (r: ReturnType<typeof resolve>) => (r.ok ? "" : r.why);

describe("a request in a temporary chat where the site's picker differs (card SE3a)", () => {
  it("T1: the table marks chatgpt.com's chat mode and no other", () => {
    expect(temporaryPickerDiffers("chatgpt.com", "chat")).toBe(true);
    expect(temporaryPickerDiffers("claude.ai", "chat")).toBe(false);
    expect(temporaryPickerDiffers("gemini.google.com", "chat")).toBe(false);
    expect(temporaryPickerDiffers("chatgpt.com", "work")).toBe(false);
  });

  it("T2: a level, a model label, an OpenRouter id and an effort with a label are each refused before a click: unavailable, kind not_in_catalog, and the words say an ordinary chat offers it", () => {
    for (const request of [{ level: 1 }, { modelLabel: label }, { modelLabel: label, effort }, { model: "test/gpt-6.1-sol" }] as const) {
      const refused = resolve({ site: "chatgpt.com", mode: "chat", ...request } as never, chatgpt, TABLE, LEVELS, undefined, "temporary");
      expect(refused, JSON.stringify(request)).toMatchObject({ ok: false, refusal: "unavailable", readAt: AT });
      expect(seatErrorKind("unavailable", why(refused))).toBe("not_in_catalog");
      expect(why(refused)).toMatch(/ in a temporary chat, whose model picker is its own and has not been read; /);
    }
    expect(why(resolve({ site: "chatgpt.com", mode: "chat", level: 1 } as never, chatgpt, TABLE, LEVELS, undefined, "temporary"))).toMatch(/^level 1 is not in chatgpt.com's chat mode.*; an ordinary chat \(chat: "ordinary"\) offers it$/);
    expect(why(resolve({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-9 Nothing" } as never, chatgpt, TABLE, LEVELS, undefined, "temporary"))).toMatch(/; an ordinary chat refuses it too: .*GPT-9 Nothing/);
  });

  it("T2b: where the ordinary chat refuses for another reason (an effort the mode lacks), the sentence gives that reason, never that it does not offer the model; the owner's sentence leaves out `trying again`", () => {
    const request = { site: "chatgpt.com", mode: "chat", modelLabel: label, effort: "Nonesuch" } as never;
    const ordinary = resolve(request, chatgpt, TABLE, LEVELS, undefined, "ordinary");
    expect(ordinary.ok).toBe(false);
    const temporary = resolve(request, chatgpt, TABLE, LEVELS, undefined, "temporary");
    expect(why(temporary)).toContain(` in a temporary chat, whose model picker is its own and has not been read; an ordinary chat refuses it too: ${why(ordinary)}`);
    expect(why(temporary)).not.toContain("does not offer it either");
    expect(seatErrorKind("unavailable", why(temporary))).toBe("not_in_catalog");
    // the owner's sentence: this refusal says what to do; any other not_in_catalog keeps its own advice
    expect(operatorMessage("chatgpt.com", "unavailable", "not_in_catalog", why(resolve({ site: "chatgpt.com", mode: "chat", level: 1 } as never, chatgpt, TABLE, LEVELS, undefined, "temporary")))).not.toMatch(/trying again|will not help/i);
    expect(operatorMessage("chatgpt.com", "unavailable", "not_in_catalog", why(temporary))).not.toMatch(/trying again|will not help/i);
    expect(operatorMessage("chatgpt.com", "unavailable", "not_in_catalog", "chatgpt.com's chat mode has no level 9")).toMatch(/Trying again will not help until a reading holds it\.$/);
  });

  it("T3: nothing named goes on, as found; an ordinary chat, no chat said, and another site are as before", () => {
    expect(resolve({ site: "chatgpt.com", mode: "chat" } as never, chatgpt, TABLE, LEVELS, undefined, "temporary")).toMatchObject({ ok: true, selection: { asFound: true } });
    for (const chatKind of ["ordinary", undefined] as const) {
      expect(resolve({ site: "chatgpt.com", mode: "chat", level: 1 } as never, chatgpt, TABLE, LEVELS, undefined, chatKind)).toMatchObject({ ok: true });
      expect(resolve({ site: "chatgpt.com", mode: "chat", modelLabel: label } as never, chatgpt, TABLE, LEVELS, undefined, chatKind)).toMatchObject({ ok: true });
    }
    expect(resolve({ site: "claude.ai", mode: "chat", level: 1 } as never, claude, TABLE, LEVELS, undefined, "temporary")).toMatchObject({ ok: true });
    expect(resolve({ site: "gemini.google.com", mode: "chat", modelLabel: gemini.modes[0]!.models[0]!.label } as never, gemini, TABLE, LEVELS, undefined, "temporary")).toMatchObject({ ok: true });
  });

  it("T4: an invalid request stays invalid (two names, an effort alone), whatever the chat", () => {
    expect(resolve({ site: "chatgpt.com", mode: "chat", level: 1, modelLabel: label } as never, chatgpt, TABLE, LEVELS, undefined, "temporary")).toMatchObject({ ok: false, refusal: "invalid" });
    expect(resolve({ site: "chatgpt.com", mode: "chat", effort } as never, chatgpt, TABLE, LEVELS, undefined, "temporary")).toMatchObject({ ok: false, refusal: "invalid" });
  });

  it("T6: the published catalog says `temporaryPicker: null` on that mode, from the table alone, and on no other mode or site", () => {
    const modes = (cat: SeatCatalog) => withLimits(cat, null).modes;
    expect(modes(chatgpt).find((m) => m.id === "chat")).toHaveProperty("temporaryPicker", null);
    for (const cat of [claude, gemini]) for (const mode of modes(cat)) expect(mode, `${cat.site} ${mode.id}`).not.toHaveProperty("temporaryPicker");
    // Never taken from what is stored: the stored catalog has none, and a value forged on a mode the table does not mark (every mode of claude.ai and of gemini) is not published.
    expect(chat).not.toHaveProperty("temporaryPicker");
    for (const cat of [claude, gemini]) {
      expect(cat.modes.length).toBeGreaterThan(0);
      const forged = { ...cat, modes: cat.modes.map((m) => ({ ...m, temporaryPicker: null })) } as SeatCatalog;
      for (const mode of modes(forged)) expect(mode, `${cat.site} ${mode.id}`).not.toHaveProperty("temporaryPicker");
    }
  });

  it("T5: the levels published for that mode say `temporary: null`; those of another mode or site say nothing", () => {
    expect(publishedLevels(chatgpt, LEVELS["chatgpt.com"])[1]).toMatchObject({ mode: "chat", temporary: null });
    expect(publishedLevels(claude, LEVELS["claude.ai"])[1]).not.toHaveProperty("temporary");
  });
});

describe("the daily test where the temporary picker differs (card SE3a)", () => {
  function run(site: "chatgpt.com" | "gemini.google.com" | "claude.ai", reply?: (r: SeatTurnRequest) => SeatAnswer) {
    const cat = site === "chatgpt.com" ? chatgpt : site === "claude.ai" ? claude : gemini;
    const events: { level: string; type: string; msg: string }[] = [];
    const asked: SeatTurnRequest[] = [];
    const by = (r: SeatTurnRequest) => ({ site, mode: r.mode, modelLabel: r.level === 1 ? LEVELS[site]![1]!.modelLabel : null, names: null, effort: null, tools: [] });
    const deps: DailyTestDeps = {
      enabled: () => true,
      levels: () => LEVELS,
      catalog: () => cat,
      busy: () => false,
      turn: async (r) => {
        asked.push(r);
        return reply ? reply(r) : ({ ok: true, turnId: 7, response: { text: `ok\nNONCE-${/NONCE-([0-9a-f]+)/.exec(String(r.input[0]!.content))![1]}`, by: by(r) } } as unknown as SeatAnswer);
      },
      restored: () => true,
      record: (e) => events.push(e),
      note: () => undefined,
      now: () => new Date("2026-12-25T09:20:00Z"),
      sleep: async () => undefined,
    };
    return { deps, events, asked };
  }

  it("D1: on chatgpt.com no level or model is named, only the answer is judged, and the event says it was as found; the mode is the marked one", async () => {
    const t = run("chatgpt.com");
    expect((await dailyTest(t.deps, "chatgpt.com", true)).result).toBe("passed");
    expect(t.asked[0]).toMatchObject({ site: "chatgpt.com", mode: "chat" });
    for (const key of ["level", "model", "modelLabel", "effort", "chat"]) expect(t.asked[0], key).not.toHaveProperty(key);
    expect(t.events.at(-1)).toMatchObject({ type: "seat.daily_test", level: "info" });
    expect(t.events.at(-1)!.msg).toMatch(/^chatgpt\.com: passed \(turn 7\); as found: no level or model named/);
    // Still judged on the answer: no nonce, or the page not put back, is a failure.
    const bad = run("chatgpt.com", () => ({ ok: true, turnId: 8, response: { text: "no nonce", by: { site: "chatgpt.com", mode: "chat", modelLabel: null, names: null, effort: null, tools: [] } } }) as unknown as SeatAnswer);
    expect(await dailyTest(bad.deps, "chatgpt.com", true)).toMatchObject({ result: "failed", why: "the nonce is not in the reply" });
    const unrestored = run("chatgpt.com");
    unrestored.deps.restored = () => false;
    expect(await dailyTest(unrestored.deps, "chatgpt.com", true)).toMatchObject({ result: "failed", why: "the page was not put back" });
  });

  it("D2: it needs no level 1 there; on claude.ai and gemini it stays as it was: level 1 asked, and its model judged", async () => {
    const none = run("chatgpt.com");
    none.deps.levels = () => ({});
    expect((await dailyTest(none.deps, "chatgpt.com", true)).result).toBe("passed");
    for (const site of ["claude.ai", "gemini.google.com"] as const) {
      const t = run(site);
      expect((await dailyTest(t.deps, site, true)).result, site).toBe("passed");
      expect(t.asked[0], site).toMatchObject({ level: 1 });
      expect(t.events.at(-1)!.msg, site).not.toMatch(/as found/);
      const wrong = run(site, (r) => ({ ok: true, turnId: 9, response: { text: `ok\nNONCE-${/NONCE-([0-9a-f]+)/.exec(String(r.input[0]!.content))![1]}`, by: { site, mode: "chat", modelLabel: "Another", names: null, effort: null, tools: [] } } }) as unknown as SeatAnswer);
      expect(await dailyTest(wrong.deps, site, true), site).toMatchObject({ result: "failed", why: "by.modelLabel is not level 1's model" });
    }
  });
});
