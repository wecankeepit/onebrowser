/**
 * What a make's model calls are told as, now each is asked on a plan (plans.ts); an old config's models; and each call kept beside its
 * answer, for a make to reuse and for the offline scorer to read.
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
import { bmoretgifModels, ModelRefusals, ModelTally, modelSetAside, watchedModels } from "../src/bmoretgif/assemble.ts";
import { PlansOut } from "../src/bmoretgif/plans.ts";
import { bakeFileName, bakeRecord, stageOf, type KeptCall } from "../src/bmoretgif/bake-score.ts";
import { callHash, remembering, searchCounted, type CollateDeps } from "../src/bmoretgif/collate.ts";
import { ModelError, type callGemini } from "../src/front-page/model.ts";
import { PictureRefused } from "../src/bmoretgif/image-model.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const withBlock = (block: Record<string, unknown>) => configYaml((doc: any) => (doc.bmoretgif = block));
const NOUS = { provider: "openai-compatible", model: "openai/gpt-6-luna", base_url: "https://inference.example.test/v1", key: "NOUS_API_KEY" };
const SCHEMA = { type: "OBJECT", properties: { verdict: { type: "STRING" } }, required: ["verdict"] };
const usage = { promptTokens: 100, outputTokens: 20, thinkingTokens: 5 };

describe("the models an old config names", () => {
  it("still load, and are read by nothing: no secret of theirs is the daemon's, and a config without them is as good", () => {
    const old = parseConfig(withBlock({ model: "gemini-2.5-flash", models: { ask: NOUS, check: { ...NOUS, fallback: { provider: "gemini", model: "gemini-2.5-flash" } }, image: { provider: "gemini", model: "gemini-3.1-flash-image" } } }));
    expect(daemonSecretRefs(old)).toEqual([{ owner: "bmoretgif", ref: "env:MAPS_API_KEY" }]);
    expect(parseConfig(withBlock({})).bmoretgif).not.toHaveProperty("models");
  });
});

describe("what a make's calls are told as", () => {
  const usage = { promptTokens: 100, outputTokens: 20, thinkingTokens: 5 };

  it("counts each program that was asked, the ones that came to no answer too, and says each of those in one daemon line", async () => {
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const tally = new ModelTally();
    const said = `the model returned no answer (codex: ${"x".repeat(300)})`;
    const models = bmoretgifModels(
      async () => ({ json: { verdict: "ok" }, usage, latencyMs: 7, by: { program: "claude-code", model: "claude-haiku-5-5" }, tried: [{ program: "codex", model: "gpt-6-luna", error: said, latencyMs: 3 }] }),
      { tally, log: { warn: (fields: Record<string, unknown>, msg: string) => void lines.push({ fields, msg }) } as never },
    );
    expect(await models.check({ system: "s", user: "u", schema: SCHEMA })).toEqual({ json: { verdict: "ok" }, usage });
    expect(tally.counts).toEqual({
      "check codex gpt-6-luna": { calls: 1, failed: 1, fallbacks: 0, promptTokens: 0, outputTokens: 0, thinkingTokens: 0, latencyMs: 3, schemaRetries: 0 },
      "check claude-code claude-haiku-5-5": { calls: 1, failed: 0, fallbacks: 1, promptTokens: 100, outputTokens: 20, thinkingTokens: 5, latencyMs: 7, schemaRetries: 0 },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.fields).toMatchObject({ stage: "check", model: "gpt-6-luna", said: said.slice(0, 120) });
  });

  it("sets the make aside with the plans' own reason when none can answer, whatever share of its calls that was", async () => {
    const refusals = new ModelRefusals();
    const { ask } = watchedModels({ ask: async () => Promise.reject(new PlansOut("no plan can answer now: Codex has used up its allowance")) }, { ask: "collation" }, refusals);
    await expect(ask()).rejects.toThrow(PlansOut);
    expect(modelSetAside({}, refusals)).toBe("no plan can answer now: Codex has used up its allowance");
    expect(modelSetAside({}, new ModelRefusals())).toBeUndefined();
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
  });
});

describe("the make's route", () => {
  const TOKEN = "test-token-examplebbbbbbbbbbbbbbbbb";
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let registry: Registry;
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
});
