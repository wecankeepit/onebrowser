/** The seat catalog (card s1, plan 8bcfd5c): from a reading, by an allowlist; what is dropped counted, never named. */
import { describe, expect, it } from "vitest";
import { catalogFrom, connectorNames, isTemporary, OTHER_CONNECTOR, limitsConfigured, limitsFor, notPutBack, READING_SCHEMA, refusingOf, SITE_RULES, TOOL_KINDS, UNAVAILABLE_KINDS, withLimits, withRefusing, type Reading, type ReadingEntry, type SeatCatalog, type SeatSite } from "../src/seats/catalog.ts";
import { answer, fromFirstReading, fromSecondReading } from "./fixtures/seats/legacy.ts";

const AT = "2026-11-10T23:45:00Z";
const second = (site: string) => catalogFrom(fromSecondReading(answer(`second-${site}`)), AT)!;
const labels = (xs: readonly { label: string }[]) => xs.map((x) => x.label);
const e = (label: string, over: Partial<ReadingEntry> = {}): ReadingEntry => ({ label, description: null, path: [], state: null, ...over });

describe("the catalog from the second readings (card x2, every mode)", () => {
  it("chatgpt.com: the old Chat is the one ChatGPT mode (card G1); Work is not in the table, dropped and counted; the site's own tools only", () => {
    const { catalog, dropped } = second("chatgpt.com");
    expect(catalog).toMatchObject({ site: "chatgpt.com", readAt: AT, temporaryChat: { label: "Temporary chat" }, memory: null, levels: {} });
    const [chat] = catalog.modes;
    expect(catalog.modes).toHaveLength(1);
    expect([chat!.id, chat!.address]).toEqual(["chat", null]);
    expect(labels(chat!.models)).toEqual(["GPT-6", "GPT-5.6 Sol"]);
    // Card G1: the mode's effort applies to the router alone, as Work's did.
    expect(chat!.effort).toEqual({ label: "Thinking effort", kind: "effort", values: [], positions: 3, notes: {}, models: ["Default"] });
    expect(chat!.tools.find((t) => t.label === "Deep research")).toEqual({ label: "Deep research", kind: "harness", does: "research", long: true });
    // Uploads, library, browser tabs, Sketch, Template Creator, the plugin search, and Create image: dropped, counted; Work's mode, dropped too.
    expect(dropped).toMatchObject({ modes: 1, models: 0, effort: 0, plan: 0, temporaryChat: 0, lockedWhy: 0, toolsOn: 0 });
  });

  it("gemini.google.com: task labels named by their model, the lock kept, Task's two models and no effort", () => {
    const { catalog, dropped } = second("gemini.google.com");
    expect(catalog).toMatchObject({ temporaryChat: { label: "Turn on temporary chat" }, memory: "on" });
    const [chat, task] = catalog.modes;
    expect(chat!.models.map((m) => [m.label, m.names, m.state])).toEqual([
      ["Quick answers", "3.5 Flash-Lite", null],
      ["All-around help", "3.8 Flash", null],
      ["Detailed research", "3.1 Pro", null],
      ["Code & analysis", "4 Argon", null],
      ["Most complex work", "4 Carbon", "locked"],
    ]);
    expect(chat!.effort).toEqual({ label: "Thinking level", kind: "effort", values: ["Low", "Medium", "High"], positions: null, notes: { Low: "Fast and efficient", Medium: "Balanced depth", High: "Extra thorough" } });
    expect(labels(chat!.tools)).toEqual(["Create image", "Create video", "Create music", "Canvas", "Deep research", "Guided learning"]);
    expect(task!.models.map((m) => m.names)).toEqual(["3.8 Flash", "4 Argon"]);
    expect(task!.effort).toBeNull();
    expect(task!.tools).toEqual([]);
    expect(dropped.tools).toBe(10);
  });

  it("claude.ai: More models by its path, the effort's notes, Research, and Code at its own address without its other controls", () => {
    const { catalog, dropped } = second("claude.ai");
    expect(catalog).toMatchObject({ temporaryChat: { label: "Use incognito" }, memory: "on" });
    const [chat, code] = catalog.modes;
    expect(chat!.models.find((m) => m.label === "Opus 4.8")).toEqual({ label: "Opus 4.8", path: ["More models"], names: "Opus 4.8", openrouter: null, state: null });
    expect(chat!.models.filter((m) => m.path.length === 0).map((m) => m.label)).toEqual(["Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
    expect(chat!.effort).toEqual({ label: "Effort", kind: "effort", values: ["Low", "Medium", "High", "Extra", "Max"], positions: null, notes: { Medium: "Recommended", Max: "Uses 4x or more usage" } });
    expect(chat!.tools).toEqual([{ label: "Research", kind: "harness", does: "research", long: true }]);
    expect([code!.id, code!.address]).toEqual(["code", "claude.ai/code"]);
    // Fast mode (it spends usage credits) is never offered; nor Ultracode, nor the permission modes (plan 8bcfd5c).
    expect(JSON.stringify(code)).not.toMatch(/fast mode|Ultracode|Permissions|Accept edits/i);
    expect(code!.models.find((m) => m.label === "Haiku 4.5")?.path).toEqual(["More models"]);
    expect(code!.tools).toEqual([]);
    expect(dropped.models).toBe(1);
  });
});

/** Card s2 (plan 8a4eb99): chatgpt.com's top "Switch mode" reads ChatGPT | Codex above Chat/Work. */
describe("the catalog from the third reading (card x4: a mode behind two switches)", () => {
  it("reaches chatgpt.com's Chat by its former path, and takes Work's as dropped (card G1); Codex, gone from the table, is dropped", () => {
    const { catalog, dropped } = catalogFrom(answer("third-chatgpt.com") as unknown as Reading, AT)!;
    expect(catalog.modes.map((m) => [m.id, m.label, m.via, m.long ?? false])).toEqual([["chat", "Chat", ["ChatGPT", "Chat"], false]]);
    // Card s3 (x5.1): the stops named.
    expect(catalog.modes[0]!.effort).toEqual({ label: "Thinking effort", kind: "effort", values: ["Instant", "Medium", "High"], positions: null, notes: {}, models: ["Default"] });
    expect(catalog.plan).toBe("Plus");
    expect(dropped).toMatchObject({ modes: 2, effort: 0 });
  });

  /** Card s3: a two-word value, and a ladder's stops each a model of the mode's picker and one or two effort words. */
  it("takes a two-word effort value, and a ladder's stops only as a model of the mode's picker and its effort, the router never one", () => {
    const third = answer("third-chatgpt.com") as unknown as Reading;
    // Card G1: Work's reading (a ladder) as the one ChatGPT mode, its switch position the product switch's.
    const work = { ...third.modes[0]!, mode: "ChatGPT", via: ["ChatGPT"] };
    const ladder = (labels: string[]) => ({ ...third, modes: [{ ...work, effort: { label: "Power", kind: "ladder" as const, values: labels.map((label) => ({ label, note: null })), positions: 4, found: null, current: null } }] });
    // Each stop's model one of this mode's picker; "GPT-7 Nova" is not in it, and "GPT-6 Luna" alone has no effort.
    const { catalog, dropped } = catalogFrom(ladder(["GPT-6 Luna High", "GPT-6.1 Sol Extra High", "GPT-7 Nova High", "Default High", "Jane Example High", "GPT-6 Luna", "o5 Medium", "GPT-6.1 Sol jane@example.test"]), AT)!;
    expect(catalog.modes[0]!.effort).toEqual({ label: "Power", kind: "ladder", values: ["GPT-6 Luna High", "GPT-6.1 Sol Extra High"], positions: null, notes: {}, models: ["Default"] });
    expect(dropped.effort).toBe(6);
    expect(JSON.stringify(catalog)).not.toMatch(/Jane|jane/);
    // A ladder none of whose stops holds is no control at all, its stop count no unnamed slider.
    expect(catalogFrom(ladder(["Jane Example High"]), AT)!.catalog.modes[0]!.effort).toBeNull();
    // A plain control's two-word value passes; three words, or a lower-case one, do not.
    const plain = catalogFrom({ ...third, modes: [{ ...work, effort: { label: "Select effort", kind: "effort", values: [{ label: "Extra High", note: null }, { label: "Very Extra High", note: null }, { label: "max", note: null }], positions: null, found: null, current: null } }] }, AT)!;
    expect(plain.catalog.modes[0]!.effort!.values).toEqual(["Extra High"]);
    expect(plain.dropped.effort).toBe(2);
  });

  it("marks each site's long modes from its table: Code; gemini's Task is a turn mode since card t1b", () => {
    expect(second("claude.ai").catalog.modes.map((m) => [m.id, m.long ?? false])).toEqual([["chat", false], ["code", true]]);
    expect(second("gemini.google.com").catalog.modes.map((m) => [m.id, m.long ?? false])).toEqual([["chat", false], ["task", false]]);
    expect(second("chatgpt.com").catalog.modes.map((m) => m.via)).toEqual([["ChatGPT", "Chat"]]);
  });

  it("drops a mode whose switch positions the site's table does not hold, or whose label is not the last of them, counted", () => {
    const third = answer("third-chatgpt.com") as unknown as Reading;
    const work = { ...third.modes[0]!, mode: "ChatGPT" };
    const reading: Reading = {
      ...third,
      modes: [
        { ...work, via: ["ChatGPT"] },
        { ...work, mode: "Agent", via: ["ChatGPT", "Agent"] },
        { ...work, via: ["Codex", "Work"] },
        { ...work, mode: "Work", via: ["Work"] },
        { ...work, via: ["ChatGPT"] },
      ],
    };
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    // Card G1: ["ChatGPT"] is the table's own path now; a second one, the old Work and Codex are dropped.
    expect(catalog.modes.map((m) => m.via)).toEqual([["ChatGPT"]]);
    expect(dropped.modes).toBe(4);
  });
});

/** Card s4 (plan a1b2dfe): the first stored reading of claude.ai named its Chat mode "Claude", and the catalog dropped it. */
describe("a mode by any label the site's table holds for it", () => {
  it("gives claude.ai's Chat read as \"Claude\" or \"Chat\" the id chat, its label and via as read; another label is dropped", () => {
    const read = fromSecondReading(answer("second-claude.ai"));
    const as = (label: string, from = read.modes[0]!) => ({ ...from, mode: label, via: [label] });
    const claude = catalogFrom({ ...read, foundMode: "Claude", modes: [as("Claude"), read.modes[1]!] }, AT)!;
    expect(claude.catalog.modes.map((m) => [m.id, m.label, m.via])).toEqual([["chat", "Claude", ["Claude"]], ["code", "Code", ["Code"]]]);
    expect(claude.catalog.modes[0]!.models).toEqual(second("claude.ai").catalog.modes[0]!.models);
    expect(second("claude.ai").catalog.modes[0]!.id).toBe("chat");
    // Another label, or a second mode for the same id: dropped and counted.
    const other = catalogFrom({ ...read, modes: [as("Assistant"), as("Chat"), as("Claude"), read.modes[1]!] }, AT)!;
    expect(other.catalog.modes.map((m) => [m.id, m.label])).toEqual([["chat", "Chat"], ["code", "Code"]]);
    expect(other.dropped.modes).toBe(2);
    // The other sites, one label a position today.
    expect(SITE_RULES["chatgpt.com"].modes.map((m) => [m.id, m.via, m.formerly])).toEqual([["chat", [["ChatGPT"]], [[["Chat"]], [["ChatGPT"], ["Chat"]]]]]);
    expect(SITE_RULES["gemini.google.com"].modes.map((m) => m.id)).toEqual(["chat", "task"]);
  });
});

/** Card s4: whether a reading put things back is shown by the reading, not assumed. */
describe("a reading that did not put things back", () => {
  it("is named by mode when its picker's selection or its effort ended other than it began; the legacy readings by construction did", () => {
    for (const name of ["second-chatgpt.com", "second-gemini.google.com", "second-claude.ai"]) expect(notPutBack(fromSecondReading(answer(name)))).toEqual([]);
    expect(notPutBack(answer("third-chatgpt.com") as unknown as Reading)).toEqual([]);
    const third = answer("third-chatgpt.com") as unknown as Reading;
    const [work, chat, codex] = third.modes;
    const moved: Reading = { ...third, modes: [{ ...work!, modelCurrent: "GPT-6 Astra" }, { ...chat!, effort: { ...chat!.effort!, found: "High", current: "Medium" } }, codex!] };
    expect(notPutBack(moved)).toEqual(["Work", "Chat"]);
    // A catalog is built from what the menus list, the start and end of a reading never in it.
    expect(JSON.stringify(catalogFrom(moved, AT)!.catalog)).not.toMatch(/found|Current/);
  });
});

describe("the catalog from the first readings (card x, the mode found)", () => {
  it("is the same picker as the second reading's mode, with the plan's word", () => {
    for (const [site, mode] of [["gemini.google.com", "Chat"], ["claude.ai", "Chat"]] as const) {
      const { catalog } = catalogFrom(fromFirstReading(answer(`first-${site}`), mode), AT)!;
      expect(catalog.modes.map((m) => m.id)).toEqual([mode.toLowerCase()]);
      expect(catalog.modes[0]!.models).toEqual(second(site).catalog.modes.find((m) => m.label === mode)!.models);
    }
    expect(catalogFrom(fromFirstReading(answer("first-claude.ai"), "Chat"), AT)!.catalog.plan).toBe("Ultra");
    expect(catalogFrom(fromFirstReading(answer("first-gemini.google.com"), "Chat"), AT)!.catalog.plan).toBe("Pro");
    // Card G1: Work is not in chatgpt.com's table now, so its mode is dropped; the plan's word still stands.
    expect(catalogFrom(fromFirstReading(answer("first-chatgpt.com"), "Work"), AT)!.catalog.plan).toBe("Plus");
  });
});

describe("the allowlist", () => {
  const base = (): Reading => ({
    site: "https://claude.ai/",
    reached: "home",
    foundMode: "Chat",
    plan: "Ultra (shown beside Jane Q. Example in the footer)",
    modes: [
      {
        mode: "Chat",
        via: ["Chat"],
        address: "claude.ai/new",
        models: [e("Opus 5.5", { state: "selected" }), e("Jane's MacBook Pro", { path: ["Devices"], description: "Run tasks on" }), e("Opus 4.8", { path: ["More models"] })],
        effort: { label: "Effort", kind: "effort", values: [{ label: "Low", note: null }, { label: "jane@example.test", note: null }], positions: null, found: "Low", current: "Low" },
        tools: [
          e("Research"),
          e("deep research", { path: ["Skills"] }),
          e("weekly-family-digest", { path: ["Skills"] }),
          e("Jane's MacBook Pro", { path: ["Devices"], state: "selected" }),
          e("Example Family Archive", { path: ["Projects"] }),
          e("jane@example.test", { path: ["Connectors"] }),
          e("example-org/private-repo"),
          e("Memory", { state: "on" }),
        ],
        modelFound: null, modelCurrent: null,
      },
      { mode: "Jane's workspace", via: ["Jane's workspace"], address: "claude.ai/project/1", models: [e("Opus 5.5")], effort: null, tools: [], modelFound: null, modelCurrent: null },
    ],
    temporaryChat: { label: "Use incognito as jane@example.test" },
    memory: "on",
  });

  it("keeps no device, project, skill, connector, repository or account name, whatever the reading holds, and counts each kind", () => {
    const { catalog, dropped } = catalogFrom(base(), AT)!;
    const json = JSON.stringify(catalog);
    for (const name of ["Jane", "example", "MacBook", "Archive", "digest", "private-repo", "Devices", "Skills", "Projects", "deep research"]) expect(json).not.toContain(name);
    expect(catalog.plan).toBe("Ultra");
    expect(catalog.temporaryChat).toBeNull();
    expect(catalog.modes.map((m) => m.id)).toEqual(["chat"]);
    expect(labels(catalog.modes[0]!.models)).toEqual(["Opus 5.5", "Opus 4.8"]);
    expect(catalog.modes[0]!.effort!.values).toEqual(["Low"]);
    expect(catalog.modes[0]!.tools).toEqual([{ label: "Research", kind: "harness", does: "research", long: true }]);
    expect(dropped).toEqual({ modes: 1, models: 1, effort: 1, tools: 7, plan: 0, temporaryChat: 1, lockedWhy: 0, toolsOn: 0 });
  });

  it("takes the fixtures' Devices rows and the owner's skill names out before they reach the repo", () => {
    for (const name of ["first-claude.ai", "second-claude.ai", "first-chatgpt.com", "second-chatgpt.com"]) {
      const raw = JSON.stringify(answer(name));
      expect(raw).not.toMatch(/"Devices"|<cut>|google-workspace|import-memory|"morning"|db0cc7a0/);
    }
    // And none of what the readings call skills survives in a catalog.
    expect(JSON.stringify(catalogFrom(fromFirstReading(answer("first-claude.ai"), "Chat"), AT)!.catalog)).not.toMatch(/skill/i);
    expect(JSON.stringify(catalogFrom(fromFirstReading(answer("first-chatgpt.com"), "Work"), AT)!.catalog)).not.toMatch(/skill|Template Creator/i);
  });

  it("drops a known label in an unknown place: a model in a submenu not the picker's, a tool in a submenu, a mode elsewhere, an unread plan or effort label", () => {
    const reading = base();
    reading.plan = "Signed in as Jane";
    reading.modes = [
      {
        mode: "Chat",
        via: ["Chat"],
        address: "claude.ai/new",
        models: [e("Opus 5.5"), e("Opus 4.8", { path: ["Jane's pinned"] })],
        effort: { label: "Effort for jane@example.test", kind: "effort", values: [{ label: "Low", note: null }], positions: null, found: null, current: null },
        tools: [e("Research", { path: ["Skills"] })],
        modelFound: null, modelCurrent: null,
      },
      { mode: "Code", via: ["Code"], address: "elsewhere.test/code", models: [e("Opus 5.5")], effort: null, tools: [], modelFound: null, modelCurrent: null },
    ];
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    expect(catalog.plan).toBeNull();
    expect(labels(catalog.modes[0]!.models)).toEqual(["Opus 5.5"]);
    expect(catalog.modes[0]!.effort).toEqual({ label: null, kind: "effort", values: ["Low"], positions: null, notes: {} });
    expect(catalog.modes[0]!.tools).toEqual([]);
    expect(catalog.modes[1]!.address).toBeNull();
    expect(JSON.stringify(catalog)).not.toMatch(/Jane|jane|elsewhere/);
    expect(dropped).toMatchObject({ plan: 1, models: 1, effort: 1, tools: 1 });
  });

  /** Card s1b: a few words passed as the control's label, and any 80 characters as a note. */
  it("takes a temporary-chat label only when it says temporary or incognito, and a note only in sentence case with no name or address", () => {
    const reading = base();
    reading.temporaryChat = { label: "Jane Example" };
    reading.modes = [
      {
        mode: "Chat",
        via: ["Chat"],
        address: null,
        models: [e("Opus 5.5")],
        effort: {
          label: "Effort",
          kind: "effort",
          values: [
            { label: "Low", note: "Recommended for Jane" },
            { label: "Medium", note: "Shared with jane@example.test" },
            { label: "High", note: "Uses 4x or more usage" },
            { label: "Max", note: "Fast and efficient" },
            // Card s5: claude.ai's notes at the second live reading.
            { label: "Extra", note: "4× or more usage" },
            { label: "Ultra", note: "3.9× or more usage" },
            { label: "Turbo", note: "4 Jane credits" },
          ],
          positions: null,
          found: null,
          current: null,
        },
        tools: [],
        modelFound: null, modelCurrent: null,
      },
    ];
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    expect(catalog.temporaryChat).toBeNull();
    expect(catalog.modes[0]!.effort).toEqual({ label: "Effort", kind: "effort", values: ["Low", "Medium", "High", "Max", "Extra", "Ultra", "Turbo"], positions: null, notes: { High: "Uses 4x or more usage", Max: "Fast and efficient", Extra: "4× or more usage", Ultra: "3.9× or more usage" } });
    expect(JSON.stringify(catalog)).not.toMatch(/Jane|jane/);
    expect(dropped).toMatchObject({ temporaryChat: 1, effort: 3 });
    for (const label of ["Temporary chat", "Use incognito", "Turn on temporary chat"]) expect(catalogFrom({ ...reading, temporaryChat: { label } }, AT)!.catalog.temporaryChat).toEqual({ label });
  });

  it("passes a new version of a known family and drops a new family, counted", () => {
    const models = (site: "chatgpt.com" | "claude.ai" | "gemini.google.com", entries: ReadingEntry[]) =>
      catalogFrom({ ...base(), site, plan: null, modes: [{ mode: "Chat", via: site === "chatgpt.com" ? ["ChatGPT", "Chat"] : ["Chat"], address: null, models: entries, effort: null, tools: [], modelFound: null, modelCurrent: null }], temporaryChat: null }, AT)!;
    const gpt = models("chatgpt.com", [e("GPT-7"), e("GPT-7.5 Nova"), e("o5"), e("Default")]);
    expect(labels(gpt.catalog.modes[0]!.models)).toEqual(["GPT-7", "GPT-7.5 Nova", "Default"]);
    expect(gpt.dropped.models).toBe(1);
    const claude = models("claude.ai", [e("Opus 6"), e("Haiku 6.1"), e("Claude Next")]);
    expect(labels(claude.catalog.modes[0]!.models)).toEqual(["Opus 6", "Haiku 6.1"]);
    // Gemini's labels are tasks: one naming a model passes; one naming none is none.
    const gemini = models("gemini.google.com", [e("Agent mode", { description: "5 Helium" }), e("Long context", { description: "Our best model yet" })]);
    expect(gemini.catalog.modes[0]!.models.map((m) => [m.label, m.names])).toEqual([["Agent mode", "5 Helium"]]);
    expect(SITE_RULES["claude.ai"].model.test("Opus 6")).toBe(true);
  });

  it("holds a level on a ladder's stop only with the router as its model", () => {
    const levels = { "chatgpt.com": { 3: { mode: "chat", modelLabel: "Default", effort: "GPT-6.1 Sol Medium" }, 4: { mode: "chat", modelLabel: "GPT-6 Astra", effort: "GPT-6 Astra Medium" }, 5: { mode: "work", modelLabel: "GPT-6", effort: "High" } } };
    const third = answer("third-chatgpt.com") as unknown as Reading;
    // Card G1: the ladder is the one ChatGPT mode's, id chat; a level naming work (not in the table) is held by nothing.
    const reading = { ...third, modes: [{ ...third.modes[0]!, mode: "ChatGPT", via: ["ChatGPT"] }] };
    const { catalog } = catalogFrom(reading, AT, { levels })!;
    expect(catalog.levels).toEqual({ 3: levels["chatgpt.com"][3] });
  });

  it("takes the OpenRouter id from the table alone, and the levels that resolve on this reading", () => {
    // Another site's row of the same name first: never this site's.
    const table = [
      { site: "chatgpt.com" as const, names: "Opus 4.8", openrouter: "test/not-claude" },
      { site: "claude.ai" as const, names: "Opus 4.8", openrouter: "test/claude-opus-4.8" },
    ];
    const levels = {
      "claude.ai": {
        1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" },
        3: { mode: "chat", modelLabel: "Opus 5.5", effort: "Ultra" },
        4: { mode: "code", modelLabel: "Opus 5.5", effort: "High" },
        5: { mode: "chat", modelLabel: "Opus 4.8", effort: null },
      },
    };
    const { catalog } = catalogFrom(fromSecondReading(answer("second-claude.ai")), AT, { openrouter: table, levels })!;
    const chat = catalog.modes[0]!;
    expect(chat.models.find((m) => m.label === "Opus 4.8")!.openrouter).toBe("test/claude-opus-4.8");
    expect(chat.models.filter((m) => m.openrouter !== null)).toHaveLength(1);
    // Level 3's effort is no value of Chat's; the rest resolve.
    expect(catalog.levels).toEqual({ 1: levels["claude.ai"][1], 4: levels["claude.ai"][4], 5: levels["claude.ai"][5] });
    // A locked model is no level's.
    const gemini = catalogFrom(fromSecondReading(answer("second-gemini.google.com")), AT, { levels: { "gemini.google.com": { 5: { mode: "chat", modelLabel: "Most complex work", effort: "High" } } } })!;
    expect(gemini.catalog.levels).toEqual({});
  });

  it("is none for another site or a reading that did not reach the site's home", () => {
    expect(catalogFrom({ ...fromSecondReading(answer("second-claude.ai")), reached: "sign-in" }, AT)).toBeNull();
    expect(catalogFrom({ ...fromSecondReading(answer("second-claude.ai")), site: "example.test" }, AT)).toBeNull();
  });
});

describe("card c2: a locked model's words, a mode's search, and the config's limits", () => {
  /** Gemini's second reading with its locked entry's words, and any other entry's, as given. */
  const gemini = (why: string | null, other: string | null = null): Reading => {
    const reading = fromSecondReading(answer("second-gemini.google.com"));
    reading.modes[0]!.models = reading.modes[0]!.models.map((m) => ({ ...m, lockedWhy: m.state === "locked" ? why : m.label === "Quick answers" ? other : null }));
    return reading;
  };
  const lockedOf = (reading: Reading) => {
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    return { model: catalog.modes[0]!.models.find((m) => m.state === "locked")!, all: catalog.modes.flatMap((m) => m.models), dropped: dropped.lockedWhy };
  };

  it("keeps a locked model's words when they name a plan or a cap in the allowed words, trimmed", () => {
    for (const why of ["Upgrade to Google AI Ultra", "Limit reached · resets 4:00 PM", "You've reached your limit. Resets Thursday at 9am", "Available with Ultra", "Requires a Pro plan", "Usage cap reached until tomorrow", "Upgrade"]) {
      expect(lockedOf(gemini(why)), why).toMatchObject({ model: { label: "Most complex work", lockedWhy: why }, dropped: 0 });
    }
    expect(lockedOf(gemini("  Upgrade   to Ultra ")).model.lockedWhy).toBe("Upgrade to Ultra");
    // A plan word from the site's own list counts as well as the common ones.
    expect(lockedOf(gemini("Included in Plus")).model.lockedWhy).toBe("Included in Plus");
  });

  it("drops and counts any other words: a name, an address, a workspace, a handle, no plan or cap, over 80 characters, or on an unlocked model", () => {
    const dropped = [
      "Upgrade to Pro for Jane",
      "Ask jane@example.test to upgrade",
      // An address whose every part is an allowed word is an address still.
      "Upgrade to Pro at you@plan",
      "Upgrade at gemini.google.com/upgrade",
      "Upgrade Acme Corp to Ultra",
      "jdoe's limit reached",
      "Upgrade to Ultra, Jane",
      "Jane: upgrade to Ultra",
      "Not available right now",
      "Coming soon",
      // Allowed words, but no plan and no cap.
      "Available until tomorrow",
      // A lead word only leads.
      "Ultra Upgrade",
      `Upgrade to Ultra for the${" to".repeat(19)}`,
      "<b>Upgrade</b> to Ultra",
    ];
    for (const why of dropped) {
      const { model, dropped: n } = lockedOf(gemini(why));
      expect(model, why).not.toHaveProperty("lockedWhy");
      expect(n, why).toBe(1);
    }
    expect([`Upgrade to Ultra for${" to".repeat(20)}`.length, `Upgrade to Ultra for the${" to".repeat(19)}`.length]).toEqual([80, 81]);
    expect(lockedOf(gemini(`Upgrade to Ultra for${" to".repeat(20)}`)).dropped).toBe(0);
    // Words on a model shown unlocked are not its lock's: dropped and counted, never kept.
    const unlocked = lockedOf(gemini("Upgrade to Ultra", "Upgrade to Ultra"));
    expect(unlocked.all.filter((m) => "lockedWhy" in m).map((m) => m.label)).toEqual(["Most complex work"]);
    expect(unlocked.dropped).toBe(1);
    // None given, an empty one, or a non-string: nothing kept and nothing counted.
    for (const why of [null, "", "  ", 4 as unknown as string]) expect(lockedOf(gemini(why))).toMatchObject({ dropped: 0, model: expect.not.objectContaining({ lockedWhy: expect.anything() }) });
    const { catalog } = catalogFrom(gemini("Upgrade to Pro for Jane"), AT)!;
    expect(JSON.stringify(catalog)).not.toMatch(/Jane/);
  });

  // Card w1 (18 November): claude.ai's chat has no search control in its composer, yet searched (turn 154, 4 links,
  // `by.tools: []`); its table marks it, whatever the reading says.
  it("marks claude.ai's chat searchAlwaysOn from its table whatever the reading says, and publishes it before a reading does", () => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    for (const odd of [false, null, "yes", 1, undefined]) {
      reading.modes[0]!.searchAlwaysOn = odd as boolean | null;
      expect(catalogFrom(reading, AT)!.catalog.modes[0]!.searchAlwaysOn).toBe(true);
    }
    // A catalog stored before the mark (no flag on its chat mode) is published with it.
    const { catalog } = catalogFrom(fromSecondReading(answer("second-claude.ai")), AT)!;
    const stored = { ...catalog, modes: catalog.modes.map(({ searchAlwaysOn: _s, ...m }) => m) };
    expect(stored.modes[0]).not.toHaveProperty("searchAlwaysOn");
    expect(withLimits(stored as typeof catalog, null).modes.map((m) => [m.id, m.searchAlwaysOn ?? false])).toEqual([["chat", true], ["code", false]]);
  });

  it("card c4: marks chatgpt.com's chat (Work is gone, card G1) and gemini.google.com's chat from the site's table, whatever the reading says; no long mode", () => {
    const marked = Object.entries(SITE_RULES).flatMap(([site, rules]) => rules.modes.filter((m) => m.searchAlwaysOn).map((m) => `${site} ${m.id}`));
    expect(marked).toEqual(["chatgpt.com chat", "gemini.google.com chat", "claude.ai chat"]);
    const flags = (catalog: { modes: { id: string; searchAlwaysOn?: true }[] }) => catalog.modes.map((m) => [m.id, m.searchAlwaysOn ?? false]);
    expect(flags(second("chatgpt.com").catalog)).toEqual([["chat", true]]);
    expect(flags(catalogFrom(answer("third-chatgpt.com") as unknown as Reading, AT)!.catalog)).toEqual([["chat", true]]);
    expect(flags(second("gemini.google.com").catalog)).toEqual([["chat", true], ["task", false]]);
    expect(flags(second("claude.ai").catalog)).toEqual([["chat", true], ["code", false]]);
    // The page reads its toggle off: the table's measured fact stands.
    const reading = fromSecondReading(answer("second-chatgpt.com"));
    for (const m of reading.modes) m.searchAlwaysOn = false;
    expect(flags(catalogFrom(reading, AT)!.catalog)).toEqual([["chat", true]]);
    // Either sufficing: the reading still marks a mode the table does not.
    const task = fromSecondReading(answer("second-gemini.google.com"));
    task.modes[1]!.searchAlwaysOn = true;
    expect(flags(catalogFrom(task, AT)!.catalog)).toEqual([["chat", true], ["task", true]]);
  });

  it("carries the config's limits, the site's and a held mode's own, never the reading's; a mode's own field wins", () => {
    const { catalog } = second("claude.ai");
    expect(catalog).not.toHaveProperty("limits");
    const table = { "claude.ai": { inputChars: 40_000, replyChars: 20_000, modes: { chat: { inputChars: 30_000 }, work: { inputChars: 1 }, code: {} } }, "chatgpt.com": { inputChars: 9 } };
    const published = withLimits(catalog, table);
    expect(published.limits).toEqual({ inputChars: 40_000, replyChars: 20_000 });
    expect(published.modes.map((m) => [m.id, m.limits ?? null])).toEqual([["chat", { inputChars: 30_000 }], ["code", null]]);
    expect(limitsFor(published, "chat")).toEqual({ inputChars: 30_000, replyChars: 20_000 });
    expect(limitsFor(published, "code")).toEqual({ inputChars: 40_000, replyChars: 20_000 });
    expect(limitsFor(published, "work")).toEqual({ inputChars: 40_000, replyChars: 20_000 });
    // The catalog itself is untouched; only the copy carries them.
    expect(catalog).not.toHaveProperty("limits");
    expect(catalog.modes[0]).not.toHaveProperty("limits");
    // Unmeasured: none at all, another site's only, or nothing a positive whole number.
    expect(limitsFor(withLimits(catalog, null), "chat")).toEqual({});
    // Another site's limits change nothing here (the copy carries only the measured `takes`, card u2).
    expect(withLimits(catalog, { "chatgpt.com": { inputChars: 9 } })).toEqual(withLimits(catalog, null));
    const odd = withLimits(catalog, { "claude.ai": { inputChars: 0, replyChars: 2.5, modes: { chat: { inputChars: -1, replyChars: Number.NaN } } } });
    expect(odd).toEqual(withLimits(catalog, null));
    // A mode with only one field of its own takes the site's other.
    expect(limitsFor(withLimits(catalog, { "claude.ai": { replyChars: 5, modes: { chat: { inputChars: 7 } } } }), "chat")).toEqual({ inputChars: 7, replyChars: 5 });
    // Applied again with another table, the old limits go.
    expect(withLimits(published, {})).toEqual(withLimits(catalog, null));
    // The config writes snake_case (the manager's ruling); limitsConfigured gives the table withLimits takes.
    const config = { "claude.ai": { input_chars: 40_000, reply_chars: 20_000, modes: { chat: { input_chars: 30_000 }, code: { reply_chars: 8_000 } } }, "gemini.google.com": { reply_chars: 3 } };
    expect(limitsConfigured(config)).toEqual({ "claude.ai": { inputChars: 40_000, replyChars: 20_000, modes: { chat: { inputChars: 30_000 }, code: { replyChars: 8_000 } } }, "gemini.google.com": { replyChars: 3 } });
    expect(limitsFor(withLimits(catalog, limitsConfigured(config)), "code")).toEqual({ inputChars: 40_000, replyChars: 8_000 });
    expect([limitsConfigured(null), limitsConfigured(undefined), limitsConfigured({})]).toEqual([{}, {}, {}]);
  });
});

describe("card c3: a mode refusing a tools: [] request, as last observed", () => {
  const TOOLS = (kinds: string) => `A request cannot turn off the tools on by default (${kinds}) in claude.ai's chat mode; trying again will not help until the owner turns them off.`;
  const claude = (chat: unknown, code: unknown = undefined) => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.modes[0]!.toolsOn = chat as string[] | null;
    reading.modes[1]!.toolsOn = code as string[] | null;
    return catalogFrom(reading, AT)!;
  };

  it("the two fixed lists, exported for e1", () => {
    expect(UNAVAILABLE_KINDS).toEqual(["chrome_closed", "not_in_catalog", "locked", "long", "too_large", "tools", "not_drivable", "not_temporary"]);
    expect(TOOL_KINDS).toEqual(["search", "image", "video", "audio", "canvas", "file", "research", "browser", "connector", "other"]);
  });

  it("is set by a reading on a short mode with a browser or a connector on, naming the kinds on, never a label", () => {
    const { catalog, dropped } = claude(["connector", "search", "browser"], ["browser"]);
    // Card k5: claude.ai's browser connector is switched off around a turn, so only the rest refuse.
    expect(catalog.modes[0]!.refusing).toEqual({ kind: "tools", message: TOOLS("search, connector") });
    // Code is long: refused as long, never as tools.
    expect(catalog.modes[1]).not.toHaveProperty("refusing");
    expect(dropped.toolsOn).toBe(0);
    expect(claude(["connector"]).catalog.modes[0]!.refusing).toEqual({ kind: "tools", message: TOOLS("connector"), unless: "acting" });
    // The catalog keeps no tools-on list of its own.
    expect(JSON.stringify(catalog)).not.toMatch(/toolsOn/);
  });

  // Card CN1 (contract §5.4, 1.3.41-draft): the message says which connector is on, from our own list only.
  describe("names the connectors that are on (card CN1)", () => {
    const named = (labels: unknown, kinds: string[] = ["connector"]) => {
      const reading = fromSecondReading(answer("second-claude.ai"));
      reading.modes[0]!.toolsOn = kinds;
      (reading.modes[0] as { toolsOnLabels?: unknown }).toolsOnLabels = labels;
      return catalogFrom(reading, AT)!;
    };

    it("says a known connector by its name, and an unknown one as another connector, never by its label", () => {
      expect(named(["Personal Finance"]).catalog.modes[0]!.refusing).toEqual({ kind: "tools", message: TOOLS("connector: Personal Finance"), unless: "acting" });
      expect(named(["Personal Finance", "Jane's Bank Link"]).catalog.modes[0]!.refusing!.message).toBe(TOOLS("connector: Personal Finance, another connector"));
      const unknown = named(["Jane's Bank Link", "jane@example.test"]);
      expect(unknown.catalog.modes[0]!.refusing!.message).toBe(TOOLS("connector: another connector"));
      expect(JSON.stringify(unknown.catalog)).not.toMatch(/jane|Jane|toolsOnLabels/);
    });

    it("keeps the shape: kind, unless and the same keys; a reading with no labels or an old mark says the kinds alone", () => {
      const keys = (c: ReturnType<typeof named>) => Object.keys(c.catalog.modes[0]!.refusing!).sort();
      expect(keys(named(["Personal Finance"]))).toEqual(["kind", "message", "unless"]);
      for (const none of [undefined, null, [], "Personal Finance", 3]) expect(named(none).catalog.modes[0]!.refusing!.message, JSON.stringify(none)).toBe(TOOLS("connector"));
      expect(refusingOf("claude.ai", "chat", "tools", ["connector"]).message).toBe(TOOLS("connector"));
    });

    it("takes a label only from a reading's labels as strings, trimmed and compared exactly with the table", () => {
      expect(named([" Personal Finance ", 3, null, {}, "", "  "]).catalog.modes[0]!.refusing!.message).toBe(TOOLS("connector: Personal Finance"));
      expect(named(["personal finance"]).catalog.modes[0]!.refusing!.message).toBe(TOOLS("connector: another connector"));
      expect(connectorNames("claude.ai", ["Plaid", "Personal Finance", "Plaid"])).toEqual(["Personal Finance", "Plaid"]);
      expect(connectorNames("claude.ai", ["Personal Finance", "Claude in Chrome", "x"])).toEqual(["Personal Finance", "Claude in Chrome", OTHER_CONNECTOR]);
      expect(connectorNames("claude.ai", [])).toEqual([]);
      expect(connectorNames("gemini.google.com", ["Personal Finance"])).toEqual([OTHER_CONNECTOR]);
    });

    it("names no connector where none refuses: search or other kinds alone; the browser is switched on claude.ai", () => {
      expect(named(["Personal Finance"], ["search"]).catalog.modes[0]).not.toHaveProperty("refusing");
      expect(named(["Claude in Chrome"], ["browser"]).catalog.modes[0]).not.toHaveProperty("refusing");
      expect(named(["Personal Finance"], ["connector", "search"]).catalog.modes[0]!.refusing!.message).toBe(TOOLS("search, connector: Personal Finance"));
    });

    it("withRefusing and refusingOf pass only our own names, and only for a tools refusal that has a connector kind on", () => {
      const { catalog } = claude(null);
      expect(withRefusing(catalog, "chat", { kind: "tools", toolsOn: ["connector"], connectors: ["Personal Finance", "Jane's", OTHER_CONNECTOR] }).modes[0]!.refusing!.message).toBe(TOOLS("connector: Personal Finance, another connector"));
      expect(refusingOf("claude.ai", "chat", "tools", ["search"], ["Personal Finance"]).message).toBe(TOOLS("search"));
      expect(refusingOf("claude.ai", "chat", "locked", ["connector"], ["Personal Finance"]).message).toBe(refusingOf("claude.ai", "chat", "locked").message);
      expect(refusingOf("gemini.google.com", "chat", "tools", ["connector"], ["Personal Finance"]).message).not.toContain("Personal Finance");
    });
  });

  it("is not set by search alone, nor by other kinds, nor when unread; and a mode marked searchAlwaysOn alone has none", () => {
    for (const on of [["search"], ["search", "research", "image", "canvas", "other"], [], null, undefined]) {
      const { catalog, dropped } = claude(on);
      expect(catalog.modes[0], JSON.stringify(on)).not.toHaveProperty("refusing");
      expect(dropped.toolsOn).toBe(0);
    }
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.modes[0]!.searchAlwaysOn = true;
    expect(catalogFrom(reading, AT)!.catalog.modes[0]).not.toHaveProperty("refusing");
  });

  it("drops and counts a value not of the list, keeping the rest; a non-list counts once", () => {
    const { catalog, dropped } = claude(["Claude in Chrome", "browser", 3, "Browser", "jane@example.test"]);
    // Card k5: the browser alone refuses nothing on claude.ai, its switch made around each turn.
    expect(catalog.modes[0]).not.toHaveProperty("refusing");
    expect(dropped.toolsOn).toBe(4);
    // Card k4 lists the connector by the product's own name ("Claude in Chrome"); never an account's or a person's.
    expect(JSON.stringify(catalog)).not.toMatch(/jane/);
    const one = claude("browser", { browser: true });
    expect(one.catalog.modes[0]).not.toHaveProperty("refusing");
    expect(one.dropped.toolsOn).toBe(2);
  });

  it("withRefusing sets, replaces or takes off one mode's, in a copy, with our sentence by kind", () => {
    const { catalog } = claude(null);
    const closed = withRefusing(catalog, "chat", { kind: "chrome_closed" });
    expect(closed.modes[0]!.refusing).toEqual({ kind: "chrome_closed", message: "Chrome is not running on the mini, so claude.ai's chat mode cannot be driven now; trying again once it runs can help." });
    expect(closed.modes[1]).not.toHaveProperty("refusing");
    expect(catalog.modes[0]).not.toHaveProperty("refusing");
    const tools = withRefusing(closed, "chat", { kind: "tools", toolsOn: ["Jane's connector", "connector", "browser"] });
    expect(tools.modes[0]!.refusing).toEqual({ kind: "tools", message: TOOLS("browser, connector"), unless: "acting" });
    expect(withRefusing(tools, "chat", null)).toEqual(catalog);
    expect(withRefusing(tools, "chat", { kind: "tools" }).modes[0]!.refusing!.message).toBe(
      "A request cannot turn off the tools on by default in claude.ai's chat mode; trying again will not help until the owner turns them off.",
    );
    // A mode the catalog does not hold: as it was.
    expect(withRefusing(catalog, "work", { kind: "tools", toolsOn: ["browser"] })).toEqual(catalog);
    expect(() => withRefusing(catalog, "chat", { kind: "Jane says no" as never })).toThrow(new TypeError('no refusal kind "Jane says no"'));
  });

  it("has one fixed sentence for every kind, ours, beginning with our own words and naming the site's mode", () => {
    const sentences = UNAVAILABLE_KINDS.map((kind) => refusingOf("gemini.google.com", "chat", kind).message);
    expect(new Set(sentences).size).toBe(UNAVAILABLE_KINDS.length);
    for (const m of sentences) {
      expect(m).toMatch(/^(?:A|Chrome|The) /);
      expect(m).toContain("gemini.google.com's chat mode");
      expect(m).toMatch(/trying again|can help/);
    }
    // Kinds on matter only to a tools refusal.
    expect(refusingOf("gemini.google.com", "chat", "locked", ["browser"]).message).not.toMatch(/browser/);
  });
});

