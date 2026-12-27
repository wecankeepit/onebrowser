/**
 * A bake (plan cd0de70): one stage's kept calls asked again on a named model,
 * each answer written beside the kept one as `<hash>.bake.<provider>.<model>.json`.
 * Nothing is promoted and nothing reads a bake's answer as a kept one: it is
 * what worker two's bake-off scores against Gemini's answers to the same calls.
 *
 * A call is asked only if it reads back as the call its hash names; one that
 * does not (a picture pruned, a file changed) is counted, not asked. A
 * billing or quota answer stops the bake, as it would set a make aside: the
 * rest would only be refused too.
 */
import { callHash } from "./collate.ts";
import { askEndpoint, CHECK_THINKING_BUDGET, COLLATE_THINKING_BUDGET, ModelRefusals, stageEndpoints, type CapturingDeps, type StageEndpoint, type StructuredStage } from "./assemble.ts";
import { callGeminiImage } from "./image-model.ts";
import type { BmoretgifConfig } from "../config/schema.ts";
import type { BmoretgifFiles } from "./files.ts";

/** How many calls a bake has in flight: well under the Portal's 400 a minute. */
export const BAKE_CONCURRENCY = 4;

/** What a bake replays: one of the structured stages, or the kept drawings and edits (plan 8413cf9). */
export type BakeStage = StructuredStage | "image";

/** The image models a picture bake may ask (plan 8413cf9), on the front page's key. */
export const IMAGE_BAKE_MODELS = ["gemini-2.5-flash-image", "gemini-3.1-flash-image", "gemini-3.1-flash-lite-image", "gemini-3-pro-image"] as const;

