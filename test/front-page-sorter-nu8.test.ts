/**
 * Card NU8: the front page without a Gemini key. **No program is started here and no page opened**: the adapters' own arguments are looked at, and the sorter is given a stand-in for
 * the program service; the capture is made up. The one real turn is `scripts/sort-check.mjs`, by hand.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { frontPageSources, plainOf, registerPagesRoutes } from "../src/api/front-page.ts";
import { ASK_ORDER } from "../src/ask/order.ts";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPageFiles, type Capture } from "../src/front-page/files.ts";
import { NARRATIVE_ONLY_SCHEMA, RESPONSE_SCHEMA } from "../src/front-page/model.ts";
import { ONE_PAGE_SCHEMA, OnePageEditor } from "../src/front-page/one-page.ts";
import { FrontPageRunner } from "../src/front-page/runner.ts";
import { jsonIn, NobodySorts, ProgramSorter, SORT_ROWS, sorterBy, type Sorter } from "../src/front-page/sorter.ts";
import { sortingFault } from "../src/front-page/sorting-trouble.ts";
import { antigravityAdapter } from "../src/programs/antigravity.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { codexAdapter, strictShape } from "../src/programs/codex.ts";
import { opencodeAdapter } from "../src/programs/opencode.ts";
import type { ProgramService } from "../src/programs/service.ts";
import type { Adapter, ProgramRequest, TurnSettings } from "../src/programs/types.ts";
import type { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";
import { scriptEnv } from "./script-env.ts";

const DAY = "2026-12-26";
const AT = new Date("2026-12-26T15:00:00Z");
const SOURCES = ["alpha", "bravo", "charlie", "delta"].map((id) => ({ id, label: id.toUpperCase(), profile: `p-${id}`, url: `https://${id}.example.test/` }));
const block = (over: Partial<FrontPageConfig> = {}): FrontPageConfig =>
  ({ enabled: true, hour: 5, timezone: "America/New_York", model: "gemini-2.5-flash", thinking_budget: 1024, max_input_bytes: 300_000, background_bytes: 60_000, retention_days: 7, redact: [], sources: SOURCES, ...over }) as FrontPageConfig;
const captureOf = (source: string, day = DAY): Capture => ({
  source, url: `https://${source}.example.test/`, finalUrl: `https://${source}.example.test/`, title: source, capturedAt: `${day}T09:00:00.000Z`, text: `⟦1⟧ A bridge opens in ${source}`,
  links: [{ n: 1, url: `https://${source}.example.test/a`, text: `A bridge opens in ${source}` }], bytes: 20, truncated: false, scroll: { steps: 1, settled: true },
});
const ANSWER = JSON.stringify({ articles: [{ n: 1, line: "" }], drudge: { splash: [{ n: 1, headline: "BRIDGE OPENS" }], rows: [], singles: [] }, narrative: { paragraphs: [{ segments: [{ n: 1, text: "A bridge opens" }] }] } });

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nu8-"));
  store = new Store(":memory:");
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

type Turn = Awaited<ReturnType<ProgramService["turn"]>>;
const good = (text = ANSWER): Turn => ({ ok: true, text, finish: "stop", by: { surface: "claude-code", model: "claude-haiku-5-5", effort: null, tools: ["none"], permissions: "" }, usage: { inputTokens: 10, cacheWrite: 90, outputTokens: 7 }, trace: [], artifacts: [], cleanup: () => undefined }) as unknown as Turn;
const limit = (until?: string): Turn => ({ ok: false, error: "unavailable", kind: "allowance", detail: "limit", trace: [], by: null, ...(until ? { until } : {}) }) as unknown as Turn;

type Over = { surfaces?: string[]; missing?: string[]; out?: Record<string, string>; room?: number; catalog?: string[]; wait?: () => Promise<void> | void; answer?: (r: ProgramRequest) => Promise<Turn> | Turn; block?: () => FrontPageConfig };
function bench(over: Over = {}) {
  const asked: ProgramRequest[] = [];
  const out: Record<string, string> = { ...over.out };
  const state = { asking: false, waiting: [] as string[], held: "surface" as "surface" | "any" | null };
  const programs = {
    surfaces: () => over.surfaces ?? ["claude-code"],
    heartbeat: () => Object.fromEntries((over.surfaces ?? ["claude-code"]).map((s) => [s, { driver: over.missing?.includes(s) ? { ok: false, why: "missing" } : { ok: true }, allowance: out[s] ? { out: true, until: out[s] } : { out: false } }])),
    room: () => over.room ?? 2,
    heldBy: () => state.held,
    ...(over.catalog ? { catalog: () => ({ models: over.catalog!.map((id) => ({ id })) }) } : {}),
    turn: async (request: ProgramRequest) => {
      request.placed?.();
      await over.wait?.();
      if (((await request.beforeStart?.()) ?? null) !== null) return { ok: false, error: "unavailable", kind: "unavailable", detail: "not now", trace: [], by: null } as unknown as Turn;
      asked.push(request);
      const result = await (over.answer ?? (() => good()))(request);
      if (!result.ok && "kind" in result && result.kind === "allowance") out[request.surface] = "until" in result && result.until ? result.until : "2026-12-26T20:00:00Z";
      return result;
    },
  };
  const file = join(root, "sorting.json");
  const make = () => new ProgramSorter({ ask: () => undefined, block: over.block ?? (() => block()), programs: programs as never, asking: () => state.asking, waiting: () => state.waiting, file, now: () => AT });
  return { sorter: make(), again: make, asked, out, state, file };
}

describe("a turn with no tools at all", () => {
  const rows: [string, Adapter][] = [["claude-code", claudeAdapter], ["codex", codexAdapter], ["opencode", opencodeAdapter]];
  const settings: TurnSettings = { tools: ["none"], folder: "/tmp/x", model: "opencode-go/m", sealed: true };
  it.each(rows)("%s shows it by its own start, and a start for a question or an ordinary one doesn't", (surface, adapter) => {
    const held = adapter.heldToNothing!;
    const start = (s: TurnSettings) => held.holds(adapter.argv(s), adapter.fixedEnv?.(s) ?? {});
    expect(start(settings)).toBe(true);
    expect(held.holds([], {})).toBe(false);
    const row = ASK_ORDER.find((r) => r.surface === surface)!;
    expect(start({ tools: [...row.tools], folder: "/tmp/x", model: "opencode-go/m", webOnly: {}, ...(row.permission ? { permission: row.permission } : {}) })).toBe(false);
    expect(start({ tools: [], folder: "/tmp/x", model: "opencode-go/m" })).toBe(false);
  });

  it("isn't shown by a start with something left in", () => {
    const claude = claudeAdapter.argv(settings);
    const env = claudeAdapter.fixedEnv!(settings);
    for (const wrong of [claude.map((a) => (a === "--tools=" ? "--tools=Read" : a)), [...claude, "--mcp-config=/x"], [...claude, "--allowedTools=Bash"], claude.filter((a) => a !== "--strict-mcp-config")]) expect(claudeAdapter.heldToNothing!.holds(wrong, env)).toBe(false);
    expect(claudeAdapter.heldToNothing!.holds(claude, {})).toBe(false);
    expect(claudeAdapter.heldToNothing!.holds(claude, { ...env, CLAUDE_CODE_DISABLE_ATTACHMENTS: "" })).toBe(false);
    expect(claudeAdapter.heldToNothing!.holds(claude.map((a) => (a === "project,local" ? "user,project,local" : a)), env)).toBe(false);
    const codex = codexAdapter.argv(settings);
    for (const feature of ["shell_tool", "unified_exec", "view_image", "apps"]) expect(codexAdapter.heldToNothing!.holds(codex.filter((a) => a !== feature), {}), feature).toBe(false);
    expect(codex.at(-1)).toBe("-");
    expect(antigravityAdapter.heldToNothing).toBeUndefined();
  });

  it("is shown its pictures in the message, in their order, with no tool to open one", () => {
    const dir = mkdtempSync(join(tmpdir(), "sealed-pictures-"));
    try {
      const images = ["1-a.png", "2-b.jpg"].map((name) => join(dir, name));
      images.forEach((path, i) => writeFileSync(path, `bytes ${i + 1}`));
      const shown = { ...settings, images };
      for (const [surface, adapter] of rows) expect(adapter.heldToNothing!.holds(adapter.argv(shown), adapter.fixedEnv?.(shown) ?? {}), surface).toBe(true);
      expect(opencodeAdapter.argv(shown).filter((a) => a.startsWith("--file="))).toEqual(images.map((path) => `--file=${path}`));
      expect(claudeAdapter.argv(shown).join(" ")).toContain("--input-format stream-json");
      const block = (media_type: string, text: string) => ({ type: "image", source: { type: "base64", media_type, data: Buffer.from(text).toString("base64") } });
      const sent = claudeAdapter.stdin!(shown, "What is it?")!;
      expect(sent.endsWith("\n")).toBe(true);
      expect(JSON.parse(sent)).toEqual({ type: "user", message: { role: "user", content: [block("image/png", "bytes 1"), block("image/jpeg", "bytes 2"), { type: "text", text: "What is it?" }] } });
      // Without pictures, or in a turn that has its tools, they start as they did.
      const { sealed: _sealed, ...ordinary } = { ...shown, tools: [] };
      for (const other of [settings, ordinary]) {
        expect(opencodeAdapter.argv(other).some((a) => a.startsWith("--file"))).toBe(false);
        expect(claudeAdapter.argv(other)).not.toContain("--input-format");
        expect(claudeAdapter.stdin!(other, "What is it?")).toBeUndefined();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Codex is held to the answer's shape too, every field named and none beside them", () => {
    const argv = codexAdapter.argv({ ...settings, shapeFile: "/tmp/x.aside/answer.json" });
    expect(argv[argv.indexOf("--output-schema") + 1]).toBe("/tmp/x.aside/answer.json");
    expect(argv.at(-1)).toBe("-");
    expect(codexAdapter.heldToNothing!.holds(argv, {})).toBe(true);
    expect(codexAdapter.argv(settings)).not.toContain("--output-schema");
    const objects: Record<string, unknown>[] = [];
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if ("properties" in value) objects.push(value as Record<string, unknown>);
      Object.values(value).forEach(walk);
    };
    for (const shape of [RESPONSE_SCHEMA, NARRATIVE_ONLY_SCHEMA, ONE_PAGE_SCHEMA]) walk(strictShape(shape));
    expect(objects.length).toBeGreaterThan(9);
    for (const o of objects) expect([o["additionalProperties"], o["required"]]).toEqual([false, Object.keys(o["properties"] as object)]);
    // The one field that may be left out may be null, which our own check takes as left out.
    expect(JSON.stringify(strictShape(NARRATIVE_ONLY_SCHEMA))).toContain('"n":{"type":["integer","null"]},"text":{"type":"string"}');
  });

  it("leaves an ordinary turn without tools as it was", () => {
    const plain = { tools: ["none"], folder: "/tmp/x" };
    expect(claudeAdapter.argv(plain)).not.toContain("--system-prompt");
    expect(codexAdapter.argv(plain)).not.toContain("--disable");
    expect(claudeAdapter.fixedEnv!(plain)).toEqual({ DISABLE_UPDATES: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", ENABLE_TOOL_SEARCH: "false" });
  });
});

describe("the settings", () => {
  const of = (front: string) => parseConfig(`version: 1\ndaemon: { timezone: America/New_York }\nprofiles: {}\nfront_page:\n  sources: [{ id: a, label: A, profile: anon, url: "https://a.example.test/" }]\n${front}`);
  it("may name no key, and other models", () => {
    const problems = (() => {
      try {
        of("  sorting: { order: [claude-code], models: { claude-code: claude-sonnet-5-6 } }\n");
        return "";
      } catch (error) {
        return String(error);
      }
    })();
    expect(problems).not.toContain("api_key");
    expect(problems).not.toContain("sorting");
  });

  it("have a small model of ours for each program that was tried, and never the person's own", () => {
    expect(SORT_ROWS["claude-code"].model).toBe("claude-haiku-5-5");
    const { sorter } = bench({ surfaces: ["claude-code"], block: () => block({ sorting: { models: { "claude-code": "claude-sonnet-5-6" } } }) });
    expect(sorter.status().programs).toEqual([{ program: "claude-code", name: "Claude Code", company: "Anthropic", model: "claude-sonnet-5-6" }]);
  });
});

describe("the one question", () => {
  it("is asked until it is answered, and the answer outlives a restart", () => {
    const b = bench();
    expect(b.sorter.status()).toMatchObject({ state: "ask", next: null, programs: [{ program: "claude-code" }] });
    expect(b.sorter.agreed()).toBe(false);
    expect(b.sorter.agree(["codex"])).toBe(false);
    expect(b.sorter.agree([])).toBe(false);
    expect(existsSync(b.file)).toBe(false);
    expect(b.sorter.agree(["claude-code"])).toBe(true);
    expect(b.again().status()).toMatchObject({ state: "ready" });
  });

  it("is for the model it named: with another one in the settings it is asked again, and nothing is sent before", async () => {
    let models: Record<string, string> = {};
    const b = bench({ surfaces: ["opencode"], catalog: ["opencode-go/claude-haiku-5-5", "opencode-go/x-1", "other/claude-y"], block: () => block({ sorting: { order: ["opencode"], models } }) });
    expect(b.sorter.status().programs).toMatchObject([{ company: "OpenCode and Anthropic", model: "opencode-go/claude-haiku-5-5" }]);
    expect(b.sorter.agree(["opencode"])).toBe(true);
    expect(b.sorter.status()).toMatchObject({ state: "ready", changed: [] });
    models = { opencode: "opencode-go/x-1" };
    expect(b.again().status()).toMatchObject({
      state: "ask",
      programs: [{ company: "OpenCode and the company that runs opencode-go/x-1", model: "opencode-go/x-1" }],
      agreed: ["OpenCode"],
      changed: [{ name: "OpenCode", was: "opencode-go/claude-haiku-5-5", model: "opencode-go/x-1" }],
    });
    expect([b.sorter.agreed(), b.sorter.able]).toEqual([false, false]);
    expect(b.sorter.stopped).toContain("another model");
    await expect(b.sorter.call({ system: "s", user: "1", schema: {} })).rejects.toThrow("another model than the one you said yes to");
    expect(b.asked).toEqual([]);
    // A page loaded before the change showed the other model: its yes isn't one for this.
    expect(b.sorter.agree(["opencode"], { opencode: "opencode-go/claude-haiku-5-5" })).toBe(false);
    expect(b.sorter.agree(["opencode"], { opencode: "opencode-go/x-1" })).toBe(true);
    expect(b.sorter.stopped).toBeNull();
    await b.sorter.call({ system: "s", user: "1", schema: {} });
    expect(b.asked.map((r) => r.model)).toEqual(["opencode-go/x-1"]);
    // A name with "claude" in it from somewhere else isn't Anthropic's own word.
    models = { opencode: "other/claude-y" };
    expect(b.sorter.status().programs[0]!.company).toBe("OpenCode and the company that runs other/claude-y");
  });

  it("a yes for one program goes on while another's was for another model", async () => {
    let models: Record<string, string> = {};
    const b = bench({ surfaces: ["claude-code", "codex"], block: () => block({ sorting: { order: ["codex", "claude-code"], models } }) });
    b.sorter.agree(["claude-code", "codex"]);
    models = { codex: "gpt-x" };
    expect(b.sorter.status()).toMatchObject({ state: "ready", programs: [{ program: "claude-code" }], changed: [{ name: "Codex", was: "gpt-6-luna", model: "gpt-x" }] });
    expect(b.sorter.stopped).toBeNull();
    await b.sorter.call({ system: "s", user: "1", schema: {} });
    expect(b.asked.map((r) => r.surface)).toEqual(["claude-code"]);
  });

  it("one from before the model was kept stays good for the model it was given for, and for no other", () => {
    let models: Record<string, string> = {};
    const b = bench({ block: () => block({ sorting: { models } }) });
    writeFileSync(b.file, JSON.stringify({ programs: ["claude-code"], at: AT.toISOString() }));
    expect(b.sorter.status()).toMatchObject({ state: "ready", changed: [] });
    models = { "claude-code": "claude-sonnet-5-6" };
    expect(b.sorter.status()).toMatchObject({ state: "ask", changed: [{ name: "Claude Code", was: "claude-haiku-5-5", model: "claude-sonnet-5-6" }] });
    // The list of programs is still in the file, for a version before this one.
    b.sorter.agree(["claude-code"]);
    expect(JSON.parse(readFileSync(b.file, "utf8"))).toMatchObject({ programs: ["claude-code"], models: { "claude-code": "claude-sonnet-5-6" } });
  });

  it("says which other programs here can't sort, and why", () => {
    const b = bench({ surfaces: ["claude-code", "codex", "opencode"], missing: ["opencode"], block: () => block({ sorting: { order: ["claude-code", "codex", "opencode"] } }) });
    expect(b.sorter.status()).toMatchObject({ programs: [{ program: "claude-code" }, { program: "codex", model: "gpt-6-luna" }], others: [] });
    // One whose list is without our model: no other goes in its place by itself.
    const without = bench({ surfaces: ["codex"], catalog: ["gpt-x"], block: () => block({ sorting: { order: ["codex"] } }) });
    expect(without.sorter.status()).toMatchObject({ state: "none", programs: [], others: [{ name: "Codex", why: "it doesn't offer gpt-6-luna to you, and no other is taken by itself" }], next: { text: expect.stringContaining("sorting, models, codex") } });
    const c = bench({ surfaces: ["claude-code", "codex"], out: { codex: "2026-12-26T20:00:00Z" }, block: () => block({ sorting: { models: { codex: "gpt-x" } } }) });
    expect(c.sorter.status().others).toEqual([{ name: "Codex", why: "it has used up its allowance" }]);
  });

  it("names those a yes is kept for, also while they can't sort: it can be taken back then too", () => {
    const over: Over = { surfaces: ["claude-code", "codex"], block: () => block({ sorting: { models: { codex: "gpt-x" } } }) };
    const b = bench(over);
    expect(b.sorter.status().agreed).toEqual([]);
    b.sorter.agree(["claude-code"]);
    expect(b.sorter.status()).toMatchObject({ state: "ready", agreed: ["Claude Code"] });
    over.missing = ["claude-code"];
    expect(b.sorter.status()).toMatchObject({ state: "ask", programs: [{ program: "codex" }], agreed: ["Claude Code"] });
    over.missing = ["claude-code", "codex"];
    expect(b.sorter.status()).toMatchObject({ state: "none", agreed: ["Claude Code"] });
    b.sorter.withdraw();
    expect(b.sorter.status().agreed).toEqual([]);
  });

  it("says what to do where nobody can sort, in the page's own words", () => {
    const b = bench({ missing: ["claude-code"] });
    expect(b.sorter.status()).toMatchObject({ state: "none", next: { text: expect.stringContaining("Install Claude Code") } });
  });

  it("a limit isn't a reason to ask again, nor for another program that wasn't agreed to", async () => {
    const models = { codex: "gpt-x" };
    const b = bench({ surfaces: ["claude-code", "codex"], out: { codex: "2026-12-26T20:00:00Z" }, answer: () => limit("2026-12-26T21:00:00Z"), block: () => block({ sorting: { models } }) });
    expect(b.sorter.status().programs.map((p) => p.program)).toEqual(["claude-code"]);
    b.sorter.agree(["claude-code", "codex"]);
    delete b.out["codex"];
    await expect(b.sorter.call({ system: "s", user: "u", schema: {} })).rejects.toBeInstanceOf(NobodySorts);
    expect(b.asked.map((r) => r.surface)).toEqual(["claude-code"]);
    expect(b.sorter.status()).toMatchObject({ state: "ready", next: { text: expect.stringContaining("Press Refresh after") } });
    expect(b.sorter.able).toBe(false);
  });
});

describe("the words of a narrative", () => {
  it("get the space a model left out between two parts, and no second one", async () => {
    const { spaced } = await import("../src/front-page/model.ts");
    const said = (parts: string[]) => spaced(parts.map((text, i) => (i % 2 ? { text } : { n: i + 1, text }))).map((p) => p.text).join("");
    expect(said(["Tunnel closes", ".", "Route changes", "; runners cross", "the bridge", "."])).toBe("Tunnel closes. Route changes; runners cross the bridge.");
    expect(said(["Tunnel closes", ". ", "Route changes", ", and ", "ferry stays"])).toBe("Tunnel closes. Route changes, and ferry stays");
  });
});

describe("one sorting turn", () => {
  it("names the small model, no tool, and the shape; the tokens are all of them", async () => {
    const b = bench();
    b.sorter.agree(["claude-code"]);
    const answer = await b.sorter.call({ system: "SYSTEM", user: "PAGE", schema: { type: "OBJECT" } });
    expect(b.asked).toHaveLength(1);
    expect(b.asked[0]).toMatchObject({ surface: "claude-code", model: "claude-haiku-5-5", tools: ["none"], sealed: true, files: [], input: [{ role: "system", content: expect.stringContaining('{"type":"OBJECT"}') }, { role: "user", content: "PAGE" }] });
    expect(b.asked[0]!.webOnly).toBeUndefined();
    expect(answer).toMatchObject({ model: "claude-haiku-5-5", usage: { promptTokens: 100, outputTokens: 7 }, json: { articles: [{ n: 1 }] } });
  });

  it("goes on with the next program agreed to when the first is at its limit", async () => {
    const b = bench({ surfaces: ["claude-code", "codex"], answer: (r) => (r.surface === "claude-code" ? limit() : good()), block: () => block({ sorting: { models: { codex: "gpt-x" } } }) });
    b.sorter.agree(["claude-code", "codex"]);
    await b.sorter.call({ system: "s", user: "u", schema: {} });
    expect(b.asked.map((r) => r.surface)).toEqual(["claude-code", "codex"]);
  });

  it("a source one program couldn't sort isn't sent to another", async () => {
    const b = bench({ surfaces: ["claude-code", "codex"], answer: () => ({ ok: false, error: "unavailable", kind: "crash", detail: "x", trace: [], by: null }) as unknown as Turn, block: () => block({ sorting: { models: { codex: "gpt-x" } } }) });
    b.sorter.agree(["claude-code", "codex"]);
    await expect(b.sorter.call({ system: "s", user: "u", schema: {} })).rejects.toThrow("Claude Code came to no answer");
    expect(b.asked).toHaveLength(1);
  });

  it("reads the object out of a fence or a sentence, and nothing else", () => {
    expect(jsonIn('{"a":1}')).toEqual({ a: 1 });
    expect(jsonIn('Here it is:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    for (const wrong of ["", "sorry", "[1]", '{"a":', "null"]) expect(() => jsonIn(wrong), wrong).toThrow("not JSON");
  });

  it("two go at once, and at a question the younger gives its place back and is sorted after it", async () => {
    let open: (() => void)[] = [];
    const b: ReturnType<typeof bench> = bench({
      answer: (r) =>
        new Promise<Turn>((resolve) => {
          const look = setInterval(() => {
            if (!r.cancelled?.()) return;
            clearInterval(look);
            // The place it gave up is the question's.
            b.state.waiting = [];
            resolve({ ok: false, error: "unavailable", kind: "crash", detail: "the request was cancelled", trace: [], by: null } as unknown as Turn);
          }, 5);
          open.push(() => {
            clearInterval(look);
            resolve(good());
          });
        }),
    });
    b.sorter.agree(["claude-code"]);
    expect(b.sorter.atOnce).toBe(2);
    const both = Promise.all([1, 2].map((n) => b.sorter.call({ system: "s", user: String(n), schema: {} })));
    await expect.poll(() => b.asked.length).toBe(2);
    b.state.asking = true;
    b.state.waiting = ["claude-code"];
    expect(b.sorter.atOnce).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    b.state.waiting = [];
    open[0]!();
    b.state.asking = false;
    await expect.poll(() => b.asked.length).toBe(3);
    expect(b.asked[2]!.input[1]!.content).toBe("2");
    open[2]!();
    expect(await both).toHaveLength(2);
    open = [];
  });

  /** A turn that ends when it is told to, or when it looks and is stopped. */
  const held = () => {
    const going: { user: string; end: () => void }[] = [];
    const answer = (r: ProgramRequest) =>
      new Promise<Turn>((resolve) => {
        const look = setInterval(() => {
          if (!r.cancelled?.()) return;
          clearInterval(look);
          resolve({ ok: false, error: "unavailable", kind: "crash", detail: "the request was cancelled", trace: [], by: null } as unknown as Turn);
        }, 5);
        going.push({ user: String(r.input[1]!.content), end: () => (clearInterval(look), resolve(good())) });
      });
    return { going, answer };
  };
  const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

  it("gives its place up once at most: at the next questions it runs to its end", async () => {
    const t = held();
    const b = bench({ room: 2, answer: t.answer });
    b.sorter.agree(["claude-code"]);
    const one = b.sorter.call({ system: "s", user: "1", schema: {} });
    await expect.poll(() => b.asked.length).toBe(1);
    for (let question = 0; question < 3; question++) {
      b.state.asking = true;
      b.state.waiting = ["claude-code"];
      await pause();
      b.state.waiting = [];
      b.state.asking = false;
      await expect.poll(() => b.asked.length).toBe(2);
    }
    t.going[1]!.end();
    expect(await one).toMatchObject({ model: "claude-haiku-5-5" });
    expect(b.asked).toHaveLength(2);
  });

  it("goes on when the question has its place, or waits for a turn of another program, and stops when any place would do", async () => {
    const t = held();
    const b = bench({ room: 1, answer: t.answer });
    b.sorter.agree(["claude-code"]);
    const one = b.sorter.call({ system: "s", user: "1", schema: {} });
    await expect.poll(() => b.asked.length).toBe(1);
    const looks: [string[], "surface" | "any" | null][] = [[[], "any"], [["codex"], "surface"], [["claude-code"], null]];
    for (const [waiting, by] of looks) {
      Object.assign(b.state, { asking: true, waiting, held: by });
      await pause(40);
      expect([waiting, by, b.asked.length]).toEqual([waiting, by, 1]);
    }
    Object.assign(b.state, { waiting: ["codex"], held: "any" });
    await pause(40);
    Object.assign(b.state, { asking: false, waiting: [] });
    await expect.poll(() => b.asked.length).toBe(2);
    t.going[1]!.end();
    await one;
  });

  it("a turn whose place a question needs before it starts isn't sent, and that isn't its once", async () => {
    let begun = 0;
    const b: ReturnType<typeof bench> = bench({ room: 2, wait: () => void (begun++ === 0 ? (b.state.waiting = ["claude-code"]) : (b.state.waiting = [])) });
    b.sorter.agree(["claude-code"]);
    await b.sorter.call({ system: "s", user: "1", schema: {} });
    expect([begun, b.asked.length]).toEqual([2, 1]);
  });

  it("looks once more right before the start, after a wait for a place", async () => {
    const b: ReturnType<typeof bench> = bench({ wait: () => void (b.out["claude-code"] = "2026-12-26T21:00:00Z") });
    b.sorter.agree(["claude-code"]);
    await expect(b.sorter.call({ system: "s", user: "1", schema: {} })).rejects.toThrow("Claude Code has used up its allowance until");
    expect(b.asked).toEqual([]);
  });

  it("the yes taken back stops the turn that goes and sends nothing more; the page asks again", async () => {
    const t = held();
    const b = bench({ answer: t.answer });
    b.sorter.agree(["claude-code"]);
    const one = b.sorter.call({ system: "s", user: "1", schema: {} });
    const stopped = expect(one).rejects.toThrow("you stopped the sorting");
    await expect.poll(() => b.asked.length).toBe(1);
    b.sorter.withdraw();
    await stopped;
    expect(b.sorter.status().state).toBe("ask");
    expect(b.again().agreed()).toBe(false);
    await expect(b.sorter.call({ system: "s", user: "2", schema: {} })).rejects.toThrow("you stopped the sorting");
    expect(b.asked).toHaveLength(1);
  });

  it("our model goes at low effort; one the settings name goes without", async () => {
    const ours = bench();
    ours.sorter.agree(["claude-code"]);
    await ours.sorter.call({ system: "s", user: "1", schema: {} });
    expect(ours.asked[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "low", sealed: true });
    const theirs = bench({ block: () => block({ sorting: { models: { "claude-code": "claude-sonnet-5-6" } } }) });
    theirs.sorter.agree(["claude-code"]);
    await theirs.sorter.call({ system: "s", user: "1", schema: {} });
    expect(theirs.asked[0]).toMatchObject({ model: "claude-sonnet-5-6" });
    expect(theirs.asked[0]).not.toHaveProperty("effort");
  });

  it("OpenCode without our model: says which one to add, and nothing of a default model", () => {
    const b = bench({ surfaces: ["opencode"], catalog: ["opencode-go/other"] });
    const { state, next } = b.sorter.status();
    expect(state).toBe("none");
    expect(next!.text).toContain("Add { id: opencode-go/claude-haiku-5-5 } to the models in the settings (programs, surfaces, opencode, models)");
    expect(next!.text).not.toContain("default_model");
    expect(bench({ surfaces: ["opencode"], catalog: ["opencode-go/claude-haiku-5-5"] }).sorter.status().state).toBe("ask");
  });

  it("with a place left for the question both are let finish, and no other is begun beside it", async () => {
    let done: (() => void)[] = [];
    let stopped = 0;
    const b = bench({ room: 3, answer: (r) => new Promise<Turn>((resolve) => {
      const look = setInterval(() => void (r.cancelled?.() && stopped++), 5);
      done.push(() => (clearInterval(look), resolve(good())));
    }) });
    b.sorter.agree(["claude-code"]);
    const two = [1, 2].map((n) => b.sorter.call({ system: "s", user: String(n), schema: {} }));
    await expect.poll(() => b.asked.length).toBe(2);
    b.state.asking = true;
    const third = b.sorter.call({ system: "s", user: "3", schema: {} });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect([stopped, b.asked.length]).toEqual([0, 2]);
    for (const finish of done.splice(0)) finish();
    await Promise.all(two);
    b.state.asking = false;
    await expect.poll(() => b.asked.length).toBe(3);
    done[0]!();
    await third;
    done = [];
  });
});