describe("card c7: what a mode makes on asking, from the site's table", () => {
  it("pins the table: chatgpt.com chat (card G1: no work) and gemini chat make images; nothing else", () => {
    const makes = Object.fromEntries(Object.entries(SITE_RULES).map(([site, rules]) => [site, Object.fromEntries(rules.modes.filter((m) => m.makes?.length).map((m) => [m.id, m.makes]))]));
    // Plan 3d32026 read gemini's chat making no picture with no tool named (12 November, 07:12Z); two turns of 17 November
    // drew with none named (plan 24019f4), so it makes images.
    expect(makes).toEqual({ "chatgpt.com": { chat: ["image"] }, "gemini.google.com": { chat: ["image"] }, "claude.ai": {} });
  });

  it("puts makes on the catalog's mode from the table, never the reading", () => {
    const { catalog } = second("chatgpt.com");
    expect(catalog.modes.find((m) => m.id === "chat")!.makes).toEqual(["image"]);
    expect(catalog.modes.find((m) => m.id === "codex")?.makes).toBeUndefined();
  });
});

describe("images: the kinds of chat a mode's picture comes back from, from the site's table (plan efe474b)", () => {
  it("pins the table: chatgpt.com chat from an ordinary chat, gemini chat from a temporary one; nothing else", () => {
    const table = Object.fromEntries(Object.entries(SITE_RULES).map(([site, rules]) => [site, Object.fromEntries(rules.modes.filter((m) => m.images?.length).map((m) => [m.id, m.images]))]));
    // Agreed with bloomwinnow (17 November): a mode's images is where a picture made with no image tool named comes back
    // (gemini's chat: an ordinary chat, turn 128); an image tool carries its own (gemini's "Create image": temporary).
    expect(table).toEqual({ "chatgpt.com": { chat: ["ordinary"] }, "gemini.google.com": { chat: ["ordinary"] }, "claude.ai": {} });
    const gemini = SITE_RULES["gemini.google.com"].modes.find((m) => m.id === "chat")!;
    expect(gemini.copies).toEqual(["temporary"]);
    expect(gemini.imagesNote).toMatch(/with no image tool named: an ordinary chat/);
    expect(SITE_RULES["gemini.google.com"].tools["Create image"]).toEqual({ kind: "tool", does: "image", images: ["temporary"] });
  });

  it("puts an image tool's own images on the catalog's tool, from the table", () => {
    const { catalog } = second("gemini.google.com");
    const chat = catalog.modes.find((m) => m.id === "chat")!;
    expect(chat.images).toEqual(["ordinary"]);
    expect(chat.tools.find((t) => t.label === "Create image")).toMatchObject({ does: "image", images: ["temporary"] });
  });

  it("puts images on the catalog's mode from the table, never the reading", () => {
    const { catalog } = second("chatgpt.com");
    expect(catalog.modes.find((m) => m.id === "chat")!.images).toEqual(["ordinary"]);
    expect(catalog.modes.find((m) => m.id === "codex")?.images).toBeUndefined();
  });
});

