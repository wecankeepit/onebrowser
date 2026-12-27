#!/usr/bin/env node
// A stand-in for `claude` on PATH in the browse tests: writes its arguments and the prompt it read on stdin to FAKE_CLAUDE_ARGS, then replays
// FAKE_CLAUDE_STREAM a line at a time (FAKE_CLAUDE_DELAY_MS apart), and exits FAKE_CLAUDE_EXIT. Never a real call.
// With `--input-format stream-json` (a kept browse call, card F2) it reads stdin a message at a time: the first user
// message is the prompt, and the stream is replayed for it; an interrupt stops the replay and ends the turn as the real
// CLI did when measured (a result with terminal_reason aborted_tools); a later user message (the closing one) replays
// FAKE_CLAUDE_CLOSE when given, else ends with a result; every message read goes to FAKE_CLAUDE_INPUT; stdin's end exits,
// and so does a replay that holds no result (a CLI that died mid-call).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const lines = readFileSync(process.env.FAKE_CLAUDE_STREAM, "utf8").split("\n").filter(Boolean);
const delay = Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 0);
const exitCode = Number(process.env.FAKE_CLAUDE_EXIT ?? 0);
process.on("SIGTERM", () => process.exit(143));
if (!args.includes("stream-json") || args[args.indexOf("--input-format") + 1] !== "stream-json") {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  if (process.env.FAKE_CLAUDE_ARGS) writeFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify({ args, cwd: process.cwd(), prompt, mds: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null, proxies: Object.fromEntries(["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"].filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]])) }));
  for (const line of lines) {
    process.stdout.write(`${line}\n`);
    if (delay) await new Promise((done) => setTimeout(done, delay));
  }
  process.exit(exitCode);
}
let users = 0;
let interrupted = false;
let replaying = null;
const result = (extra) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "DONE", usage: { input_tokens: 1, output_tokens: 1 }, ...extra }) + "\n");
const replay = async (from) => {
  for (const line of from) {
    if (interrupted) return;
    process.stdout.write(`${line}\n`);
    if (delay) await new Promise((done) => setTimeout(done, delay));
  }
};
for await (const raw of createInterface({ input: process.stdin })) {
  if (!raw.trim()) continue;
  const message = JSON.parse(raw);
  if (process.env.FAKE_CLAUDE_INPUT) appendFileSync(process.env.FAKE_CLAUDE_INPUT, JSON.stringify(message) + "\n");
  if (message.type === "control_request") {
    interrupted = true;
    await replaying;
    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id } }) + "\n");
    process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", terminal_reason: "aborted_tools", is_error: true, usage: { input_tokens: 1, output_tokens: 1 } }) + "\n");
    continue;
  }
  if (message.type !== "user") continue;
  users++;
  if (users === 1) {
    if (process.env.FAKE_CLAUDE_ARGS) writeFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify({ args, cwd: process.cwd(), prompt: message.message.content, mds: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null, proxies: process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {} }));
    // A stream with no result is a CLI that died mid-call: it exits by itself, as the real one would.
    const ends = lines.some((l) => { try { return JSON.parse(l).type === "result"; } catch { return false; } });
    replaying = replay(lines).then(() => { if (!ends && !interrupted) process.exit(exitCode); });
    continue;
  }
  await replaying;
  interrupted = false;
  if (process.env.FAKE_CLAUDE_CLOSE) await replay(readFileSync(process.env.FAKE_CLAUDE_CLOSE, "utf8").split("\n").filter(Boolean));
  else result();
}
await replaying;
process.exit(exitCode);
