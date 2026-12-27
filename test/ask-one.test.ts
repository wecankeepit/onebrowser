/** `scripts/ask-one.mjs`: one source or one seat site at a time, never the routes' "all of them". Against a stand-in on localhost; no daemon, no token. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { GUARD_NODE_OPTIONS } from "./script-env.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/ask-one.mjs", import.meta.url));
let server: Server | null = null;
afterEach(() => void server?.close());

async function run(args: string[], answer: (body: any) => { status: number; body: unknown } | "drop" = (body) => ({ status: 202, body: "source" in body ? { started: true, source: body.source, pages: [] } : { reading: [body.site] } })) {
  const seen: { path: string; body: unknown; type: string | undefined }[] = [];
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const body = JSON.parse(text);
      seen.push({ path: request.url!, body, type: request.headers["content-type"] });
      const said = answer(body);
      if (said === "drop") return void request.socket.destroy();
      response.writeHead(said.status, { "content-type": "application/json" }).end(JSON.stringify(said.body));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const child = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env["PATH"], HOME: "/nonexistent", ONEBROWSER_UNDER_TEST: "1", NODE_OPTIONS: GUARD_NODE_OPTIONS, ONEBROWSER_ASK_ONE_TEST_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (out += chunk));
  const code = await new Promise<number | null>((done) => child.on("close", done));
  return { code, out, seen };
}

describe("asks for exactly one", () => {
  it("each of the four sources and ChatGPT: one request that names it, as JSON", async () => {
    for (const name of ["baltimorefishbowl", "sobopost-paper", "baltimorebeat", "therealnews"]) {
      const { code, seen } = await run(["localnews", name, "--go"]);
      expect([code, seen]).toEqual([0, [{ path: "/api/pages/localnews/refresh", body: { source: name }, type: "application/json" }]]);
      server!.close();
    }
    const { code, seen, out } = await run(["seat", "chatgpt.com", "--go"]);
    expect([code, seen]).toEqual([0, [{ path: "/api/seats/read", body: { site: "chatgpt.com" }, type: "application/json" }]]);
    expect(out).toContain("started: chatgpt.com, and nothing else");
  });

  it("without --go nothing is sent", async () => {
    const { code, seen, out } = await run(["seat", "chatgpt.com"]);
    expect([code, seen]).toEqual([0, []]);
    expect(out).toContain("nothing sent");
  });

  it("no name, another name, two names, another page or site: nothing is sent", async () => {
    for (const args of [[], ["localnews"], ["seat"], ["localnews", "wypr"], ["localnews", "therealnews", "baltimorebeat"], ["seat", "claude.ai"], ["seat", "gemini.google.com"], ["seat", "chatgpt.com", "claude.ai"], ["front", "wsj"], ["seat", "therealnews"]]) {
      const { code, seen } = await run([...args, "--go"]);
      expect([args, code, seen]).toEqual([args, 2, []]);
      server!.close();
    }
  });

  it("an answer that does not name it alone, a refusal, and no answer are each said, and nothing is tried again", async () => {
    for (const reading of [["chatgpt.com", "claude.ai"], [], undefined, ["claude.ai"]]) {
      const all = await run(["seat", "chatgpt.com", "--go"], () => ({ status: 202, body: { reading } }));
      expect([all.code, all.seen.length]).toEqual([1, 1]);
      expect(all.out).toContain("NOT WHAT WAS ASKED FOR");
      server!.close();
    }
    const wide = await run(["localnews", "therealnews", "--go"], () => ({ status: 202, body: { started: true } }));
    expect([wide.code, wide.out.includes("NOT WHAT WAS ASKED FOR")]).toEqual([1, true]);
    server!.close();
    const busy = await run(["localnews", "therealnews", "--go"], () => ({ status: 409, body: { error: "busy" } }));
    expect([busy.code, busy.seen.length, busy.out.includes("refused; nothing was started")]).toEqual([1, 1, true]);
    server!.close();
    const none = await run(["seat", "chatgpt.com", "--go"], () => "drop");
    expect([none.code, none.seen.length, none.out.includes("no answer")]).toEqual([3, 1, true]);
  });

  it("the routes are the daemon's, and the names are ones it knows", () => {
    expect(readFileSync(new URL("../src/api/seats.ts", import.meta.url), "utf8")).toContain('app.post("/api/seats/read"');
    const page = readFileSync(new URL("../src/api/front-page.ts", import.meta.url), "utf8");
    expect(page).toContain('"/api/pages/:page"');
    expect(page).toContain("app.post(`${base}/refresh`");
  });
});