describe("effort.models: the model labels an effort control applies to, from the site's table (plan 94d0331)", () => {
  it("pins the table: chatgpt.com's chat ladder (the old Work picker, card G1) applies to the router alone; nothing else is limited", () => {
    const table = Object.fromEntries(Object.entries(SITE_RULES).map(([site, rules]) => [site, Object.fromEntries(rules.modes.filter((m) => m.effortModels?.length).map((m) => [m.id, m.effortModels]))]));
    expect(table).toEqual({ "chatgpt.com": { chat: ["Default"] }, "gemini.google.com": {}, "claude.ai": {} });
  });
});

describe("card c5: what each tool does, from the site's table", () => {
  it("every tool of every site's table has a does of the fixed list; the table as set", () => {
    for (const [site, rules] of Object.entries(SITE_RULES)) {
      for (const [label, tool] of Object.entries(rules.tools)) expect(TOOL_KINDS, `${site} ${label}`).toContain(tool.does);
    }
    const table = Object.fromEntries(Object.entries(SITE_RULES).map(([site, rules]) => [site, Object.fromEntries(Object.entries(rules.tools).map(([label, t]) => [label, t.does]))]));
    expect(table).toEqual({
      "chatgpt.com": { "Web search": "search", "Deep research": "research", Chrome: "browser", GitHub: "connector", Presentations: "file", PDF: "file", Documents: "file" },
      "gemini.google.com": { "Search Google": "search", "Create images": "image", "Create videos": "video", "Create image": "image", "Create video": "video", "Create music": "audio", Canvas: "canvas", "Deep research": "research", "Guided learning": "other" },
      "claude.ai": { Research: "research", "Claude in Chrome": "browser" },
    });
  });

  it("gives each catalog tool its table's does by site and label, never the reading's; an unknown label is dropped as before", () => {
    const tools = (site: string) => Object.fromEntries(second(site).catalog.modes.flatMap((m) => m.tools.map((t) => [t.label, t.does])));
    expect(tools("gemini.google.com")).toEqual({ "Create image": "image", "Create video": "video", "Create music": "audio", Canvas: "canvas", "Deep research": "research", "Guided learning": "other" });
    expect(tools("chatgpt.com")).toMatchObject({ "Web search": "search", Chrome: "browser", GitHub: "connector", "Deep research": "research", Presentations: "file", PDF: "file", Documents: "file" });
    // A reading's own words about a tool (its description, a "does" it should not hold) change nothing.
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.modes[0]!.tools = [{ ...e("Research", { description: "Browses the web" }), does: "browser" } as ReadingEntry, e("Canvas"), e("Create music")];
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    expect(catalog.modes[0]!.tools).toEqual([{ label: "Research", kind: "harness", does: "research", long: true }]);
    expect(dropped.tools).toBeGreaterThanOrEqual(2);
  });

  it("takes the new kinds in toolsOn and a tools refusal", () => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.modes[0]!.toolsOn = ["audio", "connector", "file", "video"];
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    expect(dropped.toolsOn).toBe(0);
    expect(catalog.modes[0]!.refusing!.message).toContain("(video, audio, file, connector)");
    expect(refusingOf("gemini.google.com", "chat", "tools", ["audio", "image"]).message).toContain("(image, audio)");
  });
});

