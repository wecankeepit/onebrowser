/**
 * The language calls off Gemini, plan cd0de70: `ask` and `check` routed per
 * stage by the config to an OpenAI-compatible endpoint, with a fallback tried
 * once when the first is refused or fails in passing; a grounded description
 * asked once more when no answer came; each failed call said in one line; what each model spent in the run's counts;
 * each call kept beside its answer; and a bake, one stage's kept calls asked
 * again on a named model with the answers written beside the kept ones.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp, daemonSecretRefs } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import { bmoretgifModels, CHECK_MODEL, IMAGE_MODEL, imageModelOf, ModelRefusals, ModelTally, modelSetAside, stageEndpoints, watchedModels } from "../src/bmoretgif/assemble.ts";
import { bake, bakeEndpoint, bakeSlug } from "../src/bmoretgif/bake.ts";
import { bakeFileName, bakeRecord, stageOf, type KeptCall } from "../src/bmoretgif/bake-score.ts";
import { callHash, remembering, searchCounted, type CollateDeps } from "../src/bmoretgif/collate.ts";
import { ModelError, type callGemini } from "../src/front-page/model.ts";
import { PictureRefused } from "../src/bmoretgif/image-model.ts";
import type { callOpenAICompatible } from "../src/model/openai-compatible.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const withBlock = (block: Record<string, unknown>) => configYaml((doc: any) => (doc.bmoretgif = block));
const NOUS = { provider: "openai-compatible", model: "openai/gpt-6-luna", base_url: "https://inference.example.test/v1", key: "NOUS_API_KEY" };
const SCHEMA = { type: "OBJECT", properties: { verdict: { type: "STRING" } }, required: ["verdict"] };
const usage = { promptTokens: 100, outputTokens: 20, thinkingTokens: 5 };

describe("the models block", () => {
  it("is empty by default, reads a bare key name as env:, and takes the fallback's URL and key from the first", () => {
    expect(parseConfig(withBlock({})).bmoretgif!.models).toEqual({});
    const models = parseConfig(withBlock({ models: { check: { ...NOUS, fallback: { provider: "openai-compatible", model: "qwen/qwen3.8-flash" } } } })).bmoretgif!.models;
    expect(models.check).toEqual({ ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "openai-compatible", model: "qwen/qwen3.8-flash" } });
    expect(stageEndpoints(models.check, CHECK_MODEL)).toEqual([
      { provider: "openai-compatible", model: "openai/gpt-6-luna", baseUrl: "https://inference.example.test/v1", key: "env:NOUS_API_KEY" },
      { provider: "openai-compatible", model: "qwen/qwen3.8-flash", baseUrl: "https://inference.example.test/v1", key: "env:NOUS_API_KEY" },
    ]);
    expect(stageEndpoints(undefined, CHECK_MODEL)).toEqual([{ provider: "gemini", model: CHECK_MODEL }]);
  });

  it("refuses a literal key, a missing URL or key, an http URL, a Gemini model naming either, and an unknown stage", () => {
    for (const models of [
      { check: { ...NOUS, key: "value:sk-literal" } },
      { check: { ...NOUS, base_url: undefined } },
      { ask: { ...NOUS, key: undefined } },
      { ask: { ...NOUS, base_url: "http://inference.example.test/v1" } },
      { ask: { provider: "gemini", model: "gemini-2.5-flash", key: "NOUS_API_KEY" } },
      { ask: { provider: "gemini", model: "gemini-2.5-flash", fallback: { provider: "openai-compatible", model: "x" } } },
      { describe: { ...NOUS, key: undefined } },
      { describe: { provider: "gemini", model: "gemini-2.5-flash", base_url: "https://inference.example.test/v1" } },
      { write: NOUS },
    ]) {
      expect(() => parseConfig(withBlock({ models: JSON.parse(JSON.stringify(models)) })), JSON.stringify(models)).toThrow();
    }
    // A Gemini first with an openai-compatible fallback naming its own: the live make stays on Gemini.
    expect(() => parseConfig(withBlock({ models: { check: { provider: "gemini", model: "gemini-2.5-flash", fallback: NOUS } } }))).not.toThrow();
  });

  it("routes the describe stage in ask's and check's shape, read by stageEndpoints as they are (card 9's writer)", () => {
    const models = parseConfig(withBlock({ models: { describe: { ...NOUS, fallback: { provider: "gemini", model: "gemini-2.5-flash" } } } })).bmoretgif!.models;
    expect(models.describe).toEqual({ ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "gemini", model: "gemini-2.5-flash" } });
    expect(stageEndpoints(models.describe, "gemini-2.5-flash")).toEqual([
      { provider: "openai-compatible", model: "openai/gpt-6-luna", baseUrl: "https://inference.example.test/v1", key: "env:NOUS_API_KEY" },
      { provider: "gemini", model: "gemini-2.5-flash" },
    ]);
    // Its key is named among the daemon's secrets for the presence check, once, as a routed stage's is.
    const config = parseConfig(withBlock({ models: { ask: NOUS, describe: NOUS } }));
    expect(daemonSecretRefs(config)).toEqual([
      { owner: "bmoretgif", ref: "env:MAPS_API_KEY" },
      { owner: "bmoretgif", ref: "env:NOUS_API_KEY" },
    ]);
  });

  it("names the image model, Gemini's only, gemini-2.5-flash-image when absent (plan 8413cf9)", () => {
    expect(imageModelOf(parseConfig(withBlock({})).bmoretgif!.models)).toBe(IMAGE_MODEL);
    const models = parseConfig(withBlock({ models: { image: { provider: "gemini", model: "gemini-3.1-flash-lite-image" } } })).bmoretgif!.models;
    expect(imageModelOf(models)).toBe("gemini-3.1-flash-lite-image");
    for (const image of [{ provider: "openai-compatible", model: "x" }, { provider: "gemini", model: "Gemini 3" }, { provider: "gemini", model: "gemini-3.1-flash-image", key: "NOUS_API_KEY" }]) {
      expect(() => parseConfig(withBlock({ models: { image } })), JSON.stringify(image)).toThrow();
    }
    // It names no key: the daemon's secrets are as they were.
    expect(daemonSecretRefs(parseConfig(withBlock({ models: { image: { provider: "gemini", model: "gemini-3.1-flash-image" } } })))).toEqual([{ owner: "bmoretgif", ref: "env:MAPS_API_KEY" }]);
  });

  it("names each routed key once among the daemon's secrets, for the presence check", () => {
    const config = parseConfig(withBlock({ models: { ask: NOUS, check: { ...NOUS, fallback: { provider: "openai-compatible", model: "z", key: "OTHER_KEY" } } } }));
    expect(daemonSecretRefs(config)).toEqual([
      { owner: "bmoretgif", ref: "env:MAPS_API_KEY" },
      { owner: "bmoretgif", ref: "env:NOUS_API_KEY" },
      { owner: "bmoretgif", ref: "env:OTHER_KEY" },
    ]);
  });
});

/** The model calls, faked: Gemini's and the endpoint's, each answering or throwing in turn. */
function fakes(compatible: (Error | unknown)[] = [], gemini: (Error | unknown)[] = []) {
  const asked = { gemini: [] as Parameters<typeof callGemini>[0][], compatible: [] as Parameters<typeof callOpenAICompatible>[0][] };
  const resolved: string[] = [];
  const deps = {
    call: (async (call) => {
      asked.gemini.push(call);
      const next = gemini.length ? gemini.shift() : { verdict: "gemini" };
      if (next instanceof Error) throw next;
      return { json: next, usage, latencyMs: 7 };
    }) as typeof callGemini,
    callCompatible: (async (call) => {
      asked.compatible.push(call);
      const next = compatible.shift();
      if (next instanceof Error) throw next;
      return { json: next, usage, latencyMs: 11, schemaRetries: 0 };
    }) as typeof callOpenAICompatible,
    callImage: async () => ({ mimeType: "image/png", base64: "AA", usage: { promptTokens: 3, outputTokens: 4 } }),
    callGrounded: async () => ({ text: "words", grounded: true, citations: [], sources: [], usage: { promptTokens: 1, outputTokens: 2 } }),
  };
  const routing = (models: any, tally = new ModelTally()) => ({ models, resolve: async (ref: string) => (resolved.push(ref), `key-of-${ref}`), tally });
  return { deps, asked, resolved, routing };
}

