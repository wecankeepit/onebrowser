/**
 * Card PU2 (24 December 2026): the programs' versions are an event of their own, and the config check does not refuse a Claude id because our typed table is old.
 * Each test fails without the change it names.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { versionOfEvent } from "../src/programs/current.ts";
import { claudeEffortsFromHelp, claudeAdapter, claudeIdWellFormed } from "../src/programs/claude-code.ts";
import { checkRequest } from "../src/programs/turn.ts";
import type { ProgramRequest } from "../src/programs/types.ts";
import { CATALOG_TTL_MS, PROGRAM_VERSION_TTL_MS, ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

function build(opts: { version?: () => Promise<string | null>; programs?: string; last?: string | null } = {}) {
  const home = mkdtempSync(join(tmpdir(), "pu2-"));
  made.push(home);
  const events: { level: string; type: string; msg: string }[] = [];
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${opts.programs ?? ""}`).programs;
  let at = Date.parse("2026-12-24T12:00:00Z");
  const svc = new ProgramService({
    config: () => config,
    store: new Store(":memory:"),
    root: join(home, "program-work"),
    env: () => ({ PATH: process.env["PATH"], HOME: home }),
    home,
    record: (e: { level: string; type: string; msg: string }) => events.push(e),
    now: () => new Date(at),
    ...(opts.version ? { version: opts.version } : {}),
    ...(opts.last !== undefined ? { lastVersionSaid: () => opts.last } : {}),
    executable: () => true,
  } as never);
  return { svc, events, advance: (ms: number) => void (at += ms), settle: () => new Promise((done) => setTimeout(done, 20)) };
}
const said = (h: ReturnType<typeof build>) => h.events.filter((e) => e.type === "program.version").map((e) => e.msg);
const claudeLevels = (model: string) => `  surfaces:\n    claude-code:\n      levels:\n        "2": { model: ${model}, effort: high }\n`;

describe("a program's version is an event (card PU2)", () => {
  it("says the first read since the start, and each later change, and nothing when it is the same", async () => {
    let version = "2.1.314";
    const h = build({ version: async () => version });
    h.svc.catalog("claude-code");
    await h.settle();
    expect(said(h)).toEqual(["claude-code 2.1.314 (first read)"]);
    h.advance(PROGRAM_VERSION_TTL_MS + CATALOG_TTL_MS + 1);
    h.svc.catalog("claude-code");
    await h.settle();
    expect(said(h)).toHaveLength(1); // the same version read again says nothing
    version = "2.1.355";
    h.advance(PROGRAM_VERSION_TTL_MS + CATALOG_TTL_MS + 1);
    h.svc.catalog("claude-code");
    await h.settle();
    expect(said(h)).toEqual(["claude-code 2.1.314 (first read)", "claude-code 2.1.314 -> 2.1.355"]);
  });

  it("compares the first read after a start with the last version the events say: a change during a stop is told as one, the same version says nothing", async () => {
    const changed = build({ version: async () => "2.1.355", last: "2.1.314" });
    changed.svc.catalog("claude-code");
    await changed.settle();
    expect(said(changed)).toEqual(["claude-code 2.1.314 -> 2.1.355"]);
    const same = build({ version: async () => "2.1.314", last: "2.1.314" });
    same.svc.catalog("claude-code");
    await same.settle();
    expect(said(same)).toEqual([]);
  });

  it("reads the version back out of the words an event was said in", () => {
    expect(versionOfEvent("claude-code 2.1.314 (first read)")).toBe("2.1.314");
    expect(versionOfEvent("claude-code 2.1.314 -> 2.1.355")).toBe("2.1.355");
    expect(versionOfEvent("hermes 1.0.4 -> 1.1.0")).toBe("1.1.0");
    expect(versionOfEvent("something else")).toBeNull();
  });

  it("says nothing where no version could be read", async () => {
    const h = build({ version: async () => null });
    h.svc.catalog("claude-code");
    await h.settle();
    expect(said(h)).toEqual([]);
  });
});

describe("the config check does not hold our table above the program's own list (card PU2)", () => {
  it("lets an alias, a table id and a well-formed id the table does not list through a claude-code level", () => {
    for (const model of ["opus", "claude-opus-5-5", "claude-opus-5-6", "claude-fable-5-2"]) expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${claudeLevels(model)}`)).not.toThrow();
  });

  it("still refuses a name that is not shaped like a Claude id, and says what is accepted", () => {
    for (const model of ["gpt-6", '"Opus 5.6"', "claude-", "claude-nope", "claude-opus-5-"]) {
      expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${claudeLevels(model)}`)).toThrow(/claude-code has no model/);
    }
    expect(claudeIdWellFormed("claude-opus-5-6")).toBe(true);
    expect(claudeIdWellFormed("claude-Opus-5")).toBe(false);
    expect(claudeIdWellFormed("claude-nope")).toBe(false);
    expect(claudeIdWellFormed("claude-opus-5-6-20261224")).toBe(true);
    expect(claudeIdWellFormed("opus 5.6")).toBe(false);
  });

  it("leaves a level whose id the program's list does not hold out of the catalog, as for any other surface, and keeps one it holds", () => {
    const h = build({ programs: `  surfaces:\n    claude-code:\n      levels:\n        "2": { model: claude-opus-5-5, effort: high }\n        "3": { model: claude-opus-9-9, effort: high }\n` });
    const levels = h.svc.catalog("claude-code")!.levels;
    expect(levels["2"]).toMatchObject({ model: "claude-opus-5-5" });
    expect(levels).not.toHaveProperty("3");
  });
});

describe("the model's own list decides its efforts, and a permission is never guessed (card PU6)", () => {
  const ask = (extra: Partial<ProgramRequest>): ProgramRequest => ({ requestId: "r1", surface: "claude-code", tools: [], input: [{ role: "user", content: "hi" }], files: [], ...extra });
  const doc = { models: [{ id: "claude-opus-5-6", efforts: ["low", "high", "ultra"] }, { id: "claude-haiku-5-5" }], tools: [{ label: "none" }] };

  it("takes an effort the model lists though the table of the surface has not got it, and refuses one the model does not list", () => {
    expect(checkRequest(ask({ model: "claude-opus-5-6", effort: "ultra" }), claudeAdapter, doc)).toBeNull();
    expect(checkRequest(ask({ model: "claude-opus-5-6", effort: "medium" }), claudeAdapter, doc)).toMatch(/has no effort "medium"/);
  });

  it("holds the surface's own efforts where the model has no list of its own or none is named", () => {
    expect(checkRequest(ask({ model: "claude-haiku-5-5", effort: "ultra" }), claudeAdapter, doc)).toMatch(/has no effort "ultra"/);
    expect(checkRequest(ask({ model: "claude-haiku-5-5", effort: "high" }), claudeAdapter, doc)).toBeNull();
    expect(checkRequest(ask({ effort: "ultra" }), claudeAdapter, doc)).toMatch(/has no effort "ultra"/);
  });

  it("refuses a permission level it does not list, by name, and says which it has", () => {
    const words = checkRequest(ask({ permission: "yolo" }), claudeAdapter, doc);
    expect(words).toMatch(/has no permission level "yolo"/);
    expect(words).toContain(claudeAdapter.permissions[0]);
  });

  it("refuses a tool name it does not list, in a `none` set or any other, never ignores it", () => {
    expect(checkRequest(ask({ tools: ["a-new-tool"] }), claudeAdapter, doc)).toMatch(/has no tool "a-new-tool"/);
  });

  it("lets a level's effort in the config be any one word, and not a phrase", () => {
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${claudeLevels("opus").replace("effort: high", "effort: ultra")}`)).not.toThrow();
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${claudeLevels("opus").replace("effort: high", 'effort: "very high"')}`)).toThrow(/no effort/);
  });
});

describe("the effort names a claude --help says (card PU6)", () => {
  it("reads the parenthesised list after --effort, across a wrapped line, and nothing where there is none", () => {
    const real = "  --effort <level>                                  Effort level for the current session (low, medium, high, xhigh, max)\n  --fallback-model <model>                          Enable automatic fallback to specified model (only works with --print)\n";
    expect(claudeEffortsFromHelp(real)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(claudeEffortsFromHelp("  --effort <level>   Effort level for\n                     the session (low, medium, high, xhigh, max, ultra)\n  --other x  (a, b)\n")).toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
    expect(claudeEffortsFromHelp("  --effort <level>   Effort level\n  --model <m>  Model (sonnet, opus)\n")).toBeNull(); // the next option's list is not this one's
    expect(claudeEffortsFromHelp("  --effort <level>  (low)\n")).toBeNull(); // fewer than two
    expect(claudeEffortsFromHelp("no such option")).toBeNull();
    expect(claudeEffortsFromHelp("  --effort <level>  (Low, MEDIUM)\n")).toBeNull(); // only lower-case words of one piece
  });
});

describe("browse.effort takes a family name as well as a full id (card PU6)", () => {
  const withModel = (model: string) => `${configYaml()}\nbrowse:\n  devices: ["11111111-2222-3333-4444-555555555555"]\n  effort:\n${[1, 2, 3, 4, 5].map((n) => `    ${n}: { model: ${model} }\n`).join("")}`;
  it("lets fable, opus, sonnet and haiku through, and still a full id, and refuses a phrase", () => {
    for (const model of ["haiku", "sonnet", "opus", "fable", "claude-sonnet-5-5"]) expect(() => parseConfig(withModel(model))).not.toThrow();
    for (const model of ["gpt-6", '"Sonnet 5"', "sonnet-5"]) expect(() => parseConfig(withModel(model))).toThrow(/family name/);
  });
});

describe("a model the program holds passes the request check though our table does not list it (card PU2)", () => {
  const ask = (model: string): ProgramRequest => ({ requestId: "r1", surface: "claude-code", model, tools: [], input: [{ role: "user", content: "hi" }], files: [], });
  const listed = { models: [{ id: "claude-opus-5-5", efforts: ["low", "high"] }], tools: [{ label: "none" }] };

  it("refuses an exact new id where the catalog does not name it and nothing says the program may hold it (every other surface)", () => {
    expect(checkRequest(ask("claude-sonnet-5-6"), claudeAdapter, listed)).toMatch(/has no model "claude-sonnet-5-6"/);
  });

  it("passes it where the catalog says the program holds it, and holds its effort to the surface's own list", () => {
    const holds = { ...listed, takesUnlisted: (id: string) => id === "claude-sonnet-5-6" };
    expect(checkRequest(ask("claude-sonnet-5-6"), claudeAdapter, holds)).toBeNull();
    expect(checkRequest({ ...ask("claude-sonnet-5-6"), effort: "high" }, claudeAdapter, holds)).toBeNull();
    expect(checkRequest({ ...ask("claude-sonnet-5-6"), effort: "ultra" }, claudeAdapter, holds)).toMatch(/has no effort "ultra"/);
    expect(checkRequest(ask("claude-sonnet-9-9"), claudeAdapter, holds)).toMatch(/has no model/);
  });

  const service = (names: (() => Promise<string[]>) | undefined, efforts?: () => Promise<string[] | null>) => {
    const home = mkdtempSync(join(tmpdir(), "pu2n-"));
    made.push(home);
    const binary = join(home, "claude");
    writeFileSync(binary, "#!/bin/sh\nexit 3\n", { mode: 0o755 }); // a stand-in that does nothing: no program is run
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    claude-code:\n      binary: ${binary}\n`).programs;
    const svc = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: join(home, "program-work"),
      env: () => ({ PATH: process.env["PATH"], HOME: home }),
      home,
      record: () => {},
      ...(names ? { claudeNames: names } : {}),
      ...(efforts ? { claudeEfforts: efforts } : {}),
    } as never);
    return { svc, settle: () => new Promise((done) => setTimeout(done, 30)) };
  };
  const turn = async (h: ReturnType<typeof service>, model: string): Promise<{ ok: boolean; error?: string; detail?: string }> => h.svc.turn(ask(model));

  it("through the service, binary unreadable: a well-formed id goes to the program, a malformed one is refused before it starts", async () => {
    const h = service(undefined);
    expect((await turn(h, "claude-sonnet-5-6")).error).not.toBe("invalid");
    const refused = await turn(h, "sonnet 5.6");
    expect(refused).toMatchObject({ ok: false, error: "invalid" });
  });

  it("through the service, names read from the binary: a name it holds passes (an older one the table lacks too), one it does not hold is refused", async () => {
    const h = service(async () => ["claude-sonnet-5-6", "claude-opus-5-4", "claude-opus-5-6"]);
    h.svc.catalog("claude-code");
    await h.settle();
    expect((await turn(h, "claude-sonnet-5-6")).error).not.toBe("invalid");
    expect((await turn(h, "claude-opus-5-4")).error).not.toBe("invalid");
    const refused = await turn(h, "claude-sonnet-9-9");
    expect(refused).toMatchObject({ ok: false, error: "invalid", detail: expect.stringMatching(/has no model "claude-sonnet-9-9"/) });
  });

  it("takes the effort names from the program's own --help where it has said them, and the table of ours until then and where it says none", async () => {
    const own = ["low", "medium", "high", "xhigh", "max", "ultra"];
    const h = service(undefined, async () => own);
    const before = h.svc.catalog("claude-code") as { models: { id: string; efforts: string[] }[] } | null;
    expect(before?.models[0]?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]); // the read is in the background: the table stands until it is back
    await h.settle();
    const after = h.svc.catalog("claude-code") as { models: { id: string; efforts: string[] }[] } | null;
    expect(after?.models[0]?.efforts).toEqual(own);
    const none = service(undefined, async () => null);
    none.svc.catalog("claude-code");
    await none.settle();
    expect((none.svc.catalog("claude-code") as { models: { efforts: string[] }[] } | null)?.models[0]?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });
});
