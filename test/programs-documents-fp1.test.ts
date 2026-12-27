/**
 * Card FP1 (contract program-seats §31, 24 December 2026): PDF, Word and Excel files to the programs, by what each machine measured for itself.
 * Fixtures only: made-up files, the fake program, no turn on anybody's plan.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { programsSchema } from "../src/config/schema.ts";
import { DOCUMENT_MIMES } from "../src/programs/folder.ts";
import { Placement, takesFiles, type PlacementDeps } from "../src/programs/placement.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { Candidate, ProgramFileClaim, ProgramRequest, Surface } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { makeFake } from "./programs-fake.ts";
import { scriptEnv } from "./script-env.ts";
// @ts-expect-error a script, without types
import { judge, PROMPT } from "../scripts/measure-documents.mjs";

const { pdf: PDF, docx: DOCX, xlsx: XLSX } = DOCUMENT_MIMES;
const AT = "2026-12-24T18:00:00Z";
const DATA = Buffer.from("made up");
const claim = (n: number, name: string, mime: string): ProgramFileClaim => ({ n, name, mime, bytes: DATA.length, sha256: createHash("sha256").update(DATA).digest("hex"), path: `x/${n}` });
const ask = (surface: Surface, ...files: ProgramFileClaim[]): ProgramRequest => ({ requestId: "r1", surface, tools: [], input: [{ role: "user", content: "what is in it?" }], files });

/** A machine's program service over the fake program; `documents` may be changed as the owner would change the live file. */
function machine(documents: Record<string, unknown> | undefined, surface: Surface = "claude-code") {
  const fake = makeFake(surface === "codex" ? "fake-codex" : "fake-claude");
  fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", mcp_servers: [] }, { type: "result", is_error: false, result: "fine" }] });
  const held = { documents };
  const events: string[] = [];
  const service = new ProgramService({
    config: () => programsSchema.parse({ enabled: true, surfaces: { [surface]: { binary: fake.bin, ...(held.documents ? { documents: held.documents } : {}) } } }),
    store: new Store(":memory:"),
    root: mkdtempSync(join(tmpdir(), "fp1-work-")),
    env: () => ({ PATH: process.env["PATH"], HOME: process.env["HOME"], CODEX_HOME: mkdtempSync(join(tmpdir(), "fp1-codex-")) }),
    home: mkdtempSync(join(tmpdir(), "fp1-home-")),
    pressure: () => 1,
    record: (e) => void events.push(e.type),
    fetchFile: async () => DATA,
  });
  return { fake, held, service, events };
}

describe("what a surface publishes (card FP1)", () => {
  it("nothing measured, nothing listed; measured, the kinds and their exact types, with the day and what was not read in the note; live, with no restart", async () => {
    const m = machine(undefined);
    const before = m.service.catalog("claude-code")!.takes!;
    expect([before.kinds, before.mimes]).toEqual([["image"], ["image/png", "image/jpeg"]]);
    m.held.documents = { reads: ["xlsx", "pdf"], pdf_pictures: false, measured_at: AT };
    const after = m.service.catalog("claude-code")!.takes!;
    expect([after.kinds, after.mimes, after.count, after.bytes]).toEqual([["image", "pdf", "binary"], ["image/png", "image/jpeg", PDF, XLSX], before.count, before.bytes]);
    expect(after.note).toContain("PDF, Excel (.xlsx): read from the inbox in a turn of ours on this machine on 2026-12-24");
    expect(after.note).toContain("a PDF page that is only a picture was not read");
    m.held.documents = { reads: ["pdf"], pdf_pictures: true, measured_at: AT };
    const pictures = m.service.catalog("claude-code")!.takes!;
    expect(pictures.kinds).toEqual(["image", "pdf"]);
    expect(pictures.note).toContain("a PDF page that is only a picture too");
    expect(pictures.note).not.toContain("binary means");
    m.held.documents = { reads: ["docx"], measured_at: AT };
    expect(m.service.catalog("claude-code")!.takes!).toMatchObject({ kinds: ["image", "binary"], mimes: ["image/png", "image/jpeg", DOCX] });
    await m.service.close();
  });

  it("the config names each type once, and says of a pdf whether its picture page was read", () => {
    const parse = (documents: unknown) => programsSchema.safeParse({ enabled: true, surfaces: { codex: { documents } } }).success;
    expect(parse({ reads: ["pdf", "docx", "xlsx"], pdf_pictures: true, measured_at: AT })).toBe(true);
    expect(parse({ reads: ["docx"], measured_at: AT })).toBe(true);
    for (const wrong of [{ reads: [], measured_at: AT }, { reads: ["docx", "docx"], measured_at: AT }, { reads: ["zip"], measured_at: AT }, { reads: ["pdf"], measured_at: AT }, { reads: ["docx"], pdf_pictures: true, measured_at: AT }, { reads: ["docx"] }]) expect(parse(wrong)).toBe(false);
  });
});