describe("card c6: whether a mode offers a temporary chat, from the site's table", () => {
  it("is true on chatgpt.com's one mode (card G1), false on every long mode, true elsewhere, as the table holds it", () => {
    const table = Object.entries(SITE_RULES).flatMap(([site, rules]) => rules.modes.map((m) => [`${site} ${m.id}`, m.temporary]));
    expect(table).toEqual([
      ["chatgpt.com chat", true],
      ["gemini.google.com chat", true],
      ["gemini.google.com task", true],
      ["claude.ai chat", true],
      ["claude.ai code", false],
    ]);
    for (const rules of Object.values(SITE_RULES)) for (const m of rules.modes) if (m.long) expect(m.temporary).toBe(false);
  });

  it("is set on every catalog mode from the table, never from a page", () => {
    const flags = (catalog: { modes: { id: string; temporary?: boolean }[] }) => catalog.modes.map((m) => [m.id, m.temporary]);
    expect(flags(catalogFrom(answer("third-chatgpt.com") as unknown as Reading, AT)!.catalog)).toEqual([["chat", true]]);
    expect(flags(second("gemini.google.com").catalog)).toEqual([["chat", true], ["task", true]]);
    expect(flags(second("claude.ai").catalog)).toEqual([["chat", true], ["code", false]]);
    // The reading's temporary-chat control, found or not, does not set it.
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.temporaryChat = null;
    expect(flags(catalogFrom(reading, AT)!.catalog)).toEqual([["chat", true], ["code", false]]);
  });

  it("has its fixed sentence for not_temporary", () => {
    expect(refusingOf("chatgpt.com", "chat", "not_temporary")).toEqual({
      kind: "not_temporary",
      message: "The site does not offer chatgpt.com's chat mode in a temporary chat; trying again will not help, so ask for it with an ordinary chat.",
    });
  });

  it("reads a mode stored before c6, without the field, as temporary when short and not when long", () => {
    const { catalog } = second("claude.ai");
    const old = catalog.modes.map(({ temporary: _t, ...m }) => m);
    expect(old.map((m) => [m.id, "temporary" in m, isTemporary(m)])).toEqual([["chat", false, true], ["code", false, false]]);
    // The field, where present, wins.
    const work = { ...catalogFrom(answer("third-chatgpt.com") as unknown as Reading, AT)!.catalog.modes[0]!, temporary: false };
    expect([work.id, work.long ?? false, isTemporary(work)]).toEqual(["chat", false, false]);
    expect(isTemporary({ long: true, temporary: true })).toBe(true);
  });
});

