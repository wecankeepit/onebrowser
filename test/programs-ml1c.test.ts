/**
 * Card ML1c (contract program-seats §30): what the second reading of ML1 on linuxbox found. A refused turn is remembered as the service really reports it; every version a level could run on
 * is one a client may name; opencode's list is read from its database where it keeps it now; a claude that is a small script is followed to the program.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { opencodeModels, OPENCODE_LIST_KEY, readOpencodeBlind, readOpencodeList } from "../src/programs/catalog.ts";
import { newestPerFamily, programFile, scanClaudeNames } from "../src/programs/claude-names.ts";
import type { PeerList } from "../src/programs/lines.ts";
import { CATALOG_TTL_MS, PEER_LISTS_TTL_MS, ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest, Surface } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "ml1c-"));
  made.push(d);
  return d;
};
const settle = () => new Promise((done) => setTimeout(done, 15));

/** opencode's database as 2.6 keeps it: other tables and keys beside the one that is read. */
function opencodeDb(home: string, models: { id: string; efforts?: string[]; input?: string[]; cost?: [number, number]; enabled?: boolean }[], at = Date.parse("2026-12-24T07:00:00Z"), key: string = OPENCODE_LIST_KEY): string {
  mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true });
  const file = join(home, ".local", "share", "opencode", "opencode.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, time_created INTEGER, time_updated INTEGER)");
  const list = [{ info: { id: "opencode-go" }, models: models.map((m) => ({ id: m.id, variants: (m.efforts ?? ["low", "high"]).map((id) => ({ id })), cost: [{ input: m.cost?.[0] ?? 1, output: m.cost?.[1] ?? 3 }], capabilities: { input: m.input ?? ["text"] }, enabled: m.enabled ?? true })) }];
  db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?, ?)").run(key, JSON.stringify({ updatedAt: at, digest: "d", version: "2.6.7", base: gzipSync(JSON.stringify(list)).toString("base64") }), at, at);
  db.close();
  return file;
}

