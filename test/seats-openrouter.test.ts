/**
 * Card or1 (contract 1.3.25-draft, §5.4, agreed with bloomwinnow on 24 November): model names to OpenRouter ids from the
 * rows file alone: exact rows win, approximate rows marked and scoped to their mode, a mode's unmatched labels, a
 * ladder's ids, all made again at publish; a request's `model` resolved within its mode.
 */
import { describe, expect, it } from "vitest";
import { catalogFrom, refusingOf, withLimits, withRows, type OpenRouterFile, type Reading, type SeatCatalog } from "../src/seats/catalog.ts";
import { resolve } from "../src/seats/resolve.ts";
import { seatErrorKind } from "../src/seats/turn.ts";
import { answer } from "./fixtures/seats/legacy.ts";
import { twoModes as twoModesAt } from "./fixtures/seats/twomodes.ts";

const AT = "2026-11-24T19:30:00Z";
// chatgpt.com's third reading with Chat's family named "GPT-6.2" and Work's "GPT-6.2 Sol", as the site shows them now.
const READING = JSON.parse(JSON.stringify(answer("third-chatgpt.com")).replaceAll('"GPT-6"', '"GPT-6.2"').replaceAll("GPT-6.1 Sol", "GPT-6.2 Sol")) as Reading;
const FILE: OpenRouterFile = {
  rows: [
    { site: "chatgpt.com", names: "GPT-6.2 Sol", openrouter: "openai/gpt-6.2-sol" },
    { site: "chatgpt.com", names: "GPT-6 Astra", openrouter: "openai/gpt-6-astra" },
    { site: "claude.ai", names: "GPT-6.1 Terra", openrouter: "test/another-site" },
    { site: "chatgpt.com", mode: "chat", names: "GPT-6.2", openrouter: "openai/gpt-6.2-sol", approx: true },
    // An approximate row for a name with an exact row: the exact row wins.
    { site: "chatgpt.com", names: "GPT-6 Astra", openrouter: "test/astra-by-judgment", approx: true },
    // An approximate row of no mode holds in every mode; of mode chat, in chat only.
    { site: "chatgpt.com", names: "GPT-6 Luna", openrouter: "test/luna-by-judgment", approx: true },
    { site: "chatgpt.com", mode: "chat", names: "GPT-5.6 Sol", openrouter: "test/5.6-sol-by-judgment", approx: true },
  ],
  noRow: [
    { site: "chatgpt.com", names: null, label: "Default" },
    { site: "chatgpt.com", names: "GPT-5.6 Terra" },
    { site: "chatgpt.com", names: null, label: "GPT-6 Sol" },
    { site: "claude.ai", names: "GPT-5.6 Luna" },
  ],
};
// Card G1: chatgpt.com has one mode now, so the two the rows file's scope is tested across are made by the fixture helper.
const twoModes = (opts: { openrouter?: OpenRouterFile["rows"]; noRow?: OpenRouterFile["noRow"] } = {}): SeatCatalog => twoModesAt(READING, AT, opts);
const made = () => twoModes({ openrouter: FILE.rows, noRow: FILE.noRow });
const mode = (c: SeatCatalog, id: string) => c.modes.find((m) => m.id === id)!;
const model = (c: SeatCatalog, id: string, label: string) => mode(c, id).models.find((m) => m.label === label)!;