describe("the reading's schema", () => {
  it("asks for every field of a Reading and nothing else", () => {
    const reading: Reading = fromSecondReading(answer("second-gemini.google.com"));
    expect([...READING_SCHEMA.required].sort()).toEqual(Object.keys(reading).sort());
    expect(READING_SCHEMA.additionalProperties).toBe(false);
    const mode = READING_SCHEMA.properties.modes.items;
    expect([...mode.required].sort()).toEqual(Object.keys(reading.modes[0]!).sort());
    expect([...mode.properties.models.items.required].sort()).toEqual(Object.keys(reading.modes[0]!.models[0]!).sort());
    expect([...mode.properties.effort.required].sort()).toEqual(Object.keys(reading.modes[0]!.effort!).sort());
    // Card s4: where each control began and ended.
    expect(mode.required).toEqual(expect.arrayContaining(["modelFound", "modelCurrent"]));
    expect(mode.properties.effort.required).toEqual(expect.arrayContaining(["found", "current"]));
    // Card c2: asked for, optional until the reading's prompt names them (x7).
    expect(Object.keys(mode.properties).filter((k) => !(mode.required as string[]).includes(k))).toEqual(["searchAlwaysOn", "toolsOn"]);
    // Card c3: the tools on, by kind only.
    expect(mode.properties.toolsOn).toMatchObject({ type: ["array", "null"], items: { type: "string", enum: [...TOOL_KINDS] } });
    const entry = mode.properties.models.items;
    expect(Object.keys(entry.properties).filter((k) => !(entry.required as string[]).includes(k))).toEqual(["lockedWhy"]);
    expect(entry.properties.lockedWhy.type).toEqual(["string", "null"]);
    expect(mode.properties.searchAlwaysOn.type).toEqual(["boolean", "null"]);
  });
});

