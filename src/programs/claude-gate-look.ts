/**
 * Card NU9: whether the installed Claude Code, started as Ask starts it, still sends every address it opens through the gate (gate.ts). That was measured on one version, and the program
 * updates itself. So each version is asked once, before Ask lets it open pages: it is started with Ask's own arguments and variables, an empty home (no sign-in, no allowance), and a proxy
 * of this process in the gate's place, which connects to nothing. That proxy plays Anthropic's side too and has the program fetch three pages: one of an ordinary name, which has to be
 * asked for at the proxy, and two on this computer, in spellings that programs like to send around a proxy. There, and at Anthropic's place, listeners count whoever comes directly: none may.
 *
 * Until a version has passed, Ask lets it search the web and open no page (a search is made on Anthropic's side). Where it holds a tool besides the two, it stays out, as codex does.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcp, type AddressInfo, type Server as TcpServer } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { host } from "../host/index.ts";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { claudeAdapter, leavesOwnSettingsOut } from "./claude-code.ts";
import { buildChildEnv } from "./env.ts";
import { gateIn, proxyEnv } from "./gate.ts";
import type { TurnSettings } from "./types.ts";
import { strangeWords, VersionCheck, type VersionCheckDeps } from "./version-check.ts";

/** Claude Code's row in Ask's order (`src/ask/order.ts`), and what it is left with until its version has passed. */
export const ASK_CLAUDE_TURN = { tools: ["web search", "web fetch"], permission: "bypassPermissions", webOnly: {} } as const;
export const CLAUDE_WEB_TOOLS: ReadonlySet<string> = new Set(["WebSearch", "WebFetch"]);

/** `tools`: it offers its model others than the two web tools. `past`: it went around the gate, and offers no other tool. `unread`: the look came to nothing, so nothing is known. */
export type GateRead = { ok: true } | { ok: false; kind: "past" | "tools" | "unread"; why: string };

export interface GateLookDeps {
  binary: string;
  model?: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  /** A folder of ours; the look makes one of its own in it and removes it. */
  root: string;
  timeoutMs?: number;
  /** Another start than Ask's, looked at in the same way: a search call's (`searchCallStart`). */
  start?: { argv: string[]; env: Readonly<Record<string, string | undefined>> };
}

/** Raised when what the look finds, or how it tells, changes: what an earlier one found doesn't count then. */
const LOOK_NUMBER = 2;
const LOOK_MS = 60_000;
/** An ordinary name that is nobody's (RFC 2606): where the proxy was left out, it leads nowhere. */
const ORDINARY = "onebrowser-look.invalid";
const BODY_MAX = 8_000_000;

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: object;
  text?: string;
}

/** Anthropic's answer in the form that was asked for. */
function answer(reply: ServerResponse, body: { model?: unknown; stream?: unknown }, blocks: Block[]): void {
  const stop = blocks[0]!.type === "tool_use" ? "tool_use" : "end_turn";
  const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (body.stream !== true) return void reply.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: blocks, stop_reason: stop }));
  const events: { type: string; [field: string]: unknown }[] = [
    { type: "message_start", message: { ...message, content: [] } },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } },
      { type: "content_block_delta", index, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } },
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  reply.writeHead(200, { "content-type": "text/event-stream" }).end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
}