describe("a model's id from the rows file (card or1)", () => {
  it("takes the exact row, else the approximate row of the mode, marked; an exact row always wins", () => {
    const c = made();
    expect(model(c, "chat", "GPT-6.2")).toMatchObject({ openrouter: "openai/gpt-6.2-sol", openrouterApprox: true });
    expect(model(c, "work", "GPT-6.2 Sol")).toMatchObject({ openrouter: "openai/gpt-6.2-sol" });
    expect(model(c, "work", "GPT-6.2 Sol")).not.toHaveProperty("openrouterApprox");
    expect(model(c, "work", "GPT-6 Astra")).toMatchObject({ openrouter: "openai/gpt-6-astra" });
    expect(model(c, "work", "GPT-6 Astra")).not.toHaveProperty("openrouterApprox");
    expect(model(c, "work", "GPT-6 Luna")).toMatchObject({ openrouter: "test/luna-by-judgment", openrouterApprox: true });
    // An approximate row of mode chat holds in chat only; another site's row in none.
    expect(model(c, "chat", "GPT-5.6 Sol")).toMatchObject({ openrouter: "test/5.6-sol-by-judgment", openrouterApprox: true });
    expect(model(c, "work", "GPT-5.6 Sol")).toMatchObject({ openrouter: null });
    expect(model(c, "work", "GPT-5.6 Sol")).not.toHaveProperty("openrouterApprox");
    expect(model(c, "work", "GPT-6.1 Terra")).toMatchObject({ openrouter: null });
    expect(model(c, "work", "Default")).toMatchObject({ openrouter: null });
  });

  it("lists a mode's unmatched labels: names, no row of either kind, not in noRow by names or by label", () => {
    const c = made();
    expect(mode(c, "work").unmatched).toEqual(["GPT-6.1 Terra", "GPT-5.6 Sol", "GPT-5.6 Luna"]);
    expect(mode(c, "chat")).not.toHaveProperty("unmatched");
  });

  it("maps a ladder's stops to the exact row of the model each begins with, absent where none", () => {
    expect(mode(made(), "work").effort!.ids).toEqual({
      "GPT-6.2 Sol Light": "openai/gpt-6.2-sol",
      "GPT-6.2 Sol Medium": "openai/gpt-6.2-sol",
      "GPT-6 Astra Light": "openai/gpt-6-astra",
      "GPT-6 Astra Medium": "openai/gpt-6-astra",
    });
    expect(mode(made(), "chat").effort).not.toHaveProperty("ids");
  });

  it("is made again at publish from the live file, so a stored catalog's stale match is never published", () => {
    const stored = twoModes();
    expect(model(stored, "work", "GPT-6.2 Sol").openrouter).toBeNull();
    const published = withLimits(stored, null, { openrouter: FILE });
    expect(published).toEqual(withLimits(made(), null, {}));
    expect(model(published, "chat", "GPT-6.2")).toMatchObject({ openrouter: "openai/gpt-6.2-sol", openrouterApprox: true });
    // A file that no longer holds a row takes the id, the mark and the stop's id away, and lists the label.
    const less: OpenRouterFile = { rows: FILE.rows.filter((r) => r.names !== "GPT-6.2" && r.names !== "GPT-6 Astra"), noRow: FILE.noRow };
    const again = withLimits(made(), null, { openrouter: less });
    expect(model(again, "chat", "GPT-6.2")).toEqual({ label: "GPT-6.2", path: [], names: "GPT-6.2", openrouter: null, state: null });
    expect(mode(again, "chat").unmatched).toEqual(["GPT-6.2"]);
    expect(mode(again, "work").effort!.ids).not.toHaveProperty("GPT-6 Astra Light");
    // No file given at publish: the catalog as stored; the remake is withRows's own.
    expect(model(withLimits(stored, null, {}), "work", "GPT-6.2 Sol").openrouter).toBeNull();
    expect(withRows(stored, FILE).modes).toEqual(made().modes);
  });
});

describe("a request's model resolved within its mode (card or1)", () => {
  const c = made();
  it("finds one id's label in each mode: GPT-6.2 in chat, GPT-6.2 Sol in work", () => {
    expect(resolve({ site: "chatgpt.com", mode: "chat", model: "openai/gpt-6.2-sol" }, c, FILE.rows, {})).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-6.2", names: "GPT-6.2" } } });
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "openai/gpt-6.2-sol" }, c, FILE.rows, {})).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-6.2 Sol", names: "GPT-6.2 Sol" } } });
  });
  it("never resolves an approximate row of chat in work, nor an approximate id an exact row overrides", () => {
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "test/5.6-sol-by-judgment" }, c, FILE.rows, {})).toMatchObject({ ok: false, refusal: "unavailable", why: "test/5.6-sol-by-judgment is not in chatgpt.com's work mode; chat holds it" });
    expect(resolve({ site: "chatgpt.com", mode: "chat", model: "test/5.6-sol-by-judgment" }, c, FILE.rows, {})).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-5.6 Sol" } } });
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "test/astra-by-judgment" }, c, FILE.rows, {})).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "test/luna-by-judgment" }, c, FILE.rows, {})).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-6 Luna" } } });
  });
});