// Card k4 (plan 15fac74): the catalog's acting tools carry `on`; claude.ai lists its connector; `refusing.unless`.
describe("the catalog's acting tools (card k4)", () => {
  it("lists claude.ai's browser connector from the table where the coded read found it on, with on: true, and unless acting", () => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    reading.modes[0]!.toolsOn = ["browser"];
    const { catalog } = catalogFrom(reading, AT)!;
    const chat = catalog.modes[0]!;
    expect(chat.tools).toContainEqual({ label: "Claude in Chrome", kind: "tool", does: "browser", on: true });
    // Card k5: on, and no refusal: the daemon switches it off around a turn that does not act.
    expect(chat).not.toHaveProperty("refusing");
  });

  it("adds the table's acting tool to the short mode only, never to a long one (plan 85ddc87)", () => {
    const reading = fromSecondReading(answer("second-claude.ai"));
    for (const m of reading.modes) m.toolsOn = ["browser"];
    const { catalog } = catalogFrom(reading, AT)!;
    for (const m of catalog.modes) {
      const listed = m.tools.some((t) => t.label === "Claude in Chrome");
      expect(listed, m.id).toBe(!m.long);
    }
  });

  it("says on: false for an acting tool a new chat starts with off, and no unless where a non-acting kind refuses too", () => {
    const { catalog } = second("chatgpt.com");
    for (const m of catalog.modes) for (const t of m.tools) if (t.does === "browser" || t.does === "connector") expect(t.on).toBe(false);
    for (const m of catalog.modes) for (const t of m.tools) if (t.does !== "browser" && t.does !== "connector") expect(t).not.toHaveProperty("on");
    expect(refusingOf("claude.ai", "chat", "tools", ["browser", "research"])).not.toHaveProperty("unless");
    expect(refusingOf("claude.ai", "chat", "locked")).not.toHaveProperty("unless");
  });
});

