/**
 * The extension's side of the page driver: page.js and markdown.js on a page of our own in jsdom, and worker.js against a stand-in `chrome`. The page's
 * selectors come from the driver's own recipe (page-turn.ts), so a stand-in that drifts from it fails here. jsdom lays nothing out: `shown` and `innerText`
 * are lent to it below, and what only a real Chrome does (the worker's sleep, a tab in the background) is scripts/page-driver-trial.mjs's.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { recipeOf } from "../src/seats/page-turn.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { snippetsFor } from "../src/seats/snippets.ts";

const read = (name: string) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
const GEMINI = SITE_DRIVERS["gemini.google.com"];
const PAGE = recipeOf(GEMINI);
const ID = "own";
type Answer = Record<string, unknown>;

const BAR = '<div role="toolbar" aria-label="Response actions"><button aria-label="Good response">thumb_up</button></div>';
const reply = (html: string, bar = true) => `<section data-test-id="model-response"><h2>Gemini said</h2><div>${html}</div>${bar ? BAR : ""}</section>`;
const composer = (extra = "") => `<form><div role="textbox" aria-label="Ask Gemini" data-test-id="prompt-input" contenteditable="true"></div><button aria-label="Open input menu to select tools and upload types">+</button>${extra}<button aria-label="Selected model: Hydrogen">Hydrogen</button><button aria-label="Dictate">mic</button></form>`;

/** The page with the two files on it, as Chrome puts them there, and a way to give it orders as the worker does. */
function open(body: string, url = "https://gemini.google.com/app") {
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const proto = window.HTMLElement.prototype;
  proto.getClientRects = function (this: HTMLElement) {
    return (this.closest("[data-gone]") ? [] : [{}]) as unknown as DOMRectList;
  };
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const size = this.closest("[data-gone]") ? 0 : this.closest("[data-tiny]") ? 1 : 20;
    return { width: size, height: size } as DOMRect;
  };
  Object.defineProperty(proto, "innerText", {
    get(this: HTMLElement) {
      return [...this.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : n.nodeType === 1 ? `${(n as HTMLElement).innerText}${/^(P|DIV|SECTION)$/.test((n as HTMLElement).tagName) ? "\n" : ""}` : "")).join("");
    },
  });
  const listeners: ((order: unknown, sender: object, answer: (said: Answer) => void) => void)[] = [];
  const heard: string[] = [];
  const add = window.addEventListener.bind(window);
  window.addEventListener = ((type: string, ...rest: unknown[]) => (heard.push(type), (add as (...a: unknown[]) => void)(type, ...rest))) as typeof window.addEventListener;
  const sentUp: unknown[] = [];
  Object.assign(window, {
    chrome: { runtime: { id: ID, onMessage: { addListener: (f: (typeof listeners)[0]) => listeners.push(f) }, sendMessage: async (m: unknown) => void sentUp.push(m) } },
    DataTransfer: class {
      text = "";
      setData(_type: string, text: string) {
        this.text = text;
      }
    },
    ClipboardEvent: class extends window.Event {
      clipboardData: { text: string };
      constructor(type: string, init: EventInit & { clipboardData: { text: string } }) {
        super(type, init);
        this.clipboardData = init.clipboardData;
      }
    },
  });
  window.eval(read("markdown.js"));
  window.eval(read("page.js"));
  const tell = (order: object, sender: object = { id: ID }) => {
    let said: Answer | undefined;
    for (const listener of listeners) listener(order, sender, (a) => (said = JSON.parse(JSON.stringify(a)) as Answer));
    return said;
  };
  return { window, document: window.document, tell, order: (what: string, more: object = {}) => tell({ do: what, page: PAGE, ...more })!, heard, sentUp };
}

