#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json` in the seat runner's tests: for the n-th user message on stdin
// it writes FAKE_SEAT_SCRIPT's n-th turn's lines, then a result line with its `said`; an interrupt control request is
// answered with a control_response. A turn with `hold` writes its lines and no result until an interrupt comes, then
// ends as the real CLI did when measured (10 November 2026): a result with terminal_reason aborted_tools. Every
// message it read goes to FAKE_SEAT_LOG. Never a real call. A script of the form {sessions: [[...], [...]]} plays its
// n-th list in the n-th process started on it (card F3: a turn run once more in a fresh session).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parentGone } from "./parent-gone.mjs";
// Card TF1b: the process that started this one, as it was at the start.
const parent = process.ppid;
const raw = JSON.parse(readFileSync(process.env.FAKE_SEAT_SCRIPT, "utf8"));
let script = raw;
if (raw && !Array.isArray(raw) && raw.sessions) {
  const counter = process.env.FAKE_SEAT_SCRIPT + ".n";
  let n = 0;
  try {
    n = Number(readFileSync(counter, "utf8")) || 0;
  } catch {}
  writeFileSync(counter, String(n + 1));
  script = raw.sessions[n] ?? [];
}
let turn = 0;
let held = false;
process.on("SIGTERM", () => process.exit(143));
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (process.env.FAKE_SEAT_LOG) appendFileSync(process.env.FAKE_SEAT_LOG, JSON.stringify(message) + "\n");
  if (message.type === "control_request") {
    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id } }) + "\n");
    if (held) {
      held = false;
      process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", terminal_reason: "aborted_tools", is_error: true, usage: { input_tokens: 1, output_tokens: 1 } }) + "\n");
    }
    continue;
  }
  const step = script[turn++] ?? { lines: [], said: "DONE" };
  // Card EA1: a turn with `waitFile` writes nothing until that file exists (a test's gate for a slow putting back).
  // Card TF1: and never for ever: a test that fails before it writes the gate (or whose runner is gone, which leaves this process to init) used to leave this loop polling for days.
  if (step.waitFile) {
    const began = Date.now();
    while (!existsSync(step.waitFile)) {
      if (parentGone(parent, process.ppid) || Date.now() - began > 120_000) process.exit(3);
      await new Promise((done) => setTimeout(done, 15));
    }
  }
  for (const out of step.lines) process.stdout.write(out + "\n");
  if (step.exit) process.exit(0);
  if (step.hold) {
    held = true;
    continue;
  }
  process.stdout.write(JSON.stringify({ type: "result", subtype: step.isError ? "error_during_execution" : "success", ...(step.isError ? { is_error: true } : {}), result: step.said ?? "DONE", usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 } }) + "\n");
}
