/**
 * Card KL1 (23 December 2026): the names the code reads from the secrets or the environment by itself are on the Keys page's list, with what
 * reads each and whether this machine's config needs it; and a new direct read that is on no list fails here. Names only: nothing here reads a value.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { configNames, DIRECT_READS, NOT_KEYS, untickedByDefault } from "../src/node-keys/names.ts";
import { configYaml } from "./helpers.ts";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === "ui" ? [] : sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** Where each name read from the environment or the secrets by a literal is found, by file. */
function found(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (name: string, file: string) => out.set(name, (out.get(name) ?? new Set()).add(file));
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /\benv\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
    /\benv\??\.([A-Z][A-Z0-9_]{2,})\b/g,
    /["'`]env:([A-Z][A-Z0-9_]*)["'`]/g,
    /\benv:([A-Z][A-Z0-9_]*)\b/g,
    /["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS|URL|EMAIL))["'`]/g,
  ];
  for (const file of sources("src")) {
    // Comments name what they like (`env:LINKEDIN_PASSWORD` as an example); only code reads.
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const pattern of patterns) for (const match of text.matchAll(pattern)) add(match[1]!, file);
  }
  return out;
}

/** Names of the code's own that look like keys and are not: error codes and the like. */
const CODES = new Set(["INVALID_REFRESH_TOKEN", "TOKEN_EXPIRED", "API_KEY_INVALID", "API_KEY_EXPIRED", "SECRET_BY_NAME"]);

const NAMES = new Set([...DIRECT_READS.map((read) => read.name), ...NOT_KEYS, ...CODES]);

describe("card KL1: every name the code reads by itself is on the list", () => {
  it("has no direct read that is neither in DIRECT_READS nor in NOT_KEYS", () => {
    const missing = [...found().entries()].filter(([name]) => !NAMES.has(name)).map(([name, files]) => `${name} (${[...files].join(", ")})`);
    expect(missing).toEqual([]);
  });

  it("lists nothing twice, and keeps no name in both lists", () => {
    const names = DIRECT_READS.map((read) => read.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => NOT_KEYS.includes(name))).toEqual([]);
  });

  it("finds the names the daemon is known to read: the payments' own keys, ia_save's, the gate check's", () => {
    const names = [...found().keys()];
    for (const name of ["GEMINI_API_KEY", "NOUS_API_KEY", "MAPS_API_KEY", "IA_ACCESS_KEY", "IA_SECRET_KEY", "ARCHIVE_CREDENTIALS", "ARCHIVE_GATE_URL"]) expect(names).toContain(name);
    expect(DIRECT_READS.map((read) => read.name)).toEqual(expect.arrayContaining(["GEMINI_API_KEY", "NOUS_API_KEY", "MAPS_API_KEY", "IA_ACCESS_KEY", "IA_SECRET_KEY", "ARCHIVE_CREDENTIALS", "ARCHIVE_GATE_URL"]));
  });
});

describe("card KL1: the Keys page's list carries them", () => {
  const base = () => parseConfig(configYaml());
  const row = (config: ReturnType<typeof base>, name: string) => configNames(config).find((entry) => entry.name === name);

  it("lists each direct name once, optional where the config uses nothing that reads it, with what reads it", () => {
    const config = base();
    for (const read of DIRECT_READS) {
      expect(configNames(config).filter((entry) => entry.name === read.name)).toHaveLength(1);
      expect(row(config, read.name)).toMatchObject({ kind: "value", need: "optional", usedBy: [read.usedBy] });
    }
  });

  it("calls NOUS_API_KEY needed where hermes is on, and the others optional still", () => {
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: /bin/true\n      models:\n        - { id: google/gemini-3.8-flash }\n`);
    expect(row(config, "NOUS_API_KEY")?.need).toBe("needed");
    expect(row(config, "GEMINI_API_KEY")?.need).toBe("optional");
    expect(row(config, "IA_ACCESS_KEY")?.need).toBe("optional");
  });

  it("calls a name the config refers to needed, and keeps what it names under it beside what reads it", () => {
    const config = parseConfig(`${configYaml()}\nbmoretgif:\n  places_key: env:MAPS_API_KEY\n`);
    expect(row(config, "MAPS_API_KEY")).toMatchObject({ need: "needed" });
    expect(row(config, "MAPS_API_KEY")?.usedBy).toEqual(expect.arrayContaining(["bmoretgif"]));
  });

  it("calls a direct name needed when the config itself names it, though nothing it switches on is there", () => {
    const config = parseConfig(`${configYaml()}\nnode_keys:\n  names: [IA_ACCESS_KEY]\n`);
    expect(row(config, "IA_ACCESS_KEY")).toMatchObject({ need: "needed" });
    expect(row(config, "IA_ACCESS_KEY")?.usedBy).toEqual(expect.arrayContaining(["node_keys"]));
    expect(row(config, "IA_SECRET_KEY")?.need).toBe("optional");
  });

  it("keeps the Archive names unticked by default, as before", () => {
    expect(untickedByDefault("ARCHIVE_GATE_URL")).toBe(true);
    expect(untickedByDefault("NOUS_API_KEY")).toBe(false);
  });
});
