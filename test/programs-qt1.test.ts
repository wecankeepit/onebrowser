/** Card QT1 (24 December 2026): a model a program's catalog held and no longer does is one warning, once the list has lacked it for half an hour, and stands for the dashboard. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { CATALOG_TTL_MS, ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const row = (slug: string) => ({ slug, display_name: slug, visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] });
const doc = (models: object[]) => JSON.stringify({ fetched_at: "2026-12-24T10:00:00Z", client_version: "0.179.0", models }, null, 2);

function setup(lineDown: () => boolean = () => false) {
  const home = mkdtempSync(join(tmpdir(), "codex-qt1-"));
  mkdirSync(join(home, ".codex"));
  const file = join(home, ".codex", "models_cache.json");
  const events: { type: string; level: string; msg: string }[] = [];
  const noted: (string | null)[] = [];
  let now = Date.parse("2026-12-24T10:00:00Z");
  const store = new Store(":memory:");
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`).programs;
  const svc = new ProgramService({ config: () => config, store, root: join(home, "work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: (e) => events.push(e), lineDown, noteRows: (_scope, words) => noted.push(words), now: () => now });
  return { file, svc, store, advance: (ms: number) => void (now += ms), events, noted, models: () => svc.catalog("codex")!.models.map((m) => m.id) };
}

describe("a program's models gone from its catalog (card QT1)", () => {
  it("is one warning after two builds half an hour apart lacked it, stands for the dashboard, and ends when the model is back", () => {
    const t = setup();
    writeFileSync(t.file, doc([row("gpt-6.2-sol"), row("gpt-6.2-luna")]));
    expect(t.models()).toEqual(["gpt-6.2-sol", "gpt-6.2-luna"]);
    // The list loses a model: a build at once says nothing (the list can be unreadable for minutes).
    t.advance(CATALOG_TTL_MS + 1000);
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]));
    expect(t.models()).toEqual(["gpt-6.2-sol"]);
    expect(t.events.filter((e) => e.type === "program.models_lost")).toHaveLength(0);
    // Half an hour on, still without it: said once, with the id.
    t.advance(35 * 60_000);
    t.models();
    expect(t.events.filter((e) => e.type === "program.models_lost").map((e) => [e.level, e.msg])).toEqual([["warn", "codex: 'gpt-6.2-luna' in models is no longer read (not listed)"]]);
    expect(t.noted.at(-1)).toMatch(/^codex: 'gpt-6\.2-luna' in models is no longer read/);
    // Said once: more builds, the same standing.
    t.advance(CATALOG_TTL_MS + 1000);
    t.models();
    t.advance(CATALOG_TTL_MS + 1000);
    t.models();
    expect(t.events.filter((e) => e.type === "program.models_lost")).toHaveLength(1);
    expect(t.noted.at(-1)).toContain("gpt-6.2-luna");
    // Back: the standing ends.
    writeFileSync(t.file, doc([row("gpt-6.2-sol"), row("gpt-6.2-luna")]));
    t.advance(CATALOG_TTL_MS + 1000);
    t.models();
    expect(t.noted.at(-1)).toBeNull();
    expect(t.events.filter((e) => e.type === "program.models_lost")).toHaveLength(1);
  });

  it("says nothing while the program is marked signed out or this machine's line was down: those have their reason already (card PS1), and the loss is said if it is still there afterwards", () => {
    let down = false;
    const t = setup(() => down);
    writeFileSync(t.file, doc([row("gpt-6.2-sol"), row("gpt-6.2-luna")]));
    t.models();
    // Signed out, and the list is short for an hour: nothing said, nothing standing.
    t.store.setProgramSurface({ surface: "codex", allowanceOut: false, allowanceUntil: null, allowanceAt: null, signedOut: true }, new Date(Date.parse("2026-12-24T10:00:00Z")));
    writeFileSync(t.file, doc([row("gpt-6.2-sol")]));
    for (let i = 0; i < 4; i++) {
      t.advance(20 * 60_000);
      t.models();
    }
    expect(t.events.filter((e) => e.type === "program.models_lost")).toEqual([]);
    expect(t.noted.at(-1)).toBeNull();
    // The line is down: the same.
    t.store.setProgramSurface({ surface: "codex", allowanceOut: false, allowanceUntil: null, allowanceAt: null, signedOut: false }, new Date());
    down = true;
    t.advance(CATALOG_TTL_MS + 1000);
    t.models();
    expect(t.events.filter((e) => e.type === "program.models_lost")).toEqual([]);
    // Back in: it is judged afresh, and said after the half hour as before.
    down = false;
    t.advance(CATALOG_TTL_MS + 1000);
    t.models();
    t.advance(35 * 60_000);
    t.models();
    expect(t.events.filter((e) => e.type === "program.models_lost")).toHaveLength(1);
  });
});
