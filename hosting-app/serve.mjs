#!/usr/bin/env node
/**
 * Card NU4: the page on this machine only, to click through. Serves this folder on 127.0.0.1, nothing else.
 *
 *   node hosting-app/serve.mjs [port]      (default 8791; 0 picks a free one)
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
// The page's files by name: nothing else in the folder, and nothing outside it but the one shared module, can be asked for.
const NAMES = ["front.html", "front.js", "front-views.js", "recording.js", "visit.js", "index.html", "ask.html", "app.css", "app.js", "ask-app.js", "boot.js", "draw.js", "screens.js", "connect-views.js", "ask-views.js", "site.js", "stand-in.js"];
const FILES = { "/": "index.html", ...Object.fromEntries(NAMES.map((name) => [`/${name}`, name])), "/src/home/seal.js": "../src/home/seal.js" };
const TYPES = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" };

const server = createServer(async (request, response) => {
  const file = FILES[new URL(request.url ?? "/", "http://127.0.0.1").pathname];
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": TYPES[file.split(".").pop()], "cache-control": "no-store" });
  response.end(await readFile(join(root, file)));
});
server.listen(Number(process.argv[2] ?? 8791), "127.0.0.1", () => {
  console.log(`http://127.0.0.1:${server.address().port}/?state=signed-out`);
});