// Card r2 (A): which research tool a long start takes, published with the catalog; `long` keeps its meaning.
describe("a research tool a long start takes", () => {
  const research = (site: SeatSite, label: string) => ({ site, readAt: "2026-11-17T19:14:43.287Z", plan: null, temporaryChat: null, memory: null, levels: {}, modes: [{ id: "chat", label: "Chat", via: [], address: null, effort: null, models: [], temporary: true, tools: [{ label, kind: "harness", does: "research", long: true }, { label: "Canvas", kind: "tool", does: "canvas" }] }] }) as unknown as SeatCatalog;
  it("names each site's provider on the published catalog, from a fixed map, and never in a stored reading (card c1)", () => {
    const published = (site: SeatSite) => withLimits(second(site).catalog, null);
    expect((["chatgpt.com", "gemini.google.com", "claude.ai"] as const).map((site) => [site, published(site).provider])).toEqual([
      ["chatgpt.com", "openai"],
      ["gemini.google.com", "google"],
      ["claude.ai", "anthropic"],
    ]);
    expect(second("claude.ai").catalog).not.toHaveProperty("provider");
  });

  it("carries takesLong on gemini's Deep research only, and nowhere else", () => {
    const tools = (site: SeatSite, label: string) => withLimits(research(site, label), null).modes[0]!.tools;
    expect(tools("gemini.google.com", "Deep research")).toEqual([{ label: "Deep research", kind: "harness", does: "research", long: true, takesLong: true }, { label: "Canvas", kind: "tool", does: "canvas" }]);
    expect(tools("chatgpt.com", "Deep research")[0]).not.toHaveProperty("takesLong");
    expect(tools("claude.ai", "Research")[0]).not.toHaveProperty("takesLong");
  });
});


