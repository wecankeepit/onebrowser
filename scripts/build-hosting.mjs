#!/usr/bin/env node
/**
 * M34: assemble the hosted mirror's public directory, hosting/dist, from the
 * mirror's own files (hosting/) and the daemon's page script and stylesheet
 * (src/ui/front.js, front.css), so the copy runs the same page code as the
 * daemon's page. M40 adds bmoreTGIF's twin the same way (src/ui/bmoretgif.js,
 * bmoretgif.css); since plan 40e2dc3 the two are separate apps, at /frontpage
 * and /bmoretgif (firebase.json's rewrites), with no tab bar between them. Firebase runs it before every hosting deploy (firebase.json's
 * predeploy); hosting/dist is build output and never committed.
 *
 *   node scripts/build-hosting.mjs
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "hosting", "dist");
const files = [
  ["hosting/index.html", "index.html"],
  ["hosting/mirror.js", "mirror.js"],
  ["hosting/mirror.css", "mirror.css"],
  ["hosting/compare.js", "compare.js"],
  ["hosting/pages.js", "pages.js"],
  ["src/ui/front.js", "front.js"],
  ["src/ui/front.css", "front.css"],
  ["hosting/bmoretgif.html", "bmoretgif.html"],
  ["hosting/bmoretgif-mirror.js", "bmoretgif-mirror.js"],
  ["hosting/bmoretgif-mirror.css", "bmoretgif-mirror.css"],
  ["hosting/bmoretgif-state.js", "bmoretgif-state.js"],
  ["src/ui/bmoretgif-filter.js", "bmoretgif-filter.js"],
  ["src/ui/bmoretgif.js", "bmoretgif.js"],
  ["src/ui/bmoretgif.css", "bmoretgif.css"],
  ["src/ui/bmoretgif-card.css", "bmoretgif-card.css"],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [from, to] of files) cpSync(join(root, from), join(out, to));
console.log(`hosting/dist: ${files.map(([, to]) => to).join(", ")}`);
