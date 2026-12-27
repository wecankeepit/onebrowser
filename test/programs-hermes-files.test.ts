/**
 * Card H2 (contract program-seats §21, 16 December 2026): hermes takes files the way the other surfaces do; the daemon pins
 * `stt.provider: nous` in its own hermes home; `takes` stays off hermes behind HERMES_TAKES until a turn has measured a kind.
 * Fixtures and a fake program only: no hermes, no gateway, no portal, no live home.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { buildCatalog } from "../src/programs/catalog.ts";
import { programFileCap, ARTIFACT_MAX_BYTES, PROGRAM_MEDIA_MAX_BYTES } from "../src/programs/folder.ts";
import { HERMES_TAKES, HERMES_TOOLS, hermesAdapter, hermesPrepareHome } from "../src/programs/hermes.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { ProgramService } from "../src/programs/service.ts";
import { checkRequest, runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const MODEL = "moonshotai/kimi-k2.6";
const ANSWER = "UNIQUE-H2-ANSWER-3380";
const init = { type: "system", subtype: "init", model: MODEL, session_id: "s1" };
const done = { type: "result", session_id: "s1", exit_code: 0, text: ANSWER, tokens: { input: 1, output: 1 } };
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `h2-${name}-`));
const ok = (r: TurnResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.detail}`);
  return r;
};

describe("the transcription pin in hermes's own home (card H2)", () => {
  it("makes config.yaml with stt.provider nous where there is none, owner-only", () => {
    const dir = tmp("new");
    hermesPrepareHome(dir);
    expect(parseYaml(readFileSync(join(dir, "config.yaml"), "utf8"))).toEqual({ stt: { provider: "nous" } });
    expect(statSync(join(dir, "config.yaml")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["config.yaml"]);
  });

  it("merges into what is there: other keys, comments and the file's mode stay, another provider is replaced", () => {
    const dir = tmp("merge");
    const file = join(dir, "config.yaml");
    writeFileSync(file, "# the owner's note\nmodel:\n  default: x/y # kept\nstt:\n  provider: openai\n  language: en\ndisplay:\n  compact: true\n", { mode: 0o640 });
    hermesPrepareHome(dir);
    const text = readFileSync(file, "utf8");
    expect(parseYaml(text)).toEqual({ model: { default: "x/y" }, stt: { provider: "nous", language: "en" }, display: { compact: true } });
    expect(text).toContain("# the owner's note");
    expect(text).toContain("# kept");
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("adds stt beside other keys, and replaces an stt that is not a mapping", () => {
    const a = tmp("beside");
    writeFileSync(join(a, "config.yaml"), "model:\n  default: x/y\n");
    hermesPrepareHome(a);
    expect(parseYaml(readFileSync(join(a, "config.yaml"), "utf8"))).toEqual({ model: { default: "x/y" }, stt: { provider: "nous" } });
    const b = tmp("scalar");
    writeFileSync(join(b, "config.yaml"), "stt: off\nother: 1\n");
    hermesPrepareHome(b);
    expect(parseYaml(readFileSync(join(b, "config.yaml"), "utf8"))).toEqual({ stt: { provider: "nous" }, other: 1 });
  });

  it("does not rewrite a file that is already pinned", () => {
    const dir = tmp("same");
    const file = join(dir, "config.yaml");
    writeFileSync(file, "stt:\n  provider: nous\n");
    const old = new Date("2026-01-01T00:00:00Z");
    utimesSync(file, old, old);
    hermesPrepareHome(dir);
    expect(statSync(file).mtimeMs).toBe(old.getTime());
  });

  it("leaves a file it cannot merge into as it is, and refuses by words that carry none of its contents", () => {
    const secret = "examplel-value-inside-the-hermes-config";
    for (const body of [`key: [unclosed ${secret}\n`, `- ${secret}\n- b\n`]) {
      const dir = tmp("bad");
      const file = join(dir, "config.yaml");
      writeFileSync(file, body);
      let said = "";
      try {
        hermesPrepareHome(dir);
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toContain("transcription pin cannot be merged");
      expect(said).not.toContain(secret);
      expect(readFileSync(file, "utf8")).toBe(body);
      expect(readdirSync(dir)).toEqual(["config.yaml"]);
    }
  });

  it("runs before every hermes turn, and a home it cannot pin refuses the turn before the program starts", async () => {
    const fake = makeFake("fake-hermes-h2");
    fake.scenario({ lines: [init, done] });
    const homeDir = join(tmp("turn"), "hermes-home");
    const deps: TurnDeps = {
      store: new Store(":memory:"),
      pool: new ProgramPool({ pressure: () => 1 }),
      root: tmp("work"),
      ownHome: (surface) => (surface === "hermes" ? homeDir : undefined),
      env: () => ({ PATH: process.env["PATH"], HOME: "/home/x" }),
      adapter: (s) => (s === "hermes" ? hermesAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: MODEL, efforts: [] }], tools: HERMES_TOOLS.map((t) => ({ label: t.label })) }),
      record: () => undefined,
    };
    const req = (id: string): ProgramRequest => ({ requestId: id, surface: "hermes", model: MODEL, tools: [], input: [{ role: "user", content: "x" }], files: [] });
    ok(await runProgramTurn(deps, req("a"))).cleanup();
    expect(parseYaml(readFileSync(join(homeDir, "config.yaml"), "utf8"))).toEqual({ stt: { provider: "nous" } });
    expect(fake.runs()).toBe(1);
    writeFileSync(join(homeDir, "config.yaml"), "a: [broken\n");
    const refused = await runProgramTurn(deps, req("b"));
    expect(refused).toMatchObject({ ok: false, error: "unavailable" });
    expect(fake.runs()).toBe(1);
  });

  it("is not run for another surface", () => {
    expect(hermesAdapter.prepareHome).toBe(hermesPrepareHome);
    for (const surface of ["claude-code", "codex", "opencode", "antigravity"] as const) {
      const doc = buildCatalog(surface, { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [] });
      expect(doc.site).toBe(surface);
    }
  });
});

describe("hermes's files, and its takes behind the gate (card H2)", () => {
  const catalog = () => buildCatalog("hermes", { parallel: 1, readAt: new Date("2026-12-16T12:00:00Z"), codexHome: "/x", mcpNames: [] });
  const flip = (measured: ("image" | "video" | "audio")[], hears: ("image" | "video" | "audio")[], body: () => void) => {
    const was = { measured: [...HERMES_TAKES.measured], hears: [...HERMES_TAKES.hears] };
    HERMES_TAKES.measured = measured;
    HERMES_TAKES.hears = hears;
    try {
      body();
    } finally {
      HERMES_TAKES.measured = was.measured;
      HERMES_TAKES.hears = was.hears;
    }
  };

  it("publishes audio, image and video as shipped (cards N3 and H5: audio on the API route, plan 91f3c714; images and a video, plan 0174c9d9), heard only for audio", () => {
    expect(HERMES_TAKES).toEqual({ measured: ["audio", "image", "video"], hears: ["audio"] });
    expect(catalog().takes).toEqual({ kinds: ["audio", "image", "video"], count: 20, bytes: ARTIFACT_MAX_BYTES, bytesByKind: { audio: PROGRAM_MEDIA_MAX_BYTES, video: PROGRAM_MEDIA_MAX_BYTES }, mimes: ["image/png", "image/jpeg", "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav"], hears: ["audio"], note: expect.stringContaining("images are read by the turn's model itself") });
    expect(catalog().takes!.note).toContain("its soundtrack does not reach the model on this route, so video is not in hears");
    expect(catalog().takes!.note).toContain("audio goes to hermes's own API server as mp3 parts");
    expect(programFileCap("hermes", "audio/mp4")).toBe(PROGRAM_MEDIA_MAX_BYTES);
    expect(programFileCap("hermes", "video/mp4")).toBe(PROGRAM_MEDIA_MAX_BYTES);
    expect(programFileCap("hermes", "image/png")).toBe(ARTIFACT_MAX_BYTES);
  });

  it("publishes no takes while no turn has measured a kind, and keeps the 20 MB cap for any file", () => {
    flip([], [], () => {
      expect(catalog()).not.toHaveProperty("takes");
      expect(programFileCap("hermes", "audio/mpeg")).toBe(ARTIFACT_MAX_BYTES);
      expect(programFileCap("hermes", "video/mp4")).toBe(ARTIFACT_MAX_BYTES);
    });
  });

  it("publishes audio first once measured, with hears only where the words came back, and a 400 MB audio cap", () => {
    flip(["audio"], [], () => {
      expect(catalog().takes).toEqual({ kinds: ["audio"], count: 20, bytes: ARTIFACT_MAX_BYTES, bytesByKind: { audio: PROGRAM_MEDIA_MAX_BYTES }, mimes: ["audio/mpeg", "audio/mp4", "audio/wav"], note: expect.stringContaining("our caps") });
      expect(catalog().takes).not.toHaveProperty("hears");
      expect(programFileCap("hermes", "audio/mpeg")).toBe(PROGRAM_MEDIA_MAX_BYTES);
      expect(programFileCap("hermes", "audio/wav; codecs=1")).toBe(PROGRAM_MEDIA_MAX_BYTES);
      // Video was not measured: its cap is the ordinary one, and an image is the ordinary one.
      expect(programFileCap("hermes", "video/mp4")).toBe(ARTIFACT_MAX_BYTES);
      expect(programFileCap("hermes", "image/png")).toBe(ARTIFACT_MAX_BYTES);
    });
    flip(["audio"], ["audio"], () => expect(catalog().takes).toMatchObject({ kinds: ["audio"], hears: ["audio"] }));
    // A kind heard but not measured is not published, and a repeated kind once.
    flip(["audio", "audio"], ["video", "audio", "audio"], () => expect(catalog().takes).toMatchObject({ kinds: ["audio"], hears: ["audio"] }));
    flip(["image", "audio"], ["audio"], () => expect(catalog().takes).toMatchObject({ kinds: ["image", "audio"], mimes: ["image/png", "image/jpeg", "audio/mpeg", "audio/mp4", "audio/wav"] }));
    flip([], [], () => expect(catalog()).not.toHaveProperty("takes"));
  });

  it("leaves every other surface's takes and caps as they were", () => {
    flip(["audio"], ["audio"], () => {
      expect(buildCatalog("claude-code", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [] }).takes).toMatchObject({ kinds: ["image"] });
      expect(buildCatalog("antigravity", { parallel: 1, readAt: new Date(), codexHome: "/x", mcpNames: [] }).takes).toMatchObject({ kinds: ["image", "video", "audio"] });
      expect(programFileCap("codex", "audio/mpeg")).toBe(ARTIFACT_MAX_BYTES);
      expect(programFileCap("antigravity", "audio/mpeg")).toBe(PROGRAM_MEDIA_MAX_BYTES);
    });
  });

  it("writes a hermes request's file to the turn's inbox, checked against its claim, and names it in the prompt", async () => {
    const data = Buffer.from("not really audio, but its bytes are what the claim says");
    const claim = { n: 1, name: "clip.m4a", mime: "audio/mp4", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: "bridge-outbox/o/req-1/1" };
    const fake = makeFake("fake-hermes-h2-files");
    fake.scenario({ lines: [init, done] });
    const deps: TurnDeps = {
      store: new Store(":memory:"),
      pool: new ProgramPool({ pressure: () => 1 }),
      root: tmp("work"),
      ownHome: (surface) => (surface === "hermes" ? join(tmp("home"), "hermes-home") : undefined),
      env: () => ({ PATH: process.env["PATH"], HOME: "/home/x" }),
      adapter: (s) => (s === "hermes" ? hermesAdapter : undefined),
      binary: () => fake.bin,
      catalog: () => ({ models: [{ id: MODEL, efforts: [] }], tools: HERMES_TOOLS.map((t) => ({ label: t.label })) }),
      record: () => undefined,
      fetchFile: async () => data,
    };
    const req = (files: ProgramRequest["files"], id = "f1"): ProgramRequest => ({ requestId: id, surface: "hermes", model: MODEL, tools: [], input: [{ role: "user", content: "what is said?" }], files });
    ok(await runProgramTurn(deps, req([claim]))).cleanup();
    const seen = fake.seen();
    expect(seen.prompt).toContain("- inbox/1-clip.m4a (audio/mp4, " + data.length + " bytes)");
    // A body that is not the claim's is refused before the program starts.
    const runs = fake.runs();
    const bad = await runProgramTurn({ ...deps, fetchFile: async () => Buffer.from("other") }, req([claim], "f2"));
    expect(bad).toMatchObject({ ok: false, error: "invalid", detail: "file 1 does not match its claim" });
    expect(fake.runs()).toBe(runs);
    // Over the 20 MB cap while audio is not measured: refused by its size; with audio measured, the 400 MB cap holds.
    const big = { ...claim, bytes: 30 * 1024 * 1024 };
    const was = { measured: [...HERMES_TAKES.measured], hears: [...HERMES_TAKES.hears] };
    HERMES_TAKES.measured = [];
    HERMES_TAKES.hears = [];
    try {
      expect(await runProgramTurn(deps, req([big], "f3"))).toMatchObject({ ok: false, error: "invalid", detail: `file 1 is over ${ARTIFACT_MAX_BYTES} bytes` });
    } finally {
      HERMES_TAKES.measured = was.measured;
      HERMES_TAKES.hears = was.hears;
    }
    // The request check alone (no 30 MB is fetched): the same file passes it once audio is measured (as shipped since card N3), and a video of that size still does not.
    const check = (files: ProgramRequest["files"]) => checkRequest(req(files, "f4"), hermesAdapter, deps.catalog("hermes"));
    flip([], [], () => expect(check([big])).toBe(`file 1 is over ${ARTIFACT_MAX_BYTES} bytes`));
    flip(["audio"], [], () => {
      expect(check([big])).toBeNull();
      expect(check([{ ...big, name: "clip.mp4", mime: "video/mp4" }])).toBe(`file 1 is over ${ARTIFACT_MAX_BYTES} bytes`);
    });
  });
});

describe("the service's hermes home (card H2, scripts/program-turn.mjs --home)", () => {
  it("runs in the home it is given, pins it there, and leaves the daemon's own home beside the work folder alone", async () => {
    const base = tmp("svc");
    const root = join(base, "program-work");
    const named = join(tmp("signed-in"), "a-home");
    mkdirSync(named, { recursive: true });
    const fake = makeFake("fake-hermes-h2-home");
    fake.scenario({ lines: [init, done] });
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: ${fake.bin}\n      models:\n        - { id: ${MODEL} }\n`).programs;
    const gateway = { alive: () => false, command: async () => null, signal: () => undefined, sleep: async () => undefined };
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root, hermesHome: named, env: () => ({ PATH: process.env["PATH"], HOME: base }), home: base, record: () => undefined, gateway, pressure: () => 1 });
    ok(await svc.turn({ requestId: "h", surface: "hermes", model: MODEL, tools: [], input: [{ role: "user", content: "x" }], files: [] })).cleanup();
    expect(parseYaml(readFileSync(join(named, "config.yaml"), "utf8"))).toEqual({ stt: { provider: "nous" } });
    expect(existsSync(join(dirname(root), "hermes-home"))).toBe(false);
    expect(svc.logins()["hermes"]?.signIn ?? "").toContain(named);
  });
});
