/**
 * Card RV2 (24 December 2026): the words of a refusal, one row per program and kind, each from where it was read (docs/refusal-words.md). A text in a row is
 * the program's own format string with a made-up model name in it, or a server text a program relays that another program's own source lists.
 */
import { describe, expect, it } from "vitest";
import { refusalKind } from "../src/programs/service.ts";

type Row = [program: string, model: string, text: string, kind: "unknown_model" | "not_on_plan" | null, read: string];
const ROWS: Row[] = [
  // claude-code: ~/.local/share/claude/versions/2.1.314, strings of the binary.
  ["claude-code", "claude-opus-5-7", "There's an issue with the selected model (claude-opus-5-7). It may not exist or you may not have access to it. Run --model to pick a different model.", "unknown_model", "binary: `There's an issue with the selected model (${n}). It may not exist or you may not have access to it.`"],
  ["claude-code", "claude-opus-5-7", "The model claude-opus-5-7 is not available on your Bedrock deployment. Try switching to claude-opus-5-5, or ask your admin to enable this model.", "unknown_model", "binary: `The model ${n} is not available on your ${Te()} deployment.`"],
  ["claude-code", "claude-opus-5-7", "API model not found: model: claude-opus-5-7", "unknown_model", "binary: `API model not found: ${bt}` (bt is the server's message; `model: <name>` assumed)"],
  ["claude-code", "claude-opus-5-6", "Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, sign out and sign in again", null, "binary; family words with no model name: none on purpose"],
  ["claude-code", "claude-opus-5-6", "Opus with 1M context is not available for your account. Learn more: https://code.claude.com/docs/en/model-config#extended-context-with-1m", null, "binary; a variant, no name: none on purpose"],
  // codex: ChatGPT.app/Contents/Resources/codex-cli. The program holds the labels `model not found` and `Selected model is at capacity`; the server's refusal words are not in it (hermes's source names them).
  ["codex", "gpt-6.3-astra", "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", "not_on_plan", "hermes source: CODEX_ACCOUNT_MODEL_ENTITLEMENT_MARKER"],
  ["codex", "gpt-6.3-astra", "model not found", null, "binary: the label of ModelNotFound, no name in it: none on purpose"],
  ["codex", "gpt-6.3-astra", "Selected model is at capacity. Please try a different model.", null, "binary"],
  ["codex", "gpt-6.3-astra", "Quota exceeded. Check your plan and billing details.", null, "binary"],
  // opencode: OpenCode.app/Contents/Resources/opencode-cli 2.4.3, strings.
  ["opencode", "opencode-go/kimi-k2.6", "Model not found: opencode-go/kimi-k2.6\nDid you mean: opencode-go/kimi-k2.5\nTry: `opencode models` to list available models\nOr check your config (opencode.json) provider/model names", "unknown_model", "binary: ProviderModelNotFoundError, `Model not found: ${providerID}/${modelID}` then `Did you mean: `"],
  ["opencode", "kimi-k2.6", "Model not found: opencode-go/kimi-k2.6", "unknown_model", "binary, the request naming the model without its vendor"],
  ["opencode", "opencode-go/kimi-k2.6", "Model not found: opencode/gpt-5-nano\nDid you mean: opencode-go/kimi-k2.6", null, "binary: another model's name after the same words (the title model), ours only in the suggestion"],
  ["opencode", "opencode-go/glm-5.9", "Model unavailable: opencode-go/glm-5.9", "unknown_model", "binary: `Model unavailable: `"],
  ["opencode", "opencode-go/glm-5.5", "Your subscription plan does not yet include access to glm-5.5, please upgrade.", "not_on_plan", "binary: opencode's own class list holds the provider words `plan does not yet include`"],
  ["opencode", "opencode-go/glm-5.5", "usage limit reached for your plan", null, "binary: `usage limit`"],
  // antigravity: ~/.local/bin/agy (262 MB), strings.
  ["antigravity", "gemini-4-pro", "selected model \"gemini-4-pro\" is not among the models available to this account", "not_on_plan", "binary: `selected model %q is not among the models available to this account`"],
  ["antigravity", "gemini-4-pro", "model gemini-4-pro not found", "unknown_model", "binary: `model %s not found`"],
  ["antigravity", "gemini-4-pro", "Invalid model \"gemini-4-pro\"", "unknown_model", "binary: `Invalid model %q`"],
  ["antigravity", "gemini-4-pro", "unknown model \"gemini-4-pro\"", "unknown_model", "binary: `unknown model %q`"],
  ["antigravity", "gemini-4-pro", "Upgrade to a Google AI plan for higher usage limits.", null, "binary"],
  // hermes: the source tree (agent/error_classifier.py, program code only).
  ["hermes", "x-ai/grok-4.7", "Error: x-ai/grok-4.7 is not a valid model ID", "unknown_model", "source: _MODEL_NOT_FOUND_PATTERNS `is not a valid model`"],
  ["hermes", "z-ai/glm-5.5", "The model z-ai/glm-5.5 is not supported for this account", "not_on_plan", "source: _ACCOUNT_GATING_TAIL_RE `is not supported (when using|for) this account`"],
  ["hermes", "nous/glm-5.5:free", "nous/glm-5.5:free is no longer free", "unknown_model", "source: `is no longer free` (Nous 404 on a retired :free route)"],
  ["hermes", "glm-5.5", "Model glm-5.5 isn't available on the free tier", "not_on_plan", "source: _FREE_TIER_REFUSAL_PATTERNS `isn't available on the free tier`"],
  ["hermes", "glm-5.5", "Your plan does not include glm-5.5", "not_on_plan", "source: _BILLING_PATTERNS `plan does not include`"],
  ["hermes", "glm-5.5", "this model is not available in your country", "unknown_model", "source: _REGION_BLOCKED_PATTERNS `not available in your country` (it cannot be run here: the level is held back)"],
  ["hermes", "glm-5.5", "title generation failed: model gpt-5-nano not found; main reply ok", null, "another model's name"],
  // RV2d: what the Linux worker read on linuxbox (claude 2.1.355, codex 0.179.0, opencode 2.6.7, agy 1.6.2); the rest of its rows are in test/rv2-second.test.ts.
  ["codex", "gpt-6.3-astra", "Unknown model gpt-6.3-astra is used. This will use fallback model metadata.", null, "linuxbox, codex 0.179.0: a warning, the turn goes on"],
  ["codex", "gpt-6.3-astra", "Unknown model gpt-6.3-astra is used. This will use fallback model metadata.\nModel not found: gpt-6.3-astra", "unknown_model", "the warning does not hide a refusal after it"],
  ["codex", "gpt-6.3-astra", "The request for gpt-6.3-astra failed: model gpt-6.3-astra not found", "unknown_model", "a name after `for` belongs to another part of the words"],
  ["hermes", "z-ai/glm-5.5", "Unsupported model: z-ai/glm-5.5", "unknown_model", "source: `unsupported model`"],
  // RV2b: texts that must stay none (the manager's own, not read in a program).
  ["opencode", "opencode-go/kimi-k2.6", "Error: 429 opencode-go/kimi-k2.6 is not available right now, retry in 20s", null, "a passing state: 429, right now, retry in"],
  ["opencode", "opencode-go/kimi-k2.6", "opencode-go/kimi-k2.6 is not available, try again", null, "a passing state: try again"],
  ["opencode", "opencode-go/kimi-k2.6", "HTTP 503: model opencode-go/kimi-k2.6 not found upstream", null, "a passing state: a 5xx status"],
  ["opencode", "opencode-go/kimi-k2.6", "Model not found: opencode-go/kimi-k2.6, retry after 30s", null, "a passing state: retry after"],
  ["codex", "gpt-6.3-astra", "Fast mode for gpt-6.3-astra is not included in your plan", null, "a feature of the model: for <name>"],
  ["claude-code", "claude-opus-5-6", "1M context for claude-opus-5-6 isn't available on your plan", null, "a feature of the model: for <name>"],
  ["claude-code", "claude-opus-5-6", "Extended thinking with claude-opus-5-6 is not available on your account", null, "a feature of the model: with <name>"],
  // RV2c: only that occurrence of the name goes out of the text.
  ["opencode", "opencode-go/kimi-k2.6", "Error in opencode-go/kimi-k2.6: Model not found: opencode-go/kimi-k2.6", "unknown_model", "a name after `in`, and the refusal's own name after the words"],
  ["codex", "gpt-6.3-astra", "Fast mode for gpt-6.3-astra is not included in your plan; the gpt-6.3-astra model is not found", "unknown_model", "a feature of the model, and a refusal in the same text"],
  ["opencode", "opencode-go/kimi-k2.6", "provider.no-route opencode/gpt-5-nano while running opencode-go/kimi-k2.6", null, "another vendor/model between the label and ours (the title model)"],
  ["opencode", "opencode-go/kimi-k2.6", "provider.no-route opencode-go/kimi-k2.6", "unknown_model", "the label, then ours"],
];

describe("the words of refusals, by program (card RV2; docs/refusal-words.md)", () => {
  it.each(ROWS)("%s, %s: %j is %s (%s)", (_program, model, text, kind) => {
    expect(refusalKind(text, model)).toBe(kind);
  });
});
