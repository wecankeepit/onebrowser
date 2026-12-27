/**
 * docs/api.md lists the event vocabulary, because the dashboard's type filter
 * is built from whatever has actually happened and a consuming project reads
 * the log. A type that exists in the code and not in the document is a type
 * nobody was told about.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { absent } from "./docs-here.ts";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") || path.endsWith(".mjs") ? [path] : [];
  });
}

/** Every `type: "component.action"` literal in the source. */
function emittedTypes(): string[] {
  const found = new Set<string>();
  // scripts/ too: a one-off maintenance script writes events like anything else.
  for (const file of [...sourceFiles("src"), ...sourceFiles("scripts")]) {
    for (const match of readFileSync(file, "utf8").matchAll(/type: "([a-z_]+\.[a-z_]+)"/g)) {
      found.add(match[1]!);
    }
  }
  return [...found].sort();
}

/** Every type the document's table claims, expanded from `component | actions`. */
function documentedTypes(): string[] {
  const doc = readFileSync("docs/api.md", "utf8");
  const table = doc.split("## The event vocabulary")[1]!.split("The ones a consuming")[0]!;
  const types = new Set<string>();
  for (const row of table.split("\n")) {
    // Components as the emitted-types scan reads them: underscores allowed (front_page, M30).
    const match = /^\| `([a-z_]+)` \| (.+) \|$/.exec(row.trim());
    if (!match) continue;
    for (const action of match[2]!.matchAll(/`([a-z_]+)`/g)) {
      types.add(`${match[1]}.${action[1]}`);
    }
  }
  return [...types].sort();
}

describe.skipIf(absent("docs/api.md"))("the documented event vocabulary", () => {
  it("covers every event type the code emits as a literal", () => {
    const documented = new Set(documentedTypes());
    const undocumented = emittedTypes().filter((type) => !documented.has(type));
    expect(undocumented).toEqual([]);
  });

  it("does not document types that were removed", () => {
    // Types built from a condition rather than a literal are listed here, since
    // the scan above cannot see them.
    const built = [
      "notify.sent",
      "notify.suppressed",
      "profile.added",
      "profile.enabled",
      "profile.disabled",
      "profile.removed",
      "profile.class_changed",
      "keepalive.skipped",
      "refresh.skipped",
      "keepalive.deferred",
      "refresh.deferred",
      "consumer.node_lost_written",
      "consumer.lease_lost",
    ];
    const emitted = new Set([...emittedTypes(), ...built]);
    const stale = documentedTypes().filter((type) => !emitted.has(type));
    expect(stale).toEqual([]);
  });

  it("names no component in two rows", () => {
    const table = readFileSync("docs/api.md", "utf8").split("## The event vocabulary")[1]!.split("The ones a consuming")[0]!;
    const rows = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]!);
    expect(rows.filter((name, at) => rows.indexOf(name) !== at)).toEqual([]);
  });

  it("is not empty, so a broken parse fails loudly", () => {
    expect(documentedTypes().length).toBeGreaterThan(30);
    expect(emittedTypes().length).toBeGreaterThan(20);
  });
});