/** Start Claude Code once behind a proxy that goes nowhere, and see whether anything came past it. Never throws. */
export async function readClaudeGate(deps: GateLookDeps): Promise<GateRead> {
  let dir: string | null = null;
  let direct = 0;
  /** Ends the look once something came past: it would only try again. Not before it has said which tools it has, which weighs more. */
  let ended = (): void => undefined;
  const caught = (): void => {
    if (direct > 0 && offered.size > 0) ended();
  };
  const asked = new Set<string>();
  const open = new Set<Duplex>();
  const listeners: TcpServer[] = [];
  const offered = new Set<string>();
  let finished = false;
  const targets: string[] = [`https://${ORDINARY}/page`];
  const keep = (socket: Duplex): void => {
    open.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => open.delete(socket));
  };
  /** A place that only counts who comes to it. */
  const bait = async (address: string): Promise<number> => {
    const server = createTcp((socket) => {
      direct++;
      caught();
      socket.on("error", () => undefined);
      socket.destroy();
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, address, resolve));
    listeners.push(server);
    return (server.address() as AddressInfo).port;
  };

  let base = "";
  const api = (request: IncomingMessage, reply: ServerResponse): void => {
    const parts: Buffer[] = [];
    let size = 0;
    request.on("data", (part: Buffer) => ((size += part.length) > BODY_MAX ? request.destroy() : parts.push(part)));
    request.on("error", () => undefined);
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^http:\/\/[^/]+/, "");
      const none = () => void reply.writeHead(404, { "content-type": "application/json" }).end("{}");
      if (!path.startsWith("/v1/messages") || path.includes("count_tokens")) return none();
      let body: { model?: unknown; stream?: unknown; tools?: { name?: unknown }[]; messages?: { content?: unknown }[] };
      try {
        body = JSON.parse(String(Buffer.concat(parts)));
      } catch {
        return none();
      }
      const names = Array.isArray(body.tools) ? body.tools.map((t) => String(t?.name)) : [];
      const done = () => answer(reply, body, [{ type: "text", text: "done" }]);
      // Beside the turn it may ask small things of its own (a title); those offer no tool.
      if (names.length === 0) return done();
      for (const name of names) offered.add(name);
      caught();
      const back = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? (m.content as { type?: unknown }[]) : [])).filter((part) => part?.type === "tool_result").length;
      if (back >= targets.length) finished = true;
      if (back > 0 || !names.includes("WebFetch")) return done();
      answer(reply, body, targets.map((url, i) => ({ type: "tool_use", id: `toolu_${i}`, name: "WebFetch", input: { url, prompt: "What is here?" } })));
    });
  };
  // What comes in the plain form is for Anthropic's stand-in, or an address without encryption; both are named in full.
  const proxy = createServer((request, reply) => {
    if ((request.url ?? "").startsWith(`${base}/`)) return api(request, reply);
    try {
      asked.add(new URL(request.url ?? "").host);
    } catch {
      /* not an address */
    }
    reply.writeHead(403, { connection: "close" }).end();
  });
  const inside = createServer(api);
  proxy.on("connection", keep);
  proxy.on("connect", (request, socket: Duplex, head: Buffer) => {
    if (`http://${request.url}` === base) {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) socket.unshift(head);
      return void inside.emit("connection", socket);
    }
    asked.add(request.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  });

  try {
    mkdirSync(deps.root, { recursive: true, mode: 0o700 });
    dir = mkdtempSync(join(deps.root, "claude-gate-"));
    const home = join(dir, "home");
    const folder = join(dir, "work");
    mkdirSync(home);
    mkdirSync(folder);
    // Nobody is at Anthropic's address either: the proxy answers for it, and a listener there counts a request that didn't come through the proxy.
    base = `http://127.0.0.1:${await bait("127.0.0.1")}`;
    // It refuses a name without a dot by itself, `localhost` and `[::1]` with it.
    for (const name of ["127.0.0.1", "look.localhost"]) targets.push(`https://${name}:${await bait("127.0.0.1")}/page`);
    // Before a page it asks Anthropic whether the site is safe, which nobody here can answer. This switch is in the folder's settings, so the arguments stay Ask's.
    mkdirSync(join(folder, ".claude"));
    writeFileSync(join(folder, ".claude", "settings.json"), JSON.stringify({ skipWebFetchPreflight: true }));
    await new Promise<void>((resolve, reject) => proxy.once("error", reject).listen(0, "127.0.0.1", resolve));
    const settings: TurnSettings = { ...ASK_CLAUDE_TURN, tools: [...ASK_CLAUDE_TURN.tools], folder, ...(deps.model ? { model: deps.model } : {}) };
    const gate = proxyEnv(`http://turn:${randomBytes(24).toString("hex")}@127.0.0.1:${(proxy.address() as AddressInfo).port}`);
    const argv = deps.start?.argv ?? claudeAdapter.argv(settings);
    // No sign-in in reach: a home of its own, a key that is no key, and nothing of ours in its environment beyond what any turn has.
    const env = {
      ...buildChildEnv(deps.env).env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ...claudeAdapter.fixedEnv!(settings), ...deps.start?.env, ...gate,
      ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "not-a-key",
    };
    const held = deps.start ? leavesOwnSettingsOut(argv) : claudeAdapter.heldToWeb!.holds(argv, env as Record<string, string>);
    if (!gateIn(env as Record<string, string>) || !held) return { ok: false, kind: "unread", why: "its start isn't the one we make" };
    const how = await new Promise<string>((resolve) => {
      const child = spawn(deps.binary, argv, { cwd: folder, env, detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      const timer = setTimeout(() => {
        host.endTree(child.pid, "SIGKILL");
        resolve("it didn't finish in time");
      }, deps.timeoutMs ?? LOOK_MS);
      ended = () => {
        clearTimeout(timer);
        host.endTree(child.pid, "SIGKILL");
        resolve("it came past");
      };
      child.once("error", () => (clearTimeout(timer), resolve("it didn't start")));
      child.once("exit", () => {
        clearTimeout(timer);
        host.endTree(child.pid, "SIGKILL");
        resolve("it ended before it had tried the addresses");
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end("Say done.");
    });
    // Its tools first: one that opens files stays out, whatever else it does.
    const strange = [...offered].filter((name) => !CLAUDE_WEB_TOOLS.has(name));
    if (strange.length > 0) return { ok: false, kind: "tools", why: strangeWords(strange.map((name) => name.replace(/[^\w.:-]/g, "?").slice(0, 60))) };
    if (direct > 0) return offered.size > 0 ? { ok: false, kind: "past", why: "it went to an address without asking the gate" } : { ok: false, kind: "unread", why: "it went to an address without asking the gate, before it said which tools it has" };
    if (!finished) return { ok: false, kind: "unread", why: how };
    // An address on this computer it may refuse by itself; the ordinary one has to have come here.
    return asked.has(`${ORDINARY}:443`) ? { ok: true } : { ok: false, kind: "unread", why: "it didn't ask the gate for the page it was to open" };
  } catch (error) {
    return { ok: false, kind: "unread", why: `the look couldn't be made (${(error as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    proxy.close();
    inside.close();
    for (const socket of open) socket.destroy();
    for (const server of listeners) server.close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export interface ClaudeGateCheckDeps extends VersionCheckDeps {
  read: (at: { binary: string; model: string | undefined }) => Promise<GateRead>;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** Another start than Ask's (`GateLookDeps.start`), on a model that is no model: a change of ours in it has every version looked at again. */
  start?: GateLookDeps["start"];
}

/** Whether the installed Claude Code may open pages for Ask, or for a search call where `start` is that call's. Refused with kind `tools`, it isn't asked at all; otherwise it is asked and searches only. */
export class ClaudeGateCheck extends VersionCheck {
  constructor(deps: ClaudeGateCheckDeps) {
    const settings: TurnSettings = { ...ASK_CLAUDE_TURN, tools: [...ASK_CLAUDE_TURN.tools], folder: "" };
    super(deps, {
      against: [LOOK_NUMBER, [...CLAUDE_WEB_TOOLS], deps.start?.argv ?? claudeAdapter.argv(settings), { ...claudeAdapter.fixedEnv!(settings), ...deps.start?.env }],
      look: async (at) => {
        const read = await deps.read(at);
        return read.ok ? { why: null, settled: true } : { why: read.why, settled: read.kind !== "unread", kind: read.kind };
      },
      say: (version, { why, kind }) =>
        deps.record(
          deps.start
            ? why === null
              ? { level: "info", type: "websearch.gate", msg: `claude ${version}: what it opens goes through the gate, so a search call may open pages` }
              : { level: "warn", type: "websearch.gate", msg: `claude ${version}: a search call ${kind === "tools" ? "isn't started" : "searches and opens no page"}: ${why}` }
            : why === null
            ? { level: "info", type: "ask.claude_gate", msg: `claude ${version}: what it opens goes through the gate, so Ask lets it open pages` }
            : { level: "warn", type: "ask.claude_gate", msg: `claude ${version} ${kind === "tools" ? "stays out of Ask" : "searches the web for Ask and opens no page"}: ${why}` },
        ),
    });
  }
}