function run(sorter: Sorter, over: { block?: FrontPageConfig; opened?: string[]; elsewhere?: Set<string>; visits?: boolean; walls?: Set<string>; bare?: Set<string>; at?: () => Date; onOpen?: (id: string) => void } = {}) {
  const files = new FrontPageFiles(join(root, "front"));
  const opened = over.opened ?? [];
  const events: { type: string; msg: string }[] = [];
  const registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
  const runner = new FrontPageRunner({
    registry, files, sorter, secrets: { resolve: async () => "zz-key" }, block: () => over.block ?? block(), now: over.at ?? (() => AT), identityBlocked: (profile) => over.elsewhere?.has(profile) ?? false,
    standbyRead: (profile) => (over.visits && over.elsewhere?.has(profile) ? { kind: "visit", holder: "other" } : null),
    capture: (async (_d: unknown, _b: unknown, source: { id: string }, day: string) => {
      opened.push(source.id);
      over.onOpen?.(source.id);
      if (over.walls?.has(source.id)) return { state: "walled", reason: "a challenge page", capture: null, woke: false };
      const capture = { ...captureOf(source.id, day), ...(over.at ? { capturedAt: over.at().toISOString() } : {}), ...(over.bare?.has(source.id) ? { links: [] } : {}) };
      files.writeCapture(day, capture);
      if (capture.links.length === 0) return { state: "failed", reason: "no story links were found", capture, woke: false };
      return { state: "ok", reason: null, capture, woke: false };
    }) as never,
  });
  return { runner, files, opened, events, registry };
}

