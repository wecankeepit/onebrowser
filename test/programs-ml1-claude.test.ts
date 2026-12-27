/**
 * Card ML1 (the manager's ruling of 24 December): claude-code's list is the names its installed binary holds, read once per version in the background.
 */
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { newestPerFamily, scanClaudeNames } from "../src/programs/claude-names.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "ml1c-"));
  made.push(d);
  return d;
};
const BINARY = ["\0\0junk claude-opus-5-5 \0", "claude-sonnet-5-6\0", "claude-haiku-4-5-20251001 claude-haiku-4-5-v1 claude-fable-5-mythos", "claude-fable-5-1,", "claude-opus-4-8 claude-opus-5 claude-haiku-3-55", "claude-opus-5-6x"].join("\n");

describe("the names a claude binary holds (card ML1)", () => {
  it("reads only plain names, never a dated one, a -v1 form or one with a word after its number, and reads a name cut by a chunk's end whole", async () => {
    const file = join(dir(), "claude");
    writeFileSync(file, Buffer.from(BINARY, "latin1"));
    // `claude-haiku-3-55` (2.1.263 holds it) and `claude-opus-5-6x` are no plain names.
    const expected = ["claude-fable-5-1", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-6"];
    expect(await scanClaudeNames(file)).toEqual(expected);
    for (const chunk of [7, 13, 64, 1000]) expect(await scanClaudeNames(file, chunk), `chunk ${chunk}`).toEqual(expected);
  });
  it("names the newest of each family", () => {
    expect(newestPerFamily(["claude-opus-5", "claude-opus-5-5", "claude-opus-4-8", "claude-sonnet-5-6", "claude-sonnet-5", "claude-fable-5-1", "x"])).toEqual(["claude-fable-5-1", "claude-opus-5-5", "claude-sonnet-5-6"]);
  });
});

describe("claude-code's levels follow the installed binary's names (card ML1)", () => {
  function service(scan?: (file: string) => Promise<string[]>) {
    const home = dir();
    const bin = join(home, "claude-2.1.355");
    writeFileSync(bin, "x", { mode: 0o755 });
    symlinkSync(bin, join(home, "claude"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    claude-code:\n      binary: ${join(home, "claude")}\n      levels:\n        "2": { model: claude-opus-5-5, effort: high }\n        "3": { model: opus, effort: high }\n`).programs;
    let at = Date.parse("2026-12-24T12:00:00Z");
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "w"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, now: () => new Date(at), ...(scan ? { claudeNames: scan } : {}) } as never);
    return { svc, tick: (ms: number) => void (at += ms) };
  }
  const settle = () => new Promise((done) => setTimeout(done, 15));

  it("is the table of ours, flagged typed, before the binary has been read or where no reader is given", async () => {
    expect(service().svc.catalog("claude-code")!.listBy).toBe("typed");
    const { svc } = service(async () => []);
    expect(svc.catalog("claude-code")!.listBy).toBe("typed");
  });

  it("moves a named level to the newest name the binary holds, lists the newest of each family, keeps aliases as they are, and says the list is the program's own", async () => {
    let reads = 0;
    const { svc, tick } = service(async () => (reads++, ["claude-opus-5", "claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2"]));
    svc.catalog("claude-code");
    await settle();
    tick(6 * 60_000);
    const doc = svc.catalog("claude-code")!;
    expect(doc.listBy).toBe("program");
    expect(doc.levels["2"]).toMatchObject({ model: "claude-opus-5-6", movedFrom: "claude-opus-5-5" });
    expect(doc.levels["3"]).toEqual({ model: "opus", effort: "high", provider: "anthropic" });
    expect(doc.models.map((m) => m.id)).toEqual(expect.arrayContaining(["claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2"]));
    // Once per version: the same binary is not read again.
    tick(10 * 3_600_000);
    svc.catalog("claude-code");
    expect(reads).toBe(1);
  });
});
