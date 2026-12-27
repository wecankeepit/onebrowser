#!/usr/bin/env node
/**
 * Which tools the installed Codex offers its model, in the two starts the daemon has for it: a page to sort (no tool may be left) and a question of Ask. The daemon's own look
 * (`readCodexTools`), with its own arguments, against a server of its own on this computer: no sign-in of yours, no allowance, no turn. Ask's start is looked at in its box
 * (src/programs/codex-box.ts), with a made-up sign-in and made-up files.
 *
 *   node --no-warnings scripts/codex-tools.mjs [path of codex] [model]
 *
 * Prints the names at each place: `tools` at the top of the request, those in its `input`, and those its exec tool lists. Ends with 1 where the sorting start keeps one or couldn't be read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SORT_ROWS } from "../src/front-page/sorter.ts";
import { execVersion } from "../src/programs/service.ts";
import { boxWay } from "../src/programs/codex-box.ts";
import { readCodexTools } from "../src/programs/codex-tools.ts";

const binary = process.argv[2] ?? "codex";
const model = process.argv[3] ?? SORT_ROWS.codex.model;
const env = { PATH: process.env.PATH };
const root = mkdtempSync(join(tmpdir(), "codex-look-"));
let left = 1;
try {
  console.log(`codex ${(await execVersion(binary, { env, cwd: root, timeoutMs: 5_000 })) ?? "?"}, ${model}`);
  for (const turn of ["sealed", "web"]) {
    const read = await readCodexTools({ binary, model, turn, env, root, ...(turn === "web" ? { box: boxWay() } : {}), places: (names) => Object.entries(names).forEach(([place, list]) => console.log(`  ${turn} ${place}: ${list === null ? "no list" : JSON.stringify(list)}`)) });
    console.log(`${turn === "sealed" ? "sorting" : "Ask"}: ${read.ok ? `${read.tools.length} tools` : read.why}; switches ${JSON.stringify(read.switches ?? null)}`);
    if (turn === "sealed" && read.ok && read.tools.length === 0) left = 0;
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(left);
