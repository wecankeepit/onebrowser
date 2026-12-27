#!/usr/bin/env node
/**
 * Asks a running daemon for exactly one read: one of the four Local news sources whose sites answered 403, or ChatGPT's catalog (runbook RB1, steps 6b and 7a).
 *
 * Both routes read everything where the body names nothing: `POST /api/pages/localnews/refresh` all of Local news, `POST /api/seats/read` all three seat sites. So nobody
 * types them by hand: this script knows only the names below, sends one, and checks that the answer names it and nothing else.
 *
 *   node scripts/ask-one.mjs localnews <source>        says what it would send
 *   node scripts/ask-one.mjs seat chatgpt.com --go     sends it, once; it never tries again
 *
 * Exit 0: started, that one only. 1: refused, or an answer that is not the one asked for (look before anything else). 2: not one of the names. 3: no answer.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SOURCES = ["baltimorefishbowl", "sobopost-paper", "baltimorebeat", "therealnews"];
const SITES = ["chatgpt.com"];

const args = process.argv.slice(2);
const go = args.includes("--go");
const [what, name, ...more] = args.filter((arg) => arg !== "--go");
const ask =
  more.length === 0 && what === "localnews" && SOURCES.includes(name)
    ? { path: "/api/pages/localnews/refresh", body: { source: name }, named: (answer) => answer.started === true && answer.source === name }
    : more.length === 0 && what === "seat" && SITES.includes(name)
      ? { path: "/api/seats/read", body: { site: name }, named: (answer) => Array.isArray(answer.reading) && answer.reading.length === 1 && answer.reading[0] === name }
      : null;
if (!ask) {
  console.error(`usage: ask-one.mjs localnews <${SOURCES.join(" | ")}> [--go]\n       ask-one.mjs seat <${SITES.join(" | ")}> [--go]`);
  process.exit(2);
}
console.log(`POST ${ask.path} ${JSON.stringify(ask.body)}`);
if (!go) {
  console.log("nothing sent (--go sends it)");
  process.exit(0);
}

// A test names its own stand-in and needs no token.
const base = process.env.ONEBROWSER_ASK_ONE_TEST_BASE;
const token = base ? "test" : readFileSync(join(homedir(), ".config", "onebrowser", "token"), "utf8").trim();
let status;
let answer;
try {
  const response = await fetch(`${base ?? "http://127.0.0.1:7700"}${ask.path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(ask.body),
    signal: AbortSignal.timeout(20_000),
  });
  status = response.status;
  answer = (await response.json().catch(() => null)) ?? {};
} catch {
  console.log("no answer; it may have started all the same: look at the daemon before anything else");
  process.exit(3);
}
const { started, source, queued, reading, error } = answer;
console.log(`${status} ${JSON.stringify({ started, source, queued, reading, error })}`);
if (status === 202 && ask.named(answer)) {
  console.log(`started: ${name}, and nothing else`);
  process.exit(0);
}
console.log(status === 202 ? "NOT WHAT WAS ASKED FOR: look at the daemon before anything else" : "refused; nothing was started");
process.exit(1);