describe("the way in (card FP1)", () => {
  it("a type this machine has not listed is `invalid`, kind `file`, and no program starts; a listed one is in the inbox and named in the prompt", async () => {
    const m = machine({ reads: ["docx"], measured_at: AT });
    for (const file of [claim(1, "a.pdf", PDF), claim(1, "a.xlsx", XLSX), claim(1, "a.zip", "application/zip"), claim(1, "a", "application/octet-stream"), claim(1, "a.doc", "application/msword")]) {
      expect(await m.service.turn(ask("claude-code", file))).toMatchObject({ ok: false, error: "invalid", kind: "file", detail: expect.stringContaining(`${file.mime} is not among the types it lists`) });
    }
    expect(m.fake.runs()).toBe(0);
    const out = await m.service.turn(ask("claude-code", claim(1, "letter.docx", `${DOCX.toUpperCase()}; charset=binary`), claim(2, "notes.csv", "text/csv")));
    expect(out).toMatchObject({ ok: true });
    expect(m.fake.runs()).toBe(1);
    expect(m.fake.seen().prompt).toContain("inbox/1-letter.docx");
    if (out.ok) out.cleanup();
    await m.service.close();
  }, 60_000);

  it("text and a recording with no type of its own go in as ever", async () => {
    const m = machine(undefined);
    for (const file of [claim(1, "a.csv", "text/csv"), claim(1, "a.json", "application/json"), claim(1, "memo.m4a", "application/octet-stream"), claim(1, "clip.mp4", "application/octet-stream")]) {
      const out = await m.service.turn(ask("claude-code", file));
      expect(out).toMatchObject({ ok: true });
      if (out.ok) out.cleanup();
    }
    await m.service.close();
  }, 60_000);
});