// Card or2 (worker three's rv11): the rows file is untrusted input, another repo's.
describe("a ladder stop's id from the mode's own models only (card or2)", () => {
  it("gives no Work stop an id from an exact row for chat's GPT-6.2 alone", () => {
    const c = twoModes({ openrouter: [{ site: "chatgpt.com", names: "GPT-6.2", openrouter: "openai/gpt-6.2-chat" }] });
    expect(model(c, "chat", "GPT-6.2")).toMatchObject({ openrouter: "openai/gpt-6.2-chat" });
    expect(mode(c, "work").effort).not.toHaveProperty("ids");
    expect(mode(c, "work").unmatched).toContain("GPT-6.2 Sol");
  });
  it("takes the longest of the mode's own names the stop begins with, never a shorter one", () => {
    const base = made();
    const work = mode(base, "work");
    const c: SeatCatalog = { ...base, modes: base.modes.map((m) => (m === work ? { ...m, models: [...m.models, { label: "GPT-6", path: [], names: "GPT-6", openrouter: null, state: null }] } : m)) };
    const ids = mode(withRows(c, { rows: [{ site: "chatgpt.com", names: "GPT-6", openrouter: "openai/gpt-6-family" }, { site: "chatgpt.com", names: "GPT-6 Astra", openrouter: "openai/gpt-6-astra" }], noRow: [] }), "work").effort!.ids;
    // "GPT-6 Luna High" begins with the mode's own "GPT-6 Luna", which has no row: none, never the shorter "GPT-6"'s.
    expect(ids).toEqual({ "GPT-6 Astra Light": "openai/gpt-6-astra", "GPT-6 Astra Medium": "openai/gpt-6-astra" });
  });
});

describe("an exact row wins whatever the file's order (card or2)", () => {
  it("takes the exact id where an approximate row for the same names is listed first", () => {
    const rows = [
      { site: "chatgpt.com" as const, names: "GPT-6 Astra", openrouter: "openai/astra-by-judgment", approx: true as const },
      { site: "chatgpt.com" as const, names: "GPT-6 Astra", openrouter: "openai/gpt-6-astra" },
    ];
    const c = twoModes({ openrouter: rows });
    expect(model(c, "work", "GPT-6 Astra")).toEqual({ label: "GPT-6 Astra", path: [], names: "GPT-6 Astra", openrouter: "openai/gpt-6-astra", state: null });
    expect(resolve({ site: "chatgpt.com", mode: "work", model: "openai/astra-by-judgment" }, c, rows, {})).toMatchObject({ ok: false, refusal: "unavailable" });
  });
});

describe("one id held by two labels in one mode (card or2)", () => {
  const ID = "openai/shared";
  const run = (rows: OpenRouterFile["rows"]) => resolve({ site: "chatgpt.com", mode: "work", model: ID }, twoModes({ openrouter: rows }), rows, {});
  const exact = (names: string) => ({ site: "chatgpt.com" as const, names, openrouter: ID });
  const approx = (names: string) => ({ ...exact(names), approx: true as const });
  it("runs the label whose row is exact, whichever stands first in the mode", () => {
    // Work's order: GPT-6.1 Terra before GPT-6 Sol.
    expect(run([approx("GPT-6.1 Terra"), exact("GPT-6 Sol")])).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-6 Sol" } } });
    expect(run([exact("GPT-6.1 Terra"), approx("GPT-6 Sol")])).toMatchObject({ ok: true, selection: { by: { modelLabel: "GPT-6.1 Terra" } } });
  });
  it("refuses two of one kind before anything opens, naming both and asking for modelLabel", () => {
    const two = run([exact("GPT-6.1 Terra"), exact("GPT-6 Sol")]);
    expect(two).toEqual({ ok: false, refusal: "unavailable", readAt: AT, why: `${ID} names 2 labels in chatgpt.com's work mode, "GPT-6.1 Terra" and "GPT-6 Sol", each by an exact row; ask for one by modelLabel` });
    expect(seatErrorKind("unavailable", two.ok ? "" : two.why)).toBe("not_in_catalog");
    expect(run([approx("GPT-6.1 Terra"), approx("GPT-6 Sol")])).toMatchObject({ ok: false, refusal: "unavailable", why: `${ID} names 2 labels in chatgpt.com's work mode, "GPT-6.1 Terra" and "GPT-6 Sol", each by an approximate row; ask for one by modelLabel` });
  });
});

