/** Second reading of card RV2 (24 December 2026, linuxbox): the words come from the programs installed there (codex 0.179.0, agy 1.6.2, opencode 2.6.7, hermes's source); model names are made up. */
import { expect, it } from "vitest";
import { refusalKind } from "../src/programs/service.ts";

it.each([
  // codex prints this as a warning and runs the turn with fallback figures: exactly a new model's case, and a crash's words are the end of stderr.
  ["gpt-6.3-astra", "Unknown model gpt-6.3-astra is used. This will use fallback model metadata.", null],
  // codex, a sub-agent's model, not the turn's.
  ["gpt-6.3-astra", "Unknown model `gpt-6.3-astra` for spawn_agent. Available models: gpt-6.2", null],
  // opencode: the same model name at another provider is not the one asked for.
  ["opencode-go/claude-haiku-5-5", "Model not found: opencode/claude-haiku-5-5", null],
  ["opencode-go/kimi-k2.6", "provider.no-route opencode/kimi-k2.6", null],
  // hermes: the retired free route of a model asked for on its paid one.
  ["z-ai/glm-5.5", "Model not found: z-ai/glm-5.5:free", null],
  // agy: it tries again by itself ("Model unavailable (attempt 2/10), retrying in 12s"; "%q is unavailable"; put together here).
  ["gemini-4-pro", '"gemini-4-pro" is unavailable (attempt 2/10), retrying in 12s', null],
  // hermes, _MODEL_NOT_FOUND_PATTERNS "unsupported model": not in the table.
  ["z-ai/glm-5.5", "Unsupported model: z-ai/glm-5.5", "unknown_model"],
  // "not retrying" is no passing state (hermes writes it in its log lines; put together here).
  ["z-ai/glm-5.5", "Error (HTTP 404), not retrying: model not found: z-ai/glm-5.5", "unknown_model"],
  ["z-ai/glm-5.5", "model not found: z-ai/glm-5.5, retrying", null],
  // These hold already.
  ["claude-haiku-5-5", "model not found: claude-haiku-5-5", "unknown_model"],
  ["gemini-4-pro", 'Invalid model "gemini-4-pro" (valid choices: gemini-4-flash)', "unknown_model"],
  ["gemini-4-pro", 'Invalid model "gemini-4-flash" (available: gemini-4-pro)', null],
  ["opencode-go/kimi-k2.6", '{"type":"provider.no-route","message":"Model not found: opencode-go/kimi-k2.6"}', "unknown_model"],
] as [string, string, string | null][])("%s | %s -> %s", (model, text, kind) => expect(refusalKind(text, model)).toBe(kind));
