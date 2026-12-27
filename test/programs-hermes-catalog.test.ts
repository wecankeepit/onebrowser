/**
 * Cards H5 and H6 (17 December 2026; contract program-seats §26): hermes's models say who makes them, whether a turn of ours measured them
 * seeing a picture, and what Nous's own list (cached by hermes, read, never fetched) charges.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../src/programs/catalog.ts";
import { HERMES_BLIND, HERMES_SEES, NOUS_INFERENCE_BASE, readHermesPrices } from "../src/programs/hermes.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Card H7 (plan 3c92f549): the eleven models measured on 17 December, after the four of H5.
const H7 = ["deepseek/deepseek-v4.1-flash-1214", "qwen/qwen4-35b-a3b", "qwen/qwen4-max", "moonshotai/kimi-k3.1-pro", "z-ai/glm-5.4", "mistralai/mistral-large-4-0", "x-ai/grok-4.7", "meta/muse-ember-1.1", "minimax/minimax-m3.1-flash", "xiaomi/mimo-v2.6-flash", "nvidia/nemotron-3.5-super-vl"];
const AT = 1797507829.441204;
const home = (cache: unknown | null) => {
  const dir = mkdtempSync(join(tmpdir(), "h6-"));
  made.push(dir);
  if (cache !== null) {
    mkdirSync(join(dir, "cache"));
    writeFileSync(join(dir, "cache", "endpoint_model_metadata.json"), typeof cache === "string" ? cache : JSON.stringify(cache));
  }
  return dir;
};
const row = (prompt: string, completion: string) => ({ pricing: { prompt, completion, cache_read: "0.000000004" }, name: "x" });
const BASE = NOUS_INFERENCE_BASE;
const CACHE = {
  [BASE]: {
    at: AT,
    models: {
      "deepseek/deepseek-v4.1-flash": row("0.0000001060", "0.0000005130"),
      "z-ai/glm-5.3": row("0.00000091", "0.00000286"),
      "google/gemini-4-neon": row("0.000003", "0.000015"),
    },
  },
  [`${BASE} [sha256:abc]`]: { at: AT - 100, models: { "deepseek/deepseek-v4.1-flash": row("0.9", "0.9") } },
};
const MODELS = ["google/gemini-3.8-flash", "deepseek/deepseek-v4.1-flash", "moonshotai/kimi-k3", "z-ai/glm-5.3", "google/gemini-4-neon", "acme/unmeasured-1"].map((id) => ({ id, label: id }));
const LEVELS = { "1": { model: "google/gemini-3.8-flash", effort: "low" }, "3": { model: "z-ai/glm-5.3", effort: "high" }, "4": { model: "acme/unmeasured-1", effort: "high" } };
const catalog = (hermesHome?: string) => buildCatalog("hermes", { parallel: 1, readAt: new Date("2026-12-17T12:00:00Z"), codexHome: "/x", mcpNames: [], models: MODELS, levels: LEVELS, ...(hermesHome ? { hermesHome } : {}) });
const byId = (doc: ReturnType<typeof catalog>, id: string) => doc.models.find((m) => m.id === id)!;

describe("hermes's measured sight (card H5)", () => {
  it("lists glm-5.3 blind and four models seeing, with the sight on the model and its level row", () => {
    expect(HERMES_BLIND).toEqual(["z-ai/glm-5.3"]);
    expect([...HERMES_SEES]).toEqual(["google/gemini-3.8-flash", "deepseek/deepseek-v4.1-flash", "moonshotai/kimi-k3", "google/gemini-4-neon", ...H7]);
    expect(H7).toHaveLength(11);
    const doc = catalog();
    for (const id of HERMES_SEES.filter((id) => MODELS.some((m) => m.id === id))) expect(byId(doc, id).images).toBe(true);
    expect(byId(doc, "z-ai/glm-5.3").images).toBe(false);
    // Unmeasured: the field is absent, not false.
    expect(byId(doc, "acme/unmeasured-1")).not.toHaveProperty("images");
    // The eleven of card H7 are in the catalog once listed, each seeing, with its vendor.
    const more = buildCatalog("hermes", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [], models: H7.map((id) => ({ id })) });
    for (const m of more.models) {
      expect(m.images, m.id).toBe(true);
      expect(m.provider, m.id).toBeTruthy();
    }
    expect(doc.levels["1"]).toMatchObject({ model: "google/gemini-3.8-flash", images: true });
    expect(doc.levels["3"]).toMatchObject({ model: "z-ai/glm-5.3", images: false });
    expect(doc.levels["4"]).not.toHaveProperty("images");
  });
});

describe("a model's provider (card H6)", () => {
  it("is the vendor the table reads from the id, on hermes and opencode models, and absent where the table does not know it", () => {
    const doc = catalog();
    expect(byId(doc, "google/gemini-3.8-flash").provider).toBe("google");
    expect(byId(doc, "deepseek/deepseek-v4.1-flash").provider).toBe("deepseek");
    expect(byId(doc, "moonshotai/kimi-k3").provider).toBe("moonshot");
    expect(byId(doc, "z-ai/glm-5.3").provider).toBe("zhipu");
    expect(byId(doc, "acme/unmeasured-1")).not.toHaveProperty("provider");
    // The same value the level row carries.
    expect(doc.levels["3"]!.provider).toBe(byId(doc, "z-ai/glm-5.3").provider);
    const oc = buildCatalog("opencode", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [], models: [{ id: "anthropic/claude-opus-5-5" }, { id: "acme/x" }], opencodeModels: "/nonexistent" });
    expect(oc.models[0]!.provider).toBe("anthropic");
    expect(oc.models[1]).not.toHaveProperty("provider");
  });
});

describe("a model's price (card H6)", () => {
  it("is Nous's listed per-token rate times a million, rounded to three decimals, with the cache's own time (the plain and hashed entries both present: the later `at` wins)", () => {
    const doc = catalog(home(CACHE));
    const readAt = new Date(AT * 1000).toISOString();
    expect(byId(doc, "deepseek/deepseek-v4.1-flash").price).toEqual({ inputPerM: 0.106, outputPerM: 0.513, currency: "USD", readAt });
    expect(byId(doc, "z-ai/glm-5.3").price).toEqual({ inputPerM: 0.91, outputPerM: 2.86, currency: "USD", readAt });
    expect(byId(doc, "google/gemini-4-neon").price).toEqual({ inputPerM: 3, outputPerM: 15, currency: "USD", readAt });
  });

  it("is absent for a model the list has no row for, and everywhere where the file is missing, malformed or without the fields", () => {
    expect(byId(catalog(home(CACHE)), "moonshotai/kimi-k3")).not.toHaveProperty("price");
    for (const bad of [null, "{not json", {}, { "k": { at: AT } }, { "k": { models: { "z-ai/glm-5.3": row("0.1", "0.2") } } }, { "k": { at: AT, models: { "z-ai/glm-5.3": { pricing: { prompt: "0.1" } } } } }, { "https://elsewhere.example/v1": { at: AT, models: { "z-ai/glm-5.3": row("0.1", "0.2") } } }]) {
      const doc = catalog(home(bad));
      for (const m of doc.models) expect(m).not.toHaveProperty("price");
    }
    // No hermes home named: no price, and nothing read.
    for (const m of catalog().models) expect(m).not.toHaveProperty("price");
    expect(readHermesPrices("/nonexistent/home").size).toBe(0);
  });

  it("is read from a hashed-only cache, a plain-only cache, and from both (card H6b), the entry for another base never", () => {
    const one = { models: { "z-ai/glm-5.3": row("0.00000091", "0.00000286") } };
    const readAt = (at: number) => new Date(at * 1000).toISOString();
    const hashed = readHermesPrices(home({ [`${BASE} [sha256:abc123]`]: { at: AT, ...one } }));
    expect(hashed.get("z-ai/glm-5.3")).toEqual({ inputPerM: 0.91, outputPerM: 2.86, currency: "USD", readAt: readAt(AT) });
    const plain = readHermesPrices(home({ [BASE]: { at: AT, ...one } }));
    expect(plain.get("z-ai/glm-5.3")).toEqual(hashed.get("z-ai/glm-5.3"));
    expect(readHermesPrices(home({ [`${BASE}/`]: { at: AT, ...one } })).has("z-ai/glm-5.3")).toBe(true);
    // Both: the later `at` wins, whichever key it is under.
    const newer = { models: { "z-ai/glm-5.3": row("0.000002", "0.000004") } };
    expect(readHermesPrices(home({ [BASE]: { at: AT, ...one }, [`${BASE} [sha256:x]`]: { at: AT + 50, ...newer } })).get("z-ai/glm-5.3")).toEqual({ inputPerM: 2, outputPerM: 4, currency: "USD", readAt: readAt(AT + 50) });
    expect(readHermesPrices(home({ [BASE]: { at: AT + 50, ...newer }, [`${BASE} [sha256:x]`]: { at: AT, ...one } })).get("z-ai/glm-5.3")).toMatchObject({ inputPerM: 2, readAt: readAt(AT + 50) });
    // A matching entry with no usable `at` or models is passed over for one that has them; another base's entry is never read.
    expect(readHermesPrices(home({ [BASE]: { models: one.models }, [`${BASE} [sha256:x]`]: { at: AT, ...one } })).get("z-ai/glm-5.3")).toMatchObject({ inputPerM: 0.91 });
    expect(readHermesPrices(home({ "https://elsewhere.example/v1 [sha256:x]": { at: AT, ...one } })).size).toBe(0);
  });

  it("is on hermes only", () => {
    const doc = buildCatalog("opencode", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [], models: [{ id: "deepseek/deepseek-v4.1-flash" }], opencodeModels: "/nonexistent", hermesHome: home(CACHE) });
    expect(doc.models[0]).not.toHaveProperty("price");
  });
});