const refused402 = () => new ModelError("the model answered HTTP 402: Insufficient credits; see https://portal.example.test/billing");

describe("the routed stages", () => {
  it("draws and edits on the image model the config names, its spend tallied under it (plan 8413cf9)", async () => {
    const f = fakes();
    const drawn: string[] = [];
    (f.deps as { callImage: unknown }).callImage = async (call: { model: string }) => (drawn.push(call.model), { mimeType: "image/png", base64: "AA", usage: { promptTokens: 3, outputTokens: 4 } });
    const tally = new ModelTally();
    const routed = bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing({ image: { provider: "gemini", model: "gemini-3.1-flash-image" } }, tally));
    await routed.image({ prompt: "Create a black and white illustration." });
    expect(drawn).toEqual(["gemini-3.1-flash-image"]);
    expect(Object.keys(tally.counts)).toEqual(["image gemini gemini-3.1-flash-image"]);
    await bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(undefined)).image({ prompt: "p" });
    expect(drawn.at(-1)).toBe(IMAGE_MODEL);
  });

  it("asks Gemini as before when the config routes nothing: the block's model for ask, CHECK_MODEL for check", async () => {
    const f = fakes();
    const tally = new ModelTally();
    const models = bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(undefined, tally));
    await models.ask({ system: "s", user: "u", schema: SCHEMA });
    expect(await models.check({ system: "s", user: "u", schema: SCHEMA })).toEqual({ json: { verdict: "gemini" }, usage });
    expect(f.asked.gemini.map((c) => [c.model, c.apiKey, c.thinkingBudget])).toEqual([
      ["gemini-2.5-flash", "gemini-key", 1024],
      [CHECK_MODEL, "gemini-key", 1024],
    ]);
    expect(f.asked.compatible).toEqual([]);
    expect(tally.counts).toEqual({
      "ask gemini gemini-2.5-flash": { calls: 1, failed: 0, fallbacks: 0, promptTokens: 100, outputTokens: 20, thinkingTokens: 5, latencyMs: 7, schemaRetries: 0 },
      [`check gemini ${CHECK_MODEL}`]: { calls: 1, failed: 0, fallbacks: 0, promptTokens: 100, outputTokens: 20, thinkingTokens: 5, latencyMs: 7, schemaRetries: 0 },
    });
  });

  it("sends a routed stage to the endpoint on its own key, pictures and all; grounding and pictures stay on Gemini", async () => {
    const f = fakes([{ verdict: "luna" }]);
    const tally = new ModelTally();
    const models = bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(parseConfig(withBlock({ models: { check: NOUS } })).bmoretgif!.models, tally));
    const images = [{ mimeType: "image/jpeg", base64: "AAAA" }];
    expect(await models.check({ system: "s", user: "u", schema: SCHEMA, images })).toEqual({ json: { verdict: "luna" }, usage });
    expect(f.asked.compatible).toEqual([{ baseUrl: "https://inference.example.test/v1", apiKey: "key-of-env:NOUS_API_KEY", model: "openai/gpt-6-luna", system: "s", user: "u", schema: SCHEMA, images }]);
    await models.describe({ system: "s", user: "u" });
    await models.image({ prompt: "p" });
    expect(Object.keys(tally.counts)).toEqual(["check openai-compatible openai/gpt-6-luna", "describe gemini gemini-2.5-flash", `image gemini ${IMAGE_MODEL}`]);
    expect(tally.counts[`image gemini ${IMAGE_MODEL}`]).toMatchObject({ calls: 1, promptTokens: 3, outputTokens: 4 });
  });

  it("writes with the describe stage only when the block names one, its spend beside the grounded call's by provider", async () => {
    const f = fakes([{ description: "Luna's words." }]);
    const tally = new ModelTally();
    const models = bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(parseConfig(withBlock({ models: { describe: NOUS } })).bmoretgif!.models, tally));
    const images = [{ mimeType: "image/jpeg", base64: "AAAA" }];
    expect(await models.write!({ system: "s", user: "u", schema: SCHEMA, images })).toEqual({ description: "Luna's words." });
    expect(f.asked.compatible).toEqual([{ baseUrl: "https://inference.example.test/v1", apiKey: "key-of-env:NOUS_API_KEY", model: "openai/gpt-6-luna", system: "s", user: "u", schema: SCHEMA, images }]);
    await models.describe({ system: "s", user: "u" });
    expect(Object.keys(tally.counts).sort()).toEqual(["describe gemini gemini-2.5-flash", "describe openai-compatible openai/gpt-6-luna"]);
    // Absent from the block: no writer, the grounded call as before.
    expect(bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(undefined)).write).toBeUndefined();
    expect(bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(parseConfig(withBlock({ models: { check: NOUS } })).bmoretgif!.models)).write).toBeUndefined();
  });

  it("resolves a grounded answer's cited redirects before it is kept, and adds them up for the run's counts", async () => {
    const f = fakes();
    const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x";
    const located: string[] = [];
    const deps = {
      ...f.deps,
      callGrounded: async () => ({ text: "words", grounded: true, citations: [{ text: "words", uri: redirect, title: "friends.test" }], sources: [{ uri: redirect, title: "friends.test" }], usage: { promptTokens: 1, outputTokens: 2 } }),
      locate: async (url: string) => (located.push(url), "https://friends.test/fair"),
    };
    const pages = { resolved: 0, unresolved: 0, skipped: 0 };
    const models = bmoretgifModels(deps, "gemini-2.5-flash", async () => "gemini-key", { ...f.routing(undefined), pages });
    const answer = await models.describe({ system: "s", user: "u" });
    expect(answer?.sources).toEqual([{ uri: redirect, url: "https://friends.test/fair", title: "friends.test" }]);
    expect(answer?.citations?.[0]?.url).toBe("https://friends.test/fair");
    await models.describe({ system: "s", user: "u2" });
    expect(located).toEqual([redirect, redirect]);
    expect(pages).toEqual({ resolved: 2, unresolved: 0, skipped: 0 });
  });

  it("tries the fallback once when the first is refused, and counts it", async () => {
    const f = fakes([refused402(), { verdict: "qwen" }]);
    const tally = new ModelTally();
    const config = parseConfig(withBlock({ models: { check: { ...NOUS, fallback: { provider: "openai-compatible", model: "qwen/qwen3.8-flash" } } } })).bmoretgif!.models;
    const models = bmoretgifModels(f.deps, "gemini-2.5-flash", async () => "gemini-key", f.routing(config, tally));
    expect((await models.check({ system: "s", user: "u", schema: SCHEMA }))!.json).toEqual({ verdict: "qwen" });
    expect(f.asked.compatible.map((c) => c.model)).toEqual(["openai/gpt-6-luna", "qwen/qwen3.8-flash"]);
    // One key, resolved once, for both.
    expect(f.resolved).toEqual(["env:NOUS_API_KEY"]);
    expect(tally.counts["check openai-compatible openai/gpt-6-luna"]).toMatchObject({ calls: 1, failed: 1 });
    expect(tally.counts["check openai-compatible qwen/qwen3.8-flash"]).toMatchObject({ calls: 1, failed: 0, fallbacks: 1 });
  });

  it("does not try the fallback for what is an answer: a schema miss", async () => {
    for (const error of [new ModelError("the model's answer did not match its schema, asked twice: verdict: missing")]) {
      const f = fakes([error, { verdict: "never" }]);
      const models = bmoretgifModels(f.deps, "m", async () => "k", f.routing({ ask: { ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "gemini", model: "gemini-2.5-flash" } } }));
      await expect(models.ask({ system: "s", user: "u", schema: SCHEMA })).rejects.toBe(error);
      expect(f.asked.gemini).toEqual([]);
    }
  });

  it("tries the fallback for a failure in passing: a server error, no answer from the endpoint, a timeout (run 50's collation 502)", async () => {
    for (const error of [new ModelError("the model answered HTTP 502: <!DOCTYPE html>"), new ModelError("the model answered HTTP 503"), new ModelError("the model could not be reached: fetch failed", true), new ModelError("the model did not answer within 120 s", true)]) {
      const f = fakes([error]);
      const tally = new ModelTally();
      const models = bmoretgifModels(f.deps, "m", async () => "k", f.routing({ ask: { ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "gemini", model: "gemini-2.5-flash" } } }, tally));
      expect(await models.ask({ system: "s", user: "u", schema: SCHEMA })).toEqual({ verdict: "gemini" });
      expect(f.asked.gemini).toHaveLength(1);
      expect(tally.counts["ask openai-compatible openai/gpt-6-luna"]).toMatchObject({ calls: 1, failed: 1 });
      expect(tally.counts["ask gemini gemini-2.5-flash"]).toMatchObject({ calls: 1, failed: 0, fallbacks: 1 });
    }
  });

  it("refused by both: the fallback's words first, so the run's refusals count its status, and the make is set aside", async () => {
    const f = fakes([new ModelError("the model answered HTTP 429: plan allowance used up")], [refused402()]);
    const refusals = new ModelRefusals();
    const routed = bmoretgifModels(f.deps, "m", async () => "k", f.routing({ check: { ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "gemini", model: "gemini-2.5-flash" } } }));
    const { check } = watchedModels(routed, { ask: "collation", image: "picture", describe: "blurb", check: "check" }, refusals);
    const error = await check({ system: "s", user: "u", schema: SCHEMA }).catch((e) => e);
    expect(error.message).toBe("the model answered HTTP 402: Insufficient credits; see https://portal.example.test/billing; asked after openai/gpt-6-luna was refused: the model answered HTTP 429: plan allowance used up");
    expect(refusals.tally).toBe("check 402 1");
    expect(refusals.billing).toEqual({ status: 402, words: "payment required", stage: "check", link: "https://portal.example.test/billing" });
    expect(modelSetAside({ checkCalls: 1, checkUnanswered: 1 }, refusals)).toBe("the model refused 1 of 1 checks (402, payment required)");
  });
});