describe("the two-labels refusal's kind (card or3)", () => {
  it("is not_in_catalog whatever its id or labels hold, \"tools\" among them", () => {
    const ID = "openai/gpt-tools";
    const rows = ["GPT-6.1 Terra", "GPT-6 Sol"].map((names) => ({ site: "chatgpt.com" as const, names, openrouter: ID }));
    const two = resolve({ site: "chatgpt.com", mode: "work", model: ID }, twoModes({ openrouter: rows }), rows, {});
    expect(two).toMatchObject({ ok: false, why: `${ID} names 2 labels in chatgpt.com's work mode, "GPT-6.1 Terra" and "GPT-6 Sol", each by an exact row; ask for one by modelLabel` });
    expect(seatErrorKind("unavailable", two.ok ? "" : two.why)).toBe("not_in_catalog");
  });
});

describe("a mode's steps, from the site's table (card or3, contract 1.3.26-draft §5.4)", () => {
  const GEMINI: SeatCatalog = {
    site: "gemini.google.com",
    readAt: AT,
    plan: "Pro",
    temporaryChat: null,
    memory: null,
    modes: [
      { id: "chat", label: "Chat", via: ["Chat"], temporary: true, address: null, effort: null, tools: [], models: [], actionsShown: false },
      // A stored catalog's own steps are never published: the table's are.
      { id: "task", label: "Task", via: ["Task"], temporary: true, address: null, effort: null, tools: [], models: [], actionsShown: false, steps: ["grade"] },
    ],
    levels: {},
  };
  // Card t1d (contract 1.3.31-draft §5.4): task carries no `steps` now, and `actingSteps` instead, from the same table.
  it("publishes gemini's task with no steps and all three actingSteps, and no other mode of any site with either", () => {
    const published = withLimits(GEMINI, null, {});
    expect(mode(published, "task")).not.toHaveProperty("steps");
    expect(mode(published, "task").actingSteps).toEqual(["respond", "grade", "synthesize"]);
    expect(mode(published, "chat")).not.toHaveProperty("steps");
    expect(mode(published, "chat")).not.toHaveProperty("actingSteps");
    const stale: SeatCatalog = { ...made(), modes: made().modes.map((m) => ({ ...m, steps: ["respond" as const], actingSteps: ["respond" as const] })) };
    for (const m of withLimits(stale, null, {}).modes) {
      expect(m).not.toHaveProperty("steps");
      expect(m).not.toHaveProperty("actingSteps");
    }
  });
  // Card CO2: only while a connector of the account is on, and `refusing` stays beside it for callers that never act.
  it("publishes claude.ai's chat with all three actingSteps while a connector refuses it, and without them otherwise", () => {
    const claude = (refusing?: object): SeatCatalog => ({ ...GEMINI, site: "claude.ai", modes: [{ ...GEMINI.modes[0]!, ...(refusing ? { refusing } : {}) } as SeatCatalog["modes"][number]] });
    const on = refusingOf("claude.ai", "chat", "tools", ["connector"]);
    expect(mode(withLimits(claude(on), null, {}), "chat")).toMatchObject({ actingSteps: ["respond", "grade", "synthesize"], refusing: { kind: "tools", unless: "acting" } });
    for (const r of [undefined, refusingOf("claude.ai", "chat", "tools", ["research"]), refusingOf("claude.ai", "chat", "not_drivable")]) expect(mode(withLimits(claude(r), null, {}), "chat")).not.toHaveProperty("actingSteps");
    expect(mode(withLimits({ ...GEMINI, modes: [{ ...GEMINI.modes[0]!, refusing: on }] }, null, {}), "chat")).not.toHaveProperty("actingSteps");
  });
});
