/**
 * A fake `agy acp` for the antigravity tests: a node script that speaks the Agent Client Protocol as agy 1.5.25 was measured
 * to (newline-delimited JSON-RPC over stdio), replaying a scenario file. It writes what it was given beside itself and every
 * line it received to `received.jsonl`. No real program, no network, no account.
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type AcpStep =
  | { text: string }
  /** A tool call; `ask` makes the agent request permission first, `kind` being the toolCall's kind. */
  | { tool: string; id: string; kind: string; ask?: boolean };

export interface AcpScenario {
  /** `session/new` answers -32000 "Authentication required". */
  authError?: boolean;
  /** `session/prompt` answers this error message (code -32603). */
  promptError?: string;
  currentModelId?: string;
  steps?: AcpStep[];
  stopReason?: string;
  usage?: Record<string, number>;
  /** Make the session's conversation and brain files under $HOME/.gemini/onebrowser-agy, as agy does. */
  makeFiles?: boolean;
  /** Keep running after stdin ends (a program that does not leave). */
  hang?: boolean;
  /** A prompt with this in it is never answered. */
  holdOn?: string;
  /** `session/new` is answered this much later. */
  sessionAfterMs?: number;
}

export const FAKE_SESSION = "11111111-2222-3333-4444-555555555555";

const SCRIPT = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const here = __dirname;
const sc = JSON.parse(fs.readFileSync(path.join(here, "scenario.json"), "utf8"));
const log = (o) => fs.appendFileSync(path.join(here, "received.jsonl"), JSON.stringify(o) + "\\n");
fs.writeFileSync(path.join(here, "seen.json"), JSON.stringify({ argv: process.argv.slice(2), envNames: Object.keys(process.env).sort(), cwd: process.cwd() }));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const SID = ${JSON.stringify(FAKE_SESSION)};
const waiting = {};
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const l = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (l.trim()) handle(JSON.parse(l));
  }
});
process.stdin.on("end", () => {
  if (!sc.hang) process.exit(0);
  setInterval(() => {}, 1000);
});
const note = (update) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update } });
async function handle(m) {
  if (m.method === undefined) {
    log({ response: m });
    const r = waiting[m.id];
    if (r) { delete waiting[m.id]; r(m); }
    return;
  }
  log({ method: m.method, params: m.params });
  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" } } });
  if (m.method === "session/new") {
    if (sc.sessionAfterMs) await new Promise((r) => setTimeout(r, sc.sessionAfterMs));
    if (sc.authError) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } });
    if (sc.makeFiles) {
      const root = path.join(process.env.HOME, ".gemini", "onebrowser-agy");
      fs.mkdirSync(path.join(root, "conversations"), { recursive: true });
      fs.mkdirSync(path.join(root, "brain", SID), { recursive: true });
      fs.writeFileSync(path.join(root, "conversations", SID + ".db"), "x");
      fs.writeFileSync(path.join(root, "brain", SID, "note.md"), "x");
    }
    return out({ jsonrpc: "2.0", id: m.id, result: { sessionId: SID, models: { currentModelId: sc.currentModelId || "gemini-4-neon-high" } } });
  }
  if (m.method === "session/prompt") {
    if (sc.holdOn && JSON.stringify(m.params).includes(sc.holdOn)) return;
    let n = 0;
    for (const step of sc.steps || []) {
      if (step.text !== undefined) { note({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.text } }); continue; }
      const call = { sessionUpdate: "tool_call", toolCallId: step.id, name: step.tool, args: { CommandLine: "echo hi" }, status: "in_progress", kind: step.kind, title: step.tool };
      note(call);
      let ok = true;
      if (step.ask) {
        const id = "perm-" + ++n;
        const answer = new Promise((r) => (waiting[id] = r));
        out({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: SID, toolCall: call, options: [{ optionId: "a1", name: "Allow", kind: "allow_once" }, { optionId: "r1", name: "Reject", kind: "reject_once" }] } });
        const reply = await answer;
        ok = reply.result && reply.result.outcome && reply.result.outcome.optionId === "a1";
      }
      note({ ...call, sessionUpdate: "tool_call_update", status: ok ? "completed" : "failed" });
    }
    if (sc.promptError) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: sc.promptError } });
    return out({ jsonrpc: "2.0", id: m.id, result: { stopReason: sc.stopReason || "end_turn", usage: sc.usage || { inputTokens: 100, outputTokens: 20, cachedReadTokens: 40, cachedWriteTokens: 9, thoughtTokens: 5, totalTokens: 125 } } });
  }
  return out({ jsonrpc: "2.0", id: m.id, result: {} });
}
`;

export interface FakeAcp {
  dir: string;
  bin: string;
  scenario(s: AcpScenario): void;
  seen(): { argv: string[]; envNames: string[]; cwd: string };
  /** Every request and response the client sent, in order. */
  received(): { method?: string; params?: Record<string, unknown>; response?: Record<string, unknown> }[];
}

export function makeFakeAcp(name = "fake-agy"): FakeAcp {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const bin = join(dir, "agy");
  writeFileSync(bin, SCRIPT);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, "scenario.json"), "{}");
  return {
    dir,
    bin,
    scenario: (s) => writeFileSync(join(dir, "scenario.json"), JSON.stringify(s)),
    seen: () => JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")),
    received: () => (existsSync(join(dir, "received.jsonl")) ? readFileSync(join(dir, "received.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}