/** The page's editor: takes a paste as paragraphs, and shows Send once it holds text. */
function editor(p: ReturnType<typeof open>, onSend: () => void = () => undefined) {
  const box = p.document.querySelector<HTMLElement>('[data-test-id="prompt-input"]')!;
  let sends = 0;
  box.addEventListener("paste", (event) => {
    event.preventDefault();
    for (const line of (event as unknown as { clipboardData: { text: string } }).clipboardData.text.split("\n")) box.append(Object.assign(p.document.createElement("p"), { textContent: line }));
    const button = Object.assign(p.document.createElement("button"), { type: "button", textContent: "send" });
    button.setAttribute("aria-label", "Send message");
    button.addEventListener("click", () => (sends++, onSend()));
    box.closest("form")!.append(button);
  });
  return { box, sends: () => sends };
}

describe("page.js", () => {
  it("answers only its own extension's worker, and hears nothing a page can send", () => {
    const p = open(composer());
    expect(p.tell({ do: "read", page: PAGE }, { id: "another" })).toBeUndefined();
    expect(p.tell({ do: "read", page: PAGE }, { id: ID, tab: { id: 3 } })).toBeUndefined();
    expect(p.tell({ do: "toString", page: PAGE })).toBeUndefined();
    expect(p.heard).not.toContain("message");
    expect(read("page.js")).not.toMatch(/addEventListener|postMessage\(|fetch\(|setAttribute|console\./);
  });

  it("reads the model's name off its button without an icon's name or what the page hides, in both places", () => {
    const button = (inner: string, label = "Open mode picker, currently Everyday help") =>
      open(`<form><div role="textbox" aria-label="Ask Gemini" data-test-id="prompt-input" contenteditable="true"></div><button aria-label="${label}">${inner}</button></form>${reply("<p>One</p>")}`);
    for (const inner of [
      "<span>Everyday help</span> <span>Low</span>",
      '<div>Everyday help\n<span>Low</span></div><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>',
      "<span>Everyday help</span><span>Low</span><mat-icon>keyboard_arrow_down</mat-icon>",
      '<span>Everyday help</span><span>Low</span><span data-tiny>opens a menu</span><span hidden>x</span><span style="opacity:0">y</span><span style="visibility:hidden">z</span>',
    ]) {
      const p = button(inner);
      expect(p.order("read")["model"]).toBe("Everyday help Low");
      expect(p.order("reply")["model"]).toBe("Everyday help Low");
    }
    // Nothing but an icon: the label, as the other driver falls back to it.
    expect(button('<mat-icon aria-hidden="true">tune</mat-icon>').order("read")["model"]).toBe("Open mode picker, currently Everyday help");
  });

  it("reads a new chat as one, and says of its words only the model's", () => {
    const p = open(composer());
    expect(p.order("read")).toEqual({ box: true, boxLen: 0, model: "Hydrogen", form: true, other: 0, others: [], product: true, otherMode: false, temp: false, home: true, talk: false, ask: false, dlg: false, chk: false, limit: false, hidden: false, pressed: false, stop: false, writing: false, pics: 0, replies: 0, bar: false, len: 0, sum: 2166136261 });
    expect(open(composer(), "https://gemini.google.com/u/1/app").order("read")).toMatchObject({ home: true, talk: false });
    expect(open(composer(), "https://gemini.google.com/app/0123456789abcdef").order("read")).toMatchObject({ home: false, talk: true });
  });

  it.each<[string, string, Answer]>([
    ["a tool's chip beside the box", composer('<button aria-label="Deselect Canvas">Canvas</button>'), { other: 1 }],
    ["the Task mode on", `<button role="tab" aria-selected="true">Task</button>${composer()}`, { otherMode: true, other: 0 }],
    ["the Chat mode on", `<button role="tab" aria-selected="true">Chat</button>${composer()}`, { otherMode: false }],
    ["a temporary chat", `<p>Just stopping by? This chat is not kept.</p>${composer()}`, { temp: true }],
    ["a usage limit in an alert", `<div role="alert">You've reached your limit</div>${composer()}`, { limit: true }],
    ["the word limit in a page's text", `<p>no limit</p>${composer()}`, { limit: false }],
    ["a reply under way", `${reply("<p>One</p>", false)}<button aria-label="Stop response">s</button>${composer()}`, { replies: 1, bar: false, stop: true }],
    ["a finished reply", `${reply("<p>One</p>")}${composer()}`, { replies: 1, bar: true, stop: false }],
  ])("reads %s", (_what, body, want) => expect(open(body).order("read")).toMatchObject(want));

  it.each([
    ["a sign-in page", '<a href="#">Sign in</a>'],
    ["a check", `<iframe title="reCAPTCHA" src="about:blank"></iframe>${composer()}`],
    ["a dialog", `<div role="dialog">Terms</div>${composer()}`],
    ["a hidden dialog", `<div role="dialog" data-gone>Terms</div>${composer()}`],
    ["a plain page", composer()],
  ])("judges %s as the other driver's reading does", (_what, body) => {
    const p = open(body);
    const { box, ask, dlg, chk } = p.order("read");
    const sign = JSON.parse(p.window.eval(snippetsFor(GEMINI).signCode) as string) as Answer;
    expect({ box, ask, dlg, chk }).toEqual({ box: sign["box"], ask: sign["ask"], dlg: sign["dlg"], chk: sign["chk"] });
  });

  it("clicks the temporary chat's control by its label or tooltip, and only where there is one", () => {
    for (const control of ['<button aria-label="Turn on temporary chat">x</button>', '<button aria-describedby="t">x</button><span id="t">Turn on temporary chat</span>']) {
      const p = open(composer() + control);
      let clicks = 0;
      p.document.querySelector("form ~ button")!.addEventListener("click", () => clicks++);
      expect(p.order("temporary")).toMatchObject({ clicked: true, found: 1 });
      expect(clicks).toBe(1);
    }
    expect(open(composer()).order("temporary")).toEqual({ clicked: false, found: 0, buttons: 3, unnamed: 0 });
  });

  it("pastes into an empty box alone, and presses Send once on the text that was read", () => {
    const p = open(composer());
    const { box, sends } = editor(p);
    // Never read, never pressed.
    expect(p.order("send")).toEqual({ pressed: false });
    expect(p.order("put", { text: "One\n- two" })).toEqual({ put: true, taken: true });
    expect(p.order("put", { text: "again" })).toEqual({ put: false });
    expect(p.order("send")).toEqual({ pressed: false });
    expect(p.order("box")).toEqual({ text: "One\n- two\n", send: true });
    box.append("!");
    expect(p.order("send")).toEqual({ pressed: false });
    expect(sends()).toBe(0);
    p.order("box");
    expect(p.order("send")).toEqual({ pressed: true });
    expect(p.order("send")).toEqual({ pressed: true });
    expect(sends()).toBe(1);
    expect(p.order("read")).toMatchObject({ pressed: true });
  });

  it("reads the last reply, with the model's name and the measure the look gave", () => {
    const p = open(`${reply("<p>Old</p>")}${reply("<p>New</p><single-image><img src='x'></single-image>")}${composer()}`);
    const { len, sum } = p.order("read");
    expect(p.order("reply")).toMatchObject({ text: "## Gemini said\n\nNew", len, sum, model: "Hydrogen", images: 1, documents: 0 });
  });

  it("asks to be closed once its worker is gone", () => {
    vi.useFakeTimers();
    try {
      const p = open(composer());
      p.window.setInterval = globalThis.setInterval as never;
      p.window.Date.now = Date.now;
      vi.advanceTimersByTime(600_000);
      expect(p.sentUp).toEqual([]);
      p.order("read");
      vi.advanceTimersByTime(60_000);
      p.order("read");
      vi.advanceTimersByTime(120_000);
      expect(p.sentUp).toEqual([]);
      vi.advanceTimersByTime(60_000);
      expect(p.sentUp).toEqual([{ orphan: true }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("page.js on the other two sites", () => {
  const box = { "chatgpt.com": '<div contenteditable="true" id="prompt-textarea"></div>', "claude.ai": '<div contenteditable="true" data-testid="chat-input"></div>' };
  const read = (site: "chatgpt.com" | "claude.ai", body: string, url: string = SITE_DRIVERS[site].home) => open(body, url).tell({ do: "read", page: recipeOf(SITE_DRIVERS[site]) })!;
  const chatgpt = (more = "") => `<button aria-label="Switch mode, current mode: ChatGPT">v</button><form>${box["chatgpt.com"]}<button aria-label="Add files and more">+</button><button aria-label="Select ChatGPT model">Medium</button>${more}</form>`;
  const claude = (more = "") => `<form>${box["claude.ai"]}<button aria-label="Add files, connectors, and more">+</button><button aria-label="Model: Opus">Opus</button>${more}</form>`;

  it("reads a new chat, a conversation, and a temporary chat by the site's own sign", () => {
    expect(read("chatgpt.com", chatgpt())).toMatchObject({ box: true, model: "Medium", other: 0, product: true, home: true, talk: false, temp: false });
    expect(read("chatgpt.com", chatgpt(), "https://chatgpt.com/?temporary-chat=true")).toMatchObject({ temp: true, home: true });
    expect(read("chatgpt.com", chatgpt(), "https://chatgpt.com/c/0123")).toMatchObject({ home: false, talk: true });
    expect(read("claude.ai", claude())).toMatchObject({ box: true, model: "Opus", other: 0, product: true, home: true, talk: false, temp: false });
    for (const mark of ["\u2019", "'"]) expect(read("claude.ai", `<p>You${mark}re incognito</p>${claude()}`)).toMatchObject({ temp: true });
    expect(read("claude.ai", claude(), "https://claude.ai/chat/0123")).toMatchObject({ home: false, talk: true });
  });

  it("says a product that isn't the chat, and a control it doesn't know by its label on a new chat alone", () => {
    expect(read("chatgpt.com", chatgpt().replace("mode: ChatGPT", "mode: Codex"))).toMatchObject({ product: false });
    expect(read("chatgpt.com", chatgpt('<button aria-label="Deep research, on">d</button>'))).toMatchObject({ other: 1, others: ["Deep research, on"] });
    expect(read("chatgpt.com", chatgpt('<button aria-label="Deep research, on">d</button>'), "https://chatgpt.com/c/0123")).toMatchObject({ other: 1, others: [] });
  });

  it("tells a reply that is being written by claude.ai's own mark", () => {
    const reply = (on: boolean) => read("claude.ai", `<div data-is-streaming="${on}"><p>One</p></div>${claude()}`);
    expect(reply(true)).toMatchObject({ replies: 1, writing: true, bar: false });
    expect(reply(false)).toMatchObject({ replies: 1, writing: false });
  });

  it("counts a large picture that stands in no reply on chatgpt.com, and presses the site's stop control only where it pressed Send", () => {
    const p = open(`<main><img width="512" height="512"><img width="24" height="24">${chatgpt('<button data-testid="stop-button" aria-label="Stop streaming">s</button>')}</main>`, SITE_DRIVERS["chatgpt.com"].home);
    const page = recipeOf(SITE_DRIVERS["chatgpt.com"]);
    expect(p.tell({ do: "read", page })).toMatchObject({ replies: 0, pics: 1 });
    expect(p.tell({ do: "reply", page })).toMatchObject({ text: "", images: 1, len: 0 });
    expect(read("claude.ai", `<main><img width="512" height="512"></main>${claude()}`)).toMatchObject({ pics: 0 });
    let stops = 0;
    p.document.querySelector('[aria-label^="Stop"]')!.addEventListener("click", () => stops++);
    expect(p.tell({ do: "halt", page })).toEqual({ halted: false });
    expect(stops).toBe(0);
  });

  it("walks the tools menu to the one switch and sets that alone", () => {
    const p = open(claude(), SITE_DRIVERS["claude.ai"].home);
    const doc = p.document;
    const clicked: string[] = [];
    const item = (role: string, label: string, onClick: () => void, on?: boolean) => {
      const el = Object.assign(doc.createElement("div"), { textContent: label });
      el.setAttribute("role", role);
      if (on !== undefined) el.setAttribute("aria-checked", String(on));
      el.addEventListener("click", () => (clicked.push(label), onClick()));
      doc.body.append(el);
      return el;
    };
    doc.querySelector('[aria-label^="Add files"]')!.addEventListener("click", () => {
      item("menuitem", "Files", () => undefined);
      item("menuitem", "Plugins", () => item("menuitem", "Connectors", () => {
        const row: HTMLElement = item("menuitemcheckbox", "Claude in Chrome", () => row.setAttribute("aria-checked", String(row.getAttribute("aria-checked") !== "true")), true);
        item("menuitemcheckbox", "Another", () => undefined, true);
        item("menuitemcheckbox", "Plaid", () => undefined, true);
      }));
    });
    const menu = (what: string, at?: number) => p.tell({ do: "menu", page: recipeOf(SITE_DRIVERS["claude.ai"]), what, at })!;
    expect(menu("row")).toEqual({ found: false, on: null, items: 0, others: 0 });
    expect(menu("open")).toMatchObject({ found: true });
    expect(menu("enter", 0)).toMatchObject({ found: true });
    expect(menu("enter", 1)).toMatchObject({ found: true });
    expect(menu("enter", 2)).toMatchObject({ found: false });
    // Another one on is counted, but not one that may stand on.
    expect(menu("row")).toMatchObject({ found: true, on: true, others: 1 });
    expect(menu("on")).toMatchObject({ found: true, on: true });
    expect(clicked).toEqual(["Plugins", "Connectors"]);
    menu("off");
    expect(menu("row")).toMatchObject({ found: true, on: false });
    menu("off");
    expect(menu("row")).toMatchObject({ on: false });
    menu("on");
    expect(menu("row")).toMatchObject({ on: true });
    expect(clicked).toEqual(["Plugins", "Connectors", "Claude in Chrome", "Claude in Chrome"]);
  });
});

describe("markdown.js", () => {
  const md = (html: string) => {
    const p = open(`<main>${html}</main>`);
    return (p.window as unknown as { onebrowserMarkdown: (root: Element, skip: (string | null)[]) => { text: string; counts: Record<string, number> } }).onebrowserMarkdown(p.document.querySelector("main")!, [PAGE.chips, PAGE.clutter, null]);
  };
  it.each<[string, string, string]>([
    ["paragraphs and emphasis", "<p>One <strong>two </strong>three <em>four</em>, <code>a`b</code>.</p>\n<p>Five<br>six</p>", "One **two** three *four*, ``a`b``.\n\nFive  \nsix"],
    ["headings", "<h1>A</h1><h3><strong>B</strong></h3><hr><p>c</p>", "# A\n\n### **B**\n\n---\n\nc"],
    ["lists", "<ul><li><p>one</p></li><li>two<ul><li>two a</li></ul></li></ul><ol start='3'><li><p>x</p><p>y</p></li><li>z</li></ol>", "- one\n- two\n  - two a\n\n3. x\n\n   y\n4. z"],
    ["checked items", "<ul><li><input type='checkbox' checked> done</li><li><input type='checkbox'> open</li></ul>", "- [x] done\n- [ ] open"],
    ["a table in its frame", "<div><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1|2</td><td><b>x</b><br>y</td></tr><tr><td colspan='2'>z</td></tr></tbody></table><button>Export to Sheets</button></div>", "| A | B |\n| --- | --- |\n| 1\\|2 | **x**<br>y |\n| z |  |"],
    ["code with its class", "<pre><code class='hljs language-python'>def f():\n    <span>return</span> 1\n</code></pre>", "```python\ndef f():\n    return 1\n```"],
    ["code in the site's frame", "<code-block><div class='h'><span>Python</span><button>Copy code</button></div><pre><code>a &lt; b\n\n```\n</code></pre></code-block>", "````python\na < b\n\n```\n````"],
    ["code in a frame with no name", "<div><button>Copy</button><pre>x</pre></div>", "```\nx\n```"],
    ["words beside code that are no name", "<div><p>Run this first:</p><pre>x</pre><button>Copy</button></div>", "Run this first:\n\n```\nx\n```"],
    ["links", "<p>See <a href='https://example.com/a_(b)'>the [page]</a>, <a href='https://example.com/x'>https://example.com/x</a>, <a href='javascript:alert(1)'>no</a></p>", "See [the \\[page\\]](https://example.com/a_%28b%29), https://example.com/x, no"],
    ["math with its source", "<p>So <span class='math-inline' data-math='a^2'><span class='katex'>a2</span></span> holds.</p><div class='math-block' data-math='\\int x'><span>S x</span></div>", "So $a^2$ holds.\n\n$$\n\\int x\n$$"],
    ["math in KaTeX's own form", "<p>So <span class='katex'><span class='katex-mathml'><math><semantics><mi>b</mi><annotation encoding='application/x-tex'>b</annotation></semantics></math></span><span class='katex-html' aria-hidden='true'>b</span></span>.</p>", "So $b$."],
    ["a quote", "<blockquote><p>one</p><p>two</p></blockquote>", "> one\n>\n> two"],
    ["no control, icon, chip, hidden text or bar", `<p>One<source-inline-chip><button>Site</button></source-inline-chip><mat-icon>copy</mat-icon><span hidden>h</span><span style='display:none'>n</span></p>${BAR}`, "One"],
    ["an element it doesn't know", "<x-card><p>one</p><p>two</p></x-card>", "one\n\ntwo"],
  ])("writes %s", (_what, html, want) => expect(md(html).text).toBe(want));

  it("counts what it wrote and what it didn't know", () => {
    expect(md("<h2>a</h2><ul><li>b</li><li><a href='https://example.com/'>c</a></li></ul><x-card>d</x-card><mjx-container>x</mjx-container><p><img src='x'></p>").counts).toEqual({ headings: 1, lists: 1, items: 2, links: 1, unknown: 2, mathBare: 1, img: 1 });
  });
});

describe("worker.js", () => {
  /** The worker in a scope of its own, with a stand-in `chrome` and a daemon that gives the listed answers. */
  function start(answers: object[], opts: { windows?: number; page?: "away" | "closed" } = {}) {
    const posts: { url: string; init: { method: string; headers: Record<string, string>; body: string; credentials: string } }[] = [];
    const calls: unknown[][] = [];
    const on: Record<string, (...args: never[]) => unknown> = {};
    const event = (name: string) => ({ addListener: (f: (...args: never[]) => unknown) => void (on[name] = f) });
    let alarm: { periodInMinutes: number } | undefined;
    const open = new Set<number>();
    const chrome = {
      runtime: { id: ID, onStartup: event("startup"), onInstalled: event("installed"), onMessage: event("message"), getPlatformInfo: async () => void calls.push(["awake"]) },
      alarms: { get: async () => alarm, create: async (_name: string, a: { periodInMinutes: number }) => void ((alarm = a), calls.push(["alarm", a.periodInMinutes])), onAlarm: event("alarm") },
      windows: { getAll: async () => Array(opts.windows ?? 1).fill({}) },
      tabs: {
        create: async (a: object) => (calls.push(["create", a]), open.add(7), { id: 7 }),
        remove: async (id: number) => (calls.push(["remove", id]), void open.delete(id)),
        get: async (id: number) => {
          if (!open.has(id) || opts.page === "closed") throw new Error("no tab");
          return { status: "complete" };
        },
        sendMessage: async (id: number, order: object, how: object) => {
          if (opts.page) throw new Error("nobody there");
          calls.push(["tell", id, order, how]);
          return { yes: true };
        },
      },
    };
    const fetch = async (url: string, init: (typeof posts)[0]["init"]) => {
      posts.push({ url, init });
      const answer = answers.shift();
      return { ok: answer !== undefined, status: answer ? 200 : 404, json: async () => answer };
    };
    new Function("chrome", "fetch", read("worker.js"))(chrome, fetch);
    return { on, posts, calls, open, said: () => posts.map((p) => JSON.parse(p.init.body) as Record<string, unknown>), fire: (name: string, ...args: unknown[]) => (on[name] as (...a: unknown[]) => unknown)(...args) };
  }
  const REF = "0123456789abcdef0123456789abcdef";
  const HOME = GEMINI.home;

  it("only looks where nothing waits, and keeps the pace it is told", async () => {
    const w = start([{ every: 5 }, { every: 0.5 }, { every: 0.5 }]);
    await w.fire("installed");
    await w.fire("alarm");
    await w.fire("alarm");
    expect(w.said()).toEqual([{ look: true }, { look: true }, { look: true }]);
    expect(w.calls).toEqual([["alarm", 5], ["alarm", 0.5]]);
    expect(w.posts[0]).toMatchObject({ url: "http://127.0.0.1:7700/api/seat-page", init: { method: "POST", credentials: "omit" } });
  });

  it("works a turn in a tab of its own, behind the others, and closes it", async () => {
    const w = start([{ every: 0.5, ref: REF }, { n: 1, do: "open", url: HOME }, { n: 2, do: "read", page: {} }, { n: 0, do: "wait" }, { n: 3, do: "close" }, { n: 0, do: "close" }]);
    await w.fire("alarm");
    expect(w.said().slice(1)).toEqual([{ ref: REF, n: 0, said: {} }, { ref: REF, n: 1, said: { opened: true } }, { ref: REF, n: 2, said: { yes: true } }, { ref: REF, n: 0, said: {} }, { ref: REF, n: 3, said: { closed: true } }]);
    expect(w.calls).toEqual([["alarm", 0.5], ["create", { url: HOME, active: false }], ["tell", 7, { n: 2, do: "read", page: {} }, { frameId: 0 }], ["awake"], ["remove", 7]]);
    // The reference stays with the worker: the page's process is told no such thing.
    expect(JSON.stringify(w.calls)).not.toContain(REF);
  });

  it("opens no other site, and none where Chrome has no window", async () => {
    for (const [url, windows] of [["https://example.com/", 1], ["https://platform.openai.com/api-keys", 1], ["https://chatgpt.com/c/0123", 1], ["https://gemini.google.com.example.com/", 1], [HOME, 0]] as const) {
      const w = start([{ every: 0.5, ref: REF }, { n: 1, do: "open", url }, { n: 0, do: "close" }], { windows });
      await w.fire("alarm");
      expect(w.said().at(-1)).toMatchObject({ said: { opened: false } });
      expect(w.calls.map((c) => c[0])).not.toContain("create");
    }
  });

  it.each(["away", "closed"] as const)("says that the page is %s", async (page) => {
    const w = start([{ every: 0.5, ref: REF }, { n: 1, do: "open", url: HOME }, { n: 2, do: "read", page: {} }, { n: 0, do: "close" }], { page });
    await w.fire("alarm");
    expect(w.said().at(-1)).toMatchObject({ said: { gone: page } });
  });

  it("closes its tab where the daemon is gone or refuses the reference", async () => {
    const w = start([{ every: 0.5, ref: REF }, { n: 1, do: "open", url: HOME }]);
    await w.fire("alarm");
    expect([...w.open]).toEqual([]);
    expect(w.calls.at(-1)).toEqual(["remove", 7]);
  });

  it("closes a tab left by a worker that was ended, on that tab's own word alone", () => {
    const w = start([]);
    w.fire("message", { orphan: true }, { id: "another", tab: { id: 9 } });
    w.fire("message", { orphan: true }, { id: ID });
    expect(w.calls).toEqual([]);
    w.fire("message", { orphan: true }, { id: ID, tab: { id: 9 } });
    expect(w.calls).toEqual([["remove", 9]]);
  });
});