describe("gemini's page of 15 December (card G2)", () => {
  const chat = () => {
    const reading = fromSecondReading(answer("second-gemini.google.com"));
    const mode = reading.modes.find((m) => m.mode === "Chat")!;
    return { reading, mode };
  };

  it("keeps \"Auto\" (\"Adapts to your needs\") as a model with no names, beside the three the page names", () => {
    const { reading, mode } = chat();
    mode.models = [e("Auto", { description: "Adapts to your needs" }), e("Everyday help", { description: "4 Hydrogen", state: "checked" }), e("Deeper analysis", { description: "4 Neon" }), e("Code & complex work", { description: "4 Carbon", state: "locked" }), e("Sorting hat", { description: "Adapts to your needs" })];
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    const models = catalog.modes.find((m) => m.id === "chat")!.models;
    expect(models.map((m) => [m.label, m.names])).toEqual([["Auto", null], ["Everyday help", "4 Hydrogen"], ["Deeper analysis", "4 Neon"], ["Code & complex work", "4 Carbon"]]);
    // A row that is not "Auto" and names no model is still dropped, as it was.
    expect(dropped.models).toBe(1);
  });

  it("lists the page's own tool rows (\"Search Google\", \"Create images\", \"Create videos\") and leaves \"Personal Intelligence\" out of the catalog", () => {
    const { reading, mode } = chat();
    mode.tools = ["Search Google", "Create images", "Create videos", "Create music", "Canvas", "Deep research", "Guided learning", "Personal Intelligence"].map((l) => e(l));
    const { catalog, dropped } = catalogFrom(reading, AT)!;
    const tools = Object.fromEntries(catalog.modes.find((m) => m.id === "chat")!.tools.map((t) => [t.label, t.does]));
    expect(tools).toEqual({ "Search Google": "search", "Create images": "image", "Create videos": "video", "Create music": "audio", Canvas: "canvas", "Deep research": "research", "Guided learning": "other" });
    expect(dropped.tools).toBeGreaterThanOrEqual(1);
  });

  // Card MT1: on some visits the menu keeps three of those rows in "More tools" (the reading of 25 December, 09:22Z, lost Deep research and Guided learning so).
  it("lists the same tools where the page keeps some in \"More tools\", and still none from another submenu", () => {
    const TOP = ["Search Google", "Create images", "Create videos", "Create music", "Canvas"];
    const INSIDE = ["Deep research", "Guided learning", "Personal Intelligence"];
    const toolsOf = (rows: ReturnType<typeof e>[]) => {
      const { reading, mode } = chat();
      mode.tools = rows;
      const made = catalogFrom(reading, AT)!;
      return { tools: made.catalog.modes.find((m) => m.id === "chat")!.tools, rows: made.droppedRows.filter((r) => r.kind === "tool" && r.mode === "chat") };
    };
    const one = toolsOf([...TOP, ...INSIDE].map((l) => e(l)));
    const two = toolsOf([...TOP.map((l) => e(l)), e("More tools"), ...INSIDE.map((l) => e(l, { path: ["More tools"] }))]);
    expect(two.tools).toEqual(one.tools);
    expect(two.tools.map((t) => t.label)).toEqual([...TOP, "Deep research", "Guided learning"]);
    expect(two.rows.map((r) => r.check)).toEqual(["not in the table", "not in the table"]);
    const other = toolsOf([...TOP.map((l) => e(l)), e("Deep research", { path: ["More uploads"] })]);
    expect(other.tools.map((t) => t.label)).toEqual(TOP);
    expect(other.rows.map((r) => r.check)).toEqual(["submenu"]);
  });
});
