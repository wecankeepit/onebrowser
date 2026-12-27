/**
 * The vendor of a model (front-door card F1; contract proposals/inference-front-door.md §12.2): one table, read from the model id.
 *
 * Every `levels` row of a program catalog carries `provider`, the model's vendor, which can differ from the plan the surface
 * belongs to (antigravity offers Claude models; opencode and hermes offer many vendors'). bloomwinnow uses it to keep one vendor
 * from taking two places in a placement group. A model the table does not know is `null`, and the group then counts it by its
 * plan alone. The table reads only a prefix of the id (after the last `/`, so `moonshotai/kimi-k3.1-pro` and `kimi-k3.1-pro` agree),
 * never a version, so a new release from a known vendor is known the day it arrives.
 */

/** The vendors the contract names. */
export const VENDORS = ["openai", "anthropic", "google", "nous", "moonshot", "zhipu", "alibaba", "deepseek", "xai", "mistral", "minimax", "meta", "xiaomi", "nvidia"] as const;
export type Vendor = (typeof VENDORS)[number];

/** In order; the first row that matches wins. `(?![a-z])` ends a word, so `gpt-6` is openai and `gptx` is not. */
const TABLE: readonly (readonly [RegExp, Vendor])[] = [
  [/^gpt(?![a-z])/, "openai"],
  [/^o\d/, "openai"],
  [/^codex(?![a-z])/, "openai"],
  [/^chatgpt(?![a-z])/, "openai"],
  [/^claude(?![a-z])/, "anthropic"],
  // The aliases `claude --model` takes.
  [/^(fable|opus|sonnet|haiku)$/, "anthropic"],
  [/^gemini(?![a-z])/, "google"],
  [/^hermes(?![a-z])/, "nous"],
  [/^kimi(?![a-z])/, "moonshot"],
  [/^glm(?![a-z])/, "zhipu"],
  [/^qwen(?![a-z])/, "alibaba"],
  [/^deepseek(?![a-z])/, "deepseek"],
  [/^grok(?![a-z])/, "xai"],
  [/^(mistral|devstral|codestral|ministral|magistral)(?![a-z])/, "mistral"],
  [/^minimax(?![a-z])/, "minimax"],
  // Card H7 (17 December 2026): the makers of the hermes models measured on 17 December (plan 3c92f549).
  [/^(muse|llama)(?![a-z])/, "meta"],
  [/^mimo(?![a-z])/, "xiaomi"],
  [/^nemotron(?![a-z])/, "nvidia"],
];

/** The vendor of a model id, or null where the table does not know it. Never throws. */
export function vendorOf(modelId: string): string | null {
  if (typeof modelId !== "string") return null;
  const name = modelId.trim().toLowerCase().split("/").pop() ?? "";
  if (name === "") return null;
  for (const [pattern, vendor] of TABLE) if (pattern.test(name)) return vendor;
  return null;
}
