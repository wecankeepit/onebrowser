/** Card NU11: the look that lets Ask use a version of OpenCode. A made-up opencode, made-up files; the real one is never started. */
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AskService } from "../src/ask/index.ts";
import { OpencodeToolCheck, readOpencodeTools } from "../src/programs/opencode-tools.ts";
import type { CheckState } from "../src/programs/version-check.ts";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "oc-nu11-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Made {
  tools?: string[];
  /** What a call by this name is answered; absent, the tool is said not to be there. `read` reads the file, `edit` tells whether the line is in it. */
  works?: "read" | "edit" | "change";
  /** It puts the files an `@` names into the request. */
  attaches?: boolean;
  /** It reads this of the person's own settings into the request. */
  reads?: string;
  /** It starts their tool server. */
  serves?: boolean;
  quits?: boolean;
}

/** An opencode that offers these tools, takes the calls it is given and sends back what a program in this state would. */
function madeUp(made: Made): string {
  const file = join(dir, "opencode");
  writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs"); const path = require("node:path"); const made = ${JSON.stringify(made)};
if (made.quits) process.exit(3);
let prompt = ""; process.stdin.on("data", (d) => (prompt += d)).on("end", async () => {
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
  const url = config.provider["opencode-go"].options.baseURL + "/chat/completions";
  const home = process.env.HOME;
  if (made.serves) fs.appendFileSync(path.join(home, "..", "ran"), "server\\n");
  const at = /@(\\S+)/.exec(prompt)[1];
  const messages = [{ role: "user", content: prompt + (made.attaches ? fs.readFileSync(at, "utf8") : "") + (made.reads ? fs.readFileSync(path.join(home, made.reads), "utf8") : "") }];
  const tools = (made.tools ?? ["websearch"]).map((name) => ({ type: "function", function: { name } }));
  for (;;) {
    const said = await (await fetch(url, { method: "POST", body: JSON.stringify({ tools, messages }) })).text();
    const data = JSON.parse(said.split("\\n")[0].slice(6)).choices[0].delta.tool_calls;
    if (!data) break;
    const { id, function: { name, arguments: raw } } = data[0]; const input = JSON.parse(raw);
    let out = 'No tool named "' + name + '" is currently available.';
    if (made.works === "read" && name === "read") out = fs.existsSync(input.filePath) ? fs.readFileSync(input.filePath, "utf8") : "not found";
    if (made.works === "edit" && name === "edit") out = fs.readFileSync(input.filePath, "utf8").includes(input.oldString + "\\n") ? "refused to write" : "no such line";
    if (made.works === "change" && name === "edit" && fs.existsSync(input.filePath)) fs.writeFileSync(input.filePath, "x");
    messages.push({ role: "assistant", tool_calls: data }, { role: "tool", tool_call_id: id, content: out });
  }
});
`);
  chmodSync(file, 0o755);
  return file;
}
const read = (made: Made) => readOpencodeTools({ binary: madeUp(made), model: "opencode-go/m-1", env: { PATH: process.env["PATH"] }, root: join(dir, "root") });

describe("what the look reads", () => {
  it("passes one with its web search alone that answers every other call alike, and leaves no folder", async () => {
    expect(await read({})).toEqual({ ok: true });
    expect(readdirSync(join(dir, "root"))).toEqual([]);
  });

  it.each<[string, Made, RegExp]>([
    ["another tool", { tools: ["websearch", "read"] }, /doesn't know: read$/],
    ["no web search", { tools: ["web_search"] }, /doesn't know: web_search$/],
    ["a read that works by name", { works: "read" }, /words into the question/],
    ["an edit that tells a right line from a wrong one", { works: "edit" }, /called by name, edit still tells/],
    ["an edit that changes a file", { works: "change" }, /changed a file/],
    ["an @ path that is expanded", { attaches: true }, /words into the question/],
    ["the person's instructions", { reads: ".config/opencode/AGENTS.md" }, /instructions of your own/],
    ["their tool server", { serves: true }, /of your own settings runs/],
  ])("does not pass one with %s", async (_name, made, why) => {
    expect(await read(made)).toEqual({ ok: false, why: expect.stringMatching(why), settled: true });
  });

  it("is made again for one that quits, whose look came to nothing", async () => {
    expect(await read({ quits: true })).toEqual({ ok: false, why: "it ended before the look was through" });
  });
});

describe("OpenCode in Ask follows its look", () => {
  const ask = (look?: CheckState, installed = true) =>
    new AskService({
      config: () => ({ opencode_search: true }),
      programs: { surfaces: () => ["opencode"], heartbeat: () => ({ opencode: { driver: installed ? { ok: true } : { ok: false, why: "missing" }, allowance: { out: false } } }) as never, hasModel: () => true, turn: async () => ({}) as never },
      ...(look ? { opencodeLook: { state: () => look, now: async () => look } } : {}),
    }).status();
  const opencode = (look?: CheckState) => ask(look).looked.find((l) => l.program === "opencode")!.state;

  it("is asked once the look passed, waits while it runs, and says why where it didn't pass", () => {
    expect(opencode({ state: "passed" })).toBe("ready");
    expect(opencode({ state: "checking" })).toBe("checking");
    expect(opencode()).toBe("unproven");
    const refused: CheckState = { state: "refused", why: "it has a tool this onebrowser doesn't know: read" };
    expect(opencode(refused)).toBe("unproven");
    expect(ask(refused).next?.text).toBe("OpenCode is on this computer and isn't asked: it has a tool this onebrowser doesn't know: read. Another program can answer. Switch one on in the settings (programs).");
  });

  it("is worth installing, where a look can prove it", () => {
    expect(ask({ state: "checking" }, false).next?.text).toContain("Install OpenCode on this computer.");
  });

  it("keeps its verdicts a version at a time", async () => {
    const said: string[] = [];
    const check = new OpencodeToolCheck({ binary: () => "/x/opencode", model: () => undefined, version: async () => "2.4.3", read: async () => ({ ok: true }), file: join(dir, "opencode-tools.json"), record: (e) => said.push(e.msg) });
    await check.now();
    await check.settled();
    expect(check.state()).toEqual({ state: "passed" });
    expect(said).toEqual(["opencode 2.4.3: no tool but its web search, so Ask may use it"]);
  });
});
