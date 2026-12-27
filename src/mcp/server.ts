#!/usr/bin/env node
/**
 * onebrowser's task tools for Claude Code, M33 piece 2: a local MCP server on
 * stdio.
 *
 * Claude Code in the owner's desktop app starts this process and talks to it
 * over stdin and stdout; this process talks to the daemon's lease routes
 * (src/api/tasks.ts) on 127.0.0.1. So a task is driven by the owner's own
 * Claude Code session, under their subscription, and what a page says leaves
 * the machine only inside that session.
 *
 * The API token is read from the daemon's own token file (src/api/auth.ts,
 * `readToken`) each time a call is made, never taken from the environment or a
 * config file, so it is not written into .mcp.json or anything committed.
 *
 * Add it with:
 *   claude mcp add onebrowser -- node /Users/<you>/develop/onebrowser/src/mcp/server.ts
 *
 * The protocol is MCP's JSON-RPC 2.0, one message per line. Only what a tool
 * server needs: `initialize`, `ping`, `tools/list` and `tools/call`; written by
 * hand rather than through the SDK, so the daemon's dependencies do not change
 * for a client of it.
 */
import { join } from "node:path";
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readToken } from "../api/auth.ts";
import { DAEMON_PORT, DATA_DIR, TOKEN_FILE } from "../paths.ts";
import { KEY_NAMES } from "../tasks/tab.ts";

export const SERVER_INFO = { name: "onebrowser", version: "0.1.0" };
const PROTOCOL_VERSION = "2025-06-18";

const LEASE = { type: "string", description: "The leaseId the lease tool returned." };

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const TOOLS: Tool[] = [
  {
    name: "lease",
    description:
      "Lease one background tab on a signed-in onebrowser profile (chatgpt, gemini, claude or muse). Returns a leaseId for the other tools. One lease per profile; it is released by finish or after 10 idle minutes. Optionally opens a URL on the profile's own domains.",
    inputSchema: {
      type: "object",
      properties: { profile: { type: "string" }, url: { type: "string" } },
      required: ["profile"],
    },
  },
  { name: "leases", description: "The leases open now.", inputSchema: { type: "object", properties: {} } },
  {
    name: "screenshot",
    description: "A JPEG of what the leased tab shows.",
    inputSchema: { type: "object", properties: { lease: LEASE, maxWidth: { type: "number" } }, required: ["lease"] },
  },
  {
    name: "read_page",
    description:
      "The tab's accessibility tree as text. Every control gets a number in brackets, [n]; click, type and upload name it as ref. Read again after the page changes.",
    inputSchema: { type: "object", properties: { lease: LEASE }, required: ["lease"] },
  },
  {
    name: "find",
    description: "The controls whose name contains the query (or whose role is it), with their refs.",
    inputSchema: { type: "object", properties: { lease: LEASE, query: { type: "string" } }, required: ["lease", "query"] },
  },
  {
    name: "click",
    description: "Click a control by ref, or a point by x and y (CSS pixels of the tab). Controls on the profile's never list are refused.",
    inputSchema: {
      type: "object",
      properties: { lease: LEASE, ref: { type: "number" }, x: { type: "number" }, y: { type: "number" } },
      required: ["lease"],
    },
  },
  {
    name: "type",
    description: "Type text into the control named by ref (or wherever focus is). submit: true presses Enter afterwards.",
    inputSchema: {
      type: "object",
      properties: { lease: LEASE, text: { type: "string" }, ref: { type: "number" }, submit: { type: "boolean" } },
      required: ["lease", "text"],
    },
  },
  {
    name: "key",
    description: `Press one key: ${KEY_NAMES.join(", ")}.`,
    inputSchema: { type: "object", properties: { lease: LEASE, key: { type: "string", enum: KEY_NAMES } }, required: ["lease", "key"] },
  },
  {
    name: "scroll",
    description: "Scroll the tab up or down by an amount in pixels (default 600).",
    inputSchema: {
      type: "object",
      properties: { lease: LEASE, direction: { type: "string", enum: ["up", "down"] }, amount: { type: "number" } },
      required: ["lease"],
    },
  },
  {
    name: "navigate",
    description: "Open a URL in the tab: only on the profile's own domains, under its pacing, and never a page on its never list.",
    inputSchema: { type: "object", properties: { lease: LEASE, url: { type: "string" } }, required: ["lease", "url"] },
  },
  {
    name: "upload",
    description:
      `Give a file input (by ref) files from ${join(DATA_DIR, "task-uploads")}/, by file name. Nothing outside that directory.`,
    inputSchema: {
      type: "object",
      properties: { lease: LEASE, ref: { type: "number" }, files: { type: "array", items: { type: "string" } } },
      required: ["lease", "ref", "files"],
    },
  },
  {
    name: "wait",
    description: "Wait for text to appear on the page (up to ms, at most 30000), or just wait ms.",
    inputSchema: { type: "object", properties: { lease: LEASE, text: { type: "string" }, ms: { type: "number" } }, required: ["lease"] },
  },
  {
    name: "finish",
    description: "Release the lease and close its tab. Always finish a lease you started.",
    inputSchema: { type: "object", properties: { lease: LEASE }, required: ["lease"] },
  },
];

