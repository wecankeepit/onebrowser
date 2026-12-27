/**
 * Card CF1 (24 December 2026): two machines' configs compared by their shapes. linuxbox had a switch `false` that was `true` on the mini, and nobody had
 * compared the two as a whole; and the comparison must never print an address, a path, an account or a secret's name.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseConfig } from "../src/config/load.ts";
import { ABSENT, compareShapes, comparisonReport, readShape, SHAPE_FORMAT, shapeHeader, shapeLines, type KnownDifference } from "../src/config/shape.ts";
import { scriptEnv } from "./script-env.ts";
import { absent } from "./docs-here.ts";

const ROOT = join(import.meta.dirname, "..");
const shape = (lines: string[], code = "abc123") => readShape([shapeHeader(code), ...lines].join("\n"));
const mini = (...lines: string[]) => shape(["node = mini", ...lines]);
const other = (...lines: string[]) => shape(["node = linuxbox", ...lines]);
const NODE: KnownDifference = { path: "node", word: "meant", why: "its own name" };
const compare = (a: string[], b: string[], known: KnownDifference[] = []) => compareShapes(mini(...a), other(...b), [NODE, ...known]);
const fresh = (result: ReturnType<typeof compareShapes>) => result.differences.filter((d) => d.known === null || d.changed).map((d) => d.path);

describe("a config's shape", () => {
  it("prints switches, numbers and fixed words, and any other text as <text>", () => {
    expect(shapeLines({ node: "mini", on: true, count: 3, class: "subs", child: "/Users/someone/build/main.js", note: "", nothing: null, box: {}, raw: { on: false } })).toEqual(
      ["box = {}", "child = <text>", "class = subs", "count = 3", "node = mini", "note = <empty>", "nothing = none", "on = true"],
    );
  });

  it("never prints an address, an account, a path or a secret's name, wherever it stands", () => {
    const lines = shapeLines({
      login_url: "https://private.example/x", email: "someone@private.example", secrets: { "env:PRIVATE_NAME": "PRIVATE_NAME" }, secret_names: ["PRIVATE_NAME"], api_key: "PRIVATE", topic: "private-topic",
      profile: "https://private.example", mode: "someone@private.example", list: ["someone@private.example", "https://private.example"], hosts: ["private.example"],
      by_name: { "someone@private.example": 1, "https://private.example/a": 2, plain: 3 }, items: [{ id: "https://private.example/b", on: true }], map: new Map([["on", true]]),
    });
    expect(lines.join("\n").toLowerCase()).not.toMatch(/private|someone/);
    expect(lines).toContain("by_name hidden names = 2");
    expect(lines).toContain("by_name.plain = 3");
    expect(lines).toContain("secrets = <1 entries>");
    expect(lines).toContain("hosts = [1]");
    expect(lines).toContain("map.on = true");
    // Withheld by its name: that a text stands there is said, and nothing more.
    for (const name of ["login_url", "email", "api_key", "topic"]) expect(lines).toContain(`${name} = <withheld>`);
  });

  it("names a list's items and keeps their order, a route's name and who is preferred", () => {
    const lines = shapeLines({ sources: [{ id: "b", on: true }, { id: "a", on: false }], routes: ["search", "tapesearch/episode"], profiles: ["gsearch", "anon"], holds: { prefer: { anon: "mini" }, other: { anon: "mini" } } });
    expect(lines).toEqual(["holds.other.anon = <text>", "holds.prefer.anon = mini", "profiles = [2] anon gsearch", "routes = [2] search tapesearch/episode", "sources order = b, a", "sources[a].id = <text>", "sources[a].on = false", "sources[b].id = <text>", "sources[b].on = true"]);
  });

  it("two items of one name aren't merged into one", () => {
    expect(shapeLines({ sources: [{ id: "a", on: true }, { id: "a", on: false }] })).toEqual(["sources = [2]"]);
  });

  it("reads the example config whole, with no address in it", () => {
    const file = join(ROOT, "config/profiles.example.yaml");
    const lines = shapeLines(parseConfig(readFileSync(file, "utf8"), file));
    expect(lines.length).toBeGreaterThan(100);
    expect(lines.join("\n")).not.toMatch(/:\/\/|@/);
  });
});

describe("two shapes compared", () => {
  it("shows a switch that differs as new, and a setting only one of them has", () => {
    const result = compare(["maintenance.engine_probes = true", "same = 1", "only.mini = 2"], ["maintenance.engine_probes = false", "same = 1"]);
    expect(fresh(result)).toEqual(["maintenance.engine_probes", "only.mini"]);
    expect(result.differences.find((d) => d.path === "only.mini")!.values).toEqual(["2", ABSENT]);
    expect(result.same).toBe(1);
  });

  it("knows a difference by its path and its values: with others it is new again", () => {
    const known: KnownDifference[] = [{ path: "programs.*.parallel", word: "meant", why: "shares", values: { mini: "3", linuxbox: "1" } }];
    expect(fresh(compare(["programs.codex.parallel = 3"], ["programs.codex.parallel = 1"], known))).toEqual([]);
    const moved = compare(["programs.codex.parallel = 3"], ["programs.codex.parallel = 2"], known);
    expect(fresh(moved)).toEqual(["programs.codex.parallel"]);
    expect(comparisonReport(mini(), other(), moved).lines.join("\n")).toContain('programs.codex.parallel: mini 3 | linuxbox 2 (listed as "meant" with other values)');
    // The same list read the other way round, the machines swapped.
    expect(fresh(compareShapes(other("programs.codex.parallel = 1"), mini("programs.codex.parallel = 3"), [NODE, ...known]))).toEqual([]);
  });

  it("an entry with values decides over a wider one without, whichever stands first", () => {
    const wide: KnownDifference = { path: "bmoretgif*", word: "gap", why: "off there too" };
    const narrow: KnownDifference = { path: "bmoretgif.enabled", word: "gap", why: "off there too", values: { mini: "false", linuxbox: ABSENT } };
    for (const known of [[wide, narrow], [narrow, wide]]) {
      expect(fresh(compare(["bmoretgif.enabled = false", "bmoretgif.hour = 5"], [], known))).toEqual([]);
      expect(fresh(compare(["bmoretgif.enabled = true", "bmoretgif.hour = 5"], [], known))).toEqual(["bmoretgif.enabled"]);
    }
  });

  it("a path's dots and brackets are themselves, and an entry covers its own path only", () => {
    const known: KnownDifference[] = [{ path: "profiles[a].on", word: "gap", why: "x" }];
    expect(fresh(compare(["profiles[a].on = true", "profiles[a].on.more = 1", "profilesa.on = 1"], [], known))).toEqual(["profiles[a].on.more", "profilesa.on"]);
  });

  it("none is a setting that isn't there; an order counts for the names both have", () => {
    expect(fresh(compare(["a = none", "s order = x, new, y"], ["s order = x, y"]))).toEqual([]);
    expect(fresh(compare(["a = none", "s order = y, new, x"], ["a = 1", "s order = x, y"]))).toEqual(["a", "s order"]);
  });

  it("says which hidden texts it can't compare, which entries are over, and that other code read the other one", () => {
    const result = compareShapes(mini("child = <text>", "key = <withheld>", "n = <empty>"), shape(["node = linuxbox", "child = <text>", "key = <withheld>", "n = <empty>"], "def456"), [NODE, { path: "gone", word: "gap", why: "x" }]);
    expect(result.unseen).toEqual(["child", "key"]);
    expect(result.over.map((entry) => entry.path)).toEqual(["gone"]);
    expect(result.warnings.join()).toContain("same code");
    expect(compareShapes(readShape("node = mini"), other(), [NODE]).warnings).toHaveLength(2);
    expect(compareShapes(mini(), readShape("node = linuxbox"), [NODE]).warnings).toHaveLength(2);
    expect(compare([], []).warnings).toEqual([]);
  });

  it("puts a block the other machine lacks on one line", () => {
    const a = mini("block.a = 1", "block.b.c = 2", "p[x].on = true", "p[x].off = false", "p[y].on = true", "alone = 1", "ports.a = 1", "ports.b = 2");
    const b = other("p[y].on = true", "ports.a = 1");
    const { lines, news } = comparisonReport(a, b, compareShapes(a, b, [NODE]));
    expect(news).toBe(true);
    expect(lines.slice(0, 7)).toEqual(["mini and linuxbox: 2 settings the same, 7 differ, 6 of them new.", "", "New, in no list:", "  alone: mini 1 | linuxbox none here", "  block (2 settings): mini there | linuxbox none here", "  p[x] (2 settings): mini there | linuxbox none here", "  ports.b: mini 2 | linuxbox none here"]);
  });
});

describe("the two scripts and the list", () => {
  const run = (script: string, ...args: string[]) => spawnSync("node", [join(ROOT, "scripts", script), ...args], { env: scriptEnv(), encoding: "utf8" });

  it("prints a shape, and for a config it can't read no text of it", () => {
    const good = run("config-shape.mjs", join(ROOT, "config/profiles.example.yaml"));
    expect(good.status).toBe(0);
    expect(good.stdout).toMatch(new RegExp(`^# config-shape ${SHAPE_FORMAT} code \\S+\\n`));
    const named = run("config-shape.mjs", join(ROOT, "config/profiles.example.yaml"), "--code", "3e3a1dc0ffee00");
    expect(named.stdout.split("\n")[0]).toBe(`# config-shape ${SHAPE_FORMAT} code 3e3a1dc0ffee`);
    expect(run("config-shape.mjs", "--code").status).toBe(64);
    const file = join(mkdtempSync(join(tmpdir(), "shape-")), "bad.yaml");
    writeFileSync(file, "version: 1\nprivate_word: private_value\n");
    const bad = run("config-shape.mjs", file);
    expect(bad.status).toBe(1);
    expect(bad.stdout + bad.stderr).not.toContain("private_");
  });

  it("exits 1 for a new difference, 0 when all are known, 64 for a list without reasons", () => {
    const dir = mkdtempSync(join(tmpdir(), "shape-"));
    const at = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
    const a = at("a", `${shapeHeader("x")}\nnode = one\non = true\n`);
    const b = at("b", `${shapeHeader("x")}\nnode = two\non = false\n`);
    const none = run("config-compare.mjs", a, b);
    expect(none.status).toBe(1);
    expect(none.stdout).toContain("there is no list for these two machines");
    // A value written as yaml's own true is the word.
    const list = at("l.yaml", "known:\n  - { path: node, word: meant, why: its name }\n  - { path: on, word: gap, why: later, values: { one: true, two: false } }\n");
    expect(run("config-compare.mjs", a, b, "--known", list).status).toBe(0);
    expect(run("config-compare.mjs", a, b, "--known", at("m.yaml", "known:\n  - { path: on, word: gap }\n")).status).toBe(64);
    expect(run("config-compare.mjs", a).status).toBe(64);
  });

  it.skipIf(absent("docs/config-differences"))("the lists in docs/config-differences have a word and a reason each, and no address or path", () => {
    const dir = join(ROOT, "docs/config-differences");
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), "utf8");
      expect(text).not.toMatch(/:\/\/|@|\/(Users|home|Volumes)\//);
      const { known } = parse(text) as { known: KnownDifference[] };
      expect(known.length).toBeGreaterThan(0);
      for (const entry of known) {
        expect(entry.why, entry.path).toMatch(/\w/);
        expect(["meant", "gap", "unknown"]).toContain(entry.word);
      }
      expect(new Set(known.map((entry) => entry.path)).size).toBe(known.length);
    }
  });
});
