/**
 * The OpenAI-compatible call, plan cd0de70: our Gemini-form schemas as strict
 * JSON Schema, an answer fitted back to them, and one call to a fake endpoint
 * standing in for the Nous Portal. No request leaves the test.
 */
import { describe, expect, it } from "vitest";
import { restoreOptional, schemaMisses, toJsonSchema } from "../src/model/json-schema.ts";
import { callOpenAICompatible, SchemaMissError, withoutKey } from "../src/model/openai-compatible.ts";
import { CHECK_SCHEMA } from "../src/bmoretgif/check.ts";
import { ModelError } from "../src/front-page/model.ts";

const SCHEMA = {
  type: "OBJECT",
  properties: {
    verdict: { type: "STRING", enum: ["ok", "wrong"] },
    link: { type: "INTEGER", nullable: true, description: "a link's number" },
    why: { type: "STRING" },
    tags: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["verdict", "link", "tags"],
};

const KEY = "sk-xxxx-not-a-re" + "al-key-0123456789";

/** A fake endpoint: the replies it gives in turn, and every request it was sent. */
function endpoint(replies: ({ status?: number; body: unknown } | Error)[]) {
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    const reply = replies.shift()!;
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const chat = (content: string, usage = { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 10 } }) => ({
  body: { choices: [{ message: { content }, finish_reason: "stop" }], usage },
});

const call = (fetch: typeof globalThis.fetch, over: Partial<Parameters<typeof callOpenAICompatible>[0]> = {}) =>
  callOpenAICompatible({ baseUrl: "https://inference.example.test/v1/", apiKey: KEY, model: "openai/gpt-6-luna", system: "Check it.", user: "The card.", schema: SCHEMA, fetch, ...over });

describe("our schemas as strict JSON Schema", () => {
  it("lowers the types, requires every property, allows no other, and makes an optional one nullable", () => {
    expect(toJsonSchema(SCHEMA)).toEqual({
      type: "object",
      properties: {
        verdict: { type: "string", enum: ["ok", "wrong"] },
        link: { type: ["integer", "null"], description: "a link's number" },
        why: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["verdict", "link", "why", "tags"],
      additionalProperties: false,
    });
  });

  it("converts the check pass's schema, whose picture `why` is optional and nullable with an enum: the enum or null, as Anthropic's endpoint takes it (plan 7d5c903)", () => {
    const picture = (toJsonSchema(CHECK_SCHEMA) as any).properties.picture;
    expect(picture.required).toEqual(["verdict", "candidate", "why", "reason"]);
    expect(picture.properties.why.anyOf).toEqual([{ type: "string", enum: ["another event", "another date", "placeholder", "logo"] }, { type: "null" }]);
    expect(picture.properties.why).not.toHaveProperty("type");
    expect(picture.additionalProperties).toBe(false);
    // No enum anywhere carries a value its own type does not allow.
    const walk = (s: any): void => {
      if (!s || typeof s !== "object") return;
      if (s.enum) expect(s.enum.every((v: unknown) => typeof v === s.type || (s.type === "integer" && Number.isInteger(v)))).toBe(true);
      Object.values(s.properties ?? {}).forEach(walk);
      (s.anyOf ?? []).forEach(walk);
      walk(s.items);
    };
    walk(toJsonSchema(CHECK_SCHEMA));
  });

  it("keeps a nullable enum's description beside the choice, and a required enum as it was", () => {
    expect(toJsonSchema({ type: "STRING", enum: ["a", "b"], nullable: true, description: "which" })).toEqual({ description: "which", anyOf: [{ type: "string", enum: ["a", "b"] }, { type: "null" }] });
    expect(toJsonSchema({ type: "STRING", enum: ["a", "b"] })).toEqual({ type: "string", enum: ["a", "b"] });
  });

  it("fits back an answer to a nullable enum, null or a word, and still misses a word not in it", async () => {
    const schema = { type: "OBJECT", properties: { why: { type: "STRING", enum: ["x", "y"] } }, required: [] };
    expect(restoreOptional(schema, { why: null })).toEqual({});
    expect(schemaMisses(schema, { why: "x" })).toEqual([]);
    expect(schemaMisses(schema, { why: "z" })).toEqual(["why: not one of x, y"]);
  });

  it("takes back out the null strict mode forced on an optional property, and keeps a nullable one's", () => {
    expect(restoreOptional(SCHEMA, { verdict: "ok", link: null, why: null, tags: [] })).toEqual({ verdict: "ok", link: null, tags: [] });
  });

  it("says where an answer misses: a missing field, a wrong type, a word not in its enum", () => {
    expect(schemaMisses(SCHEMA, { verdict: "ok", link: null, tags: [] })).toEqual([]);
    expect(schemaMisses(SCHEMA, { verdict: "maybe", link: 1.5, tags: ["a", 2] })).toEqual(["verdict: not one of ok, wrong", "link: not an integer", "tags[1]: not a string"]);
    expect(schemaMisses(SCHEMA, { link: null })).toEqual(["verdict: missing", "tags: missing"]);
    expect(schemaMisses(SCHEMA, [])).toEqual(["the answer: not an object"]);
  });
});

describe("one call to an OpenAI-compatible endpoint", () => {
  it("asks with the key as a bearer token, the schema strict and in words, the pictures as data URLs", async () => {
    const fake = endpoint([chat('{"verdict":"ok","link":3,"why":null,"tags":["x"]}')]);
    const answer = await call(fake.fetch, { images: [{ mimeType: "image/jpeg", base64: "AAAA" }] });
    expect(answer).toEqual({ json: { verdict: "ok", link: 3, tags: ["x"] }, usage: { promptTokens: 100, outputTokens: 20, thinkingTokens: 10 }, latencyMs: expect.any(Number), schemaRetries: 0 });
    const [sent] = fake.sent;
    expect(sent!.url).toBe("https://inference.example.test/v1/chat/completions");
    expect(sent!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent!.body.model).toBe("openai/gpt-6-luna");
    expect(sent!.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "answer", strict: true, schema: toJsonSchema(SCHEMA) } });
    expect(sent!.body.messages[0].content).toMatch(/^Check it\.\n\nAnswer with one JSON object only.*"additionalProperties":false/s);
    expect(sent!.body.messages[1].content).toEqual([
      { type: "text", text: "The card." },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
    ]);
    expect(JSON.stringify(sent!.body)).not.toContain(KEY);
  });

  it("takes words without pictures as a plain string, and an answer in a ```json fence", async () => {
    const fake = endpoint([chat('```json\n{"verdict":"wrong","link":null,"tags":[]}\n```')]);
    expect((await call(fake.fetch)).json).toEqual({ verdict: "wrong", link: null, tags: [] });
    expect(fake.sent[0]!.body.messages[1].content).toBe("The card.");
  });

  it("asks once more when the answer misses its schema, saying what missed, and counts it", async () => {
    const fake = endpoint([chat('{"verdict":"maybe","link":null,"tags":[]}'), chat('{"verdict":"ok","link":null,"tags":[]}')]);
    const answer = await call(fake.fetch);
    expect(answer.schemaRetries).toBe(1);
    expect(answer.json).toEqual({ verdict: "ok", link: null, tags: [] });
    expect(answer.usage).toEqual({ promptTokens: 200, outputTokens: 40, thinkingTokens: 20 });
    const again = fake.sent[1]!.body.messages;
    expect(again.slice(-2)).toEqual([
      { role: "assistant", content: '{"verdict":"maybe","link":null,"tags":[]}' },
      { role: "user", content: expect.stringMatching(/^That answer does not match the schema \(verdict: not one of ok, wrong\)/) },
    ]);
  });

  it("fails a second miss, with what both asks spent", async () => {
    const fake = endpoint([chat("not json"), chat('{"link":null}')]);
    const error = await call(fake.fetch).catch((e) => e);
    expect(error).toBeInstanceOf(SchemaMissError);
    expect(error.message).toBe("the model's answer did not match its schema, asked twice: verdict: missing; tags: missing");
    expect(error.usage).toEqual({ promptTokens: 200, outputTokens: 40, thinkingTokens: 20 });
  });

  it("says a refusal as Gemini's are said, the status and the endpoint's words, never the key", async () => {
    const fake = endpoint([{ status: 402, body: { error: { message: `Insufficient credits for key ${KEY}; see https://portal.example.test/billing` } } }]);
    const error = await call(fake.fetch).catch((e) => e);
    expect(error).toBeInstanceOf(ModelError);
    expect(error.message).toBe("the model answered HTTP 402: Insufficient credits for key [key]; see https://portal.example.test/billing");
    expect(error.network).toBe(false);
    expect(withoutKey("Incorrect API key provided: sk-abc1****wxyz", "other")).toBe("Incorrect API key provided: [key]");
    expect(withoutKey("API key not valid: AIzaSyA0123456789ex" + "amplehijklmnopqrstuv.", "")).toBe("API key not valid: [key].");
  });

  it("keeps the endpoint's words whatever its failure's shape, bounded and without the key (plan 7d5c903)", async () => {
    const said = async (status: number, body: string) => {
      const fetch = (async () => new Response(body, { status })) as unknown as typeof globalThis.fetch;
      return (await call(fetch).catch((e) => e)).message as string;
    };
    expect(await said(400, JSON.stringify({ error: { message: "Provider returned error", metadata: { raw: '{"message":"schema: enum with null"}' } } }))).toBe(
      'the model answered HTTP 400: Provider returned error — {"message":"schema: enum with null"}',
    );
    expect(await said(400, JSON.stringify({ error: { code: 400, type: "invalid_request_error" } }))).toBe('the model answered HTTP 400: {"code":400,"type":"invalid_request_error"}');
    expect(await said(400, JSON.stringify({ error: "bad schema" }))).toBe("the model answered HTTP 400: bad schema");
    expect(await said(422, JSON.stringify({ detail: [{ loc: ["body", "response_format"], msg: "bad" }] }))).toBe('the model answered HTTP 422: [{"loc":["body","response_format"],"msg":"bad"}]');
    expect(await said(400, JSON.stringify({ message: `no such key ${KEY}` }))).toBe("the model answered HTTP 400: no such key [key]");
    expect(await said(502, "upstream timed out\n")).toBe("the model answered HTTP 502: upstream timed out");
    expect(await said(400, "")).toBe("the model answered HTTP 400");
    expect(await said(400, "{}")).toBe("the model answered HTTP 400");
    expect((await said(400, "x".repeat(5000))).length).toBe("the model answered HTTP 400: ".length + 400);
  });

  it("calls an unreachable endpoint a network failure, and a cut-off or declined answer a failure", async () => {
    expect((await call(endpoint([new Error("ECONNRESET")]).fetch).catch((e) => e)).network).toBe(true);
    const cut = endpoint([{ body: { choices: [{ message: { content: "{" }, finish_reason: "length" }] } }]);
    expect((await call(cut.fetch).catch((e) => e)).message).toBe("the model stopped early (length)");
    const declined = endpoint([{ body: { choices: [{ message: { content: null, refusal: "I can't help with that." }, finish_reason: "stop" }] } }]);
    expect((await call(declined.fetch).catch((e) => e)).message).toBe("the model declined: I can't help with that.");
  });
});