describe("a call that fails", () => {
  const grounding = (answers: (Error | null)[]) => {
    const asked: string[] = [];
    const callGrounded = async (call: { user: string }) => {
      asked.push(call.user);
      const next = answers.shift();
      if (next) throw next;
      return { text: "words", grounded: true, citations: [], sources: [], usage: { promptTokens: 1, outputTokens: 2 } };
    };
    return { asked, callGrounded };
  };

  it("asks a grounded description once more when no answer came, and no more (run 50's blurb timeout)", async () => {
    for (const error of [new ModelError("the model could not be reached: The operation was aborted due to timeout", true), new ModelError("the model could not be reached: fetch failed", true)]) {
      const f = fakes();
      const g = grounding([error, null]);
      const tally = new ModelTally();
      const models = bmoretgifModels({ ...f.deps, callGrounded: g.callGrounded as never }, "gemini-2.5-flash", async () => "k", f.routing(undefined, tally));
      expect((await models.describe({ system: "s", user: "u" }))?.text).toBe("words");
      expect(g.asked).toEqual(["u", "u"]);
      expect(tally.counts["describe gemini gemini-2.5-flash"]).toMatchObject({ calls: 2, failed: 1 });
    }
    const f = fakes();
    const twice = grounding([new ModelError("the model could not be reached: The operation was aborted due to timeout", true), new ModelError("the model could not be reached: The operation was aborted due to timeout", true)]);
    const models = bmoretgifModels({ ...f.deps, callGrounded: twice.callGrounded as never }, "gemini-2.5-flash", async () => "k", f.routing(undefined));
    const error = await models.describe({ system: "s", user: "u" }).catch((e) => e);
    expect(error.message).toBe("the model could not be reached: The operation was aborted due to timeout, after one retry");
    expect(error.network).toBe(true);
    expect(twice.asked).toHaveLength(2);
  });

  it("does not ask a grounded description again for a refusal or an answer", async () => {
    for (const error of [new ModelError("the model answered HTTP 429: quota"), new ModelError("the model answered with no words (SAFETY)")]) {
      const f = fakes();
      const g = grounding([error, null]);
      const models = bmoretgifModels({ ...f.deps, callGrounded: g.callGrounded as never }, "gemini-2.5-flash", async () => "k", f.routing(undefined));
      await expect(models.describe({ system: "s", user: "u" })).rejects.toBe(error);
      expect(g.asked).toHaveLength(1);
    }
  });

  it("says each failed call in one daemon line: stage, model, class, the first 120 characters of its words", async () => {
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const log = { warn: (fields: Record<string, unknown>, msg: string) => void lines.push({ fields, msg }) };
    const page = `the model answered HTTP 502: <!DOCTYPE html>${"<p>bad gateway</p>".repeat(20)}`;
    const f = fakes([new ModelError(page)], [new ModelError("the model answered HTTP 500: also down")]);
    const g = grounding([new ModelError("the model could not be reached: The operation was aborted due to timeout", true), null]);
    const models = bmoretgifModels({ ...f.deps, callGrounded: g.callGrounded as never }, "gemini-2.5-flash", async () => "k", {
      ...f.routing({ ask: { ...NOUS, key: "env:NOUS_API_KEY", fallback: { provider: "gemini", model: "gemini-2.5-flash" } } }),
      log: log as never,
    });
    await models.ask({ system: "s", user: "u", schema: SCHEMA }).catch(() => null);
    await models.describe({ system: "s", user: "u" });
    expect(lines.map((line) => line.msg)).toEqual([
      "bmoreTGIF ask call on openai/gpt-6-luna failed: 502",
      "bmoreTGIF ask call on gemini-2.5-flash failed: 500",
      "bmoreTGIF describe call on gemini-2.5-flash failed: timeout",
    ]);
    expect(lines[0]!.fields).toEqual({ stage: "ask", model: "openai/gpt-6-luna", status: "502", said: page.slice(0, 120) });
    expect((lines[0]!.fields.said as string).length).toBe(120);
    expect(lines[2]!.fields).toMatchObject({ stage: "describe", status: "timeout" });
  });
});

