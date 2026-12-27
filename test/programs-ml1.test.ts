/**
 * Card ML1 (contract program-seats §30): a level follows its line. The catalog resolves each configured level to the newest version of its line that the program lists with the effort,
 * that every living machine lists, that is not refused and not over twice the price; the row says `movedFrom` and `newer`, the events say it once, and a refusal is remembered.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { antigravityParser } from "../src/programs/antigravity.ts";
import { CATALOG_TTL_MS, PEER_LISTS_TTL_MS, ProgramService, refusalKind } from "../src/programs/service.ts";
import { listedFromCatalog, peerLists } from "../src/programs/peer-lists.ts";
import type { PeerList } from "../src/programs/lines.ts";
import { NOUS_INFERENCE_BASE } from "../src/programs/hermes.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

const slug = (id: string, efforts = ["low", "medium", "high"]) => ({ slug: id, display_name: id, visibility: "list", supported_reasoning_levels: efforts.map((effort) => ({ effort })) });
const codexCache = (home: string, ids: string[], version = "0.180.0", efforts?: string[]) => {
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "models_cache.json"), JSON.stringify({ client_version: version, models: ids.map((id) => slug(id, efforts)) }));
};
const LEVELS = `  surfaces:\n    codex:\n      levels:\n        "4": { model: gpt-6.2-astra, effort: high }\n        "5": { model: gpt-6.2-sol, effort: high }\n`;

function build(opts: { executable?: boolean; programs?: string; peers?: (surface: string) => Promise<readonly PeerList[] | null>; version?: () => Promise<string | null>; store?: Store; home?: string } = {}) {
  const home = opts.home ?? mkdtempSync(join(tmpdir(), "ml1-"));
  if (!opts.home) made.push(home);
  const store = opts.store ?? new Store(":memory:");
  const events: { level: string; type: string; msg: string }[] = [];
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${opts.programs ?? LEVELS}`).programs;
  let at = Date.parse("2026-12-24T12:00:00Z");
  const svc = new ProgramService({
    config: () => config,
    store,
    root: join(home, "program-work"),
    env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }),
    home,
    record: (e: { level: string; type: string; msg: string }) => events.push(e),
    now: () => new Date(at),
    ...(opts.peers ? { peerCatalogs: opts.peers as never } : {}),
    ...(opts.version ? { version: opts.version } : {}),
    ...(opts.executable ? { executable: () => true } : {}),
  } as never);
  return { svc, store, home, events, advance: (ms: number) => void (at += ms), settle: () => new Promise((done) => setTimeout(done, 20)) };
}
const rowOf = (h: ReturnType<typeof build>, n: string, surface: "codex" | "hermes" | "opencode" | "claude-code" = "codex") => h.svc.catalog(surface)!.levels[n]!;

describe("a level follows its line on codex (card ML1)", () => {
  it("runs a level on the newest version of its line the cache lists, with movedFrom, and adds that model to the catalog; the configured model is the floor", () => {
    const h = build();
    codexCache(h.home, ["gpt-6.1-astra", "gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    const doc = h.svc.catalog("codex")!;
    expect(doc.levels["4"]).toMatchObject({ model: "gpt-6.3-astra", effort: "high", movedFrom: "gpt-6.2-astra", provider: "openai" });
    // Already the newest of its line: no move, no flag.
    expect(doc.levels["5"]).toEqual({ model: "gpt-6.2-sol", effort: "high", provider: "openai" });
    expect(doc.models.map((m) => m.id)).toContain("gpt-6.3-astra");
    expect(doc).toMatchObject({ programVersion: "0.180.0", listBy: "program" });
    expect(doc.listReadAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("says a move once, not at every build, and says it again if the level moves again", () => {
    const h = build();
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    h.svc.catalog("codex");
    h.advance(CATALOG_TTL_MS + 1);
    h.svc.catalog("codex");
    expect(h.events.filter((e) => e.type === "level.moved")).toHaveLength(1);
    expect(h.events.find((e) => e.type === "level.moved")!.msg).toContain("gpt-6.3-astra");
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.4-astra", "gpt-6.2-sol"]);
    h.advance(CATALOG_TTL_MS + 1);
    expect(rowOf(h, "4").model).toBe("gpt-6.4-astra");
    expect(h.events.filter((e) => e.type === "level.moved")).toHaveLength(2);
  });

  it("holds a newer version back where the level's effort is not listed on it, flagged `effort`, and says it once", () => {
    const h = build();
    mkdirSync(join(h.home, ".codex"), { recursive: true });
    writeFileSync(join(h.home, ".codex", "models_cache.json"), JSON.stringify({ client_version: "0.180.0", models: [slug("gpt-6.2-astra"), slug("gpt-6.3-astra", ["low", "medium"]), slug("gpt-6.2-sol")] }));
    expect(rowOf(h, "4")).toEqual({ model: "gpt-6.2-astra", effort: "high", provider: "openai", newer: { model: "gpt-6.3-astra", why: "effort" } });
    h.advance(CATALOG_TTL_MS + 1);
    h.svc.catalog("codex");
    expect(h.events.filter((e) => e.type === "level.held_back")).toHaveLength(1);
  });

  it("moves nothing before the other machines' lists have been read, and then only to what every living machine lists", async () => {
    let release!: (lists: readonly PeerList[] | null) => void;
    const h = build({ peers: () => new Promise((resolve) => (release = resolve)) });
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    // Not read yet: the floor.
    expect(rowOf(h, "4")).toEqual({ model: "gpt-6.2-astra", effort: "high", provider: "openai" });
    release([{ models: [{ id: "gpt-6.2-astra", efforts: ["high"] }] }]);
    await h.settle();
    // The other machine lists only 6.2: the level stays, flagged, and the build is not kept from before.
    expect(rowOf(h, "4")).toEqual({ model: "gpt-6.2-astra", effort: "high", provider: "openai", newer: { model: "gpt-6.3-astra", why: "not_on_every_node" } });
  });

  it("moves when the other machine lists the newer version with the effort, and comes back only at the next build after the machine is gone", async () => {
    let lists: readonly PeerList[] | null = [{ models: [{ id: "gpt-6.2-astra", efforts: ["high"] }, { id: "gpt-6.3-astra", efforts: ["high"] }] }];
    const h = build({ peers: async () => lists });
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    h.svc.catalog("codex");
    await h.settle();
    expect(rowOf(h, "4").model).toBe("gpt-6.3-astra");
    // The machine goes (no living peer): this machine's list decides, nothing changes.
    lists = [];
    h.advance(PEER_LISTS_TTL_MS + 1);
    h.svc.catalog("codex");
    await h.settle();
    expect(rowOf(h, "4").model).toBe("gpt-6.3-astra");
    // A peer that comes back with an older list: the level moves back only at a later build, never in the cached one.
    lists = [{ models: [{ id: "gpt-6.2-astra", efforts: ["high"] }] }];
    h.advance(PEER_LISTS_TTL_MS + 1);
    const cached = h.svc.catalog("codex")!;
    expect(cached.levels["4"]!.model).toBe("gpt-6.3-astra");
    await h.settle();
    expect(rowOf(h, "4")).toMatchObject({ model: "gpt-6.2-astra", newer: { model: "gpt-6.3-astra", why: "not_on_every_node" } });
  });

  it("keeps what it had when another machine's list cannot be read, and moves nothing while it never was", async () => {
    let fail = true;
    const h = build({ peers: async () => (fail ? null : []) });
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    h.svc.catalog("codex");
    await h.settle();
    h.advance(CATALOG_TTL_MS + 1);
    expect(rowOf(h, "4").model).toBe("gpt-6.2-astra");
    await h.settle();
    fail = false;
    h.advance(PEER_LISTS_TTL_MS + 1);
    h.svc.catalog("codex");
    await h.settle();
    expect(rowOf(h, "4").model).toBe("gpt-6.3-astra");
  });

  it("goes back to the version before for a model refused as unknown or not on the plan, remembers it across a restart for that version of the program, and flags it", () => {
    const store = new Store(":memory:");
    const h = build({ store });
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    expect(rowOf(h, "4").model).toBe("gpt-6.3-astra");
    const request = { surface: "codex", model: "gpt-6.3-astra" } as ProgramRequest;
    const refusal = (detail: string): TurnResult => ({ ok: false, error: "unavailable", kind: "crash", detail, trace: [], by: null }) as TurnResult;
    h.svc.noteRefusal(request, refusal("The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."));
    expect(rowOf(h, "4")).toEqual({ model: "gpt-6.2-astra", effort: "high", provider: "openai", newer: { model: "gpt-6.3-astra", why: "refused" } });
    expect(h.events.filter((e) => e.type === "level.held_back")).toHaveLength(1);
    // A restart: a new service on the same store, the same program version.
    const again = build({ store, home: h.home });
    expect(rowOf(again, "4").model).toBe("gpt-6.2-astra");
    // An update of the program (another version) may know the model: the refusal does not count.
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"], "0.181.0");
    const updated = build({ store, home: h.home });
    expect(rowOf(updated, "4").model).toBe("gpt-6.3-astra");
    expect(store.levelRefused("codex", "0.180.0")).toEqual([expect.objectContaining({ model: "gpt-6.3-astra", reason: "not_on_plan" })]);
    expect(store.levelRefused("codex", "0.181.0")).toEqual([]);
  });

  it("remembers no refusal for a limit or a network failure, nor for a model the owner named himself, nor a model no level moved to", () => {
    const store = new Store(":memory:");
    const h = build({ store });
    codexCache(h.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.2-sol"]);
    h.svc.catalog("codex");
    const fail = (kind: "allowance" | "crash" | "busy" | "unavailable", detail: string): TurnResult => ({ ok: false, error: "unavailable", kind, detail, trace: [], by: null }) as TurnResult;
    h.svc.noteRefusal({ surface: "codex", model: "gpt-6.3-astra" } as ProgramRequest, fail("allowance", "the plan's allowance is out; this model is not available until later"));
    h.svc.noteRefusal({ surface: "codex", model: "gpt-6.3-astra" } as ProgramRequest, fail("crash", "network error: ECONNRESET while reading the model list"));
    h.svc.noteRefusal({ surface: "codex", model: "gpt-6.3-astra" } as ProgramRequest, { ok: false, error: "failed", detail: "the turn ran out of time", trace: [], by: null } as unknown as TurnResult);
    h.svc.noteRefusal({ surface: "codex", model: "gpt-6.2-sol" } as ProgramRequest, fail("unavailable", "unknown model gpt-6.2-sol"));
    h.svc.noteRefusal({ surface: "codex", model: "gpt-9" } as ProgramRequest, fail("unavailable", "unknown model gpt-9"));
    h.svc.noteRefusal({ surface: "codex" } as ProgramRequest, fail("unavailable", "unknown model"));
    expect(store.levelRefused("codex", null)).toEqual([]);
    expect(rowOf(h, "4").model).toBe("gpt-6.3-astra");
  });

  it("reads the installed program's own version where the daemon is given the means (never a turn), and keeps it unknown otherwise", async () => {
    const h = build({ version: async () => "2.1.314", executable: true });
    h.svc.catalog("claude-code");
    await h.settle();
    h.advance(CATALOG_TTL_MS + 1);
    expect(h.svc.catalog("claude-code")!).toMatchObject({ programVersion: "2.1.314" });
    const none = build();
    expect(none.svc.catalog("claude-code")).not.toHaveProperty("programVersion");
  });
});

describe("a table of ours is said to be one (card ML1)", () => {
  it("flags claude-code's list as typed by hand, and moves nothing in it past what it lists", () => {
    const h = build({ programs: `  surfaces:\n    claude-code:\n      levels:\n        "2": { model: claude-opus-5-5, effort: high }\n` });
    const doc = h.svc.catalog("claude-code")!;
    expect(doc.listBy).toBe("typed");
    expect(doc).not.toHaveProperty("listReadAt");
    expect(doc.levels["2"]).toEqual({ model: "claude-opus-5-5", effort: "high", provider: "anthropic" });
  });

  it("flags antigravity as typed until its own session has listed its models, then takes that list with the efforts of the table where it has them", () => {
    const h = build({ executable: true, programs: `  surfaces:\n    antigravity:\n      enabled: true\n      levels:\n        "3": { model: claude-opus-5-5, effort: high }\n` });
    expect(h.svc.catalog("antigravity")!.listBy).toBe("typed");
    const parser = antigravityParser({ tools: [], folder: "/work" }, "", { look: true });
    for (const line of parser.start!()) void line;
    parser.feed(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentInfo: { version: "1.5.25" } } }));
    parser.feed(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s1", models: { currentModelId: "gemini-4-neon-high", availableModels: [{ modelId: "claude-opus-5-5" }, { modelId: "claude-opus-5-6" }, { modelId: "bad id with spaces" }] } } }));
    expect(parser.state().available).toEqual(["claude-opus-5-5", "claude-opus-5-6"]);
  });
});

describe("hermes and opencode lists (card ML1)", () => {
  const row = (prompt: string, completion: string) => ({ pricing: { prompt, completion }, name: "x" });
  const hermesHome = (home: string, at: number, models: Record<string, { pricing: { prompt: string; completion: string } }>, caps: Record<string, string[]> = {}) => {
    mkdirSync(join(home, "hermes-home", "cache"), { recursive: true });
    writeFileSync(join(home, "hermes-home", "cache", "endpoint_model_metadata.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { at, models } }));
    writeFileSync(join(home, "hermes-home", "cache", "reasoning_caps.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { ts: at, caps: Object.fromEntries(Object.entries(caps).map(([id, supported_efforts]) => [id, { supported_efforts }])) } }));
  };
  const HERMES = `  surfaces:\n    hermes:\n      enabled: true\n      models:\n        - { id: z-ai/glm-5.3, efforts: [low, high] }\n      levels:\n        "3": { model: z-ai/glm-5.3, effort: high }\n`;

  it("moves a hermes level to the newest plain version in hermes's own cache, with the efforts the cache lists, and says how old the list is", () => {
    const h = build({ programs: HERMES });
    hermesHome(h.home, 1797507829, { "z-ai/glm-5.3": row("0.00000091", "0.00000286"), "z-ai/glm-5.4": row("0.0000014", "0.0000044"), "z-ai/glm-5.4:batch": row("0.0000007", "0.0000022"), "z-ai/glm-5.3-prime": row("0.000001", "0.000003") }, { "z-ai/glm-5.4": ["low", "high", "max"], "z-ai/glm-5.3": ["low", "high"] });
    const doc = h.svc.catalog("hermes")!;
    expect(doc.levels["3"]).toMatchObject({ model: "z-ai/glm-5.4", movedFrom: "z-ai/glm-5.3", effort: "high" });
    expect(doc.models.find((m) => m.id === "z-ai/glm-5.4")!.efforts).toEqual(["low", "high", "max"]);
    expect(doc.listBy).toBe("program");
    expect(doc.listReadAt).toBe(new Date(1797507829 * 1000).toISOString());
  });

  it("does not take a newer version above twice the old one's price, flagged `price`", () => {
    const h = build({ programs: HERMES });
    hermesHome(h.home, 1797507829, { "z-ai/glm-5.3": row("0.00000091", "0.00000286"), "z-ai/glm-5.4": row("0.000004", "0.000012") }, { "z-ai/glm-5.4": ["low", "high"] });
    expect(h.svc.catalog("hermes")!.levels["3"]).toMatchObject({ model: "z-ai/glm-5.3", newer: { model: "z-ai/glm-5.4", why: "price" } });
    expect(h.svc.catalog("hermes")!.levels["3"]).not.toHaveProperty("movedFrom");
  });

  it("holds a newer hermes model the cache lists no efforts for, flagged `effort`", () => {
    const h = build({ programs: HERMES });
    hermesHome(h.home, 1797507829, { "z-ai/glm-5.3": row("0.00000091", "0.00000286"), "z-ai/glm-5.4": row("0.0000014", "0.0000044") });
    expect(h.svc.catalog("hermes")!.levels["3"]).toMatchObject({ model: "z-ai/glm-5.3", newer: { model: "z-ai/glm-5.4", why: "effort" } });
  });

  it("moves an opencode level by the plan provider's own models in opencode's cache, never another provider's", () => {
    const programs = `  surfaces:\n    opencode:\n      enabled: true\n      models:\n        - { id: opencode-go/glm-5.3, efforts: [low, high] }\n      levels:\n        "2": { model: opencode-go/glm-5.3, effort: high }\n`;
    const h = build({ programs });
    mkdirSync(join(h.home, ".cache", "opencode"), { recursive: true });
    const m = (id: string, values: string[], input: number, output: number) => [id, { id, reasoning: true, reasoning_options: [{ type: "effort", values }], cost: { input, output } }];
    writeFileSync(join(h.home, ".cache", "opencode", "models.json"), JSON.stringify({
      "opencode-go": { models: Object.fromEntries([m("glm-5.3", ["low", "high"], 1, 3), m("glm-5.4", ["low", "high", "max"], 1.4, 4.4)]) },
      other: { models: Object.fromEntries([m("glm-5.9", ["low", "high"], 1, 3)]) },
    }));
    const doc = h.svc.catalog("opencode")!;
    expect(doc.levels["2"]).toMatchObject({ model: "opencode-go/glm-5.4", movedFrom: "opencode-go/glm-5.3" });
    expect(doc.models.map((x) => x.id)).not.toContain("other/glm-5.9");
  });
});

describe("the words of a refusal (card ML1)", () => {
  // Card ML1c: marked "own": the installed program's own words on linuxbox (claude 2.1.355, codex 0.179.0, opencode 2.6.7, hermes 1.0.4) for a made-up server's refusal, 24 December 2026.
  it.each([
    ["claude-opus-5-6", "There's an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it. Run --model to pick a different model.", "unknown_model"], // own
    ["gpt-6.3-astra", "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", "not_on_plan"],
    ["gpt-6.3-astra", '{"type":"error","error":{"type":"invalid_request_error","message":"The \'gpt-6.3-astra\' model is not supported when using Codex with a ChatGPT account.","code":null}}', "not_on_plan"], // own
    ["gpt-6.3-astra", "The `gpt-6.3-astra` model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.", "unknown_model"],
    ["gpt-6.3-astra", "The model `gpt-6.3-astra` does not exist or you do not have access to it.", "unknown_model"], // own
    ["gpt-6.3-astra", "unexpected status 403 Forbidden: Your plan does not include gpt-6.3-astra, url: <url>", "not_on_plan"], // own
    ["opencode-go/glm-5.5", "provider.invalid-request: The model `glm-5.5` does not exist or you do not have access to it.", "unknown_model"], // own
    ["opencode-go/glm-5.9", "Model unavailable: opencode-go/glm-5.9", "unknown_model"],
    ["z-ai/glm-5.5", "HTTP 404: The model `z-ai/glm-5.5` does not exist or you do not have access to it. Model 'z-ai/glm-5.5' isn't available on Nous Portal. Pick a different model with <path>", "unknown_model"], // own
    ["z-ai/glm-9", "unknown model z-ai/glm-9", "unknown_model"],
    ["z-ai/glm-9", "model glm-9 not found", "unknown_model"],
    ["glm-9", "this model is not available on your plan", "not_on_plan"],
    ["glm-9", "Your plan does not include this model", "not_on_plan"],
  ] as const)("of %s: %j is %s", (model, detail, kind) => expect(refusalKind(detail, model)).toBe(kind));
  it.each([
    // A limit, a network fault, a time-out, a signed-out program: the programs' own words.
    ["claude-opus-5-6", "API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary. Try again in a moment. If it persists, check your inference gateway (127.0.0.1:8099)."],
    ["claude-opus-5-6", "API Error: Request rejected (429) · You exceeded your current quota, please check your plan and billing details."],
    ["claude-opus-5-6", "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"],
    ["claude-opus-5-6", "Failed to authenticate. API Error: 401 Incorrect API key provided"],
    ["gpt-6.3-astra", "unexpected status 529 <unknown status code>: Overloaded, url: <url>"],
    ["gpt-6.3-astra", "Quota exceeded. Check your plan and billing details."],
    ["gpt-6.3-astra", "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:23 PM."],
    ["gpt-6.3-astra", "unexpected status 401 Unauthorized: Incorrect API key provided, url: <url>"],
    ["gpt-6.3-astra", "Reconnecting... waiting for network (Connection failed: error sending request)"],
    ["opencode-go/glm-5.5", "provider.internal: Overloaded"],
    ["opencode-go/glm-5.5", "provider.quota: You exceeded your current quota, please check your plan and billing details."],
    ["opencode-go/glm-5.5", "provider.auth: Incorrect API key provided"],
    ["opencode-go/glm-5.5", "provider.transport: ECONNREFUSED: Unable to connect. Is the computer able to access the url?"],
    ["z-ai/glm-5.5", "HTTP 401: Incorrect API key provided Nous Portal rejected your API key, so the model can't be reached. Update it in Settings → Providers, or run `hermes setup` in a terminal."],
    ["z-ai/glm-5.5", "HTTP 429: You exceeded your current quota. Billing or credits exhausted: Nous reported that billing, credits, or account entitlement is exhausted for z-ai/glm-5.5."],
    ["gpt-6.3-astra", "The model `gpt-6.3-astra` is currently unavailable, please try again later."],
    ["gpt-6.3-astra", "The model `gpt-6.3-astra` is not available: at capacity."],
    // Another model than the one asked for (the title's), an older version, a longer name, a tool, a file.
    ["gpt-6.3-astra", "The model `gpt-6-luna` does not exist or you do not have access to it."],
    ["gpt-6.3-astra", "The model `gpt-6.2-astra` does not exist or you do not have access to it."],
    ["gpt-6.3-astra", "The model `gpt-6.3-astra-pro` does not exist or you do not have access to it."],
    ["glm-5", "model glm-5.5 not found"],
    ["claude-opus-5-6", "Your plan does not include web search"],
    ["claude-opus-5-6", "web_search is not supported with claude-opus-5-6"],
    ["claude-opus-5-6", "The file does not exist."],
    ["x", "rate limit reached, try again in 5 minutes"], ["x", "ECONNRESET"], ["x", "the turn ran out of time"], ["x", "fetch failed"], ["x", "429 Too Many Requests"], ["x", "usage limit reached for the plan"], ["x", ""],
  ])("of %s: %j is no refusal", (model, detail) => expect(refusalKind(detail, model)).toBeNull());
});

describe("the other machines' lists (card ML1)", () => {
  const cat = (ids: string[]) => ({ models: ids.map((id) => ({ id, label: id, efforts: ["high"] })) });
  it("reads the living peers' published catalogs, skips one that is not living or has no catalog of the surface, and answers null where one cannot be read", async () => {
    const nodes = async () => [{ node: "a", alive: true }, { node: "b", alive: false }, { node: "c", alive: true }];
    const docs: Record<string, Record<string, unknown> | null> = { a: cat(["x-1", "x-2"]), b: cat(["x-3"]), c: null };
    const lists = await peerLists({ nodes, catalog: async (n) => docs[n] ?? null }, "codex");
    expect(lists).toEqual([{ models: [{ id: "x-1", efforts: ["high"] }, { id: "x-2", efforts: ["high"] }], lines: null }]);
    expect(await peerLists({ nodes, catalog: async () => { throw new Error("down"); } }, "codex")).toBeNull();
    expect(await peerLists({ nodes: async () => [{ node: "a", alive: null }], catalog: async () => cat(["x-1"]) }, "codex")).toBeNull();
    expect(await peerLists({ nodes: async () => [], catalog: async () => null }, "codex")).toEqual([]);
  });
  it("reads only ids and efforts of a catalog, and nothing of a document that is not one", () => {
    expect(listedFromCatalog({ models: [{ id: "a", efforts: ["low", 3], label: "A", price: { x: 1 } }, { id: "", efforts: [] }, null, { efforts: [] }] })).toEqual([{ id: "a", efforts: ["low"] }]);
    expect(listedFromCatalog({ models: [] })).toBeNull();
    expect(listedFromCatalog({})).toBeNull();
    expect(listedFromCatalog(null)).toBeNull();
  });
});
