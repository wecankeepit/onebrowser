/**
 * Card NU1: the question box. **No program is started here**: the service is given stand-in programs (plain objects), the routes a stand-in service, and the finder
 * empty files in a temporary folder that nothing runs. `endTree` is the one thing that touches a process: a `sleep` this file starts itself.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { questionFrom, registerAskRoutes } from "../src/api/ask.ts";
import { AskService, linksIn, type AskDeps, type AskOutcome, lookAt } from "../src/ask/index.ts";
import { ASK_ORDER, NOT_ASKED, type Askable } from "../src/ask/order.ts";
import { firstConfigText } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { hostFor } from "../src/host/index.ts";
import { antigravityAdapter } from "../src/programs/antigravity.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { codexAdapter } from "../src/programs/codex.ts";
import { opencodeAdapter } from "../src/programs/opencode.ts";
import { ProgramService, type SurfaceHeartbeat } from "../src/programs/service.ts";
import type { Adapter, ProgramRequest, Surface, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { byWords, chromeWords, failWords, plainWords, pressWords, safeHref, whoWords } from "../src/ui/ask-view.js";

const ADAPTERS: Partial<Record<Surface, Adapter>> = { antigravity: antigravityAdapter, codex: codexAdapter, opencode: opencodeAdapter, "claude-code": claudeAdapter };
const OK: SurfaceHeartbeat = { driver: { ok: true }, allowance: { out: false } } as SurfaceHeartbeat;
const why = (w: string): SurfaceHeartbeat => ({ driver: { ok: false, why: w }, allowance: { out: false } }) as SurfaceHeartbeat;
const good = (text: string, surface: Surface): TurnResult => ({ ok: true, text, finish: "stop", by: { surface, model: "m-1", effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: vi.fn() }) as unknown as TurnResult;
const bad = (error: object): TurnResult => ({ ok: false, detail: "x", trace: [], by: null, ...error }) as unknown as TurnResult;

function service(beats: Partial<Record<Surface, SurfaceHeartbeat>>, answers: Partial<Record<Surface, TurnResult>> = {}, options: { order?: Askable[]; search?: true; noModel?: Surface[]; unproven?: true; own?: Partial<Record<Surface, string>>; ownYes?: true } = {}) {
  const asked: ProgramRequest[] = [];
  const programs: AskDeps["programs"] = {
    surfaces: () => Object.keys(beats) as Surface[],
    heartbeat: () => beats as Record<string, SurfaceHeartbeat>,
    hasModel: (s) => !options.noModel?.includes(s),
    ownFile: (s) => options.own?.[s] ?? null,
    turn: async (request) => { asked.push(request); return answers[request.surface] ?? good("yes", request.surface); },
  };
  return { asked, ask: new AskService({ tried: () => true, ...(options.unproven ? {} : { proven: () => true }), config: () => ({ ...(options.order ? { order: options.order } : {}), ...(options.search ? { opencode_search: true } : {}), ...(options.ownYes ? { codex_instructions: true } : {}) }), programs }) };
}

describe("Codex and the person's own instructions file", () => {
  const own = { codex: "~/.codex/AGENTS.md" };

  it("is asked without a word about it, since a question's box leaves the file behind", async () => {
    const { ask, asked } = service({ codex: OK }, {}, { order: ["codex"], own });
    expect(whoWords(ask.status())).toBe("Codex answers, on this computer.");
    expect(await ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    expect(asked[0]!.webOnly).toEqual({});
  });

  it("still passes it over for a turn with no box, which would take the file along", () => {
    const programs = { surfaces: () => ["codex" as const], heartbeat: () => ({ codex: OK }), ownFile: () => own.codex };
    const [look] = lookAt({ config: () => undefined, programs: programs as never }, ASK_ORDER.filter((r) => r.surface === "codex"), { search: false });
    expect(look).toMatchObject({ state: "own_file", why: "it adds your instructions file ~/.codex/AGENTS.md to every question and has no switch to leave it out" });
  });

  it("with its owner's yes it is asked, and the line says what goes along; where there is no such file nothing is said", async () => {
    const { ask, asked } = service({ codex: OK }, {}, { order: ["codex"], own, ownYes: true });
    expect(whoWords(ask.status())).toBe("Codex answers, on this computer. Codex sends your own instructions file (AGENTS.md) along with each question.");
    expect(await ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    expect(asked[0]!.webOnly).toEqual({ withOwnFile: true });
    expect(whoWords(service({ codex: OK }, {}, { order: ["codex"], ownYes: true }).ask.status())).toBe("Codex answers, on this computer.");
  });
});

describe("the table", () => {
  it("is one order for every copy: Claude Code, Codex, OpenCode, with a fact beside OpenCode alone", () => {
    expect(ASK_ORDER.map((r) => r.surface)).toEqual(["claude-code", "codex", "opencode"]);
    expect(ASK_ORDER.filter((r) => r.note).map((r) => [r.surface, r.note])).toEqual([["opencode", "OpenCode may search the web; your search words go to the search company TinyFish, on your own TinyFish key if OpenCode has one."]]);
    for (const row of ASK_ORDER) expect(new URL(row.get).protocol).toBe("https:");
  });

  it("the settings may give another, and only of programs that can be asked, each once", () => {
    const order = (list: string) => parseConfig(`version: 1\nnode: desk\nask: { order: ${list} }\n`).ask?.order;
    expect(order("[codex, claude-code]")).toEqual(["codex", "claude-code"]);
    for (const wrong of ["[]", "[codex, codex]", "[hermes]"]) expect(() => order(wrong)).toThrow();
    expect(() => order("[codex, antigravity]")).toThrow(/Antigravity isn't asked: it can't be limited to the web yet/);
  });

  it("names tools and levels each program has, and none that writes", () => {
    for (const row of ASK_ORDER) {
      const adapter = ADAPTERS[row.surface]!;
      if (row.permission) expect(adapter.permissions, row.surface).toContain(row.permission);
      const argv = adapter.argv({ tools: [...row.tools], folder: "/tmp/x", ...(row.permission ? { permission: row.permission } : {}) } as never).join(" ");
      if (row.surface === "codex") {
        expect(argv).toMatch(/-s read-only.*web_search="live"/);
        expect(argv).not.toContain("--disable");
        const web = adapter.argv({ tools: [...row.tools], folder: "/tmp/x", permission: row.permission, webOnly: {} } as never).join(" ");
        expect(web).toMatch(/--disable shell_tool --disable unified_exec --disable view_image --disable apps --disable goals -c skills\.include_instructions=false -c agents\.enabled=false -$/);
      }
      if (row.surface === "claude-code") expect(argv).toMatch(/--tools=WebSearch,WebFetch --disable-slash-commands$/);
      if (row.surface === "opencode") {
        const permission = (JSON.parse(adapter.fixedEnv!({ tools: [...row.tools], folder: "/tmp/x" } as never)["OPENCODE_CONFIG_CONTENT"]!) as { permission: object }).permission;
        expect(permission).toEqual({ "*": "deny", webfetch: "allow", websearch: "allow" });
        const of = (webOnly: object) => JSON.parse(adapter.fixedEnv!({ tools: [...row.tools], folder: "/tmp/x", webOnly } as never)["OPENCODE_CONFIG_CONTENT"]!) as { websearch?: object };
        expect(of({})).not.toHaveProperty("websearch");
        expect(of({ searchWith: "tinyfish" }).websearch).toEqual({ provider: "tinyfish" });
      }
    }
  });
});

describe("who answers", () => {
  it("is the first that is ready, asked once, with the web and the question", async () => {
    const { ask, asked } = service({ codex: OK, "claude-code": OK }, { "claude-code": good("See [Example](https://example.org/a).", "claude-code") });
    const outcome = await ask.ask("What is it?");
    expect(outcome).toMatchObject({ ok: true, links: [{ url: "https://example.org/a", title: "Example" }], by: { name: "Claude Code", model: "m-1" }, complete: true });
    expect(asked.map((r) => r.surface)).toEqual(["claude-code"]);
    expect(asked[0]!.input.at(-1)).toEqual({ role: "user", content: "What is it?" });
  });

  it("follows the settings' order, and asks nobody they leave out", async () => {
    const beats = { "claude-code": OK, antigravity: OK, codex: OK };
    expect(await service(beats).ask.ask("x")).toMatchObject({ ok: true, by: { name: "Claude Code" } });
    expect(await service(beats, {}, { order: ["codex", "claude-code"] }).ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    const only = service({ "claude-code": OK }, {}, { order: ["codex"] });
    expect(await only.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready" });
    expect(only.asked).toEqual([]);
  });

  it("passes OpenCode over until its search is allowed, says so in one line, and tells the turn when it is", async () => {
    const off = service({ opencode: OK });
    expect(off.ask.status()).toMatchObject({ ready: null, next: { text: expect.stringContaining("your search words go to the search company TinyFish. To allow it, write ask: { opencode_search: true }") } });
    expect(whoWords(off.ask.status())).toContain("OpenCode (may not search the web yet)");
    // Beside a program that a button installs, the button comes first and the settings line is the other way.
    const both = service({ opencode: OK, "claude-code": why("missing") }).ask.status().next!;
    if (process.platform !== "win32") expect(both).toMatchObject({ command: "curl -fsSL https://claude.ai/install.sh | bash", text: expect.stringContaining("ask: { opencode_search: true }") });
    expect(await off.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready" });
    expect(off.asked).toEqual([]);
    expect(service({ opencode: why("missing") }).ask.status().looked.at(-1)!.state).toBe("missing");
    const on = service({ opencode: OK }, {}, { search: true });
    expect(await on.ask.ask("x")).toMatchObject({ ok: true, by: { name: "OpenCode" } });
    expect(on.asked[0]!.webOnly).toEqual({ searchWith: "tinyfish" });
    expect(whoWords(on.ask.status())).toBe("OpenCode answers, on this computer. OpenCode may search the web; your search words go to the search company TinyFish, on your own TinyFish key if OpenCode has one.");
    const codex = service({ codex: OK });
    await codex.ask.ask("x");
    expect(codex.asked[0]!.webOnly).toEqual({});
  });

  it("never asks Antigravity, alone or first, and says why in one line", async () => {
    const alone = service({ antigravity: OK });
    expect(await alone.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready" });
    expect(alone.asked).toEqual([]);
    const line = "Antigravity isn't asked: it can't be limited to the web yet, and could read files on this computer.";
    expect(whoWords(alone.ask.status())).toMatch(new RegExp(`OpenCode \\(not switched on\\)\\. ${line.replaceAll(".", "\\.")}$`));
    expect(whoWords(service({ antigravity: OK, codex: OK }).ask.status())).toBe(`Codex answers, on this computer. ${line}`);
    expect(service({ antigravity: why("missing"), codex: OK }).ask.status().not_asked).toEqual([]);
  });

  it("goes on past one that turns out signed out, spent or busy, or that came to no answer", async () => {
    for (const refusal of [{ error: "auth_required" }, { error: "unavailable", kind: "allowance" }, { error: "unavailable", kind: "busy" }]) {
      const { ask, asked } = service({ "claude-code": OK, codex: OK }, { "claude-code": bad(refusal) });
      expect(await ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
      expect(asked).toHaveLength(2);
    }
    const crash = bad({ error: "unavailable", kind: "crash", trace: [{ n: 1, kind: "tool_use" }] });
    expect(await service({ "claude-code": OK, codex: OK }, { "claude-code": crash }).ask.ask("x")).toMatchObject({ ok: true, by: { name: "Codex" } });
    const both = service({ "claude-code": OK, codex: OK }, { "claude-code": crash, codex: bad({ error: "auth_required" }) });
    expect(await both.ask.ask("x")).toMatchObject({ ok: false, failure: "failed", message: expect.stringMatching(/^Claude Code took/), next: null });
    expect(both.asked).toHaveLength(2);
  });

  it("asks nobody once the page is gone", async () => {
    const { ask, asked } = service({ codex: OK });
    expect(await ask.ask("x", { cancelled: () => true })).toMatchObject({ ok: false, failure: "cancelled" });
    expect(asked).toEqual([]);
  });
});

describe("a program nothing on this computer has proved is kept from its files", () => {
  const codex = "it can't yet be kept from reading this computer's files";

  it("isn't asked, alone, first in the settings' order or after another failed", async () => {
    const alone = service({ codex: OK, opencode: OK }, {}, { unproven: true, search: true });
    expect(await alone.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready", tried: [] });
    expect(alone.asked).toEqual([]);
    const first = service({ "claude-code": OK, codex: OK, opencode: OK }, { "claude-code": bad({ error: "unavailable", kind: "allowance" }) }, { unproven: true, search: true, order: ["codex", "opencode", "claude-code"] });
    expect(await first.ask.ask("x")).toMatchObject({ ok: false });
    expect(first.asked.map((r) => r.surface)).toEqual(["claude-code"]);
    expect(whoWords(service({ "claude-code": OK, codex: OK }, {}, { unproven: true }).ask.status())).toBe(`Claude Code answers, on this computer. Codex isn't asked: ${codex}.`);
  });

  it("someone with no other program is told why, and that any other one helps", () => {
    const status = service({ "claude-code": why("missing"), codex: OK, opencode: why("missing") }, {}, { unproven: true }).ask.status();
    expect(status.next).toEqual({ text: `Codex is on this computer and isn't asked: ${codex}. Another program can answer. Install Claude Code on this computer. It needs a paid Claude plan (Pro, Max, Ultra, Team or Enterprise) or a Console account with credit; the free plan doesn't include it. First, open a terminal, type the line below and wait for it to finish.`, command: "curl -fsSL https://claude.ai/install.sh | bash", then: { text: "Second, sign in: type this line in a new terminal window and follow it. This page notices when you're done.", command: "claude auth login" }, link: "https://code.claude.com/docs/en/setup" });
    expect(whoWords(status)).toContain("Codex (can't be kept from your files yet)");
    expect(service({ codex: OK }, {}, { unproven: true }).ask.status().next).toEqual({ text: `Codex is on this computer and isn't asked: ${codex}. Another program can answer. Switch one on in the settings (programs).` });
  });

  it("isn't told to sign in to it, and one that isn't installed is only missing", () => {
    expect(service({ codex: why("signed_out") }, {}, { unproven: true }).ask.status().looked.find((l) => l.name === "Codex")!.state).toBe("unproven");
    const status = service({ "claude-code": why("signed_out"), codex: why("missing") }, {}, { unproven: true }).ask.status();
    expect(status.looked.find((l) => l.name === "Codex")).toBeUndefined();
    expect(status.next!.command).toBe("claude auth login");
  });
});

describe("nothing ready: one next step, in plain words", () => {
  const next = (beats: Parameters<typeof service>[0], options: Parameters<typeof service>[2] = {}) => service(beats, {}, options).ask.status().next;

  it("the nearest to ready wins", () => {
    expect(next({ "claude-code": why("missing"), codex: why("signed_out") })).toEqual({ text: "Codex is on this computer and isn't signed in. Open a terminal, type the line below and follow it. This page notices when you're done.", command: "codex login" });
    expect(next({ "claude-code": why("missing"), codex: why("missing") })).toEqual({ text: expect.stringMatching(/^Install Claude Code on this computer\./), command: "curl -fsSL https://claude.ai/install.sh | bash", then: { text: expect.any(String), command: "claude auth login" }, link: "https://code.claude.com/docs/en/setup" });
    expect(next({ opencode: OK }, { noModel: ["opencode"], search: true })!.text).toContain("no model chosen");
    expect(next({ codex: why("crash") })!.text).toContain("doesn't start");
    expect(next({})!.text).toContain("Switch one on");
    expect(next({ codex: OK })).toBeNull();
  });

  it("a sign-in found missing only by asking is what the answer names", async () => {
    const outcome = await service({ codex: OK, "claude-code": why("missing") }, { codex: bad({ error: "auth_required" }) }).ask.ask("x");
    expect(outcome).toMatchObject({ ok: false, failure: "nobody_ready", tried: [{ name: "Codex", state: "signed_out" }], next: { command: "codex login" } });
  });

  it("says no internal word", () => {
    const all = ["missing", "signed_out", "crash"].flatMap((w) => ASK_ORDER.map((r) => next({ [r.surface]: why(w) })!.text));
    for (const text of all) expect(text).not.toMatch(/\b(seat|node|hold|surface|driver|identity|allowance_out|daemon)\b/i);
  });
});

describe("the words of an answer", () => {
  it("are read without the marks of Markdown, and what only looks like one stays", () => {
    expect(plainWords("## Today\n\nTake a **long walk**. See [the park](https://park.example/a).\n- 2**3**2 and # of steps")).toBe("Today\n\nTake a long walk. See the park.\n- 2**3**2 and # of steps");
    expect(plainWords("[a file](file:///x) and <b>")).toBe("[a file](file:///x) and <b>");
  });
});

describe("the links of an answer", () => {
  it("are its web addresses, each once, without the sentence around them", () => {
    expect(linksIn("See [A page](https://a.example/x) and https://b.example/y, (https://c.example/z_(1)). Again https://a.example/x.")).toEqual([
      { url: "https://a.example/x", title: "A page" },
      { url: "https://b.example/y", title: null },
      { url: "https://c.example/z_(1)", title: null },
    ]);
  });

  it("are never a script, a file, or an address with a name and password in it", () => {
    expect(linksIn("[x](javascript:alert(1)) file:///etc/passwd data:text/html,x https://u:p@evil.example/")).toEqual([]);
    expect(safeHref("javascript:alert(1)")).toBeNull();
  });
});

describe("the route", () => {
  const app = (outcome: AskOutcome, owner = true) => {
    const a = Fastify();
    const questions: string[] = [];
    registerAskRoutes(a as never, { fresh: async () => undefined, status: () => ({ ready: null, looked: [], not_asked: [], next: null }), ask: async (q) => { questions.push(q); return outcome; } }, async () => owner);
    return { a, questions };
  };
  const yes: AskOutcome = { ok: true, answer: "yes", links: [], by: { program: "codex", name: "Codex", model: null }, complete: true, ms: 5 };

  it("answers the owner, and nobody else", async () => {
    const mine = app(yes);
    expect((await mine.a.inject({ method: "POST", url: "/api/ask", payload: { question: " hi " } })).statusCode).toBe(200);
    expect(mine.questions).toEqual(["hi"]);
    const other = app(yes, false);
    for (const method of ["GET", "POST"] as const) expect((await other.a.inject({ method, url: "/api/ask", ...(method === "POST" ? { payload: { question: "hi" } } : {}) })).statusCode).toBe(403);
    expect(other.questions).toEqual([]);
  });

  it("takes JSON with a question and nothing else", async () => {
    const { a, questions } = app(yes);
    expect((await a.inject({ method: "POST", url: "/api/ask", headers: { "content-type": "text/plain" }, payload: '{"question":"x"}' })).statusCode).toBe(415);
    for (const body of [{}, { question: "" }, { question: "x".repeat(8001) }, { question: "x", effort: 5 }, []]) expect(typeof questionFrom(body)).toBe("string");
    expect(questions).toEqual([]);
  });

  it("says 503 where nobody is ready and 502 where one failed", async () => {
    const no = (failure: "nobody_ready" | "failed"): AskOutcome => ({ ok: false, failure, message: "m", tried: [], next: null, ms: 1 });
    expect((await app(no("nobody_ready")).a.inject({ method: "POST", url: "/api/ask", payload: { question: "x" } })).statusCode).toBe(503);
    expect((await app(no("failed")).a.inject({ method: "POST", url: "/api/ask", payload: { question: "x" } })).statusCode).toBe(502);
  });
});

describe("the page", () => {
  const html = readFileSync("src/ui/index.html", "utf8");
  const script = readFileSync("src/ui/ask.js", "utf8").replace(/^import .*$/m, "");
  let dom: JSDOM;
  afterEach(() => dom.window.close());

  async function open(answers: Record<string, { status: number; body: unknown }>) {
    dom = new JSDOM(html.replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "http://127.0.0.1:7700/ui/", runScripts: "outside-only", pretendToBeVisual: true });
    const window = dom.window as unknown as Record<string, unknown>;
    Object.assign(window, { byWords, chromeWords, failWords, plainWords, pressWords, safeHref, whoWords, fetch: async (_p: string, o: { method: string }) => ({ status: answers[o.method]!.status, json: async () => answers[o.method]!.body }) });
    dom.window.eval(`(() => {${script}})()`);
    await vi.waitFor(() => expect(dom.window.document.getElementById("ask-section")!.hidden).toBe(false));
    return dom.window.document;
  }
  const submit = (document: Document) => {
    (document.getElementById("ask-question") as HTMLTextAreaElement).value = "why?";
    document.getElementById("ask-form")!.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  };

  it("shows an answer as text, never as markup, with its links", async () => {
    const document = await open({
      GET: { status: 200, body: { ready: "Codex", looked: [], next: null } },
      POST: { status: 200, body: { ok: true, answer: "<img src=x onerror=alert(1)> hello", links: [{ url: "https://example.org/", title: "Example" }, { url: "javascript:alert(1)", title: "bad" }], by: { name: "Codex" }, complete: true, ms: 2100 } },
    });
    expect(document.getElementById("ask-who")!.textContent).toBe("Codex answers, on this computer.");
    submit(document);
    await vi.waitFor(() => expect(document.getElementById("ask-result")!.hidden).toBe(false));
    expect(document.querySelector("#ask-answer img")).toBeNull();
    expect(document.getElementById("ask-answer")!.textContent).toContain("<img");
    expect([...document.querySelectorAll("#ask-links a")].map((a) => a.getAttribute("href"))).toEqual(["https://example.org/"]);
    expect(document.getElementById("ask-by")!.textContent).toBe("Answered by Codex in 2 seconds.");
  });

  it("offers the person's own ChatGPT where no program answers, and while it is asked keeps onebrowser in this Chrome looking for work", async () => {
    const site = (state: string) => ({ ready: state === "ready" ? "ChatGPT" : null, looked: [], next: null, in_chrome: { here: true, sites: [{ site: "chatgpt.com", name: "ChatGPT", state, open: "https://chatgpt.com/" }] } });
    const answers = { GET: { status: 200, body: site("off") }, POST: { status: 200, body: site("ready") as unknown } };
    const document = await open(answers);
    const sent: [string, unknown][] = [];
    const before = (dom.window as unknown as { fetch: (p: string, o: { method: string; body?: string }) => Promise<unknown> }).fetch;
    let asked = () => undefined as void;
    Object.assign(dom.window, { fetch: async (path: string, o: { method: string; body?: string }) => {
      if (o.body) sent.push([path, JSON.parse(o.body)]);
      if (path === "/api/ask" && o.body) await new Promise<void>((done) => (asked = done));
      return before(path, o);
    } });
    const button = document.querySelector("#ask-chrome button") as HTMLButtonElement;
    expect(button.textContent).toBe("Use ChatGPT");
    answers.GET.body = site("ready");
    button.click();
    await vi.waitFor(() => expect(document.getElementById("ask-who")!.textContent).toBe("ChatGPT answers, in a tab of this computer's Chrome."));
    expect(sent).toEqual([["/api/ask/in-chrome", { site: "chatgpt.com", on: true }]]);
    expect(document.querySelector("#ask-chrome button")!.textContent).toBe("Stop using ChatGPT");
    const looks = vi.fn();
    dom.window.addEventListener("onebrowser:look", looks);
    submit(document);
    await vi.waitFor(() => expect(looks).toHaveBeenCalled(), { timeout: 3_000 });
    answers.POST.body = { ok: true, answer: "yes", links: [], by: { name: "ChatGPT" }, complete: true, ms: 2100 };
    asked();
    await vi.waitFor(() => expect(document.getElementById("ask-result")!.hidden).toBe(false));
  });

  it("does the next step on a press, says what it is doing, and keeps the line to type", async () => {
    const press = { program: "claude-code", kind: "install", name: "Claude Code", text: "None here yet." };
    const next = { text: "Open a terminal.", command: "curl x | bash", press };
    const answers = { GET: { status: 200, body: { ready: null, looked: [], next } as unknown }, POST: { status: 202, body: {} } };
    const document = await open(answers);
    const button = () => document.querySelector("#ask-next button.primary") as HTMLButtonElement;
    expect(button().textContent).toBe("Install Claude Code");
    expect(document.querySelector("#ask-next details code")!.textContent).toBe("curl x | bash");
    answers.GET.body = { ready: null, looked: [], next, set_up: { ...press, state: "running" } };
    button().click();
    await vi.waitFor(() => expect(button().textContent).toBe("Installing…"));
    expect(button().disabled).toBe(true);
    expect((document.querySelector("#ask-next details") as HTMLDetailsElement).open).toBe(false);
  });

  it("looks again after an error at the start, and stops once it is refused", async () => {
    const good = { status: 200, body: { ready: "Codex", looked: [], not_asked: [], next: null } };
    const answers = { GET: { status: 503, body: null as unknown } };
    const opened = open(answers);
    await new Promise((resolve) => setTimeout(resolve, 50));
    answers.GET = good;
    // The page's own two seconds are longer than the wait of `open`, so it is asked for here.
    const document = await opened.catch(() => dom.window.document);
    await vi.waitFor(() => expect(document.getElementById("ask-section")!.hidden).toBe(false), { timeout: 4_000 });
    dom.window.close();
    let calls = 0;
    dom = new JSDOM(html.replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "http://127.0.0.1:7700/ui/", runScripts: "outside-only", pretendToBeVisual: true });
    Object.assign(dom.window as unknown as object, { byWords, failWords, pressWords, safeHref, whoWords, fetch: async () => (calls++, { status: 403, json: async () => null }) });
    dom.window.eval(`(() => {${script}})()`);
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(calls).toBe(1);
  }, 10_000);

  it("says what was looked for and the one next step", async () => {
    const status = service({ "claude-code": why("missing"), codex: why("missing") }).ask.status();
    const document = await open({ GET: { status: 200, body: status }, POST: { status: 503, body: null } });
    expect(document.getElementById("ask-who")!.textContent).toContain("Looked for: Claude Code (not installed), Codex (not installed), OpenCode (not switched on)");
    expect(document.querySelectorAll("#ask-next a")).toHaveLength(1);
    expect(document.getElementById("ask-next")!.textContent).toContain("Install Claude Code");
    // Install, then sign in: two lines to type, in that order.
    expect([...document.querySelectorAll("#ask-next code")].map((c) => c.textContent)).toEqual(["curl -fsSL https://claude.ai/install.sh | bash", "claude auth login"]);
  });

  it("doesn't name a program that isn't here and wouldn't be asked if it were", () => {
    const status = service({ "claude-code": why("missing"), codex: why("missing"), opencode: why("missing") }, {}, { unproven: true }).ask.status();
    expect(status.looked.map((l) => l.name)).toEqual(["Claude Code", "OpenCode"]);
    expect(status.next!.text).not.toContain("Codex");
  });

  it("says beside the button that nobody can answer, keeps the question, and says when somebody can", async () => {
    const status = service({ "claude-code": why("missing") }).ask.status();
    const answers = { GET: { status: 200, body: status as unknown }, POST: { status: 503, body: { ok: false, failure: "nobody_ready", message: "No program on this computer can answer just now.", tried: [], next: status.next, ms: 1 } } };
    const document = await open(answers);
    submit(document);
    await vi.waitFor(() => expect(document.getElementById("ask-say")!.textContent).toBe("Nothing here can answer yet. Your question stays in the box."));
    expect((document.getElementById("ask-question") as HTMLTextAreaElement).value).toBe("why?");
    answers.GET = { status: 200, body: { ready: "Claude Code", looked: [], not_asked: [], next: null } };
    await vi.waitFor(() => expect(document.getElementById("ask-say")!.textContent).toBe("Ready now: press Ask."), { timeout: 5_000 });
  }, 10_000);
});

describe("this system's own parts (src/host)", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "nu1-host-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const put = (folder: string, name: string, mode = 0o755) => { mkdirSync(join(root, folder), { recursive: true }); const f = join(root, folder, name); writeFileSync(f, ""); chmodSync(f, mode); return f; };
  const linux = hostFor("linux");

  it("finds a program on the PATH first, then where installers put it, and only one that can be run", () => {
    const inHome = put(".local/bin", "nu1-prog");
    const look = { env: { PATH: `relative/bin:${join(root, "bin")}` }, home: root };
    expect(linux.findProgram("nu1-prog", look)).toBe(inHome);
    put("bin", "nu1-prog", 0o644);
    expect(linux.findProgram("nu1-prog", look)).toBe(inHome);
    const onPath = put("bin", "nu1-prog");
    expect(linux.findProgram("nu1-prog", look)).toBe(onPath);
    for (const name of ["../x", "a/b", "", "nu1-none"]) expect(linux.findProgram(name, look)).toBeNull();
  });

  it("says who can read a private file", () => {
    expect(linux.openToOthers(put("s", "a", 0o600))).toBeNull();
    expect(linux.openToOthers(put("s", "b", 0o640))).toEqual({ how: "mode 640", fix: `chmod 600 ${join(root, "s", "b")}` });
    expect(() => linux.openToOthers(join(root, "none"))).toThrow(/ENOENT/);
  });

  it("ends a program with what it started, and is quiet about one that has gone", async () => {
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const gone = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    linux.endTree(child.pid, "SIGTERM");
    expect(await gone).toBe("SIGTERM");
    expect(() => { linux.endTree(child.pid, "SIGTERM"); linux.endTree(undefined, "SIGTERM"); linux.endTree(1, "SIGTERM"); }).not.toThrow();
  });

  it("the finder is used only where the settings ask, and a written path always wins", () => {
    const agy = put(".npm-global/bin", "agy");
    const binary = (programs: string) =>
      new ProgramService({ config: () => parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n${programs}`).programs, store: new Store(":memory:"), root: join(root, "work"), env: () => ({ PATH: "" }), home: root, record: () => undefined, executable: () => false }).binary("antigravity");
    expect(binary("")).toMatch(/\.local\/bin\/agy$/);
    expect(binary("  find: true\n")).toBe(agy);
    expect(binary("  find: true\n  surfaces: { antigravity: { enabled: true, binary: /opt/x/agy } }\n")).toBe("/opt/x/agy");
  });
});

it("the first settings switch on every program of the table, with the fact beside OpenCode's search switch", () => {
  const config = parseConfig(firstConfigText("desk"));
  const programs = new ProgramService({ config: () => config.programs, store: new Store(":memory:"), root: "/nonexistent", env: () => ({}), home: "/nonexistent", record: () => undefined, executable: () => false });
  expect([...programs.surfaces()].sort()).toEqual([...ASK_ORDER, ...NOT_ASKED].map((r) => r.surface as string).sort());
  expect(firstConfigText("desk")).toMatch(/^  opencode_search: false # true: OpenCode may search the web; your search words go to the search company TinyFish, on your own TinyFish key if OpenCode has one\.$/m);
  expect(config.programs!.find).toBe(true);
  expect(firstConfigText("desk")).toMatch(/^  codex_instructions: false # true: Codex sends your own instructions file \(AGENTS\.md\) along with each question\.$/m);
  expect(config.ask).toEqual({ opencode_search: false, codex_instructions: false });
});
