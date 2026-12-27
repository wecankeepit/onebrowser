/**
 * Front door card S1 (contract proposals/inference-front-door.md §14.3, §14.4, §15): stills for the program surfaces and the
 * web fallover. `images: false` on a model and a level row where the model's own cache says it takes no image (and absent where
 * the cache says nothing); the `files` pass-over reason on the program edge; the order of `n` into the inbox, the prompt and
 * codex's image flags; and the turn folder removed on every ending. Fixtures only: no program, site, account or Chrome.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { programRequestFrom } from "../src/programs/requests.ts";
import { buildCatalog, readCodexModels, readOpencodeBlind, opencodeModelsFile, PROGRAM_TAKES_MIMES, PROGRAM_TAKES_NOTE } from "../src/programs/catalog.ts";
import { claudeAdapter, CLAUDE_TOOLS } from "../src/programs/claude-code.ts";
import { CODEX_EFFORTS, CODEX_TOOLS, codexAdapter } from "../src/programs/codex.ts";
import { Placement, takesFiles, type PlacementDeps, type TakesLike } from "../src/programs/placement.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { Candidate, ProgramFileClaim, ProgramRequest, Surface, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const NOW = Date.parse("2026-12-14T16:00:00Z");
const INPUT = [{ role: "user" as const, content: "describe the stills" }];
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `stills-${name}-`));

describe("`images: false` on a program catalog (contract §14.3)", () => {
  const codexCache = (models: object[]) => {
    const dir = tmp("codex");
    writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ client_version: "0.179.0", models }));
    return dir;
  };
  const row = (slug: string, extra: object = {}) => ({ slug, display_name: slug, visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }], ...extra });

  it("sets it on a codex model whose cache lists input types without image, and leaves it absent where the cache says text and image or says nothing", () => {
    const dir = codexCache([row("sees", { input_modalities: ["text", "image"] }), row("blind", { input_modalities: ["text"] }), row("silent"), row("odd", { input_modalities: "text" }), row("empty", { input_modalities: [] })]);
    const models = readCodexModels(dir);
    expect(models.map((m) => [m.id, m.images])).toEqual([["sees", undefined], ["blind", false], ["silent", undefined], ["odd", undefined], ["empty", false]]);
    expect(models[0]).not.toHaveProperty("images");
    expect(models[2]).not.toHaveProperty("images");
  });

  it("carries it to the level row of that model, and only that model", () => {
    const dir = codexCache([row("sees", { input_modalities: ["text", "image"] }), row("blind", { input_modalities: ["text"] })]);
    const doc = buildCatalog("codex", { parallel: 2, readAt: new Date(NOW), codexHome: dir, mcpNames: [], levels: { "1": { model: "blind", effort: "low" }, "2": { model: "sees", effort: "high" } } });
    expect(doc.levels["1"]).toEqual({ model: "blind", effort: "low", provider: null, images: false });
    expect(doc.levels["2"]).toEqual({ model: "sees", effort: "high", provider: null });
    expect(doc.levels["2"]).not.toHaveProperty("images");
  });

  const modelsJson = (models: Record<string, Record<string, object>>) => {
    const file = join(tmp("oc"), "models.json");
    writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(models).map(([provider, m]) => [provider, { models: m }]))));
    return file;
  };

  it("reads opencode's cache on each build: a model listed without image is false; a model it does not list, one with no input types, and a missing, large or broken cache leave the field absent", () => {
    const file = modelsJson({
      "opencode-go": {
        "deepseek-v4-pro": { modalities: { input: ["text"] } },
        "glm-5.3": { modalities: { input: ["text"] } },
        "kimi-k3": { modalities: { input: ["text", "image", "video"] } },
        "no-modalities": { attachment: false },
        "empty-input": { modalities: { input: [] } },
      },
      other: { "deepseek-v4-pro": { modalities: { input: ["text", "image"] } } },
    });
    expect([...readOpencodeBlind(file)].sort()).toEqual(["opencode-go/deepseek-v4-pro", "opencode-go/glm-5.3"]);
    const listed = ["opencode-go/deepseek-v4-pro", "opencode-go/kimi-k3", "opencode-go/unlisted-model", "opencode-go/no-modalities", "opencode-go/empty-input", "other/deepseek-v4-pro"].map((id) => ({ id, efforts: ["low"] }));
    const build = (opencodeModels: string) =>
      buildCatalog("opencode", { parallel: 2, readAt: new Date(NOW), codexHome: "/none", mcpNames: [], models: listed, opencodeModels, levels: { "1": { model: "opencode-go/deepseek-v4-pro", effort: "low" }, "2": { model: "opencode-go/kimi-k3", effort: "low" } } });
    const doc = build(file);
    expect(doc.models.map((m) => [m.id, m.images])).toEqual([
      ["opencode-go/deepseek-v4-pro", false],
      ["opencode-go/kimi-k3", undefined],
      ["opencode-go/unlisted-model", undefined],
      ["opencode-go/no-modalities", undefined],
      ["opencode-go/empty-input", undefined],
      ["other/deepseek-v4-pro", undefined],
    ]);
    expect(doc.models[1]).not.toHaveProperty("images");
    expect(doc.levels["1"]).toMatchObject({ images: false });
    expect(doc.levels["2"]).not.toHaveProperty("images");
    // No cache, a cache that is not JSON, and one that is not an object of providers: nothing is guessed false.
    const broken = join(tmp("oc-bad"), "models.json");
    writeFileSync(broken, "{ not json");
    for (const path of [join(tmp("oc-none"), "models.json"), broken]) {
      const none = build(path);
      expect(none.models.some((m) => "images" in m)).toBe(false);
      expect(Object.values(none.levels).some((l) => "images" in l)).toBe(false);
    }
    expect(readOpencodeBlind(modelsJson({ "opencode-go": { x: { modalities: { input: ["text"] } } } })).size).toBe(1);
    expect(opencodeModelsFile("/home/a")).toBe("/home/a/.cache/opencode/models.json");
  });

  it("leaves claude-code, antigravity and hermes without the field, and keeps takes as it was", () => {
    for (const surface of ["claude-code", "antigravity", "hermes"] as const) {
      const doc = buildCatalog(surface, { parallel: 2, readAt: new Date(NOW), codexHome: "/none", mcpNames: [], models: surface === "hermes" ? [{ id: "m", efforts: [] }] : undefined, opencodeModels: modelsJson({ x: { m: { modalities: { input: ["text"] } } } }) });
      expect(doc.models.some((m) => "images" in m)).toBe(false);
      // Card H5: hermes's measured kinds are audio, image and video; a model of its own that is neither measured nor blind has no `images`.
      if (surface === "hermes") expect(doc.takes).toMatchObject({ kinds: ["audio", "image", "video"] });
      else expect(doc.takes).toMatchObject({ kinds: expect.arrayContaining(["image"]), count: 20 });
    }
    expect(PROGRAM_TAKES_NOTE).toContain("20 files");
  });
});

describe("the rule that a candidate can take a request's files (contract §14.4)", () => {
  const png = { mime: "image/png" };
  const jpg = { mime: "image/jpeg" };
  const takes: TakesLike = { kinds: ["image"], count: 3, mimes: ["image/png", "image/jpeg"] };

  it("holds each part: kind, an image's type, the count, the chat and a model that cannot see", () => {
    expect(takesFiles(takes, [], undefined, false)).toBe(true);
    expect(takesFiles(null, [], undefined, false)).toBe(true);
    expect(takesFiles(takes, [png, jpg, png], undefined, false)).toBe(true);
    expect(takesFiles(takes, [png, jpg, png, png], undefined, false)).toBe(false);
    expect(takesFiles(takes, [{ mime: "text/plain" }], undefined, false)).toBe(false);
    expect(takesFiles(takes, [{ mime: "image/webp" }], undefined, false)).toBe(false);
    expect(takesFiles(takes, [{ mime: "IMAGE/JPEG; charset=x" }], undefined, false)).toBe(true);
    expect(takesFiles(takes, [png], undefined, true)).toBe(false);
    expect(takesFiles(undefined, [png], undefined, false)).toBe(false);
    // Absent mimes: all three image types (the web's default); gif is not one.
    expect(takesFiles({ kinds: ["image"], count: 2 }, [{ mime: "image/webp" }], undefined, false)).toBe(true);
    expect(takesFiles({ kinds: ["image"], count: 2 }, [{ mime: "image/gif" }], undefined, false)).toBe(false);
    // A claim's own kind counts; an image's mime does not narrow another kind.
    expect(takesFiles({ kinds: ["image", "text"], count: 2, mimes: ["image/png"] }, [{ mime: "text/plain", kind: "text" }, png], undefined, false)).toBe(true);
  });

  it("holds the chat where the takes list chats: temporary unless the request says ordinary", () => {
    const web: TakesLike = { kinds: ["image"], count: 2, chats: ["ordinary"] };
    expect(takesFiles(web, [png], undefined, false)).toBe(false);
    expect(takesFiles(web, [png], "temporary", false)).toBe(false);
    expect(takesFiles(web, [png], "ordinary", false)).toBe(true);
    expect(takesFiles({ ...web, chats: ["temporary", "ordinary"] }, [png], undefined, false)).toBe(true);
  });
});

describe("placement over the program surfaces, with files", () => {
  const take = { kinds: ["image"], count: 20, mimes: [...PROGRAM_TAKES_MIMES] };
  const CATALOG = (site: string) =>
    ({
      codex: { models: [{ id: "gpt-6-luna", efforts: ["low"] }], efforts: ["low"], takes: take },
      "claude-code": { models: [{ id: "claude-opus-5-5", efforts: ["low"] }], efforts: ["low"], takes: take },
      opencode: { models: [{ id: "opencode-go/kimi-k3", efforts: ["low"] }, { id: "opencode-go/deepseek-v4-pro", efforts: ["low"], images: false as const }], efforts: ["low"], takes: take },
      hermes: { models: [{ id: "m", efforts: ["low"] }], efforts: ["low"] },
    })[site] ?? null;
  const png = (n: number): ProgramFileClaim => ({ n, name: `${n}.png`, mime: "image/png", bytes: 10, sha256: "a".repeat(64), path: `o/${n}` });
  const rig = (defaults: Record<string, string> = {}) => {
    const asked: ProgramRequest[] = [];
    const deps: PlacementDeps = {
      on: () => true,
      state: () => ({ driver: { ok: true }, allowance: { out: false } }),
      catalog: CATALOG,
      busy: () => false,
      defaultModel: (site) => defaults[site],
      turn: async (r) => (asked.push(r), { ok: true, text: "x", finish: "stop", by: { surface: r.surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined }) as TurnResult,
      store: new Store(":memory:"),
      record: () => undefined,
      now: () => NOW,
    };
    const placement = new Placement(deps);
    const place = (candidates: Candidate[], files: ProgramFileClaim[]) => placement.place({ requestId: "r1", surface: candidates[0]!.site as Surface, candidates, tools: [], input: INPUT, files });
    return { place, asked };
  };
  const cand = (site: Surface, model?: string): Candidate => ({ site, sub: site, ...(model ? { model } : {}) });
  const passed = (r: TurnResult) => (r as { placement?: { passedOver: { site: string; reason: string }[] } }).placement?.passedOver;

  it("passes over, for images, a candidate with no takes, a model that takes no image, too many files and a type not carried; places the next", async () => {
    const t = rig();
    const out = await t.place([cand("hermes", "m"), cand("opencode", "opencode-go/deepseek-v4-pro"), cand("codex", "gpt-6-luna")], [png(1), png(2)]);
    expect(passed(out)).toEqual([{ site: "hermes", reason: "files" }, { site: "opencode", reason: "files" }]);
    expect(t.asked.map((r) => r.surface)).toEqual(["codex"]);
    const many = rig();
    expect(passed(await many.place([cand("codex", "gpt-6-luna"), cand("claude-code", "claude-opus-5-5")], Array.from({ length: 21 }, (_, i) => png(i + 1))))).toEqual([{ site: "codex", reason: "files" }, { site: "claude-code", reason: "files" }]);
    const gif = rig();
    expect(passed(await gif.place([cand("codex", "gpt-6-luna")], [{ ...png(1), mime: "image/gif" }]))).toEqual([{ site: "codex", reason: "files" }]);
    // Not an image: not held to the program's takes (card S1b).
    const text = rig();
    expect(passed(await text.place([cand("codex", "gpt-6-luna")], [{ ...png(1), mime: "text/plain" }]))).toEqual([]);
  });

  it("resolves the model a candidate runs: the named one, else the surface's configured default", async () => {
    const named = rig();
    const ok = await named.place([cand("opencode", "opencode-go/kimi-k3")], [png(1)]);
    expect(passed(ok)).toEqual([]);
    const defaulted = rig({ opencode: "opencode-go/deepseek-v4-pro" });
    expect(passed(await defaulted.place([cand("opencode"), cand("codex", "gpt-6-luna")], [png(1)]))).toEqual([{ site: "opencode", reason: "files" }]);
    const fine = rig({ opencode: "opencode-go/kimi-k3" });
    expect(passed(await fine.place([cand("opencode")], [png(1)]))).toEqual([]);
  });

  // Card S1b: a program's takes describe images only and its runner has always taken text; card FP1 holds a pdf and any binary file to them too (test/programs-documents-fp1.test.ts).
  it("holds the image files to the program's takes, never text: a text-only ask is placed, hermes too; text with a jpeg is checked on the jpeg alone", async () => {
    const text = (n: number): ProgramFileClaim => ({ ...png(n), name: `${n}.csv`, mime: "text/csv" });
    const jpeg = (n: number): ProgramFileClaim => ({ ...png(n), name: `${n}.jpg`, mime: "image/jpeg" });
    const only = rig();
    expect(passed(await only.place([cand("hermes", "m"), cand("codex", "gpt-6-luna")], [text(1)]))).toEqual([]);
    expect(only.asked.map((r) => r.surface)).toEqual(["hermes"]);
    const blind = rig();
    expect(passed(await blind.place([cand("opencode", "opencode-go/deepseek-v4-pro")], [text(1), { ...text(2), mime: "text/plain" }]))).toEqual([]);
    // With a jpeg beside the text: hermes (no takes) and the blind model are passed over for the jpeg; codex takes it.
    const mixed = rig();
    expect(passed(await mixed.place([cand("hermes", "m"), cand("opencode", "opencode-go/deepseek-v4-pro"), cand("codex", "gpt-6-luna")], [text(1), jpeg(2)]))).toEqual([{ site: "hermes", reason: "files" }, { site: "opencode", reason: "files" }]);
    // The count is of the images: 20 images and a text file are 21 files, but 20 images; 21 images are over.
    const count = rig();
    expect(passed(await count.place([cand("codex", "gpt-6-luna")], [...Array.from({ length: 20 }, (_, i) => jpeg(i + 1)), text(21)]))).toEqual([]);
    const over = rig();
    expect(passed(await over.place([cand("codex", "gpt-6-luna")], [...Array.from({ length: 21 }, (_, i) => jpeg(i + 1)), text(22)]))).toEqual([{ site: "codex", reason: "files" }]);
    // A claim that says its kind is image counts as one, whatever its type.
    const kind = rig();
    expect(passed(await kind.place([cand("codex", "gpt-6-luna")], [{ ...text(1), mime: "image/heic", kind: "image" } as ProgramFileClaim]))).toEqual([{ site: "codex", reason: "files" }]);
    // A gif is an image the program does not publish: passed over, as published.
    const gif = rig();
    expect(passed(await gif.place([cand("codex", "gpt-6-luna")], [text(1), { ...jpeg(2), mime: "image/gif" }]))).toEqual([{ site: "codex", reason: "files" }]);
  });

  it("refuses two files with one n, in words, and takes them in any order otherwise", () => {
    const body = (files: unknown[]) => ({ site: "codex", input: [{ role: "user", content: "x" }], files });
    const f = (n: number) => ({ n, name: `${n}.png`, mime: "image/png", bytes: 3, sha256: "a".repeat(64), path: `o/${n}` });
    const dup = programRequestFrom(body([f(1), f(2), f(1)]), "r1", NOW);
    expect(typeof dup).toBe("string");
    expect(dup).toMatch(/n 1 is used twice/);
    expect(programRequestFrom(body([f(3), f(1), f(2)]), "r1", NOW)).toMatchObject({ files: [{ n: 3 }, { n: 1 }, { n: 2 }] });
  });

  it("changes nothing for a request with no files, whatever the catalog's takes", async () => {
    const t = rig();
    expect(passed(await t.place([cand("hermes", "m"), cand("opencode", "opencode-go/deepseek-v4-pro")], []))).toEqual([]);
    expect(t.asked.map((r) => r.surface)).toEqual(["hermes"]);
  });

  it("ends the request unavailable with every reason `files` where no candidate can take them", async () => {
    const t = rig();
    const out = await t.place([cand("hermes", "m"), cand("opencode", "opencode-go/deepseek-v4-pro")], [png(1)]);
    expect(out).toMatchObject({ ok: false, error: "unavailable", kind: "unavailable" });
    expect(passed(out)).toEqual([{ site: "hermes", reason: "files" }, { site: "opencode", reason: "files" }]);
    expect(t.asked).toEqual([]);
  });
});

describe("files in the order of `n`, and the turn folder", () => {
  const KEY = "sentinel-api-key-value";
  function rigFor(surface: "codex" | "claude-code", blobs: Record<number, Buffer>) {
    const store = new Store(":memory:");
    const fake = makeFake(surface === "codex" ? "fake-codex" : "fake-claude");
    const root = tmp("work");
    const deps: TurnDeps = {
      store,
      pool: new ProgramPool({ pressure: () => 1 }),
      root,
      env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"], OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY, CODEX_HOME: "/cfg/codex" }),
      adapter: (s) => (s === "codex" ? codexAdapter : s === "claude-code" ? claudeAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: "gpt-6-luna", efforts: [...CODEX_EFFORTS] }, { id: "claude-opus-5-5", efforts: [...CODEX_EFFORTS] }], tools: [...CODEX_TOOLS.map((t) => ({ label: t.label })), ...CLAUDE_TOOLS.map((t) => ({ label: t.label })), { label: "none" }] }),
      record: () => undefined,
      fetchFile: async (_id, claim) => blobs[claim.n]!,
    };
    return { deps, fake, root, store };
  }
  const claim = (n: number, data: Buffer, mime = "image/png", name = `still-${n}.png`): ProgramFileClaim => ({ n, name, mime, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: `bridge-outbox/o/r/${n}` });
  const request = (surface: Surface, files: ProgramFileClaim[]): ProgramRequest => ({ requestId: "stills-1", surface, tools: [], input: INPUT, files });
  const blobs = { 1: Buffer.from("first"), 2: Buffer.from("second"), 3: Buffer.from("third") };
  const outOfOrder = () => [claim(3, blobs[3]), claim(1, blobs[1]), claim(2, blobs[2])];

  it("writes the inbox, names the files in the prompt and gives codex its images by n, whatever order the body listed", async () => {
    const r = rigFor("codex", blobs);
    r.fake.scenario({ lines: [{ type: "thread.started", thread_id: "t" }, { type: "item.completed", item: { id: "i", type: "agent_message", text: "seen" } }, { type: "turn.completed", usage: {} }] });
    const result = await runProgramTurn(r.deps, request("codex", outOfOrder()));
    expect(result.ok).toBe(true);
    const seen = r.fake.seen();
    const images = seen.argv.filter((a) => a.startsWith("--image=")).map((a) => a.replace(/^.*inbox\//, ""));
    expect(images).toEqual(["1-still-1.png", "2-still-2.png", "3-still-3.png"]);
    const block = seen.prompt.split("\n").filter((l) => l.startsWith("- inbox/")).map((l) => l.split(" ")[1]);
    expect(block).toEqual(["inbox/1-still-1.png", "inbox/2-still-2.png", "inbox/3-still-3.png"]);
    if (result.ok) result.cleanup();
  });

  it("does the same for the program that reads the paths from its prompt", async () => {
    const r = rigFor("claude-code", blobs);
    r.fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", permissionMode: "default", mcp_servers: [], tools: [] }, { type: "result", subtype: "success", is_error: false, result: "seen", usage: {} }] });
    const result = await runProgramTurn(r.deps, request("claude-code", outOfOrder()));
    expect(result.ok).toBe(true);
    const block = r.fake.seen().prompt.split("\n").filter((l) => l.startsWith("- inbox/")).map((l) => l.split(" ")[1]);
    expect(block).toEqual(["inbox/1-still-1.png", "inbox/2-still-2.png", "inbox/3-still-3.png"]);
    if (result.ok) result.cleanup();
  });

  it("removes the turn's folder at every ending: after the answer is cleaned up, and on a failed fetch, a wrong sum, a crash and a refusal", async () => {
    const root = (r: { root: string }) => readdirSync(r.root);
    const good = rigFor("codex", blobs);
    good.fake.scenario({ lines: [{ type: "thread.started", thread_id: "t" }, { type: "item.completed", item: { id: "i", type: "agent_message", text: "seen" } }, { type: "turn.completed", usage: {} }] });
    const result = await runProgramTurn(good.deps, request("codex", outOfOrder()));
    // The folder stands for the caller to read its artifacts, and goes at cleanup.
    expect(root(good)).not.toEqual([]);
    if (result.ok) result.cleanup();
    expect(root(good)).toEqual([]);

    const noFetch = rigFor("codex", blobs);
    noFetch.deps.fetchFile = async () => {
      throw new Error("gone");
    };
    expect(await runProgramTurn(noFetch.deps, request("codex", outOfOrder()))).toMatchObject({ ok: false, error: "invalid", kind: "file" });
    expect(root(noFetch)).toEqual([]);

    const wrong = rigFor("codex", { ...blobs, 2: Buffer.from("not the second") });
    expect(await runProgramTurn(wrong.deps, request("codex", outOfOrder()))).toMatchObject({ ok: false, error: "invalid", kind: "file" });
    expect(root(wrong)).toEqual([]);

    const crash = rigFor("codex", blobs);
    crash.fake.scenario({ lines: [{ type: "thread.started", thread_id: "t" }], code: 2, stderr: "boom" });
    expect(await runProgramTurn(crash.deps, request("codex", outOfOrder()))).toMatchObject({ ok: false, error: "unavailable", kind: "crash" });
    expect(root(crash)).toEqual([]);

    const over = rigFor("codex", blobs);
    expect(await runProgramTurn(over.deps, request("codex", [{ ...claim(1, blobs[1]), bytes: 21 * 1024 * 1024 }]))).toMatchObject({ ok: false, error: "invalid" });
    expect(root(over)).toEqual([]);
    expect(existsSync(over.root)).toBe(true);
  });
});