describe("placement (card FP1)", () => {
  const takes: Record<string, { kinds: string[]; count: number; mimes: string[] }> = {
    codex: { kinds: ["image", "pdf"], count: 20, mimes: ["image/png", PDF] },
    "claude-code": { kinds: ["image", "pdf", "binary"], count: 20, mimes: ["image/png", PDF, DOCX] },
    antigravity: { kinds: ["image", "video", "audio"], count: 20, mimes: ["image/png", "video/mp4"] },
  };
  const place = async (...files: ProgramFileClaim[]) => {
    const asked: string[] = [];
    const deps: PlacementDeps = {
      on: () => true,
      state: () => ({ driver: { ok: true }, allowance: { out: false } }),
      catalog: (site) => ({ models: [{ id: "m" }], efforts: ["low"], takes: takes[site]! }),
      busy: () => false,
      turn: async (r) => (asked.push(r.surface), { ok: true, text: "x", finish: "stop", by: { surface: r.surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined }),
      store: new Store(":memory:"),
      record: () => undefined,
    };
    const candidates: Candidate[] = ["antigravity", "codex", "claude-code"].map((site) => ({ site, sub: site, model: "m" }));
    const out = await new Placement(deps).place({ ...ask("antigravity", ...files), candidates });
    return { asked, over: (out as { placement?: { passedOver: { site: string; reason: string }[] } }).placement?.passedOver };
  };

  it("goes by each candidate's own list, to the exact type", async () => {
    expect((await place(claim(1, "a.pdf", PDF))).asked).toEqual(["codex"]);
    expect(await place(claim(1, "a.docx", DOCX))).toEqual({ asked: ["claude-code"], over: [{ site: "antigravity", reason: "files" }, { site: "codex", reason: "files" }] });
    expect((await place(claim(1, "a.pdf", PDF), claim(2, "b.docx", DOCX))).asked).toEqual(["claude-code"]);
    expect((await place(claim(1, "a.xlsx", XLSX))).asked).toEqual([]);
    expect((await place(claim(1, "a.zip", "application/zip"))).asked).toEqual([]);
    // Text, and a recording that says no type, are no document.
    expect((await place(claim(1, "a.csv", "text/csv"))).asked).toEqual(["antigravity"]);
    expect((await place(claim(1, "memo.m4a", "application/octet-stream"))).asked).toEqual(["antigravity"]);
  });

  it("a list that names pictures alone narrows only pictures: the web seats take a binary file by its kind, as before", () => {
    const seat = { kinds: ["image", "pdf", "binary"], count: 10, mimes: ["image/png"] };
    expect(takesFiles(seat, [{ mime: XLSX }, { mime: PDF }, { mime: "application/zip" }], undefined, false)).toBe(true);
    expect(takesFiles({ ...seat, mimes: ["image/png", XLSX] }, [{ mime: XLSX }], undefined, false)).toBe(true);
    expect(takesFiles({ ...seat, mimes: ["image/png", XLSX] }, [{ mime: DOCX }], undefined, false)).toBe(false);
  });
});

describe("the measuring script (card FP1)", () => {
  const SCRIPT = join(import.meta.dirname, "..", "scripts", "measure-documents.mjs");
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync("node", [SCRIPT, ...args], { encoding: "utf8", env: scriptEnv(env) });
  const words = { pdf_text: "BADEFIGO", pdf_picture: "KALEMINO", docx: "PARESITO", xlsx: "TUVAZELO" };

  it("without --go makes the three files and runs nothing; refuses a used folder, one in the repository, and an unknown program", () => {
    const fake = makeFake("fake-measure-documents");
    const out = join(mkdtempSync(join(tmpdir(), "fp1-")), "a");
    const made = run(["claude-code", out], { ONEBROWSER_MEASURE_TEST_BINARY: fake.bin });
    expect([made.status, fake.runs()]).toEqual([0, 0]);
    const said = JSON.parse(readFileSync(join(out, "words.json"), "utf8")) as Record<string, string>;
    expect(new Set(Object.values(said)).size).toBe(4);
    const pdf = readFileSync(join(out, "report.pdf"), "latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect([pdf.includes(said["pdf_text"]!), pdf.includes(said["pdf_picture"]!)]).toEqual([true, false]);
    for (const [file, word] of [["letter.docx", said["docx"]!], ["table.xlsx", said["xlsx"]!]] as const) expect(readFileSync(join(out, file), "latin1")).toMatch(new RegExp(`^PK\\x03\\x04[^]*${word}`));
    expect(readFileSync(join(out, "table.xlsx"), "latin1")).toContain("<f>SUM(B2:C2)*3</f>");
    expect(run(["claude-code", out, "--go"], { ONEBROWSER_MEASURE_TEST_BINARY: fake.bin }).status).toBe(2);
    expect(run(["claude-code", join(import.meta.dirname, "fp1-inside")]).status).toBe(2);
    expect(run(["nothing", `${out}b`]).status).toBe(2);
    expect([fake.runs(), existsSync(join(import.meta.dirname, "fp1-inside"))]).toEqual([0, false]);
  }, 60_000);

  it("with --go runs one turn with the three files let in; an answer that found nothing lists nothing", () => {
    const fake = makeFake("fake-measure-documents-go");
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", mcp_servers: [] }, { type: "result", is_error: false, result: JSON.stringify({ pdf_text: null, pdf_picture: null, docx: "GUESS", xlsx: null, xlsx_formula: "=SUM(B2:C2)*3" }) }] });
    const out = join(mkdtempSync(join(tmpdir(), "fp1-")), "b");
    const got = run(["claude-code", out, "--go"], { ONEBROWSER_MEASURE_TEST_BINARY: fake.bin });
    expect(got.status, got.stdout + got.stderr).toBe(0);
    expect(fake.runs()).toBe(1);
    for (const name of ["inbox/1-report.pdf", "inbox/2-letter.docx", "inbox/3-table.xlsx"]) expect(fake.seen().prompt).toContain(name);
    expect(got.stdout).toContain("NOT READ pdf_text");
    expect(got.stdout).toContain("nothing to put in the config");
  }, 60_000);

  it("runs the program at the place it is told, for a machine whose config names one", () => {
    const fake = makeFake("fake-measure-documents-place");
    fake.scenario({ lines: [{ type: "result", is_error: false, result: "{}" }] });
    run(["claude-code", join(mkdtempSync(join(tmpdir(), "fp1-")), "c"), "--go", "--binary", fake.bin], { ONEBROWSER_MEASURE_TEST_BINARY: join(tmpdir(), "no-such-program") });
    expect(fake.runs()).toBe(1);
  }, 60_000);

  it("lists a type only where its own word came back; an Excel file needs its formula too, a picture page is a word of its own", () => {
    const answer = (over: Record<string, unknown>) => `Here:\n${JSON.stringify({ ...words, xlsx_formula: "=SUM(B2:C2)*3", ...over })}`;
    expect(judge(answer({}), words)).toMatchObject({ reads: ["pdf", "docx", "xlsx"], found: { pdf_picture: true } });
    expect(judge(answer({ pdf_picture: null, docx: "padres ito" }), words)).toMatchObject({ reads: ["pdf", "xlsx"], found: { pdf_picture: false } });
    expect(judge(answer({ pdf_text: null }), words)).toMatchObject({ reads: ["docx", "xlsx"] });
    expect(judge(answer({ xlsx_formula: "222" }), words)).toMatchObject({ reads: ["pdf", "docx"] });
    expect(judge(answer({ docx: "Paresito.", xlsx_formula: "sum($B$2:$C$2) * 3" }), words)).toMatchObject({ reads: ["pdf", "docx", "xlsx"] });
    expect(judge("I could not open them.", words)).toBeNull();
    for (const word of Object.values(words)) expect(PROMPT).not.toContain(word);
  });
});
