/**
 * Cards H3 and H4 (16 December 2026): a program turn whose files include audio or video ends its prompt with one fixed line against a
 * local speech-to-text program, on every surface. The prompt is read where the turn hands it to the adapter's parser (it is built before
 * anything starts), so no program has to answer: a fake that exits is enough, and no live program, account or network is touched.
 */
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { antigravityAdapter } from "../src/programs/antigravity.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { codexAdapter } from "../src/programs/codex.ts";
import { hermesAdapter } from "../src/programs/hermes.ts";
import { opencodeAdapter } from "../src/programs/opencode.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { runProgramTurn, type TurnDeps } from "../src/programs/turn.ts";
import { mediaFilesNote, NO_STT_LINE, type Adapter, type Surface } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";

const LINE = "Do not run any speech-to-text program or model on this machine; if the audio does not reach you directly, say so.";
const ADAPTERS: Record<Surface, Adapter> = { "claude-code": claudeAdapter, codex: codexAdapter, opencode: opencodeAdapter, hermes: hermesAdapter, antigravity: antigravityAdapter };
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `h4-${name}-`));

/** The prompt a turn on this surface builds for these files. */
async function promptOf(surface: Surface, files: { name: string; mime: string }[]): Promise<string> {
  const fake = makeFake(`fake-h4-${surface}`);
  fake.scenario({ lines: [] });
  const seen: string[] = [];
  const real = ADAPTERS[surface];
  const adapter: Adapter = { ...real, parser: (settings, prompt) => (seen.push(prompt ?? ""), real.parser(settings, prompt)) };
  const doc = buildCatalog(surface, { parallel: 1, readAt: new Date("2026-12-16T12:00:00Z"), codexHome: "/x", mcpNames: [], ...(surface === "opencode" || surface === "hermes" ? { models: [{ id: surface === "hermes" ? "moonshotai/kimi-k2.6" : "opencode-go/some-model", efforts: [] }] } : {}) } as never);
  const datas = files.map((_, i) => Buffer.from(`bytes ${i}`));
  const claims = files.map((f, i) => ({ n: i + 1, name: f.name, mime: f.mime, bytes: datas[i]!.length, sha256: createHash("sha256").update(datas[i]!).digest("hex"), path: `bridge-outbox/o/r/${i + 1}` }));
  const deps: TurnDeps = {
    store: new Store(":memory:"),
    pool: new ProgramPool({ pressure: () => 1 }),
    root: tmp("work"),
    ownHome: (s) => (s === "hermes" ? join(tmp("home"), "hermes-home") : undefined),
    env: () => ({ PATH: process.env["PATH"], HOME: tmp("home") }),
    adapter: () => adapter,
    binary: () => fake.bin,
    catalog: () => ({ models: doc.models.map((m) => ({ id: m.id, efforts: m.efforts })), tools: doc.tools.map((t) => ({ label: t.label })) }),
    record: () => undefined,
    fetchFile: async (_id, c) => datas[c.n - 1]!,
  };
  const model = surface === "hermes" ? "moonshotai/kimi-k2.6" : surface === "opencode" ? "opencode-go/some-model" : undefined;
  const result = await runProgramTurn(deps, { requestId: "m1", surface, ...(model ? { model } : {}), tools: [], input: [{ role: "user", content: "what is said?" }], files: claims, deadlineMs: Date.now() + (surface === "antigravity" ? 1_200 : 20_000) });
  if (result.ok) result.cleanup();
  if (!seen.length) throw new Error(`${surface}: the turn never reached its parser: ${result.ok ? "ok" : `${result.error}: ${result.detail}`}`);
  expect(seen).toHaveLength(1);
  return seen[0]!;
}

describe("the fixed no-speech-to-text line on every program surface (cards H3, H4)", () => {
  for (const surface of Object.keys(ADAPTERS) as Surface[]) {
    it(`${surface}: ends the prompt with the line, once, after the files block, for audio and for video`, async () => {
      for (const file of [{ name: "clip.m4a", mime: "audio/mp4" }, { name: "clip.mp4", mime: "video/mp4" }, { name: "v.wav", mime: "audio/wav; codecs=1" }]) {
        const prompt = await promptOf(surface, [file]);
        expect(prompt.endsWith(`\n\n${LINE}`)).toBe(true);
        expect(prompt.split(LINE)).toHaveLength(2);
        expect(prompt.indexOf("Attached files, in your working folder")).toBeLessThan(prompt.indexOf(LINE));
      }
    }, 60_000);

    it(`${surface}: adds nothing for no files, or only an image or text`, async () => {
      expect(await promptOf(surface, [])).not.toContain("speech-to-text");
      expect(await promptOf(surface, [{ name: "a.png", mime: "image/png" }, { name: "n.txt", mime: "text/plain" }])).not.toContain("speech-to-text");
    }, 60_000);
  }

  it("counts one audio among other files once, and a claim that names no type by its media extension", async () => {
    expect((await promptOf("claude-code", [{ name: "a.png", mime: "image/png" }, { name: "b.m4a", mime: "audio/mp4" }])).split(LINE)).toHaveLength(2);
    expect(await promptOf("codex", [{ name: "memo.m4a", mime: "application/octet-stream" }])).toContain(LINE);
    expect(await promptOf("codex", [{ name: "memo.txt", mime: "text/plain" }])).not.toContain(LINE);
    // A file of no known type goes to no program any more (card FP1); the rule itself reads only a media name out of it.
    expect(mediaFilesNote([{ mime: "application/octet-stream", path: "inbox/1-memo.bin" }])).toBe("");
  }, 60_000);

  it("is one line, worded as the manager gave it, from one function", () => {
    expect(NO_STT_LINE).toBe(LINE);
    expect(mediaFilesNote([])).toBe("");
    expect(mediaFilesNote([{ mime: "audio/mpeg" }])).toBe(`\n\n${LINE}`);
    expect(mediaFilesNote([{ mime: "image/png" }, { mime: "text/plain" }])).toBe("");
    expect(mediaFilesNote([{ mime: "application/octet-stream", path: "inbox/1-x.MP3" }])).toBe(`\n\n${LINE}`);
  });
});