/** A bake's answers are named by provider and model, a model's "/" written "~" as the scorer reads it (bake-score.ts): `openai-compatible.openai~gpt-6-luna`. */
export function bakeSlug(endpoint: Pick<StageEndpoint, "provider" | "model">): string {
  return `${endpoint.provider}.${endpoint.model.toLowerCase().replace(/\//g, "~").replace(/[^a-z0-9._~-]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 120);
}

/**
 * Where a bake asks `model`: Gemini on the front page's key, or the base URL and key of an OpenAI-compatible endpoint
 * the config already names, the stage's own (or its fallback's) first, then any stage's. Never a URL or key the asker
 * names: a bake sends a key only where the config sends it. Null when the config names no such endpoint.
 */
export function bakeEndpoint(models: BmoretgifConfig["models"] | undefined, stage: BakeStage, provider: StageEndpoint["provider"], model: string): StageEndpoint | null {
  if (stage === "image") return provider === "gemini" && (IMAGE_BAKE_MODELS as readonly string[]).includes(model) ? { provider, model } : null;
  if (provider === "gemini") return { provider, model };
  const order: StructuredStage[] = [stage, ...(["ask", "check"] as const).filter((other) => other !== stage)];
  const named = order.flatMap((each) => (models?.[each] ? stageEndpoints(models[each], "") : [])).find((endpoint) => endpoint.provider === "openai-compatible" && endpoint.baseUrl && endpoint.key);
  return named ? { provider, model, baseUrl: named.baseUrl!, key: named.key! } : null;
}

export interface BakeOutcome {
  stage: BakeStage;
  provider: StageEndpoint["provider"];
  model: string;
  slug: string;
  /** Kept calls of the stage the bake was given. */
  total: number;
  asked: number;
  answered: number;
  failed: number;
  /** Calls that did not read back as their hash, not asked. */
  unreadable: number;
  schemaRetries: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  latencyMs: number;
  /** Why the bake stopped before the end: a billing or quota answer. */
  stopped: string | null;
}

export interface BakeDeps extends Pick<CapturingDeps, "call" | "callCompatible" | "callImage"> {
  files: Pick<BmoretgifFiles, "outputCalls" | "readOutputCall" | "writeBake"> & Partial<Pick<BmoretgifFiles, "writeBakePicture">>;
  keys: { gemini: () => Promise<string>; resolve: (ref: string) => Promise<string> };
  now?: () => Date;
  progress?: (done: number, total: number) => void;
}

export async function bake(deps: BakeDeps, options: { stage: BakeStage; endpoint: StageEndpoint; hashes?: readonly string[]; limit?: number }): Promise<BakeOutcome> {
  const { stage, endpoint } = options;
  const now = deps.now ?? (() => new Date());
  const all = options.hashes ? [...options.hashes] : deps.files.outputCalls(stage);
  const hashes = options.limit !== undefined ? all.slice(0, options.limit) : all;
  const slug = bakeSlug(endpoint);
  const thinkingBudget = stage === "check" ? CHECK_THINKING_BUDGET : COLLATE_THINKING_BUDGET;
  const outcome: BakeOutcome = { stage, provider: endpoint.provider, model: endpoint.model, slug, total: hashes.length, asked: 0, answered: 0, failed: 0, unreadable: 0, schemaRetries: 0, promptTokens: 0, outputTokens: 0, thinkingTokens: 0, latencyMs: 0, stopped: null };
  const refusals = new ModelRefusals();
  let next = 0;
  let done = 0;
  deps.progress?.(0, hashes.length);
  const worker = async () => {
    while (next < hashes.length && outcome.stopped === null) {
      const hash = hashes[next++]!;
      try {
        const call = deps.files.readOutputCall(hash);
        const readable = stage === "image" ? Boolean(call?.prompt) : Boolean(call?.system && call.user && call.schema);
        if (!call || call.kind !== stage || !readable || callHash(call.kind, call) !== hash) {
          outcome.unreadable++;
          continue;
        }
        outcome.asked++;
        const started = Date.now();
        const base = { at: now().toISOString(), stage, provider: endpoint.provider, model: endpoint.model };
        try {
          if (stage === "image") {
            // A drawing or an edit, asked of the named image model; its picture written beside the kept one, to look at.
            const picture = await (deps.callImage ?? callGeminiImage)({
              apiKey: await deps.keys.gemini(),
              model: endpoint.model,
              prompt: call.prompt!,
              ...(call.images ? { images: call.images } : {}),
              ...(call.aspectRatio ? { aspectRatio: call.aspectRatio } : {}),
            });
            const ms = Date.now() - started;
            const path = deps.files.writeBakePicture?.(hash, slug, picture.mimeType, picture.base64) ?? null;
            outcome.answered++;
            outcome.promptTokens += picture.usage.promptTokens ?? 0;
            outcome.outputTokens += picture.usage.outputTokens ?? 0;
            outcome.latencyMs += ms;
            deps.files.writeBake(hash, slug, { ...base, picture: path, mimeType: picture.mimeType, edit: Boolean(call.images?.length), usage: picture.usage, ms });
            continue;
          }
          const answer = await askEndpoint(deps, endpoint, deps.keys, thinkingBudget, { system: call.system!, user: call.user!, schema: call.schema!, ...(call.images ? { images: call.images } : {}) });
          outcome.answered++;
          outcome.schemaRetries += answer.schemaRetries;
          outcome.promptTokens += answer.usage.promptTokens ?? 0;
          outcome.outputTokens += answer.usage.outputTokens ?? 0;
          outcome.thinkingTokens += answer.usage.thinkingTokens ?? 0;
          outcome.latencyMs += answer.latencyMs;
          deps.files.writeBake(hash, slug, { ...base, answer: answer.json, usage: answer.usage, ms: answer.latencyMs, schemaRetries: answer.schemaRetries });
        } catch (error) {
          outcome.failed++;
          outcome.latencyMs += Date.now() - started;
          refusals.refused(stage === "image" ? "picture" : stage, error);
          deps.files.writeBake(hash, slug, { ...base, error: (error as Error).message, ms: Date.now() - started });
          const billing = refusals.billing;
          if (billing) outcome.stopped ??= `the model refused (${billing.status}, ${billing.words})`;
        }
      } finally {
        deps.progress?.(++done, hashes.length);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BAKE_CONCURRENCY, hashes.length) }, worker));
  return outcome;
}