function service(surface: Surface, yaml: string, over: { home?: string; peers?: () => Promise<readonly PeerList[] | null>; claudeNames?: (file: string) => Promise<string[]>; store?: Store } = {}) {
  const home = over.home ?? dir();
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    ${surface}:\n      enabled: true\n${yaml}`).programs;
  const store = over.store ?? new Store(":memory:");
  let at = Date.parse("2026-12-24T12:00:00Z");
  const svc = new ProgramService({ config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: () => undefined, now: () => at, ...(over.peers ? { peerCatalogs: over.peers } : {}), ...(over.claudeNames ? { claudeNames: over.claudeNames } : {}) } as never);
  return { svc, store, home, tick: (ms: number) => void (at += ms) };
}
const codexCache = (home: string, ids: string[]) => {
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "models_cache.json"), JSON.stringify({ client_version: "0.180.0", models: ids.map((id) => ({ slug: id, display_name: id, visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] })) }));
};
const ask = (surface: Surface, model: string): ProgramRequest => ({ requestId: "r", surface, model, effort: "high", tools: [], input: [{ role: "user", content: "hi" }], files: [] }) as unknown as ProgramRequest;

describe("a refused turn, as the service reports it (card ML1c)", () => {
  const rig = () => {
    const fake = makeFake("ml1c");
    made.push(fake.dir);
    const s = service("codex", `      binary: ${fake.bin}\n      levels:\n        "4": { model: gpt-6.2-astra, effort: high }\n`);
    codexCache(s.home, ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.4-astra"]);
    const fail = (message: string) => fake.scenario({ lines: [{ type: "thread.started", thread_id: "t" }, { type: "turn.failed", error: { message } }], code: 1 });
    return { ...s, fail, model: () => s.svc.catalog("codex")!.levels["4"]!.model };
  };

  it("is a `crash` like any failed turn, and is remembered by its words: the level goes back to the version before", async () => {
    const r = rig();
    expect(r.model()).toBe("gpt-6.4-astra");
    r.fail("The 'gpt-6.4-astra' model is not supported when using Codex with a ChatGPT account.");
    expect(await r.svc.turn(ask("codex", "gpt-6.4-astra"))).toMatchObject({ ok: false, error: "unavailable", kind: "crash" });
    expect(r.store.levelRefused("codex", "0.180.0")).toEqual([expect.objectContaining({ model: "gpt-6.4-astra", reason: "not_on_plan" })]);
    expect(r.model()).toBe("gpt-6.3-astra");
  });

  it("is remembered for a newer version the level is not on just now, and never for the configured one", async () => {
    const r = rig();
    r.model();
    r.fail("The model `gpt-6.3-astra` does not exist or you do not have access to it.");
    await r.svc.turn(ask("codex", "gpt-6.3-astra"));
    r.fail("The model `gpt-6.2-astra` does not exist or you do not have access to it.");
    await r.svc.turn(ask("codex", "gpt-6.2-astra"));
    expect(r.store.levelRefused("codex", null).map((x) => x.model)).toEqual(["gpt-6.3-astra"]);
  });

  it("is not remembered for a limit, a network fault or a signed-out program", async () => {
    const r = rig();
    r.model();
    for (const words of ["You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:23 PM.", "Reconnecting... waiting for network (Connection failed: error sending request)", "unexpected status 401 Unauthorized: Incorrect API key provided"]) {
      r.fail(words);
      expect((await r.svc.turn(ask("codex", "gpt-6.4-astra"))).ok).toBe(false);
    }
    expect(r.store.levelRefused("codex", null)).toEqual([]);
    expect(r.model()).toBe("gpt-6.4-astra");
  });
});

describe("what a client may name (card ML1c)", () => {
  const YAML = `      models:\n        - { id: opencode-go/glm-5.4, efforts: [low, high] }\n      levels:\n        "3": { model: opencode-go/glm-5.4, effort: high }\n`;
  it("lists every version of a level's line this machine could run, over a restart and after a move back too", async () => {
    let peers: readonly PeerList[] | null = null;
    const s = service("opencode", YAML, { peers: async () => peers });
    opencodeDb(s.home, [{ id: "glm-5.4" }, { id: "glm-5.5" }, { id: "glm-5.6", efforts: ["low"] }]);
    // Just started: the other machines' lists are not read, so the level is on its floor, and the row a client read before the restart is still good.
    const first = s.svc.catalog("opencode")!;
    expect(first.levels["3"]!.model).toBe("opencode-go/glm-5.4");
    expect(first.models.map((m) => m.id)).toEqual(["opencode-go/glm-5.4", "opencode-go/glm-5.5"]);
    peers = [{ models: [{ id: "opencode-go/glm-5.4", efforts: ["high"] }], lines: null }];
    await settle();
    s.tick(PEER_LISTS_TTL_MS + 1);
    s.svc.catalog("opencode");
    await settle();
    s.tick(CATALOG_TTL_MS + 1);
    const held = s.svc.catalog("opencode")!;
    expect(held.levels["3"]).toMatchObject({ model: "opencode-go/glm-5.4", newer: { model: "opencode-go/glm-5.6" } });
    expect(held.models.map((m) => m.id)).toContain("opencode-go/glm-5.5");
    // One refused is no longer offered.
    s.store.noteLevelRefused("opencode", "opencode-go/glm-5.5", "not_on_plan", null, new Date());
    s.tick(CATALOG_TTL_MS + 1);
    expect(s.svc.catalog("opencode")!.models.map((m) => m.id)).not.toContain("opencode-go/glm-5.5");
  });
});

describe("opencode's own list (card ML1c)", () => {
  it("is read from its database: names, efforts, prices, and which take no pictures; one switched off is left out", () => {
    const home = dir();
    opencodeDb(home, [{ id: "glm-5.4", efforts: ["low", "max"], cost: [1, 4] }, { id: "kimi-k3", input: ["text", "image"] }, { id: "old-1", enabled: false }]);
    const read = opencodeModels(home);
    expect(readOpencodeList(read)).toEqual({ models: [{ id: "opencode-go/glm-5.4", efforts: ["low", "max"], price: 5 }, { id: "opencode-go/kimi-k3", efforts: ["low", "high"], price: 4 }], readAt: "2026-12-24T07:00:00.000Z" });
    expect([...readOpencodeBlind(read)]).toEqual(["opencode-go/glm-5.4"]);
  });
  it("follows the database when its row changes", () => {
    const home = dir();
    opencodeDb(home, [{ id: "glm-5.4" }]);
    expect(readOpencodeList(opencodeModels(home)).models).toHaveLength(1);
    opencodeDb(home, [{ id: "glm-5.4" }, { id: "glm-5.5" }], Date.parse("2026-12-24T09:00:00Z"));
    expect(readOpencodeList(opencodeModels(home)).models).toHaveLength(2);
  });
  it("comes from the file where there is no such row, and from whichever was written later where there are both", () => {
    const home = dir();
    const file = join(home, ".cache", "opencode", "models.json");
    mkdirSync(join(home, ".cache", "opencode"), { recursive: true });
    writeFileSync(file, JSON.stringify({ "opencode-go": { models: { "from-the-file-1": { reasoning: false } } } }));
    utimesSync(file, new Date("2026-12-16T00:00:00Z"), new Date("2026-12-16T00:00:00Z"));
    const ids = () => readOpencodeList(opencodeModels(home)).models.map((m) => m.id);
    expect(ids()).toEqual(["opencode-go/from-the-file-1"]);
    opencodeDb(home, [{ id: "another-key-1" }], undefined, "models-dev:v11:catalog");
    expect(ids()).toEqual(["opencode-go/from-the-file-1"]);
    opencodeDb(home, [{ id: "from-the-database-1" }]);
    expect(ids()).toEqual(["opencode-go/from-the-database-1"]);
    utimesSync(file, new Date("2026-12-25T00:00:00Z"), new Date("2026-12-25T00:00:00Z"));
    expect(ids()).toEqual(["opencode-go/from-the-file-1"]);
  });
  it("is none, with no error, for a database of another shape, a file that is no database, and nothing at all", () => {
    const home = dir();
    expect(opencodeModels(home)).toBeNull();
    const file = opencodeDb(home, [{ id: "glm-5.4" }]);
    const db = new DatabaseSync(file);
    db.prepare("UPDATE kv SET value = ?, time_updated = 5 WHERE key = ?").run('{"base":{"x":1}}', OPENCODE_LIST_KEY);
    db.close();
    expect(opencodeModels(home)).toBeNull();
    writeFileSync(file, "not a database");
    expect(opencodeModels(home)).toBeNull();
  });
  it("leaves the database as it is", () => {
    const home = dir();
    const file = opencodeDb(home, [{ id: "glm-5.4" }]);
    const before = statSync(file).mtimeMs;
    opencodeModels(home);
    expect(statSync(file).mtimeMs).toBe(before);
  });
});

describe("the claude program behind its path (card ML1c)", () => {
  const script = (home: string, line: string) => {
    const file = join(home, "claude");
    writeFileSync(file, `#!/bin/bash\nexport DISABLE_UPDATES=1\n${line}\n`, { mode: 0o755 });
    return file;
  };
  it("is the file a small script starts with an absolute path, and the file itself otherwise", () => {
    const home = dir();
    const real = join(home, "the-program");
    writeFileSync(real, "claude-opus-5-6\0");
    expect(programFile(script(home, `exec ${real} "$@"`))).toBe(real);
    expect(programFile(script(home, `exec "${real}" "$@"`))).toBe(real);
    for (const line of [`exec "$HOME/claude" "$@"`, "exec claude", `exec ${home}/gone "$@"`, "echo hi"]) expect(programFile(script(home, line)), line).toBe(join(home, "claude"));
    expect(programFile(real)).toBe(real);
  });
  it("counts a name another model's name follows straight away, and leaves out one whose end is not certain", async () => {
    const file = join(dir(), "claude");
    writeFileSync(file, "xclaude-haiku-5-5claude-sonnet-5-6original claude-sonnet-5-5us.anthropic.claude-opus-5-6May claude-fable-5-2");
    for (const chunk of [9, 40, 4096]) expect(await scanClaudeNames(file, chunk), `chunk ${chunk}`).toEqual(["claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5"]);
  });
  it("is read again when a package replaces the one file, and an older name than our own table's is not listed as the newest", async () => {
    const home = dir();
    const real = join(home, "the-program");
    writeFileSync(real, "one");
    const seen: string[] = [];
    const s = service("claude-code", `      binary: ${script(home, `exec ${real} "$@"`)}\n      levels:\n        "2": { model: opus, effort: high }\n`, { home, claudeNames: async (f) => (seen.push(f), ["claude-haiku-4-5", "claude-opus-5-6"]) });
    s.svc.catalog("claude-code");
    await settle();
    const ids = s.svc.catalog("claude-code")!.models.map((m) => m.id);
    expect(ids).toContain("claude-opus-5-6");
    expect(ids).not.toContain("claude-haiku-4-5");
    s.tick(CATALOG_TTL_MS + 1);
    s.svc.catalog("claude-code");
    writeFileSync(real, "the next version");
    s.tick(CATALOG_TTL_MS + 1);
    s.svc.catalog("claude-code");
    expect(seen).toEqual([real, real]);
    expect(newestPerFamily(["haiku", "claude-haiku-5-5", "claude-haiku-4-5"])).toEqual(["claude-haiku-5-5"]);
  });
});
