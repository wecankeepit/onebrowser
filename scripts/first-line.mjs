#!/usr/bin/env node
/**
 * What the installed Claude Code says it has at its own first line, in the four forms the daemon calls it for a search or an answer: with the daemon's own arguments and variables,
 * against a server of this script's own that refuses every request, with an empty home and a key that is no key. So it uses no sign-in, no allowance and no other computer.
 *
 *   node --no-warnings scripts/first-line.mjs [path of claude]
 *
 * Prints one line a form and ends with 1 where one names a tool it wasn't given, no list, or something of the model's before it.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browseArgs, browseEnv } from "../src/browse/run.ts";
import { FirstLine } from "../src/programs/claude-code.ts";

const binary = process.argv[2] ?? "claude";
const server = createServer((request, reply) => {
  request.resume();
  request.on("end", () => reply.writeHead(400, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"invalid_request_error","message":"stand-in"}}'));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(undefined)));
const base = `http://127.0.0.1:${server.address().port}`;
const effort = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-haiku-5-5", effort: null }]));
const GIVEN = { search: ["WebSearch", "WebFetch"], answer: [] };
let wrong = 0;
for (const mode of ["search", "answer"]) {
  for (const schema of [undefined, { type: "object", properties: { a: { type: "string" } } }]) {
    const home = mkdtempSync(join(tmpdir(), "first-line-"));
    const args = browseArgs({ prompt: "x", effort: 1, maxSteps: 3, timeoutMs: 9_000, mode, ...(schema ? { schema } : {}) }, { effort, devices: [], policy_file: null });
    const env = { ...browseEnv({ PATH: process.env.PATH }), HOME: home, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "not-a-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const child = spawn(binary, args, { cwd: home, env, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (part) => (out += part));
    child.stdin.on("error", () => undefined);
    child.stdin.end("Say done.");
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await new Promise((ended) => child.on("error", ended).on("close", ended));
    clearTimeout(timer);
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    const events = out.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const first = new FirstLine(new Set([...GIVEN[mode], ...(schema ? ["StructuredOutput"] : [])]));
    const init = events.find((e) => e.type === "system" && e.subtype === "init");
    const against = init === undefined ? "no first line came" : (events.map((e) => first.against(e)).find((why) => why !== null) ?? null);
    if (against !== null) wrong++;
    console.log(`${mode}${schema ? " with a schema" : ""}: claude ${init?.claude_code_version ?? "?"} lists ${JSON.stringify(init?.tools ?? null)}: ${against ?? "as given"}`);
  }
}
server.close();
process.exit(wrong > 0 ? 1 : 0);