/** What a tool call does on the daemon: a method, a path, and the body to send. */
export function requestFor(tool: string, args: Record<string, unknown>): { method: string; path: string; body?: unknown } | null {
  const lease = typeof args["lease"] === "string" ? encodeURIComponent(args["lease"]) : null;
  const { lease: _lease, ...rest } = args;
  void _lease;
  switch (tool) {
    case "lease":
      return { method: "POST", path: "/api/tasks/leases", body: { profile: args["profile"], ...(args["url"] ? { url: args["url"] } : {}) } };
    case "leases":
      return { method: "GET", path: "/api/tasks/leases" };
    case "finish":
      return lease ? { method: "DELETE", path: `/api/tasks/leases/${lease}` } : null;
    case "screenshot":
    case "read_page":
    case "find":
    case "click":
    case "type":
    case "key":
    case "scroll":
    case "navigate":
    case "upload":
    case "wait":
      return lease ? { method: "POST", path: `/api/tasks/leases/${lease}/${tool}`, body: rest } : null;
    default:
      return null;
  }
}

export type DaemonCall = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;

interface ToolContent {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** A daemon answer as MCP tool content: the result in words, and a screenshot as an image. */
export function contentFor(tool: string, status: number, json: unknown): ToolContent {
  const body = (json ?? {}) as Record<string, unknown>;
  if (status >= 400) {
    return { content: [{ type: "text", text: `${String(body["error"] ?? status)}: ${String(body["detail"] ?? "")}`.trim() }], isError: true };
  }
  if (tool === "lease" || tool === "leases" || tool === "finish") {
    return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
  }
  const lines: string[] = [];
  lines.push(`${body["ok"] ? "done" : String(body["outcome"] ?? "failed")}${body["detail"] ? `: ${String(body["detail"])}` : ""}`);
  if (body["url"]) lines.push(`page: ${String(body["url"])}${body["title"] ? ` (${String(body["title"])})` : ""}`);
  if (typeof body["text"] === "string") lines.push("", body["text"]);
  const content: ToolContent["content"] = [{ type: "text", text: lines.join("\n") }];
  if (typeof body["image"] === "string") content.push({ type: "image", data: body["image"], mimeType: "image/jpeg" });
  return { content, ...(body["ok"] ? {} : { isError: true }) };
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** One message in, at most one message out (none for a notification). */
export async function handle(message: JsonRpcRequest, call: DaemonCall): Promise<Record<string, unknown> | null> {
  const id = message.id ?? null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, text: string) => ({ jsonrpc: "2.0", id, error: { code, message: text } });
  const isNotification = message.id === undefined;

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof message.params?.["protocolVersion"] === "string" ? message.params["protocolVersion"] : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          "Drive one of the owner's signed-in onebrowser profiles: lease it, read_page or screenshot, act by ref, and finish the lease when done. Settings, billing, sharing, deletion, memory controls and sign-out are refused.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(message.params?.["name"] ?? "");
      const args = (message.params?.["arguments"] ?? {}) as Record<string, unknown>;
      const request = requestFor(name, args);
      if (!request) return reply({ content: [{ type: "text", text: `no tool ${name}, or it needs a lease` }], isError: true });
      try {
        const answer = await call(request.method, request.path, request.body);
        return reply(contentFor(name, answer.status, answer.json));
      } catch (failure) {
        return reply({ content: [{ type: "text", text: `the daemon did not answer: ${(failure as Error).message}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return error(-32601, `no method ${String(message.method)}`);
  }
}

/** The daemon on loopback, with the token from its own file. */
export function daemonCall(port = Number(process.env["ONEBROWSER_PORT"] ?? DAEMON_PORT), tokenFile = TOKEN_FILE): DaemonCall {
  return async (method, path, body) => {
    const token = await readToken(tokenFile);
    if (!token) throw new Error(`no API token at ${tokenFile}; is the daemon installed?`);
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(90_000),
    });
    const text = await response.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { error: "not_json", detail: text.slice(0, 200) };
    }
    return { status: response.status, json };
  };
}

async function main(): Promise<void> {
  const call = daemonCall();
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: JsonRpcRequest;
    try {
      message = JSON.parse(line) as JsonRpcRequest;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } })}\n`);
      continue;
    }
    const answer = await handle(message, call);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
