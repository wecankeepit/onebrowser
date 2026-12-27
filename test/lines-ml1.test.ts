/**
 * Card ML1 (contract program-seats §30): the one parser for a model's name and the choice of the version a level runs on. The lists in the fixture are the names the mini's
 * codex cache, hermes's endpoint metadata and opencode's model cache held on 24 December 2026 (names only).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareVersion, parseModel, resolveModel, type Listed } from "../src/programs/lines.ts";

const LISTS = JSON.parse(readFileSync(new URL("./fixtures/programs/lists-24dec.json", import.meta.url), "utf8")) as Record<"codex" | "hermes" | "opencode", string[]>;
const listed = (ids: readonly string[], efforts: readonly string[] | null = ["low", "medium", "high"]): Listed[] => ids.map((id) => ({ id, efforts }));

describe("the one parser for a model's name (card ML1)", () => {
  it.each([
    ["gpt-6.3-astra", "gpt-astra", [6, 3]],
    ["gpt-6.2-astra", "gpt-astra", [6, 2]],
    ["gpt-6-astra", "gpt-astra", [6]],
    ["gpt-5.6-luna", "gpt-luna", [5, 6]],
    ["z-ai/glm-5.4", "z-ai/glm", [5, 4]],
    ["glm-5.4", "glm", [5, 4]],
    ["glm-5.3-flash:batch", "glm-flash:batch", [5, 3]],
    ["glm-5.3:US", "glm:us", [5, 3]],
    ["glm-5.3-prime", "glm-prime", [5, 3]],
    ["claude-opus-5-6", "claude-opus", [5, 6]],
    ["claude-opus-5", "claude-opus", [5]],
    ["claude-haiku-5-5", "claude-haiku", [5, 5]],
    ["Opus 5.6", "opus", [5, 6]],
    ["Claude Opus 5.5", "claude-opus", [5, 5]],
    ["6.3 Astra Light", "astra-light", [6, 3]],
    ["3.5 Flash-Lite", "flash-lite", [3, 5]],
    ["GPT-6.2", "gpt", [6, 2]],
    ["gemini-4-neon", "gemini-neon", [4]],
    ["deepseek-v4.1-flash-fast", "deepseek-v-flash-fast", [4, 1]],
    ["qwen3.8-max", "qwen-max", [3, 8]],
    ["minimax-m2.7", "minimax-m", [2, 7]],
    ["kimi-k3.1-pro", "kimi-k-pro", [3, 1]],
    ["opencode-go/glm-5.4", "opencode-go/glm", [5, 4]],
    ["glm-4.5v", "glm-v", [4, 5]],
    // Card ML1c: a size is part of the name.
    ["llama-3-70b", "llama-70b", [3]],
    ["qwen/qwen4-35b-a3b", "qwen/qwen-35b-a3b", [4]],
    ["nemotron-3-ultra-550b-a55b", "nemotron-ultra-550b-a55b", [3]],
  ])("reads %s as the line %s at %j", (name, line, version) => {
    expect(parseModel(name)).toEqual({ line, version });
  });

  it.each(["opus", "glm-latest", "glm-flash-latest", "~z-ai/glm-latest", "All-around help", "Quick answers", "", "gpt-oss-20b", "gpt-oss-120b", "ministral-14b-2512", "x-ai/grok-4.20", "mistral-small-24.11", "claude-opus-5-5-2026-12-01", "gpt-5.2-codex-max-2", "x".repeat(300)])("reads %j as no version for certain: no move", (name) => {
    expect(parseModel(name)).toBeNull();
  });

  it("keeps a date, a build number, :batch, :US, -pro, -flash and -free in the line: another line, never picked by itself", () => {
    const base = parseModel("claude-opus-5-5")!;
    for (const other of ["claude-opus-5-5-20261001", "claude-opus-5-6-pro", "claude-opus-5-6:batch", "claude-opus-5-6:US", "claude-opus-5-6-flash", "claude-opus-5-6-free"]) expect(parseModel(other)?.line).not.toBe(base.line);
    expect(parseModel("claude-opus-5-6")?.line).toBe(base.line);
  });

  it("compares versions by number, never as text: 5.10 is newer than 5.9, 6 than 5.6, and a missing number is 0", () => {
    expect(compareVersion([5, 10], [5, 9])).toBeGreaterThan(0);
    expect(compareVersion([6], [5, 6])).toBeGreaterThan(0);
    expect(compareVersion([6], [6, 0])).toBe(0);
    expect(compareVersion([5, 5], [5, 6])).toBeLessThan(0);
  });

  it("reads every name of today's lists on both programs without one reading wrongly: the same id gives the same answer, a null stays null, a version has only small numbers", () => {
    for (const ids of Object.values(LISTS)) {
      for (const id of ids) {
        const a = parseModel(id);
        expect(parseModel(id)).toEqual(a);
        if (a) {
          expect(a.version.length).toBeGreaterThan(0);
          expect(a.version.length).toBeLessThanOrEqual(3);
          expect(a.version.every((n) => Number.isInteger(n) && n >= 0 && n <= 999)).toBe(true);
        }
      }
    }
  });
});

describe("the version a level runs on (card ML1)", () => {
  it("moves a level to the newest version of its line that the list holds, with movedFrom", () => {
    const codex = listed(LISTS.codex, ["low", "medium", "high", "xhigh"]);
    expect(resolveModel("gpt-6.2-astra", "high", { own: codex })).toEqual({ model: "gpt-6.3-astra", movedFrom: "gpt-6.2-astra" });
    // At the newest already: nothing moves, nothing is flagged.
    expect(resolveModel("gpt-6.3-astra", "high", { own: codex })).toEqual({ model: "gpt-6.3-astra" });
    // Another line is never crossed: luna stays on luna's newest.
    expect(resolveModel("gpt-5.6-luna", "low", { own: codex })).toEqual({ model: "gpt-6-luna", movedFrom: "gpt-5.6-luna" });
    expect(resolveModel("gpt-6.1-sol", "low", { own: codex })).toEqual({ model: "gpt-6.2-sol", movedFrom: "gpt-6.1-sol" });
  });

  it("never picks an older version than the floor, and a floor newer than the list stays", () => {
    expect(resolveModel("gpt-7-astra", "high", { own: listed(LISTS.codex) })).toEqual({ model: "gpt-7-astra" });
  });

  it("does not move a name whose version it cannot read, nor into the other lines of hermes's list (-flash, :batch, :US, -prime, a date)", () => {
    const hermes = listed(LISTS.hermes);
    expect(resolveModel("glm-latest", "high", { own: hermes })).toEqual({ model: "glm-latest" });
    // The plain line of glm-5.1 goes to the newest plain glm, glm-5.4, not to glm-5.3-prime or glm-5.3:batch.
    expect(resolveModel("glm-5.1", "high", { own: hermes })).toEqual({ model: "glm-5.4", movedFrom: "glm-5.1" });
    expect(resolveModel("glm-5.3-flash", "high", { own: hermes }).model).toBe("glm-5.3-flash");
  });

  it("flags a newer version whose list lacks the level's effort, and stays on the old one", () => {
    const own: Listed[] = [{ id: "m-5", efforts: ["low", "high"] }, { id: "m-6", efforts: ["low", "medium"] }];
    expect(resolveModel("m-5", "high", { own })).toEqual({ model: "m-5", newer: { model: "m-6", why: "effort" } });
    // A newest version with no effort, and an older newer one with it: the older newer is picked, the newest reported.
    const three: Listed[] = [...own, { id: "m-7", efforts: [] }];
    expect(resolveModel("m-5", "low", { own: three })).toEqual({ model: "m-6", movedFrom: "m-5", newer: { model: "m-7", why: "effort" } });
    // A level with no effort needs none.
    expect(resolveModel("m-5", null, { own: three })).toEqual({ model: "m-7", movedFrom: "m-5" });
    // A list that does not say its efforts cannot show the effort.
    expect(resolveModel("m-5", "high", { own: [{ id: "m-5", efforts: ["high"] }, { id: "m-6", efforts: null }] }).newer).toEqual({ model: "m-6", why: "effort" });
  });

  it("takes the newest version every living machine lists, and says which it passed over (not_on_every_node)", () => {
    const own = listed(["claude-opus-5-5", "claude-opus-5-6"]);
    const other = listed(["claude-opus-5-5"]);
    expect(resolveModel("claude-opus-5-5", "high", { own, peers: [other] })).toEqual({ model: "claude-opus-5-5", newer: { model: "claude-opus-5-6", why: "not_on_every_node" } });
    // With no other machine living, this one's list decides.
    expect(resolveModel("claude-opus-5-5", "high", { own, peers: [] })).toEqual({ model: "claude-opus-5-6", movedFrom: "claude-opus-5-5" });
    // The other machine lists it but not with the effort.
    expect(resolveModel("claude-opus-5-5", "high", { own, peers: [[{ id: "claude-opus-5-5", efforts: ["high"] }, { id: "claude-opus-5-6", efforts: ["low"] }]] }).newer).toEqual({ model: "claude-opus-5-6", why: "effort" });
    // Both list it: it moves.
    expect(resolveModel("claude-opus-5-5", "high", { own, peers: [listed(["claude-opus-5-5", "claude-opus-5-6"])] }).model).toBe("claude-opus-5-6");
  });

  it("goes back past a version refused, and flags it", () => {
    const own = listed(["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.4-astra"]);
    expect(resolveModel("gpt-6.2-astra", "high", { own, refused: new Set(["gpt-6.4-astra"]) })).toEqual({ model: "gpt-6.3-astra", movedFrom: "gpt-6.2-astra", newer: { model: "gpt-6.4-astra", why: "refused" } });
    expect(resolveModel("gpt-6.2-astra", "high", { own, refused: new Set(["gpt-6.4-astra", "gpt-6.3-astra"]) })).toEqual({ model: "gpt-6.2-astra", newer: { model: "gpt-6.4-astra", why: "refused" } });
  });

  it("does not pick a newer version above twice the old one's price, and flags it; at twice exactly it moves", () => {
    const own: Listed[] = [{ id: "a-1", efforts: ["high"], price: 10 }, { id: "a-2", efforts: ["high"], price: 20 }, { id: "a-3", efforts: ["high"], price: 20.5 }];
    expect(resolveModel("a-1", "high", { own })).toEqual({ model: "a-2", movedFrom: "a-1", newer: { model: "a-3", why: "price" } });
    // No price known for the floor or the newer one: nothing to compare.
    expect(resolveModel("a-1", "high", { own: [{ id: "a-1", efforts: ["high"] }, { id: "a-2", efforts: ["high"], price: 999 }] }).model).toBe("a-2");
  });
});

describe("what each level resolves to over today's lists of both machines (card ML1)", () => {
  // The mini's lists are the fixture; the other machine's are made here: codex 0.179.0 has not gpt-6.3-astra yet (the mini's 0.180.0-alpha.5 has), hermes the same list.
  const mini = { codex: listed(LISTS.codex, ["low", "medium", "high"]), opencode: listed(LISTS.opencode, ["low", "high"]) };
  const other = { codex: listed(LISTS.codex.filter((id) => id !== "gpt-6.3-astra"), ["low", "medium", "high"]), opencode: mini.opencode };
  const ROWS: [string, string, string, "mini" | "both", string, string | null][] = [
    // surface, floor, effort, which machines count, runs on, newer passed over (model:why)
    ["codex", "gpt-6.2-astra", "high", "mini", "gpt-6.3-astra", null],
    ["codex", "gpt-6.2-astra", "high", "both", "gpt-6.2-astra", "gpt-6.3-astra:not_on_every_node"],
    ["codex", "gpt-6.3-astra", "high", "both", "gpt-6.3-astra", null],
    ["codex", "gpt-6.2-sol", "high", "mini", "gpt-6.2-sol", null],
    ["codex", "gpt-6.1-terra", "medium", "mini", "gpt-6.1-terra", null],
    ["codex", "gpt-6-luna", "low", "mini", "gpt-6-luna", null],
    ["opencode", "opencode-go/glm-5.3", "high", "both", "opencode-go/glm-5.4", null],
    ["opencode", "opencode-go/kimi-k3", "high", "both", "opencode-go/kimi-k3", null],
    ["opencode", "opencode-go/gpt-5.6-luna", "high", "both", "opencode-go/gpt-6-luna", null],
  ];
  it.each(ROWS)("%s %s at %s, %s: runs on %s", (surface, floor, effort, which, runs, newer) => {
    const own = mini[surface as "codex" | "opencode"];
    const peers = which === "both" ? [other[surface as "codex" | "opencode"]] : [];
    const got = resolveModel(floor, effort, { own, peers });
    expect(got.model).toBe(runs);
    expect(got.movedFrom === undefined ? floor : got.movedFrom).toBe(floor);
    expect(got.newer ? `${got.newer.model}:${got.newer.why}` : null).toBe(newer);
  });
});
