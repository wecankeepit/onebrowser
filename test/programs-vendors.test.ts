/** Front-door card F1: the table that reads a model's vendor from its id (contract proposals/inference-front-door.md §12.2). */
import { describe, expect, it } from "vitest";
import { ANTIGRAVITY_MODELS } from "../src/programs/antigravity.ts";
import { CLAUDE_MODELS } from "../src/programs/catalog.ts";
import { vendorOf, VENDORS } from "../src/programs/vendors.ts";

describe("vendorOf", () => {
  it.each([
    ["gpt-6-luna", "openai"],
    ["gpt-5.5", "openai"],
    ["o3", "openai"],
    ["o4-mini", "openai"],
    ["codex-mini-latest", "openai"],
    ["claude-opus-5-5", "anthropic"],
    ["claude-haiku-5.5", "anthropic"],
    ["gemini-4-neon", "google"],
    ["gemini-pro-orchestrator", "google"],
    ["hermes-4-405b", "nous"],
    ["kimi-k3.1-pro", "moonshot"],
    ["glm-5.4", "zhipu"],
    ["qwen3.8-flash", "alibaba"],
    ["deepseek-v4.1-flash", "deepseek"],
    ["grok-5", "xai"],
    ["mistral-large-3", "mistral"],
    ["devstral-2", "mistral"],
    ["minimax-m4", "minimax"],
    ["muse-ember-1.1", "meta"],
    ["llama-4", "meta"],
    ["mimo-v2.6-flash", "xiaomi"],
    ["nemotron-3.5-super-vl", "nvidia"],
  ])("reads %s as %s", (id, vendor) => {
    expect(vendorOf(id)).toBe(vendor);
  });

  it("reads the hermes models measured on 17 December (card H7) by their namespaced ids", () => {
    const want: Record<string, string> = { "deepseek/deepseek-v4.1-flash-1214": "deepseek", "qwen/qwen4-35b-a3b": "alibaba", "qwen/qwen4-max": "alibaba", "moonshotai/kimi-k3.1-pro": "moonshot", "z-ai/glm-5.4": "zhipu", "mistralai/mistral-large-4-0": "mistral", "x-ai/grok-4.7": "xai", "meta/muse-ember-1.1": "meta", "minimax/minimax-m3.1-flash": "minimax", "xiaomi/mimo-v2.6-flash": "xiaomi", "nvidia/nemotron-3.5-super-vl": "nvidia" };
    for (const [id, vendor] of Object.entries(want)) expect(vendorOf(id), id).toBe(vendor);
    expect(VENDORS).toEqual(expect.arrayContaining(["meta", "xiaomi", "nvidia"]));
  });

  it("reads claude's own aliases as anthropic", () => {
    for (const alias of ["fable", "opus", "sonnet", "haiku"]) expect(vendorOf(alias)).toBe("anthropic");
  });

  it("looks past a provider namespace and a capital letter", () => {
    expect(vendorOf("moonshotai/kimi-k3.1-pro")).toBe("moonshot");
    expect(vendorOf("z-ai/glm-5.3-flash")).toBe("zhipu");
    expect(vendorOf("anthropic/claude-sonnet-5.5")).toBe("anthropic");
    expect(vendorOf("openrouter/qwen/qwen3.8-flash")).toBe("alibaba");
    expect(vendorOf("Hermes-4")).toBe("nous");
    expect(vendorOf("  GPT-6  ")).toBe("openai");
  });

  it("is null for a model it does not know, and for what is not a model id", () => {
    for (const id of ["", "  ", "default", "llamax", "museum", "mimosa", "nemotronx", "gptx", "opusx", "orchestrator", "o", "other", "/", "vendor/"]) expect(vendorOf(id)).toBeNull();
    expect(vendorOf(undefined as unknown as string)).toBeNull();
    expect(vendorOf(7 as unknown as string)).toBeNull();
  });

  it("knows every model id the claude-code and antigravity catalogs list, and only names vendors the contract lists", () => {
    for (const m of CLAUDE_MODELS) expect(vendorOf(m.id), m.id).toBe("anthropic");
    for (const m of ANTIGRAVITY_MODELS) expect(VENDORS as readonly string[], m.id).toContain(vendorOf(m.id));
    expect(vendorOf("claude-opus-5-5")).toBe("anthropic");
    expect(vendorOf("gemini-4-carbon")).toBe("google");
  });
});