describe("a day's run", () => {
  it("opens no page before the yes, by the clock or by hand, and sorts every source after it", async () => {
    const b = bench();
    const r = run(b.sorter);
    expect(await r.runner.runAll("refresh")).toEqual({ started: false });
    await r.runner.catchUp();
    expect(r.opened).toEqual([]);
    b.sorter.agree(["claude-code"]);
    expect(await r.runner.runAll("refresh")).toEqual({ started: true });
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(b.asked).toHaveLength(4);
    expect(store.latestFrontPageRun("delta", DAY)).toMatchObject({ state: "ok", model: "claude-haiku-5-5", prompt_tokens: 100 });
    expect(r.files.readOutput(DAY, "delta")).toMatchObject({ model: "claude-haiku-5-5", articles: [{ n: 1 }] });
  });

  it("opens the next page while the last is sorted, and never sorts more than two", async () => {
    let now = 0;
    let most = 0;
    const r0: { opened: string[] } = { opened: [] };
    const seen: number[] = [];
    const b = bench({ answer: async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 20));
      seen.push(r0.opened.length);
      now--;
      return good();
    } });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter, { opened: r0.opened });
    await r.runner.runAll("refresh");
    expect(most).toBe(2);
    expect(seen[0]).toBeGreaterThan(1);
    expect(r.runner.status.sources.map((s) => s.state)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("a limit in the middle: what was sorted stays, the rest is read, sent to nobody, and says why", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n <= 2 ? good() : limit()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    r.files.writeOutput("2026-12-25", { ...JSON.parse(ANSWER), source: "delta", model: "m", thinkingBudget: 0, generatedAt: "x", links: [] });
    await r.runner.runAll("schedule");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(["alpha", "bravo", "charlie", "delta"].map((id) => store.latestFrontPageRun(id, DAY)?.state)).toEqual(["ok", "ok", "failed", "failed"]);
    for (const id of ["charlie", "delta"]) {
      const row = store.latestFrontPageRun(id, DAY)!;
      expect(row.reason).toContain("not sorted today: Claude Code has used up its allowance until");
      // Nor is it the site's fault, for the list of failing things.
      expect(sortingFault({ at: "", day: DAY, state: row.state, reason: row.reason }, null)).toBe(true);
    }
    expect(r.files.readCapture(DAY, "delta")).not.toBeNull();
    expect(r.events.filter((e) => e.type === "front_page.not_sorted")).toMatchObject([{ level: "warn", msg: expect.stringContaining("so 1 source was read and not sorted") }]);
    expect(r.files.readOutput("2026-12-25", "delta")).not.toBeNull();
    expect(b.asked).toHaveLength(3);
  });

  it("after a limit a Refresh sorts what was left from what was read, no site opened twice, and begins at the front once all are done", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n <= 2 || n > 3 ? good() : limit()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(r.files.readLeft(DAY)).toEqual({ charlie: "sort", delta: "sort" });
    // Pressed while the limit holds: nothing is opened, sent or forgotten.
    await r.runner.runAll("refresh");
    expect([r.opened.length, b.asked.length]).toEqual([4, 3]);
    expect(r.files.readLeft(DAY)).toEqual({ charlie: "sort", delta: "sort" });
    delete b.out["claude-code"];
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(b.asked).toHaveLength(5);
    expect(SOURCES.map(({ id }) => store.latestFrontPageRun(id, DAY)?.state)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(r.files.readLeft(DAY)).toEqual({});
    await r.runner.runAll("refresh");
    expect(r.opened).toHaveLength(8);
    expect(r.files.readLeft("2026-12-27")).toEqual({});
  });

  it("the yes taken back in the middle: no further page is opened, and a new yes goes on from there", async () => {
    let n = 0;
    const b: ReturnType<typeof bench> = bench({ room: 1, answer: () => {
      if (++n === 2) b.sorter.withdraw();
      return good();
    } });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha", "bravo"]);
    expect(store.latestFrontPageRun("delta", DAY)?.reason).toBe("you stopped the sorting");
    expect(await r.runner.runAll("refresh")).toEqual({ started: false });
    b.sorter.agree(["claude-code"]);
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    // Stopped and agreed to again on a day that is done: nothing is opened or sent. A Refresh after it is from the front.
    b.sorter.withdraw();
    b.sorter.agree(["claude-code"]);
    const sent = b.asked.length;
    await r.runner.runAll("refresh", undefined, true);
    expect([r.opened.length, b.asked.length]).toEqual([4, sent]);
    await r.runner.runAll("refresh");
    expect(r.opened).toHaveLength(8);
  });

  it("one left over that another computer reads now doesn't keep a Refresh from the front", async () => {
    let n = 0;
    const b: ReturnType<typeof bench> = bench({ room: 1, answer: () => {
      if (++n !== 3) return good();
      b.sorter.withdraw();
      return limit();
    } });
    b.sorter.agree(["claude-code"]);
    const elsewhere = new Set<string>();
    const r = run(b.sorter, { elsewhere });
    await r.runner.runAll("schedule");
    expect(r.files.readLeft(DAY)).toEqual({ charlie: "sort", delta: "read" });
    delete b.out["claude-code"];
    b.sorter.agree(["claude-code"]);
    elsewhere.add("p-delta");
    r.opened.length = 0;
    // What was read is sorted first; the other was never opened, and isn't this computer's to open now.
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual([]);
    expect(r.files.readLeft(DAY)).toEqual({ delta: "read" });
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie"]);
    // Here again, it is what the next one goes on with.
    elsewhere.clear();
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(r.files.readLeft(DAY)).toEqual({});
  });

  it("a page read by the day's one standby visit and left at a limit is sorted from what was kept, and only with a yes", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n === 4 ? limit() : good()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter, { elsewhere: new Set(["p-delta"]), visits: true });
    await r.runner.runAll("schedule");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(store.latestFrontPageRun("delta", DAY)?.reason).toContain("as the standby");
    expect(r.files.readLeft(DAY)).toEqual({ delta: "sort" });
    delete b.out["claude-code"];
    // The yes taken back in between: the page stays where it is, and goes to nobody.
    b.sorter.withdraw();
    expect(await r.runner.runAll("refresh")).toEqual({ started: false });
    expect(b.asked).toHaveLength(4);
    expect(r.files.readLeft(DAY)).toEqual({ delta: "sort" });
    b.sorter.agree(["claude-code"]);
    await r.runner.runAll("refresh");
    expect(r.opened).toHaveLength(4);
    expect(b.asked).toHaveLength(5);
    expect(store.latestFrontPageRun("delta", DAY)?.state).toBe("ok");
    expect(r.files.readLeft(DAY)).toEqual({});
  });

  it("a Refresh that meets the limit opens no site again that is sorted today", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n === 5 ? limit() : good()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    r.opened.length = 0;
    await r.runner.runAll("refresh");
    expect(r.opened).toEqual(["alpha"]);
    expect(SOURCES.map(({ id }) => store.latestFrontPageRun(id, DAY)?.state)).toEqual(["failed", "ok", "ok", "ok"]);
    expect(r.files.readOutput(DAY, "alpha")).not.toBeNull();
    expect(plainOf({ files: r.files, store }, "alpha", DAY, { kind: "yesterday" })).toBeNull();
  });

  it("what was read before the page's hour and not sorted is sorted at the hour from what was kept", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n === 1 ? limit() : good()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("refresh");
    expect([r.opened.length, b.asked.length]).toEqual([4, 1]);
    delete b.out["claude-code"];
    await r.runner.runAll("schedule");
    expect([r.opened.length, b.asked.length]).toEqual([4, 5]);
    expect(SOURCES.map(({ id }) => store.latestFrontPageRun(id, DAY)?.state)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("the day is read also where the program with the yes is signed out, gone or at its limit from the start", async () => {
    const over: Over = { missing: [] };
    const b = bench(over);
    b.sorter.agree(["claude-code"]);
    over.missing = ["claude-code"];
    expect(b.sorter.status()).toMatchObject({ state: "none", plain: false, reads: true });
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(b.asked).toEqual([]);
    expect(r.files.readLeft(DAY)).toEqual({ alpha: "sort", bravo: "sort", charlie: "sort", delta: "sort" });
    // For another computer nothing is opened: its answer would be a sorted page.
    expect(await r.runner.readFor("alpha")).toMatchObject({ started: false });
  });

  it("the guards stay: another computer's site gets the day's one visit, one that refuses this computer none, and a wall is a wall", async () => {
    const b = bench();
    b.sorter.showPlain();
    const front = block({ sources: SOURCES.map((s) => (s.id === "bravo" ? { ...s, refuses_here: true } : s)) as never });
    const r = run(b.sorter, { block: front, elsewhere: new Set(["p-delta", "p-bravo"]), visits: true, walls: new Set(["charlie"]) });
    await r.runner.runAll("schedule");
    expect(r.opened).toEqual(["alpha", "charlie", "delta"]);
    expect(store.latestFrontPageRun("bravo", DAY)).toBeNull();
    expect(store.latestFrontPageRun("charlie", DAY)).toMatchObject({ state: "walled", reason: "a challenge page" });
    expect(store.latestFrontPageRun("delta", DAY)?.reason).toContain("as the standby");
    expect(r.files.readLeft(DAY)).toEqual({ alpha: "sort", delta: "sort" });
    await r.runner.runAll("schedule");
    expect(r.opened.filter((id) => id !== "charlie")).toEqual(["alpha", "delta"]);
  });

  it("a yes on a day with nothing yet reads all of it", async () => {
    const b = bench({ room: 1 });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("refresh", undefined, true);
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });

  it("where a key is named nobody else is asked, also when the key can't be had", async () => {
    const b = bench();
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter, { block: block({ api_key: "env:GEMINI_API_KEY" }) });
    const without = new FrontPageRunner({ registry: r.registry, files: r.files, sorter: b.sorter, secrets: { resolve: async () => { throw new Error("no"); } }, block: () => block({ api_key: "env:GEMINI_API_KEY" }), now: () => AT, capture: (async (_d: unknown, _b: unknown, s: { id: string }) => ({ state: "ok", reason: null, capture: captureOf(s.id), woke: false })) as never });
    await without.runAll("refresh");
    expect(store.latestFrontPageRun("alpha", DAY)).toMatchObject({ state: "failed", reason: expect.stringContaining("key is not available") });
    expect(b.asked).toEqual([]);
  });
});

