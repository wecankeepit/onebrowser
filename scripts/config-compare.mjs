#!/usr/bin/env node
// Card CF1: compares two machines' config shapes (scripts/config-shape.mjs on each, the same commit) and shows what is new.
//   node scripts/config-compare.mjs <shape A> <shape B> [--known <list.yaml>] [--unseen]
// The list holds the differences we know, each with a word (meant, gap, unknown) and its reason: docs/config-differences/<A>-<B>.yaml.
// Exit 0 when every difference is in the list with the same values, 1 when one is new, 64 for a wrong call.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { compareShapes, comparisonReport, readShape } from "../src/config/shape.ts";

const usage = (why) => {
  process.stderr.write(`${why}\nusage: config-compare.mjs <shape A> <shape B> [--known <list.yaml>] [--unseen]\n`);
  process.exit(64);
};
const files = [];
let list = null;
let unseen = false;
const args = process.argv.slice(2);
while (args.length > 0) {
  const arg = args.shift();
  if (arg === "--known") list = args.shift() ?? usage("--known needs a file");
  else if (arg === "--unseen") unseen = true;
  else if (arg.startsWith("--")) usage(`${arg} isn't an option`);
  else files.push(arg);
}
if (files.length !== 2) usage("two shapes are needed");
let a;
let b;
let known = [];
try {
  [a, b] = files.map((file) => readShape(readFileSync(file, "utf8")));
  if (list === null) {
    const dir = join(import.meta.dirname, "..", "docs", "config-differences");
    list = [`${a.node}-${b.node}.yaml`, `${b.node}-${a.node}.yaml`].map((name) => join(dir, name)).find((file) => existsSync(file)) ?? null;
  }
  if (list !== null) {
    known = parse(readFileSync(list, "utf8"))?.known ?? [];
    for (const entry of known) {
      if (typeof entry?.path !== "string" || !["meant", "gap", "unknown"].includes(entry.word) || typeof entry.why !== "string" || entry.why.trim() === "") throw new Error(`the list has an entry without a path, a word or a reason: ${entry?.path ?? "(no path)"}`);
      if (entry.values) entry.values = Object.fromEntries(Object.entries(entry.values).map(([node, value]) => [node, String(value)]));
    }
  }
} catch (error) {
  usage(error.message);
}
const result = compareShapes(a, b, known);
const { lines, news } = comparisonReport(a, b, result);
if (list === null) lines.splice(1, 0, "Note: there is no list for these two machines, so every difference is new.");
if (unseen) lines.push("", "Texts a shape hides:", ...result.unseen.map((path) => `  ${path}`));
process.stdout.write(`${lines.join("\n")}\n`);
process.exit(news ? 1 : 0);
