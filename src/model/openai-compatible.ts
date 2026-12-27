/**
 * One structured call to an OpenAI-compatible chat endpoint (plan cd0de70):
 * the Nous Portal at https://inference-api.nousresearch.com/v1, whose OpenAI
 * models the owner's ChatGPT plan covers. What the config names: the base
 * URL, the model and the key's reference; the key itself is resolved by the
 * caller through the secrets module and sent as a bearer token, never in a
 * URL, a log line or an error, which carry the endpoint's own message and the
 * HTTP status only.
 *
 * The answer's shape is asked for twice over: as `response_format`
 * json_schema, strict, and in the system words, for an endpoint or model that
 * ignores the first. The reply is parsed and checked against the same schema
 * either way; a miss is asked about once more, with what missed, and counted
 * (`schemaRetries`). A second miss is a ModelError. Pictures go as data-URL
 * content parts after the words.
 *
 * Errors read as Gemini's do, "the model answered HTTP 402: …", so the run's
 * ModelRefusals counts a refusal here as it counts one there.
 */
import { ModelError, MODEL_TIMEOUT_MS, type ModelUsage } from "../front-page/model.ts";
import { restoreOptional, schemaMisses, toJsonSchema } from "./json-schema.ts";

export interface CompatibleCall {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  /** The answer's shape, in Gemini's form (json-schema.ts converts it). */
  schema: object;
  images?: readonly { mimeType: string; base64: string }[];
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface CompatibleAnswer {
  json: unknown;
  usage: ModelUsage;
  latencyMs: number;
  /** Re-asks for an answer that missed its schema: 0 or 1. */
  schemaRetries: number;
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string | { type: string; text?: string; image_url?: { url: string } }[] };

interface ChatResponse {
  choices?: { message?: { content?: string | { type?: string; text?: string }[] | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
  error?: { message?: string; metadata?: { raw?: unknown } } | string;
}

/** A second schema miss: a ModelError that still says what the two asks spent. */
export class SchemaMissError extends ModelError {
  readonly usage: ModelUsage;
  readonly latencyMs: number;
  constructor(message: string, usage: ModelUsage, latencyMs: number) {
    super(message);
    this.usage = usage;
    this.latencyMs = latencyMs;
  }
}

/** The reply's words: a string, or the text parts of a list; any ```json fence around them taken off. */
function replyText(content: unknown): string {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("") : "";
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);
  return (fenced ? fenced[1]! : text).trim();
}

/** An endpoint's words with the key taken out: some say back the key they were given, masked or whole; Google's are `AIza…`. */
export function withoutKey(message: string, apiKey: string): string {
  return (apiKey ? message.split(apiKey).join("[key]") : message).replace(/\b(?:sk|nous)-[A-Za-z0-9*_.-]{4,}|\bAIza[0-9A-Za-z_-]{20,}/gi, "[key]");
}

/** How much of an endpoint's words an error keeps. */
const ERROR_WORDS = 400;

const words = (value: unknown): string => (typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : JSON.stringify(value));

/**
 * What an endpoint said with a failure, whatever its body's shape: OpenAI's `{error: {message}}` (with a routing
 * gateway's `metadata.raw`, the upstream provider's own words, after it), `{error: "…"}`, `{message}`, `{detail}`
 * (FastAPI's, a string or a list), or plain text. Empty when it said nothing.
 */
export function endpointWords(body: unknown, raw: string): string {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    const error = b.error;
    if (error && typeof error === "object") {
      const e = error as Record<string, unknown>;
      const upstream = words((e.metadata as Record<string, unknown> | undefined)?.raw);
      const said = [words(e.message), upstream].filter(Boolean).join(" — ");
      if (said) return said;
      return words(error) === "{}" ? "" : words(error);
    }
    for (const key of ["error", "message", "detail"]) if (words(b[key])) return words(b[key]);
    return "";
  }
  return raw.trim();
}

const add = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** One chat completion: the reply's words and usage, or a ModelError. */
async function complete(call: CompatibleCall, messages: ChatMessage[], name: string, jsonSchema: object): Promise<{ text: string; usage: ModelUsage; latencyMs: number }> {
  const doFetch = call.fetch ?? fetch;
  const controller = new AbortController();
  const timeoutMs = call.timeoutMs ?? MODEL_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  let response: Response;
  try {
    response = await doFetch(`${call.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${call.apiKey}` },
      body: JSON.stringify({ model: call.model, messages, response_format: { type: "json_schema", json_schema: { name, strict: true, schema: jsonSchema } } }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new ModelError(controller.signal.aborted ? `the model did not answer within ${Math.round(timeoutMs / 1000)} s` : `the model could not be reached: ${(error as Error).message}`, true);
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Date.now() - started;
  const raw = await response.text().catch(() => "");
  let body: ChatResponse | null = null;
  try {
    body = JSON.parse(raw) as ChatResponse;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = endpointWords(body, raw);
    throw new ModelError(`the model answered HTTP ${response.status}${message ? `: ${withoutKey(message, call.apiKey).slice(0, ERROR_WORDS)}` : ""}`);
  }
  const choice = body?.choices?.[0];
  if (!choice?.message) throw new ModelError("the model returned no answer");
  if (choice.message.refusal) throw new ModelError(`the model declined: ${choice.message.refusal.slice(0, 200)}`);
  if (choice.finish_reason && !["stop", "end_turn"].includes(choice.finish_reason)) throw new ModelError(`the model stopped early (${choice.finish_reason})`);
  const usage = body?.usage;
  const thinking = usage?.completion_tokens_details?.reasoning_tokens ?? null;
  return {
    text: replyText(choice.message.content),
    latencyMs,
    usage: {
      promptTokens: usage?.prompt_tokens ?? null,
      // As Gemini counts it: the answer's tokens without the thinking, which is counted on its own.
      outputTokens: usage?.completion_tokens === undefined ? null : usage.completion_tokens - (thinking ?? 0),
      thinkingTokens: thinking,
    },
  };
}

/** The answer parsed and fitted to its schema, or why it does not fit. */
function fitted(schema: object, text: string): { json: unknown } | { misses: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { misses: ["the answer is not JSON"] };
  }
  const json = restoreOptional(schema, parsed);
  const misses = schemaMisses(schema, json);
  return misses.length > 0 ? { misses } : { json };
}

/** One structured call, with one re-ask when the answer misses its schema. */
export async function callOpenAICompatible(call: CompatibleCall): Promise<CompatibleAnswer> {
  const jsonSchema = toJsonSchema(call.schema);
  const system = `${call.system}\n\nAnswer with one JSON object only, no other words, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
  const user: ChatMessage["content"] = call.images?.length
    ? [{ type: "text", text: call.user }, ...call.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } }))]
    : call.user;
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const first = await complete(call, messages, "answer", jsonSchema);
  const answer = fitted(call.schema, first.text);
  if ("json" in answer) return { json: answer.json, usage: first.usage, latencyMs: first.latencyMs, schemaRetries: 0 };
  const again = await complete(
    call,
    [...messages, { role: "assistant", content: first.text }, { role: "user", content: `That answer does not match the schema (${answer.misses.join("; ")}). Answer again: one JSON object matching the schema, nothing else.` }],
    "answer",
    jsonSchema,
  );
  const usage = {
    promptTokens: add(first.usage.promptTokens, again.usage.promptTokens),
    outputTokens: add(first.usage.outputTokens, again.usage.outputTokens),
    thinkingTokens: add(first.usage.thinkingTokens, again.usage.thinkingTokens),
  };
  const second = fitted(call.schema, again.text);
  if ("misses" in second) throw new SchemaMissError(`the model's answer did not match its schema, asked twice: ${second.misses.join("; ")}`, usage, first.latencyMs + again.latencyMs);
  return { json: second.json, usage, latencyMs: first.latencyMs + again.latencyMs, schemaRetries: 1 };
}