describe("sorting by itself once the program can again", () => {
  const LIMIT = { "claude-code": "2026-12-26T20:00:00Z" };
  const ended = (r: ReturnType<typeof run>) => expect.poll(() => r.runner.status.running || r.runner.status.queued).toBe(false);

  it("sorts what was read and left, from what was kept: no site is opened, and nothing is sorted twice", async () => {
    let n = 0;
    const b = bench({ room: 1, answer: () => (++n === 2 ? limit() : good()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(r.files.readLeft(DAY)).toEqual({ bravo: "sort", charlie: "sort", delta: "sort" });
    for (let i = 0; i < 3; i++) expect(await r.runner.tick()).toBe(false);
    expect(b.asked).toHaveLength(2);
    delete b.out["claude-code"];
    expect(await r.runner.tick()).toBe(true);
    await ended(r);
    expect(b.asked).toHaveLength(5);
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(r.files.readLeft(DAY)).toEqual({});
    for (const id of ["bravo", "charlie", "delta"]) expect(store.latestFrontPageRun(id, DAY)).toMatchObject({ state: "ok" });
    expect(r.events.filter((e) => e.type === "front_page.sorted_later").map((e) => e.msg)).toEqual([expect.stringContaining("bravo, charlie, delta")]);
    expect(await r.runner.tick()).toBe(false);
  });

  it("asks once more where an answer couldn't be used, and no oftener", async () => {
    let n = 0;
    let bad = 1;
    const b = bench({ room: 1, answer: () => (++n > 1 && bad-- > 0 ? good("no JSON at all") : good()) });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(store.latestFrontPageRun("bravo", DAY)).toMatchObject({ state: "failed", reason: expect.stringContaining("not JSON") });
    expect(r.files.readLeft(DAY)).toEqual({ bravo: "sort" });
    bad = 1;
    for (let i = 0; i < 4; i++) {
      await r.runner.tick();
      await ended(r);
    }
    expect(b.asked).toHaveLength(5);
    expect(r.files.readLeft(DAY)).toEqual({ bravo: "sort" });
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    await r.runner.runAll("refresh");
    expect(store.latestFrontPageRun("bravo", DAY)).toMatchObject({ state: "ok" });
    expect(r.files.readLeft(DAY)).toEqual({});
  });

  it("asks once for each return: a program that stops again isn't asked at every tick", async () => {
    let answer = () => limit();
    const b = bench({ room: 1, answer: () => answer() });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(b.asked).toHaveLength(1);
    expect(await r.runner.tick()).toBe(false);
    delete b.out["claude-code"];
    expect(await r.runner.tick()).toBe(true);
    await ended(r);
    expect(b.asked).toHaveLength(2);
    // It says it is ready and stopped all the same: that is no new return.
    delete b.out["claude-code"];
    for (let i = 0; i < 3; i++) expect(await r.runner.tick()).toBe(false);
    expect(b.asked).toHaveLength(2);
    Object.assign(b.out, LIMIT);
    expect(await r.runner.tick()).toBe(false);
    delete b.out["claude-code"];
    answer = () => good();
    expect(await r.runner.tick()).toBe(true);
    await ended(r);
    expect(r.files.readLeft(DAY)).toEqual({});
    expect(r.opened).toHaveLength(4);
  });

  it("goes on after a restart, takes another computer's site from what was kept, and opens none that was walled", async () => {
    const b = bench({ room: 1 });
    expect(b.sorter.agree(["claude-code"])).toBe(true);
    Object.assign(b.out, LIMIT);
    const over = { elsewhere: new Set(["p-delta"]), visits: true, walls: new Set(["charlie"]) };
    const r = run(b.sorter, over);
    await r.runner.runAll("schedule");
    expect([...r.opened].sort()).toEqual(["alpha", "bravo", "charlie", "delta"]);
    delete b.out["claude-code"];
    const later = run(b.again(), { ...over, opened: r.opened });
    expect(await later.runner.tick()).toBe(true);
    await ended(later);
    expect(r.opened).toHaveLength(4);
    expect(r.files.readLeft(DAY)).toEqual({});
    expect(store.latestFrontPageRun("delta", DAY)).toMatchObject({ state: "ok" });
    expect(store.latestFrontPageRun("charlie", DAY)).toMatchObject({ state: "walled" });
  });

  it("waits for the page's hour, and does nothing without the yes that stands", async () => {
    const b = bench({ room: 1 });
    expect(b.sorter.agree(["claude-code"])).toBe(true);
    Object.assign(b.out, LIMIT);
    let at = new Date("2026-12-26T08:00:00Z");
    const r = run(b.sorter, { at: () => at });
    await r.runner.runAll("schedule");
    expect(Object.keys(r.files.readLeft(DAY))).toHaveLength(4);
    delete b.out["claude-code"];
    expect(await r.runner.tick()).toBe(false);
    at = AT;
    const yes = readFileSync(b.file, "utf8");
    for (const answer of [() => b.sorter.withdraw(), () => b.sorter.showPlain()]) {
      answer();
      expect(await r.runner.tick()).toBe(false);
    }
    expect(b.asked).toEqual([]);
    // Agreed to with another model than the settings name now.
    writeFileSync(b.file, JSON.stringify({ programs: ["claude-code"], models: { "claude-code": "another" }, at: AT.toISOString() }));
    expect(await r.runner.tick()).toBe(false);
    expect(b.asked).toEqual([]);
    // With the yes as it was, the same tick sorts them.
    writeFileSync(b.file, yes);
    expect(await r.runner.tick()).toBe(true);
    await ended(r);
    expect(b.asked).toHaveLength(4);
    expect(r.opened).toHaveLength(4);
  });
});

describe("the headlines unsorted (contract program-seats §35)", () => {
  it("are read without any AI, now and each day, no site twice a day unasked, until a yes: then what was read is sorted", async () => {
    const b = bench({ room: 1 });
    let at = AT;
    const r = run(b.sorter, { at: () => at });
    expect(await r.runner.runAll("refresh", undefined, true)).toEqual({ started: false });
    b.sorter.showPlain();
    expect(b.sorter.status()).toMatchObject({ state: "ask", plain: true, reads: true, agreed: [] });
    expect([b.sorter.agreed(), b.sorter.able]).toEqual([false, false]);
    await r.runner.runAll("refresh", undefined, true);
    for (const why of ["schedule", "catch-up"] as const) await r.runner.runAll(why);
    await r.runner.runAll("refresh", undefined, true);
    expect(r.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(store.latestFrontPageRun("alpha", DAY)).toMatchObject({ state: "skipped", reason: "not sorted today: you asked for the headlines unsorted" });
    expect(r.events.filter((e) => e.type === "front_page.not_sorted")[0]).toMatchObject({ level: "info" });
    // The next day, also after a restart.
    at = new Date("2026-12-27T10:00:00Z");
    await run(b.again(), { at: () => at, opened: r.opened }).runner.runAll("schedule");
    expect(r.opened).toHaveLength(8);
    expect(b.asked).toEqual([]);
    await expect(b.sorter.call({ system: "s", user: "1", schema: {} })).rejects.toBeInstanceOf(NobodySorts);
    b.sorter.agree(["claude-code"]);
    expect(b.sorter.status()).toMatchObject({ state: "ready", plain: false });
    await r.runner.runAll("refresh", undefined, true);
    expect([r.opened.length, b.asked.length]).toEqual([8, 4]);
    expect(r.files.readOutput("2026-12-27", "delta")).not.toBeNull();
  });

  it("are newer after a Refresh: of one source at once, of the page first those not read yet, and then all of them again", async () => {
    const b = bench();
    b.sorter.showPlain();
    let at = AT;
    const walls = new Set<string>();
    let stop = true;
    const r: ReturnType<typeof run> = run(b.sorter, { at: () => at, walls, onOpen: (id) => void (id === "bravo" && stop && b.sorter.withdraw()) });
    await r.runner.runAll("schedule");
    stop = false;
    b.sorter.showPlain();
    at = new Date("2026-12-26T16:00:00Z");
    await r.runner.runAll("refresh", "alpha");
    expect(r.opened.splice(0)).toEqual(["alpha", "bravo", "alpha"]);
    // One that is tried and fails isn't waited for: the next Refresh is from the front all the same.
    walls.add("delta");
    await r.runner.runAll("refresh");
    expect(r.opened.splice(0)).toEqual(["charlie", "delta"]);
    at = new Date("2026-12-26T17:00:00Z");
    await r.runner.runAll("refresh");
    expect(r.opened.splice(0)).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(r.files.readCapture(DAY, "alpha")!.capturedAt).toBe(at.toISOString());
    // And nothing nobody asked for.
    await r.runner.runAll("schedule");
    expect(r.opened.filter((id) => id !== "delta")).toEqual([]);
    expect(b.asked).toEqual([]);
  });

  it("stay as they were read earlier that day where the new reading fails, and are sorted from that after a yes", async () => {
    const b = bench({ room: 1 });
    b.sorter.showPlain();
    let at = AT;
    const [walls, bare] = [new Set<string>(), new Set<string>()];
    const r = run(b.sorter, { at: () => at, walls, bare });
    await r.runner.runAll("schedule");
    walls.add("alpha");
    bare.add("bravo");
    at = new Date("2026-12-26T17:00:00Z");
    await r.runner.runAll("refresh");
    expect(store.latestFrontPageRun("alpha", DAY)).toMatchObject({ state: "walled" });
    expect(store.latestFrontPageRun("bravo", DAY)).toMatchObject({ state: "failed", reason: "no story links were found" });
    for (const id of ["alpha", "bravo"]) expect(plainOf({ files: r.files, store }, id, DAY, { kind: "yesterday" }), id).toMatchObject({ readAt: AT.toISOString(), links: [{ n: 1 }] });
    expect(r.files.readLeft(DAY)).toEqual({ alpha: "sort", bravo: "sort", charlie: "sort", delta: "sort" });
    b.sorter.agree(["claude-code"]);
    await r.runner.runAll("refresh", undefined, true);
    expect([r.opened.length, b.asked.length]).toEqual([8, 4]);
  });

  it("take the place of stories sorted earlier that day after a Refresh, which stay for the online copy, and are sorted after a yes", async () => {
    const b = bench({ room: 1 });
    b.sorter.agree(["claude-code"]);
    let at = AT;
    const r = run(b.sorter, { at: () => at });
    await r.runner.runAll("schedule");
    const sorted = r.files.readOutput(DAY, "alpha");
    b.sorter.showPlain();
    const own = () => plainOf({ files: r.files, store }, "alpha", DAY, { kind: "yesterday" });
    const online = () => frontPageSources({ files: r.files, store } as never, block(), DAY, { kind: "yesterday" })[0]!;
    // The press that chooses them opens nothing that is sorted.
    await r.runner.runAll("refresh", undefined, true);
    expect([r.opened.length, own()]).toEqual([4, null]);
    for (const hour of ["17", "18"]) {
      at = new Date(`2026-12-26T${hour}:00:00Z`);
      await r.runner.runAll("refresh");
      expect(own()).toMatchObject({ readAt: at.toISOString() });
      expect(online()).toMatchObject({ readAt: AT.toISOString(), outputDay: DAY });
    }
    expect(r.files.readOutput(DAY, "alpha")).toEqual(sorted);
    await r.runner.runAll("schedule");
    expect([r.opened.length, b.asked.length]).toEqual([12, 4]);
    at = new Date("2026-12-26T19:00:00Z");
    b.sorter.agree(["claude-code"]);
    await r.runner.runAll("refresh", undefined, true);
    expect([r.opened.length, b.asked.length, own()]).toEqual([12, 8, null]);
    expect(online()).toMatchObject({ readAt: "2026-12-26T18:00:00.000Z" });
  });

  it("a Refresh is no second visit of the day to another computer's site, and none to one that refuses this machine", async () => {
    const b = bench();
    b.sorter.showPlain();
    const sources = SOURCES.map((s) => (s.id === "charlie" ? { ...s, refuses_here: true } : s));
    const r = run(b.sorter, { block: block({ sources } as never), elsewhere: new Set(["p-delta"]), visits: true });
    for (const only of [undefined, undefined, "delta", "charlie"]) await r.runner.runAll("refresh", only);
    expect(r.opened).toEqual(["alpha", "bravo", "delta", "alpha", "bravo"]);
    expect(plainOf({ files: r.files, store }, "delta", DAY, { kind: "yesterday" })).not.toBeNull();
  });

  it("a yes whose program is at its limit opens nothing again that was read today, at a Refresh either", async () => {
    const b = bench({ room: 1, answer: () => limit("2026-12-26T21:00:00Z") });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    await r.runner.runAll("schedule");
    expect(r.opened).toHaveLength(4);
    await r.runner.runAll("refresh");
    await r.runner.runAll("schedule");
    expect(r.opened).toHaveLength(4);
  });

  it("stop ends the reading, also in the middle of a run", async () => {
    const b = bench();
    b.sorter.showPlain();
    const r = run(b.sorter, { onOpen: (id) => void (id === "bravo" && b.sorter.withdraw()) });
    await r.runner.runAll("refresh", undefined, true);
    expect(r.opened).toEqual(["alpha", "bravo"]);
    expect(b.sorter.status()).toMatchObject({ plain: false, reads: false });
    expect(await r.runner.runAll("schedule")).toEqual({ started: false });
  });

  it("a yes given while they are being read sorts the rest, and then those read before it, no site opened twice", async () => {
    const b = bench({ room: 1 });
    b.sorter.showPlain();
    const started: Promise<unknown>[] = [];
    const r: ReturnType<typeof run> = run(b.sorter, { onOpen: (id) => {
      if (id !== "bravo") return;
      b.sorter.agree(["claude-code"]);
      started.push(r.runner.runAll("refresh", undefined, true));
    } });
    await r.runner.runAll("schedule");
    expect(await started[0]).toEqual({ started: false });
    await expect.poll(() => SOURCES.map(({ id }) => store.latestFrontPageRun(id, DAY)?.state)).toEqual(["ok", "ok", "ok", "ok"]);
    await expect.poll(() => r.runner.status.running).toBe(false);
    expect([r.opened.length, b.asked.length]).toEqual([4, 4]);
  });

  it("take back a yes given before: nothing goes to a program that is signed in again later", async () => {
    const b = bench();
    b.sorter.agree(["claude-code"]);
    b.sorter.showPlain();
    expect(b.sorter.status()).toMatchObject({ state: "ask", agreed: [], plain: true });
    await run(b.sorter).runner.runAll("schedule");
    expect(b.asked).toEqual([]);
  });

  it("are kept beside the yes: a file from before is still a yes, and one written now is none to a version from before", () => {
    const b = bench();
    writeFileSync(b.file, JSON.stringify({ programs: ["claude-code"], models: { "claude-code": "claude-haiku-5-5" }, at: AT.toISOString() }));
    expect(b.sorter.status()).toMatchObject({ state: "ready", plain: false, reads: true });
    b.sorter.showPlain();
    // What that version reads of it: a list of programs with nothing in it, which is no yes; it never looks at `plain`.
    expect(JSON.parse(readFileSync(b.file, "utf8"))).toEqual({ programs: [], models: {}, plain: true, at: AT.toISOString() });
    // A yes that version writes drops the field, and stands.
    writeFileSync(b.file, JSON.stringify({ programs: ["claude-code"], at: AT.toISOString() }));
    expect(b.sorter.status()).toMatchObject({ state: "ready", plain: false });
    b.sorter.agree(["claude-code"]);
    expect(JSON.parse(readFileSync(b.file, "utf8"))).not.toHaveProperty("plain");
    // Whatever else stands in the file, a yes in it goes before the wish, and an odd file is neither.
    for (const odd of ["null", "[]", '{"plain":"yes"}', "{"]) {
      writeFileSync(b.file, odd);
      expect(b.sorter.status(), odd).toMatchObject({ state: "ask", plain: false, reads: false });
    }
  });

  it("go through the name the pages know the sorter by, with the models a yes names", () => {
    const b = bench();
    const by = sorterBy(() => b.sorter);
    by.showPlain();
    expect([by.plain, by.reads]).toEqual([true, true]);
    expect(by.agree(["claude-code"], { "claude-code": "claude-older" })).toBe(false);
    expect(by.agree(["claude-code"], { "claude-code": "claude-haiku-5-5" })).toBe(true);
    expect([by.plain, by.reads]).toEqual([false, true]);
  });

  it("another computer isn't asked to read, and sort, a page for them", async () => {
    const b = bench();
    b.sorter.showPlain();
    const asks: string[] = [];
    const r = run(b.sorter, { elsewhere: new Set(["p-delta"]), visits: true });
    const runner = new FrontPageRunner({
      registry: r.registry, files: r.files, sorter: b.sorter, secrets: { resolve: async () => "zz" }, block: () => block(), now: () => AT, identityBlocked: (p) => p === "p-delta", standbyRead: () => ({ kind: "wait", why: "in use", until: null }),
      pair: { enabled: () => true, ensure: async (_p: string, _d: string, s: { id: string }) => (asks.push(s.id), { kind: "open", queued: false }), state: async () => ({ kind: "none" }), release: async () => "won" } as never,
      capture: (async (_d: unknown, _b: unknown, s: { id: string }, day: string) => (r.files.writeCapture(day, captureOf(s.id, day)), { state: "ok", reason: null, capture: captureOf(s.id, day), woke: false })) as never,
    });
    await runner.runAll("schedule");
    expect(asks).toEqual([]);
    b.sorter.agree(["claude-code"]);
    await runner.runAll("schedule");
    expect(asks).toEqual(["delta"]);
  });
});

describe("the page across the sources", () => {
  it("is never made from sources that weren't sorted", async () => {
    const b = bench();
    const r = run(b.sorter);
    const editor = new OnePageEditor({ registry: r.registry, files: r.files, sorter: b.sorter, secrets: { resolve: async () => "zz" }, block: () => block(), order: () => [], now: () => AT });
    b.sorter.showPlain();
    await r.runner.runAll("schedule");
    expect([editor.due(false), await editor.build("after a run")]).toEqual([false, false]);
    b.sorter.agree(["claude-code"]);
    // Asked for by hand: there is nothing in the pool, and nothing is sent.
    expect([editor.due(false), await editor.build("refresh")]).toEqual([false, false]);
    expect(b.asked).toEqual([]);
  });

  it("waits for the yes, and after a limit is made from what is there once a program can again", async () => {
    let spent = true;
    const page = JSON.stringify({ splash: [{ k: 1, headline: "BRIDGE OPENS", event: "bridge", why: "" }], picks: [] });
    const b = bench({ answer: () => (spent ? limit("2026-12-26T21:00:00Z") : good(page)) });
    const r = run(b.sorter);
    r.files.writeOutput(DAY, { ...JSON.parse(ANSWER), source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", links: captureOf("alpha").links });
    const editor = new OnePageEditor({ registry: r.registry, files: r.files, sorter: b.sorter, secrets: { resolve: async () => "zz" }, block: () => block(), order: () => [], now: () => AT });
    expect(editor.due(false)).toBe(false);
    b.sorter.agree(["claude-code"]);
    expect(await editor.build("after a run")).toBe(false);
    expect(b.asked).toHaveLength(1);
    expect(editor.due(false)).toBe(false);
    spent = false;
    delete b.out["claude-code"];
    expect(editor.due(false)).toBe(true);
    await expect.poll(() => r.files.readOnePage(DAY)).toMatchObject({ model: "claude-haiku-5-5", splash: [{}] });
  });
});

describe("the routes", () => {
  function app(sorter: Sorter, front: FrontPageConfig, started: string[], runner?: FrontPageRunner) {
    type Handler = (request: unknown, reply: unknown) => unknown;
    const routes = new Map<string, Handler>();
    const files = new FrontPageFiles(join(root, "front"));
    const deps = { runner: runner ?? { status: { running: false, sources: [] }, runAll: async (why: string, _only?: string, goesOn = false) => (started.push(goesOn ? `${why}, what is missing` : why), { started: true }) }, files, store, block: () => front, sorter, turnsADay: () => 5, now: () => AT };
    registerPagesRoutes({ get: (p: string, h: Handler) => routes.set(`GET ${p}`, h), post: (p: string, h: Handler) => routes.set(`POST ${p}`, h), put: (p: string, h: Handler) => routes.set(`PUT ${p}`, h) } as never, { list: () => [], page: () => deps as never });
    return async (method: string, path: string, body?: unknown, query: Record<string, string> = {}) => {
      const said = { code: 200, body: undefined as unknown };
      const reply = { code: (n: number) => ((said.code = n), reply), send: (b: unknown) => ((said.body = b), reply), header: () => reply };
      await routes.get(`${method} /api/pages/:page${path}`)!({ params: { page: "front" }, query, headers: {}, body, url: `/api/pages/front${path}` }, reply);
      return said as { code: number; body: Record<string, unknown> };
    };
  }

  it("keep a source's older stories up while it is being sorted, and its own headlines where those were shown already", async () => {
    let seen: Record<string, unknown> = {};
    let look = async () => {};
    let answer = () => limit();
    const b = bench({ room: 1, answer: () => answer(), wait: () => look() });
    b.sorter.agree(["claude-code"]);
    const r = run(b.sorter);
    const call = app(b.sorter, block(), [], r.runner);
    const shown = async () => Object.fromEntries(((await call("GET", "")).body["sources"] as { id: string; plain?: unknown }[]).map((s) => [s.id, s.plain !== undefined]));
    look = async () => void (seen = await shown());
    await r.runner.runAll("schedule");
    expect(seen).toEqual({ alpha: false, bravo: false, charlie: false, delta: false });
    expect(await shown()).toEqual({ alpha: true, bravo: true, charlie: true, delta: true });
    delete b.out["claude-code"];
    answer = () => good();
    look = async () => void (seen = b.asked.length === 1 ? await shown() : seen);
    await r.runner.runAll("kept");
    // Alpha was being sorted then, and showed them before.
    expect(seen).toEqual({ alpha: true, bravo: true, charlie: true, delta: true });
    expect(await shown()).toEqual({ alpha: false, bravo: false, charlie: false, delta: false });
  });

  it("tell a page with no key who would sort and take its yes, which begins the first run", async () => {
    const b = bench();
    const started: string[] = [];
    const call = app(b.sorter, block(), started);
    expect((await call("GET", "")).body["sorter"]).toMatchObject({ state: "ask", turns: 5, turns_most: 10, programs: [{ name: "Claude Code", company: "Anthropic", model: "claude-haiku-5-5" }] });
    expect(await call("POST", "/refresh")).toMatchObject({ code: 409, body: { error: "nobody_sorts" } });
    for (const wrong of [undefined, {}, { programs: [] }, { programs: [1] }]) expect((await call("POST", "/sorter", wrong)).code).toBe(400);
    expect((await call("POST", "/sorter", { programs: ["codex"] })).code).toBe(409);
    expect((await call("POST", "/sorter", { programs: ["claude-code"], models: ["claude-haiku-5-5"] })).code).toBe(400);
    expect((await call("POST", "/sorter", { programs: ["claude-code"], models: { "claude-code": "claude-older" } })).code).toBe(409);
    expect(started).toEqual([]);
    expect(await call("POST", "/sorter", { programs: ["claude-code"], models: { "claude-code": "claude-haiku-5-5" } })).toMatchObject({ code: 202, body: { started: true } });
    expect(started).toEqual(["refresh, what is missing"]);
    expect((await call("GET", "")).body["sorter"]).toMatchObject({ state: "ready", next: null });
    expect(await call("POST", "/sorter", { stop: true })).toMatchObject({ code: 200, body: { stopped: true } });
    expect((await call("GET", "")).body["sorter"]).toMatchObject({ state: "ask" });
    expect(started).toEqual(["refresh, what is missing"]);
  });

  it("take the other answer too: the headlines unsorted, read at once and again at a Refresh", async () => {
    const b = bench();
    const started: string[] = [];
    const call = app(b.sorter, block(), started);
    expect((await call("GET", "")).body["sorter"]).toMatchObject({ state: "ask", plain: false, reads: false });
    expect(await call("POST", "/sorter", { plain: true })).toMatchObject({ code: 202, body: { started: true } });
    expect(started).toEqual(["refresh, what is missing"]);
    expect((await call("GET", "")).body["sorter"]).toMatchObject({ state: "ask", plain: true, reads: true });
    const files = new FrontPageFiles(join(root, "front"));
    for (const { id } of SOURCES) files.writeCapture(DAY, captureOf(id));
    expect([(await call("POST", "/refresh")).code, (await call("POST", "/refresh", { source: "alpha" })).code]).toEqual([202, 202]);
    expect(started).toEqual(["refresh, what is missing", "refresh", "refresh"]);
    expect(await call("POST", "/sorter", { stop: true })).toMatchObject({ code: 200, body: { stopped: true } });
    expect(await call("POST", "/refresh")).toMatchObject({ code: 409, body: { error: "nobody_sorts" } });
  });

  it("carry an unsorted source's own headlines in the page's order, each address once, with what is new and when it was read", async () => {
    const call = app(bench().sorter, block(), []);
    const files = new FrontPageFiles(join(root, "front"));
    const link = (n: number, path: string, text: string) => ({ n, url: `https://alpha.example.test/${path}`, text });
    const read = (day: string, links: ReturnType<typeof link>[]) => {
      files.writeCapture(day, { ...captureOf("alpha", day), links });
      store.indexFrontPageCapture(day, "alpha", links, `${day}T09:00:00.000Z`);
    };
    read("2026-12-25", [link(1, "a", "A"), link(2, "b", "B")]);
    files.writeOutput("2026-12-25", { ...JSON.parse(ANSWER), narrative: { paragraphs: [] }, source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", links: [link(1, "a", "A")] });
    read(DAY, [link(1, "c", " "), link(2, "c", "C, in words"), link(3, "a", "A"), link(4, "c", "C again"), link(5, "d", "D")]);
    const sourcesOf = async (day?: string) => {
      const body = (await call("GET", "", undefined, day ? { day } : {})).body as { sources: { id: string; outputDay: string | null; plain?: unknown }[] };
      return body.sources.find((s) => s.id === "alpha")!;
    };
    const today = await sourcesOf();
    expect(today).toMatchObject({ outputDay: "2026-12-25" });
    expect(today.plain).toEqual({
      readAt: `${DAY}T09:00:00.000Z`,
      referenceAt: "2026-12-25T09:00:00.000Z",
      links: [{ ...link(2, "c", "C, in words"), fresh: true }, { ...link(3, "a", "A"), fresh: false }, { ...link(5, "d", "D"), fresh: true }],
    });
    // Sorted that day: only the stories.
    expect(await sourcesOf("2026-12-25")).not.toHaveProperty("plain");
    // What the online copy is made from has none of it.
    expect(frontPageSources({ files, store } as never, block(), DAY, { kind: "yesterday" }).some((s) => "plain" in s)).toBe(false);
    files.writeOutput(DAY, { ...JSON.parse(ANSWER), narrative: { paragraphs: [] }, source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", links: [link(1, "c", "C")] });
    expect(await sourcesOf()).not.toHaveProperty("plain");
    // An earlier day has them while its capture is kept, and one whose capture is gone doesn't.
    read("2026-12-24", [link(1, "z", "Z")]);
    expect((await sourcesOf("2026-12-24")).plain).toMatchObject({ referenceAt: null, links: [{ text: "Z", fresh: null }] });
    files.prune(DAY, 1);
    expect(await sourcesOf("2026-12-24")).not.toHaveProperty("plain");
  });

  it("carry them on a page with a key whose model failed as well, and take no answer about them there", async () => {
    const call = app(bench().sorter, block({ api_key: "env:GEMINI_API_KEY" }), []);
    new FrontPageFiles(join(root, "front")).writeCapture(DAY, captureOf("bravo"));
    const id = store.startFrontPageRun("bravo", DAY, AT.toISOString(), "m", null);
    store.finishFrontPageRun(id, { state: "failed", reason: "model: the model answered HTTP 500", woke: false, finished_at: AT.toISOString() });
    const { sources } = (await call("GET", "")).body as { sources: { id: string; state: string; plain?: { links: unknown[] } }[] };
    expect(sources.find((s) => s.id === "bravo")).toMatchObject({ state: "failed", plain: { links: [{ text: "A bridge opens in bravo" }] } });
    expect((await call("POST", "/sorter", { plain: true })).code).toBe(404);
  });

  it("say nothing of it to a page with a key", async () => {
    const call = app(bench().sorter, block({ api_key: "env:GEMINI_API_KEY" }), []);
    expect((await call("GET", "")).body).not.toHaveProperty("sorter");
    expect((await call("POST", "/sorter", { programs: ["claude-code"] })).code).toBe(404);
    expect((await call("POST", "/refresh")).code).toBe(202);
  });
});

describe("scripts/sort-check.mjs, by which a model of ours is chosen", () => {
  it("counts what was found and what was made up", async () => {
    const { judge, madeUpPage } = (await import("../scripts/sort-check.mjs" as string)) as { judge: (raw: unknown, page: unknown) => { passes: boolean; found: number; madeUp: string[]; form: boolean }; madeUpPage: () => { capture: Capture; stories: Set<number> } };
    const page = madeUpPage();
    expect(page.stories.size).toBe(50);
    expect(page.capture.links.length).toBe(58);
    const all = [...page.stories].map((n) => ({ n, line: "" }));
    const shape = { drudge: { splash: [], rows: [], singles: [] }, narrative: { paragraphs: [] } };
    expect(judge({ articles: all, ...shape }, page)).toMatchObject({ passes: true, found: 50, madeUp: [] });
    expect(judge({ articles: all.slice(5), ...shape }, page)).toMatchObject({ passes: true, found: 45 });
    expect(judge({ articles: all.slice(6), ...shape }, page).passes).toBe(false);
    const other = page.capture.links.find((link) => !page.stories.has(link.n))!.n;
    for (const n of [999, other]) expect(judge({ articles: [...all, { n }], ...shape }, page)).toMatchObject({ passes: false, madeUp: [expect.any(String)] });
    expect(judge({ articles: all }, page)).toMatchObject({ passes: false, form: false });
    expect(judge(null, page).passes).toBe(false);
  });

  it("runs through to the end with a stand-in, and says how an answer that can't be read began and ended", () => {
    const line = (text: string) => JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text } });
    const ends = JSON.stringify({ type: "turn.completed", usage: { input_tokens: 900, cached_input_tokens: 0, output_tokens: 70 } });
    const fake = makeFake("fake-codex");
    writeFileSync(join(fake.dir, "help.txt"), ["  -c, --config <K>", "      --disable <F>", "  -s, --sandbox <M>", "      --ignore-user-config", "      --output-schema <FILE>", ""].join("\n"));
    writeFileSync(join(root, "models_cache.json"), JSON.stringify({ client_version: "1", models: [{ slug: "gpt-6-luna", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] }));
    const check = (text: string, model = "gpt-6-luna") => {
      fake.scenario({ lines: [line(text), ends] });
      const run = spawnSync("node", ["scripts/sort-check.mjs", "codex", model, "--yes", "--binary", fake.bin], { env: scriptEnv({ HOME: root, CODEX_HOME: root }), encoding: "utf8", timeout: 60_000 });
      return { code: run.status, said: JSON.parse(run.stdout) as Record<string, unknown> };
    };
    expect(check(ANSWER)).toMatchObject({ code: 1, said: { passes: false, found: 0, madeUp: ["not a story: Subscribe for 1 a week"], form: true } });
    expect(check(`Here they are. ${"x".repeat(300)} That's all.`)).toMatchObject({ code: 1, said: { passes: false, why: "the model's answer was not JSON", wrote: { unreadable: true, characters: 327, begins: expect.stringMatching(/^Here they are/), ends: expect.stringMatching(/That's all\.$/), usage: { outputTokens: 70 } } } });
    // One its list doesn't hold is said before anything starts.
    const runs = fake.runs();
    expect(check(ANSWER, "gpt-made-up")).toMatchObject({ code: 1, said: { passes: false, why: expect.stringContaining("doesn't offer gpt-made-up") } });
    expect(fake.runs()).toBe(runs);
  }, 120_000);
});
