/**
 * Card P1 (21 December 2026): codex rewrites ~/.codex/models_cache.json in place, and a shorter document over a longer one leaves text after
 * it. The first complete document is read only where it carries the cache's keys; otherwise the last good list is kept, each episode and its end
 * are said once, and with nothing to keep the levels are unheld with the reason "unreadable".
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { firstJsonObject, readCodexCache, readCodexModels } from "../src/programs/catalog.ts";
import { CATALOG_TTL_MS, ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const row = (slug: string, efforts = ["low", "medium", "high"]) => ({ slug, display_name: slug, visibility: "list", supported_reasoning_levels: efforts.map((effort) => ({ effort })) });
const doc = (models: object[], extra: object = {}) => JSON.stringify({ fetched_at: "2026-12-21T20:30:48Z", client_version: "0.179.0", models, ...extra }, null, 2);
const TAIL = '\n      "text",\n      "image"\n    ],\n    "supp';

function setup(installed = true) {
  const home = mkdtempSync(join(tmpdir(), "codex-cache-"));
  mkdirSync(join(home, ".codex"));
  const file = join(home, ".codex", "models_cache.json");
  const events: { type: string; msg: string }[] = [];
  let now = Date.parse("2026-12-21T20:30:00Z");
  // A stand-in for the program's file, so the outcome doesn't turn on what this machine has installed.
  if (installed) writeFileSync(join(home, "codex"), "", { mode: 0o755 });
  const levels = `  surfaces:\n    codex:\n      binary: ${join(home, "codex")}\n      levels:\n        "1": { model: gpt-6.2-sol, effort: low }\n        "2": { model: gpt-6.2-sol, effort: high }\n`;
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${levels}`).programs;
  const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: (e) => events.push(e), now: () => now });
  const advance = (ms: number) => void (now += ms);
  const levelsNow = () => Object.keys(svc.catalog("codex")!.levels);
  const modelsNow = () => svc.catalog("codex")!.models.map((m) => m.id);
  const said = (type: string) => events.filter((e) => e.type === type).map((e) => e.msg);
  return { file, svc, advance, levelsNow, modelsNow, said, events };
}

describe("firstJsonObject and readCodexCache", () => {
  it("takes the first complete object, past strings with braces and escapes, and ignores what follows", () => {
    expect(firstJsonObject('  {"a":"}{\\"","b":{"c":1}}tail')).toBe('{"a":"}{\\"","b":{"c":1}}');
    expect(firstJsonObject('{"a":1')).toBeNull();
    expect(firstJsonObject("[1]")).toBeNull();
    expect(firstJsonObject("")).toBeNull();
  });

  it("reads a document with residual text after it, and says what it could not read otherwise, never an empty list as if it were one", () => {
    const { file } = setup();
    const dir = file.replace("/models_cache.json", "");
    writeFileSync(file, doc([row("gpt-6.2-sol"), row("hidden", ["low"])].map((m, i) => (i ? { ...m, visibility: "hide" } : m))) + TAIL);
    expect(readCodexCache(dir)).toMatchObject({ ok: true, clientVersion: "0.179.0" });
    expect(readCodexModels(dir).map((m) => m.id)).toEqual(["gpt-6.2-sol"]);
    writeFileSync(file, doc([row("a")]).slice(0, 200));
    expect(readCodexCache(dir)).toEqual({ ok: false, why: "no complete JSON object in the file" });
    writeFileSync(file, JSON.stringify({ client_version: "1", models: "no" }));
    expect(readCodexCache(dir)).toEqual({ ok: false, why: "the document has no models array" });
    writeFileSync(file, JSON.stringify({ models: [row("a")] }));
    expect(readCodexCache(dir)).toEqual({ ok: false, why: "the document has no client_version" });
    writeFileSync(file, "{bad json}");
    expect(readCodexCache(dir)).toMatchObject({ ok: false, why: expect.stringMatching(/^unparseable/) });
    expect(readCodexModels(dir)).toEqual([]);
  });
});

describe("the codex catalog across a corrupt cache", () => {
  it("says nothing of a cache where there is no Codex", () => {
    const t = setup(false);
    t.svc.catalog("codex");
    expect(t.said("program.cache_unreadable")).toEqual([]);
  });

  it("keeps the last good list through an episode, says it once and its end once, and a second episode again", () => {
    const t = setup();
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]));
    expect(t.levelsNow()).toEqual(["1", "2"]);
    // An unreadable file: truncated. The list from five minutes ago is what the catalog holds.
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]).slice(0, 300));
    expect(t.levelsNow()).toEqual(["1", "2"]);
    expect(t.modelsNow()).toEqual(["gpt-6.2-sol"]);
    expect(t.said("program.cache_unreadable")).toEqual([expect.stringMatching(/unreadable \(no complete JSON object in the file\); last good list kept \(age 5 min, 1 models\)/)]);
    t.advance(CATALOG_TTL_MS + 1000);
    expect(t.levelsNow()).toEqual(["1", "2"]);
    expect(t.said("program.cache_unreadable")).toHaveLength(1);
    expect(t.said("program.level_unheld")).toEqual([]);
    // Recovery, said once, with its length and the count.
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol"), row("gpt-6.2-astra")]));
    expect(t.modelsNow()).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);
    expect(t.said("program.cache_recovered")).toEqual(["codex: its model cache is readable again after 10 min (2 models, codex 0.179.0)"]);
    // A second episode is a second pair of lines.
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, "");
    t.levelsNow();
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]));
    t.levelsNow();
    expect(t.said("program.cache_unreadable")).toHaveLength(2);
    expect(t.said("program.cache_recovered")).toHaveLength(2);
  });

  it("a residual tail after a whole document is no episode at all: the document is read", () => {
    const t = setup();
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]) + TAIL);
    expect(t.levelsNow()).toEqual(["1", "2"]);
    expect(t.said("program.cache_unreadable")).toEqual([]);
  });

  it("with the very first read corrupt there is no list: the levels are unheld with the reason unreadable, and the next valid read restores them", () => {
    const t = setup();
    writeFileSync(t.file, '{"models": [');
    expect(t.levelsNow()).toEqual([]);
    expect(t.said("program.cache_unreadable")).toEqual([expect.stringContaining("no earlier list to keep")]);
    expect(t.said("program.level_unheld")).toEqual([expect.stringMatching(/levels 1,2 of the owner's table do not hold against its catalog \(its model list is unreadable\)/)]);
    t.advance(CATALOG_TTL_MS + 1000);
    t.levelsNow();
    expect(t.said("program.level_unheld")).toHaveLength(1);
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]));
    expect(t.levelsNow()).toEqual(["1", "2"]);
    expect(t.said("program.cache_recovered")).toHaveLength(1);
  });

  it("a readable cache that lacks a level's model says so in other words than unreadable", () => {
    const t = setup();
    writeFileSync(t.file, doc([row("gpt-other")]));
    expect(t.levelsNow()).toEqual([]);
    expect(t.said("program.level_unheld")).toEqual([expect.stringContaining("a named model or effort is not among its 1 models")]);
    expect(t.said("program.cache_unreadable")).toEqual([]);
    // Card QF1: what of each level is gone.
    const states = () => t.svc.levelStates().filter((l) => l.surface === "codex").map((l) => `${l.level} ${l.lacks}`);
    expect(states()).toEqual(["1 model", "2 model"]);
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol", ["low"])]));
    expect(states()).toEqual(["1 null", "2 effort"]);
  });
});