describe("each call kept beside its answer", () => {
  let dir: string;
  let files: BmoretgifFiles;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-calls-"));
    files = new BmoretgifFiles(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const picture = Buffer.from("a poster's bytes").toString("base64");
  const asked = { system: "Check it.", user: "The card.", schema: SCHEMA, images: [{ mimeType: "image/jpeg", base64: picture }] };

  it("reads a call back as it was asked, its picture stored once by its bytes' hash", () => {
    const hash = callHash("check", asked);
    files.writeOutputCall(hash, "check", asked);
    const other = { ...asked, user: "Another card." };
    files.writeOutputCall(callHash("check", other), "check", other);
    const back = files.readOutputCall(hash)!;
    expect(back).toEqual({ kind: "check", ...asked });
    expect(callHash(back.kind, back)).toBe(hash);
    expect(readdirSync(join(dir, "outputs", "pictures")).flatMap((shard) => readdirSync(join(dir, "outputs", "pictures", shard)))).toHaveLength(1);
    expect(files.outputCalls("check").sort()).toEqual([hash, callHash("check", other)].sort());
    expect(files.outputCalls("ask")).toEqual([]);
  });

  it("keeps the stage and the happening a call was asked for, which its hash leaves out (plans 0ff3058, 06d3738)", async () => {
    const counts = { outputsReused: 0, outputsKept: 0 };
    const deps = remembering({ files, ask: async () => ({ blurb: "words" }) } as unknown as CollateDeps, counts);
    await deps.ask({ system: "s", user: "u", schema: SCHEMA, stage: "blurb", happening: "2026-10-30-a-show" });
    const hash = callHash("ask", { system: "s", user: "u", schema: SCHEMA });
    expect(callHash("ask", { system: "s", user: "u", schema: SCHEMA, stage: "blurb", happening: "x" } as never)).toBe(hash);
    expect(JSON.parse(readFileSync(join(dir, "outputs", hash.slice(0, 2), `${hash}.call.json`), "utf8"))).toEqual({ kind: "ask", stage: "blurb", happening: "2026-10-30-a-show", system: "s", user: "u", prompt: null, schema: SCHEMA, pictures: [] });
  });

  it("keeps a writer's answer and reuses it (card 9)", async () => {
    const counts = { outputsReused: 0, outputsKept: 0 };
    let made = 0;
    const deps = remembering({ files, ask: async () => ({}), write: async () => (made++, { description: "words" }) } as unknown as CollateDeps, counts);
    const call = { system: "You write the description", user: "A show", schema: SCHEMA };
    expect(await deps.write!(call)).toEqual({ description: "words" });
    expect(await deps.write!(call)).toEqual({ description: "words" });
    expect(made).toBe(1);
    expect(counts.outputsReused).toBe(1);
  });

  it("keeps a search's answer and reuses it uncounted; never keeps a failed one", async () => {
    const counts = { outputsReused: 0, outputsKept: 0, searchCalls: 0, searchFound: 0, searchFailed: 0, searchDeclined: 0, searchTokens: { cacheRead: 0, cacheCreation: 0, output: 0 } };
    let made = 0;
    const answer = { text: "https://own.test/e", grounded: true, citations: [], sources: [] };
    const ok = { ok: true, failure: null, answer, device: "mini", steps: 2, usage: { output_tokens: 5 } };
    const deps = remembering(searchCounted({ files, ask: async () => ({}), search: () => (made++, Promise.resolve(ok)) } as unknown as CollateDeps, counts), counts);
    const call = { system: "You find the web page", user: "A show" };
    expect(await deps.search!(call)).toEqual(ok);
    expect(await deps.search!(call)).toEqual(ok);
    expect(made).toBe(1);
    expect(counts).toMatchObject({ searchCalls: 1, searchFound: 1, outputsReused: 1, searchTokens: { cacheRead: 0, cacheCreation: 0, output: 5 } });
    const failing = remembering(searchCounted({ files, ask: async () => ({}), search: () => (made++, Promise.resolve({ ...ok, ok: false, answer: null })) } as unknown as CollateDeps, counts), counts);
    const other = { system: "You find the web page", user: "Another show" };
    expect(await failing.search!(other)).toBeNull();
    expect(await failing.search!(other)).toBeNull();
    expect(made).toBe(3);
    expect(counts.searchFailed).toBe(2);
  });

  /** Card 6: own pages are asked at effort 2 from run 55; run 54's answers at 1 must not stand for them. */
  it("keeps a search asked at another effort than 1 apart, and one at 1 as run 54 kept it", async () => {
    const counts = { outputsReused: 0, outputsKept: 0 };
    const made: (string | undefined)[] = [];
    const ok = { ok: true, failure: null, answer: { text: "NONE", grounded: true, citations: [], sources: [] }, device: null, steps: 2, usage: null };
    const deps = remembering({ files, ask: async () => ({}), search: (call: { kind?: string }) => (made.push(call.kind), Promise.resolve(ok)) } as unknown as CollateDeps, counts);
    const call = { system: "You find the web page", user: "A show" };
    // Run 54's answer, kept under the call alone.
    await deps.search!(call);
    expect(files.readOutput(callHash("search", call), new Date())).not.toBeNull();
    // An own page's search, at 2: asked again, its kind passed on, and kept apart.
    await deps.search!({ ...call, kind: "ownpage" });
    await deps.search!({ ...call, kind: "ownpage" });
    // A performer's, a time's and the writer's, at 1: run 54's answer reused.
    for (const kind of ["performer", "times", "facts"] as const) await deps.search!({ ...call, kind });
    expect(made).toEqual([undefined, "ownpage"]);
    expect(counts.outputsReused).toBe(4);
    expect(files.readOutputCall(callHash("search effort 2", call))).toEqual({ kind: "search effort 2", ...call });
  });

  it("is kept by collation's memory when a call is answered and when its answer is reused; prunes with its answer", async () => {
    let calls = 0;
    const counts = { outputsReused: 0, outputsKept: 0 };
    const deps = remembering({ files, ask: async () => ({ verdict: "ok", n: ++calls }) } as unknown as CollateDeps, counts);
    await deps.ask({ system: "s", user: "u", schema: SCHEMA });
    const hash = callHash("ask", { system: "s", user: "u", schema: SCHEMA });
    expect(files.readOutputCall(hash)).toEqual({ kind: "ask", system: "s", user: "u", schema: SCHEMA });
    // An answer kept before calls were (run 26's): its call is kept when it is reused.
    const old = { system: "s2", user: "u2", schema: SCHEMA };
    files.writeOutput(callHash("ask", old), { verdict: "kept" });
    expect(await deps.ask(old)).toEqual({ verdict: "kept" });
    expect(files.readOutputCall(callHash("ask", old))).toEqual({ kind: "ask", ...old });
    expect(calls).toBe(1);
    files.writeBake(hash, "openai-compatible.x", { json: 1 });
    expect(files.pruneOutputs(-1)).toBe(2);
    expect(readdirSync(join(dir, "outputs", hash.slice(0, 2)))).toEqual([]);
  });
});

describe("a kept-only make's memory (plan ae7e658)", () => {
  let dir: string;
  let files: BmoretgifFiles;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-kept-"));
    files = new BmoretgifFiles(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("answers from kept answers only, a grounded one however old, keeps their calls, and makes no call without one", async () => {
    let made = 0;
    const counts = { outputsReused: 0, outputsKept: 0, outputsUnkept: 0 };
    const deps = remembering(
      { files, kept: "only", now: () => new Date("2026-10-27T12:00:00Z"), ask: async () => (made++, {}), describe: async () => (made++, { text: "new", grounded: true, citations: [], sources: [] }) } as unknown as CollateDeps,
      counts,
    );
    const kept = { system: "s", user: "kept", schema: SCHEMA };
    files.writeOutput(callHash("ask", kept), { verdict: "gemini" });
    const grounded = { system: "s", user: "searched" };
    files.writeOutput(callHash("describe", grounded), { text: "old", grounded: true }, new Date("2026-10-25T12:00:00Z"));
    expect(await deps.ask(kept)).toEqual({ verdict: "gemini" });
    expect((await deps.describe!(grounded))!.text).toBe("old");
    await expect(deps.ask({ system: "s", user: "changed", schema: SCHEMA })).rejects.toThrow("not kept: a kept-only make asks no model (ask)");
    expect(made).toBe(0);
    expect(counts).toEqual({ outputsReused: 2, outputsKept: 0, outputsUnkept: 1 });
    expect(files.outputCalls().sort()).toEqual([callHash("ask", kept), callHash("describe", grounded)].sort());
  });

  it("asks no model even when memory is off", async () => {
    let made = 0;
    const deps = remembering({ files, kept: "only", remember: false, ask: async () => (made++, {}) } as unknown as CollateDeps, { outputsReused: 0, outputsKept: 0 });
    await expect(deps.ask({ system: "s", user: "u", schema: SCHEMA })).rejects.toThrow(/^not kept/);
    expect(made).toBe(0);
  });
});

describe("a picture the image model declined (plan 8413cf9)", () => {
  let dir: string;
  let files: BmoretgifFiles;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-declined-"));
    files = new BmoretgifFiles(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const edit = { prompt: "Remove the text in these regions.", images: [{ mimeType: "image/jpeg", base64: "AAAA" }] };
  const safety = (model = "gemini-2.5-flash-image") => new PictureRefused("the image model answered with no picture (IMAGE_SAFETY)", "IMAGE_SAFETY", model);
  const picture = { mimeType: "image/png", base64: "iVBO", usage: { promptTokens: 10, outputTokens: 1290 } };

  it("is kept as declined and said again without asking, by the model that declined it; the first refusal is the model's own", async () => {
    let asked = 0;
    const counts: { outputsReused: number; outputsKept: number; picturesDeclined?: number } = { outputsReused: 0, outputsKept: 0 };
    const deps = remembering({ files, imageModel: "gemini-2.5-flash-image", ask: async () => ({}), image: async () => (asked++, Promise.reject(safety())) } as unknown as CollateDeps, counts);
    const first = await deps.image!(edit).catch((e) => e);
    expect(first.message).toBe("the image model answered with no picture (IMAGE_SAFETY)");
    const under = callHash("image", { ...edit, model: "gemini-2.5-flash-image" });
    expect(files.readOutput(under)!.value).toEqual({ declined: "IMAGE_SAFETY", model: "gemini-2.5-flash-image" });
    expect(files.outputCalls("image")).toEqual([under]);
    const again = await deps.image!(edit).catch((e) => e);
    expect(again).toBeInstanceOf(PictureRefused);
    expect(again.message).toBe("the image model declined this call before (IMAGE_SAFETY); not asked again");
    expect(asked).toBe(1);
    expect(counts).toEqual({ outputsReused: 1, outputsKept: 1, picturesDeclined: 1 });
  });

  it("is asked afresh of another model, whose picture is kept under that model (plan c12fd91)", async () => {
    const old = callHash("image", { ...edit, model: "gemini-2.5-flash-image" });
    files.writeOutput(old, { declined: "IMAGE_SAFETY", model: "gemini-2.5-flash-image" });
    let asked = 0;
    const counts = { outputsReused: 0, outputsKept: 0 };
    const deps = remembering({ files, imageModel: "gemini-3.1-flash-image", ask: async () => ({}), image: async () => (asked++, picture) } as unknown as CollateDeps, counts);
    expect(await deps.image!(edit)).toEqual(picture);
    expect(files.readOutput(callHash("image", { ...edit, model: "gemini-3.1-flash-image" }))!.value).toEqual(picture);
    expect(files.readOutput(old)!.value).toMatchObject({ declined: "IMAGE_SAFETY" });
    expect(await deps.image!(edit)).toEqual({ ...picture, usage: { promptTokens: 0, outputTokens: 0 } });
    expect(asked).toBe(1);
    expect(counts).toEqual({ outputsReused: 1, outputsKept: 1 });
  });

  it("keeps nothing for an answer that may be chance: words alone, a timeout", async () => {
    const counts = { outputsReused: 0, outputsKept: 0 };
    const refusals = [
      new PictureRefused('the image model answered with no picture (STOP): words only, "No."', "STOP", "gemini-2.5-flash-image"),
      new ModelError("the image model could not be reached: The operation was aborted due to timeout", true),
    ];
    const deps = remembering({ files, imageModel: "gemini-2.5-flash-image", ask: async () => ({}), image: async () => Promise.reject(refusals.shift()) } as unknown as CollateDeps, counts);
    await expect(deps.image!(edit)).rejects.toThrow(/words only/);
    await expect(deps.image!(edit)).rejects.toThrow(/due to timeout/);
    expect(files.readOutput(callHash("image", edit))).toBeNull();
    expect(counts).toEqual({ outputsReused: 0, outputsKept: 0 });
  });
});

describe("a picture's call, kept under its model and frame (plan c12fd91)", () => {
  let dir: string;
  let files: BmoretgifFiles;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-picture-hash-"));
    files = new BmoretgifFiles(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("hashes a call that names no model as it always has, and one that does apart from every other model's", () => {
    const drawing = { prompt: "Create a black and white illustration." };
    const before = createHash("sha256").update(JSON.stringify(["image", null, null, drawing.prompt, null, []])).digest("hex");
    expect(callHash("image", drawing)).toBe(before);
    const asked = ["gemini-2.5-flash-image", "gemini-3.1-flash-image"].map((model) => callHash("image", { ...drawing, model, aspectRatio: "4:3" }));
    expect(new Set([before, ...asked, callHash("image", { ...drawing, model: "gemini-3.1-flash-image" })]).size).toBe(4);
    // A check or an ask call names neither: its hash, and so every kept answer, is unchanged.
    expect(callHash("check", { system: "s", user: "u", schema: SCHEMA })).toBe(createHash("sha256").update(JSON.stringify(["check", "s", "u", null, SCHEMA, []])).digest("hex"));
  });

  it("does not answer a 3.1 drawing with a kept 2.5 one, and keeps the model and frame in the call file, which a bake reads back", async () => {
    const drawing = { prompt: "Create a black and white illustration.", aspectRatio: "4:3" };
    files.writeOutput(callHash("image", drawing), { mimeType: "image/png", base64: "AA", usage: { promptTokens: 1, outputTokens: 1 } });
    const asked: unknown[] = [];
    const deps = remembering({ files, imageModel: "gemini-3.1-flash-image", ask: async () => ({}), image: async (call: unknown) => (asked.push(call), { mimeType: "image/jpeg", base64: "BB", usage: { promptTokens: 2, outputTokens: 2 } }) } as unknown as CollateDeps, { outputsReused: 0, outputsKept: 0 });
    expect((await deps.image!(drawing))!.base64).toBe("BB");
    expect(asked).toEqual([drawing]);
    const hash = callHash("image", { ...drawing, model: "gemini-3.1-flash-image" });
    expect(JSON.parse(readFileSync(join(dir, "outputs", hash.slice(0, 2), `${hash}.call.json`), "utf8"))).toMatchObject({ kind: "image", prompt: drawing.prompt, model: "gemini-3.1-flash-image", aspectRatio: "4:3" });
    const read = files.readOutputCall(hash)!;
    expect(callHash(read.kind, read)).toBe(hash);
    const replayed: { aspectRatio?: string; model: string }[] = [];
    const callImage = async (call: { aspectRatio?: string; model: string }) => (replayed.push(call), { mimeType: "image/jpeg", base64: "Q0M=", usage: { promptTokens: 1, outputTokens: 1 } });
    const outcome = await bake({ files, callImage, keys: { gemini: async () => "g", resolve: async () => "k" } } as never, { stage: "image", endpoint: { provider: "gemini", model: "gemini-3-pro-image" }, hashes: [hash] });
    expect(outcome).toMatchObject({ answered: 1, unreadable: 0 });
    expect(replayed[0]).toMatchObject({ model: "gemini-3-pro-image", aspectRatio: "4:3" });
  });
});

describe("a bake", () => {
  let dir: string;
  let files: BmoretgifFiles;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-bake-"));
    files = new BmoretgifFiles(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const keep = (kind: string, user: string) => {
    const call = { system: "Check it.", user, schema: SCHEMA };
    const hash = callHash(kind, call);
    files.writeOutput(hash, { json: { verdict: "gemini" } });
    files.writeOutputCall(hash, kind, call);
    return hash;
  };
  const read = (hash: string, slug: string) => JSON.parse(readFileSync(join(dir, "outputs", hash.slice(0, 2), `${hash}.bake.${slug}.json`), "utf8"));
  const endpoint = { provider: "openai-compatible" as const, model: "openai/gpt-6-luna", baseUrl: "https://inference.example.test/v1", key: "env:NOUS_API_KEY" };

  it("asks one stage's kept calls on the named model and writes each answer beside the kept one, never over it", async () => {
    const a = keep("check", "card a");
    const b = keep("check", "card b");
    keep("ask", "a collation call");
    const f = fakes([{ verdict: "luna a" }, { verdict: "luna b" }]);
    const progress: number[] = [];
    const outcome = await bake({ files, ...f.deps, keys: { gemini: async () => "g", resolve: async () => "xxxx-key" }, progress: (done) => progress.push(done) }, { stage: "check", endpoint });
    expect(outcome).toMatchObject({ stage: "check", slug: "openai-compatible.openai~gpt-6-luna", total: 2, asked: 2, answered: 2, failed: 0, unreadable: 0, promptTokens: 200, outputTokens: 40, thinkingTokens: 10, stopped: null });
    const slug = bakeSlug(endpoint);
    expect([read(a, slug).answer, read(b, slug).answer].map((j) => j.verdict).sort()).toEqual(["luna a", "luna b"]);
    expect(read(a, slug)).toMatchObject({ stage: "check", provider: "openai-compatible", model: "openai/gpt-6-luna", usage, schemaRetries: 0 });
    expect(files.readOutput(a)!.value).toEqual({ json: { verdict: "gemini" } });
    expect(f.asked.compatible.every((c) => c.apiKey === "xxxx-key")).toBe(true);
    expect(progress.at(-1)).toBe(2);
  });

  it("replays kept drawings and edits on a named image model, each picture written beside the kept one (plan 8413cf9)", async () => {
    const drawing = { prompt: "Create a black and white illustration of a lantern." };
    const editing = { prompt: "Remove the text in these regions.", images: [{ mimeType: "image/jpeg", base64: Buffer.from("poster").toString("base64") }] };
    const hashes = [drawing, editing].map((call) => {
      const hash = callHash("image", call);
      files.writeOutput(hash, { mimeType: "image/png", base64: "S0VQVA==", usage: { promptTokens: 1, outputTokens: 1290 } });
      files.writeOutputCall(hash, "image", call);
      return hash;
    });
    keep("check", "a check is not replayed");
    const asked: { model: string; apiKey: string; images?: unknown[] }[] = [];
    const callImage = async (call: { model: string; apiKey: string; images?: unknown[] }) => (asked.push(call), { mimeType: "image/jpeg", base64: Buffer.from("lite").toString("base64"), usage: { promptTokens: 10, outputTokens: 1120 } });
    const endpoint = bakeEndpoint(undefined, "image", "gemini", "gemini-3.1-flash-lite-image")!;
    expect(endpoint).toEqual({ provider: "gemini", model: "gemini-3.1-flash-lite-image" });
    expect(bakeEndpoint(undefined, "image", "gemini", "gemini-2.5-flash")).toBeNull();
    const outcome = await bake({ files, callImage, keys: { gemini: async () => "g", resolve: async () => "k" } } as never, { stage: "image", endpoint });
    expect(outcome).toMatchObject({ stage: "image", slug: "gemini.gemini-3.1-flash-lite-image", total: 2, asked: 2, answered: 2, failed: 0, unreadable: 0, promptTokens: 20, outputTokens: 2240 });
    expect(asked.map((c) => [c.model, c.apiKey, c.images?.length ?? 0]).sort()).toEqual([["gemini-3.1-flash-lite-image", "g", 0], ["gemini-3.1-flash-lite-image", "g", 1]]);
    for (const hash of hashes) {
      const record = read(hash, "gemini.gemini-3.1-flash-lite-image");
      expect(record).toMatchObject({ stage: "image", provider: "gemini", model: "gemini-3.1-flash-lite-image", mimeType: "image/jpeg", edit: hash === hashes[1], usage: { promptTokens: 10, outputTokens: 1120 } });
      expect(record.picture).toBe(join(dir, "outputs", hash.slice(0, 2), `${hash}.bake.gemini.gemini-3.1-flash-lite-image.jpg`));
      expect(readFileSync(record.picture, "utf8")).toBe("lite");
      expect(files.readOutput(hash)!.value).toMatchObject({ base64: "S0VQVA==" });
    }
    // Pruned as the bake's answers are, by their own use.
    expect(files.pruneOutputs(0, new Date(Date.now() + 60_000))).toBe(3);
    expect(readdirSync(join(dir, "outputs", hashes[0]!.slice(0, 2))).filter((n) => n.endsWith(".jpg"))).toEqual([]);
  });

  it("stops a picture bake at a billing answer, as a make's would", async () => {
    for (const prompt of ["one", "two", "three", "four", "five", "six"]) {
      const hash = callHash("image", { prompt });
      files.writeOutput(hash, { mimeType: "image/png", base64: "AA" });
      files.writeOutputCall(hash, "image", { prompt });
    }
    const callImage = async () => Promise.reject(new ModelError("the image model answered HTTP 403: Billing account for project 1 is disabled"));
    const outcome = await bake({ files, callImage, keys: { gemini: async () => "g", resolve: async () => "k" } } as never, { stage: "image", endpoint: { provider: "gemini", model: "gemini-3.1-flash-image" } });
    expect(outcome.stopped).toBe("the model refused (403, billing)");
    expect(outcome.asked).toBeLessThan(6);
  });

  it("leaves files worker two's scorer reads: the provider and model from the name, the answer, tokens, time and pictures", async () => {
    const call = { system: "Check it.", user: "card a", schema: SCHEMA, images: [{ mimeType: "image/jpeg", base64: Buffer.from("poster").toString("base64") }], stage: "check", happening: "2026-10-30-card-a" };
    const hash = callHash("check", call);
    files.writeOutput(hash, { json: { verdict: "gemini" } });
    files.writeOutputCall(hash, "check", call);
    const f = fakes([{ verdict: "luna" }]);
    await bake({ files, ...f.deps, keys: { gemini: async () => "g", resolve: async () => "k" } }, { stage: "check", endpoint });
    const shard = join(dir, "outputs", hash.slice(0, 2));
    const name = readdirSync(shard).find((n) => n.includes(".bake."))!;
    expect(bakeFileName(name)?.hash).toBe(hash);
    const kept = JSON.parse(readFileSync(join(shard, `${hash}.call.json`), "utf8")) as KeptCall;
    expect(stageOf(kept)).toBe("check");
    expect(bakeRecord(hash, "check", kept, JSON.parse(readFileSync(join(shard, name), "utf8")))).toMatchObject({ card: "2026-10-30-card-a", answer: { verdict: "luna" }, usage, ms: 11, schemaRetries: 0, error: null, images: 1 });
  });

  it("counts a call that does not read back as its hash, asks none of it, and stops at a billing answer", async () => {
    const hashes = ["c1", "c2", "c3", "c4", "c5", "c6"].map((u) => keep("check", u));
    writeFileSync(join(dir, "outputs", hashes[0]!.slice(0, 2), `${hashes[0]}.call.json`), JSON.stringify({ kind: "check", system: "changed", user: "c1", prompt: null, schema: SCHEMA, pictures: [] }));
    const f = fakes(Array.from({ length: 5 }, refused402));
    const outcome = await bake({ files, ...f.deps, keys: { gemini: async () => "g", resolve: async () => "k" } }, { stage: "check", endpoint, hashes });
    expect(outcome.unreadable).toBe(1);
    expect(outcome.stopped).toBe("the model refused (402, payment required)");
    // Stopped at the first refusal; the calls already in flight finish.
    expect(outcome.asked).toBeLessThanOrEqual(4);
    expect(outcome.failed).toBe(outcome.asked);
    expect(read(hashes[1]!, bakeSlug(endpoint)).error).toMatch(/^the model answered HTTP 402/);
  });

  it("asks only where the config already sends a key: the stage's endpoint, its fallback's, or another stage's", () => {
    const models = parseConfig(withBlock({ models: { ask: NOUS, check: { provider: "gemini", model: "gemini-2.5-flash" } } })).bmoretgif!.models;
    expect(bakeEndpoint(models, "check", "openai-compatible", "qwen/qwen3.8-flash")).toEqual({ provider: "openai-compatible", model: "qwen/qwen3.8-flash", baseUrl: "https://inference.example.test/v1", key: "env:NOUS_API_KEY" });
    expect(bakeEndpoint(models, "check", "gemini", "gemini-2.5-flash")).toEqual({ provider: "gemini", model: "gemini-2.5-flash" });
    expect(bakeEndpoint({}, "check", "openai-compatible", "x")).toBeNull();
  });
});

describe("the bake routes", () => {
  const TOKEN = "test-token-examplebbbbbbbbbbbbbbbbb";
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let registry: Registry;
  let release: () => void = () => {};
  const runs: unknown[] = [];
  const assembled: unknown[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-bake-routes-"));
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: true, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, assemble: async (_weekend, options) => (assembled.push(options), { counts: {} }) });
    const models = parseConfig(withBlock({ models: { check: NOUS } })).bmoretgif!.models;
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: {
        registry,
        runner,
        schedule,
        dir,
        bake: {
          endpoint: (stage, provider, model) => bakeEndpoint(models, stage, provider, model),
          run: async (options, progress) => {
            runs.push(options);
            progress(1, 2);
            await new Promise<void>((resolve) => (release = resolve));
            return { stage: options.stage, provider: options.endpoint.provider, model: options.endpoint.model, slug: bakeSlug(options.endpoint), total: 2, asked: 2, answered: 2, failed: 0, unreadable: 0, schemaRetries: 1, promptTokens: 200, outputTokens: 40, thinkingTokens: 10, latencyMs: 30, stopped: null };
          },
        },
      },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const post = (payload: object, headers: Record<string, string> = bearer) => app.inject({ method: "POST", url: "/api/bmoretgif/bakes", headers, payload });

  it("refuses a bad body, a model on no endpoint the config names, and anyone but the owner", async () => {
    expect((await post({ stage: "describe", provider: "openai-compatible", model: "x" })).json().message).toBe("stage must be ask, check or image");
    // A picture bake (plan 8413cf9): Gemini's image models only, those the bake knows.
    expect((await post({ stage: "image", provider: "openai-compatible", model: "gemini-3.1-flash-image" })).json().message).toBe("an image bake is on gemini");
    expect((await post({ stage: "image", provider: "gemini", model: "gemini-9-image" })).json().message).toBe(
      "an image bake's model is one of gemini-2.5-flash-image, gemini-3.1-flash-image, gemini-3.1-flash-lite-image, gemini-3-pro-image",
    );
    expect((await post({ stage: "check", provider: "openai-compatible", model: "x", hashes: ["nothex"] })).statusCode).toBe(400);
    expect((await post({ stage: "check", provider: "openai-compatible", model: "x", base_url: "https://elsewhere.example.test" })).statusCode).toBe(202);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A base_url in the body is not read: the bake went to the config's endpoint.
    expect((runs[0] as { endpoint: { baseUrl: string } }).endpoint.baseUrl).toBe("https://inference.example.test/v1");
    expect((await post({ stage: "check", provider: "openai-compatible", model: "x" }, {})).statusCode).toBe(401);
  });

  it("starts a recording make when the assemble asks kept only, and refuses any other kept", async () => {
    const assemble = (payload: object) => app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer, payload });
    expect((await assemble({ kept: "all" })).json()).toEqual({ error: "bad_request", message: '"kept" must be "only", or left out' });
    expect((await assemble({ kept: "only" })).statusCode).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(assembled.at(-1)).toMatchObject({ sources: null, kept: "only" });
    expect((await assemble({})).statusCode).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(assembled.at(-1)).not.toHaveProperty("kept");
  });

  it("starts one bake at a time, tells its progress, and says its outcome in one event", async () => {
    const started = await post({ stage: "check", provider: "openai-compatible", model: "anthropic/claude-haiku-5.5", limit: 2 });
    expect(started.statusCode).toBe(202);
    const id = started.json().bake.id;
    expect(started.json().bake).toMatchObject({ stage: "check", model: "anthropic/claude-haiku-5.5", slug: "openai-compatible.anthropic~claude-haiku-5.5", state: "running" });
    expect((await post({ stage: "ask", provider: "openai-compatible", model: "x" })).json().error).toBe("bake_running");
    expect((await app.inject({ method: "GET", url: `/api/bmoretgif/bakes/${id}`, headers: bearer })).json().bake).toMatchObject({ done: 1, total: 2, state: "running" });
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await app.inject({ method: "GET", url: `/api/bmoretgif/bakes/${id}`, headers: bearer })).json().bake).toMatchObject({ state: "done", outcome: { answered: 2, schemaRetries: 1 } });
    expect(store.recentEvents(10).find((e) => e.type === "bmoretgif.baked" && e.msg.startsWith(`bake ${id}:`))!.msg).toBe(
      `bake ${id}: check on openai-compatible anthropic/claude-haiku-5.5: 2 answered, 0 failed, 0 unreadable of 2; 1 schema re-asks; 200 in, 40 out, 10 thinking`,
    );
    expect((runs.at(-1) as { limit: number }).limit).toBe(2);
    expect((await app.inject({ method: "GET", url: "/api/bmoretgif/bakes/99", headers: bearer })).statusCode).toBe(404);
  });
});
